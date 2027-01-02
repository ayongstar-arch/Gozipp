import { Injectable, Logger, InternalServerErrorException, BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { safeStorageName } from './file-validation';

@Injectable()
export class S3Service {
  private s3Client: S3Client | null = null;
  private bucketName: string;
  private privateBucketName: string;
  private isProduction: boolean;
  private readonly logger = new Logger(S3Service.name);

  constructor(private configService: ConfigService) {
    this.bucketName = this.configService.get<string>('AWS_S3_BUCKET');
    this.privateBucketName = this.configService.get<string>('AWS_S3_PRIVATE_BUCKET') || this.bucketName;
    this.isProduction = this.configService.get<string>('NODE_ENV') === 'production';

    const accessKeyId = this.configService.get<string>('AWS_ACCESS_KEY_ID');
    const secretAccessKey = this.configService.get<string>('AWS_SECRET_ACCESS_KEY');
    const useInstanceRole = this.configService.get<string>('AWS_USE_INSTANCE_ROLE') === 'true';
    const region = this.configService.get<string>('AWS_REGION') || 'ap-southeast-1';
    const endpoint = this.configService.get<string>('S3_ENDPOINT') || this.configService.get<string>('AWS_ENDPOINT_URL');

    if (accessKeyId && secretAccessKey) {
      this.s3Client = new S3Client({
        region: endpoint ? (region || 'auto') : region,
        endpoint: endpoint || undefined,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
      const providerLabel = endpoint && endpoint.includes('r2.cloudflarestorage.com')
        ? 'Cloudflare R2'
        : (endpoint ? `Custom S3 (${endpoint})` : 'AWS S3');
      this.logger.log(`Storage client initialized successfully with provider: ${providerLabel}`);
    } else if (useInstanceRole) {
      this.s3Client = new S3Client({
        region: endpoint ? (region || 'auto') : region,
        endpoint: endpoint || undefined,
      });
      this.logger.log('Storage client initialized successfully with provider: AWS S3 (IAM Instance Role)');
    } else {
      this.logger.warn('Storage credentials missing. Falling back to local storage.');
    }
  }

  /**
   * Stores a PRE-VALIDATED file (see file-validation.sniffFile).
   * Sensitive onboarding documents (ID, license, vehicle) are routed to private storage under PDPA.
   * Storage names are server-generated UUIDs — the client filename never
   * touches disk (blocks path traversal via `originalname`).
   */
  async uploadFile(
    file: Express.Multer.File,
    folder: string = 'uploads',
    contentType = 'application/octet-stream',
    ext = 'bin',
    isPrivate: boolean = false
  ): Promise<string> {
    const fileName = safeStorageName(ext);
    // Defense in depth: folder is code-controlled, but strip separators anyway.
    const safeFolder = folder.replace(/[^a-zA-Z0-9_-]/g, '');
    
    // Categorize sensitive KYC/onboarding documents as private under PDPA
    const requiresPrivateStorage = isPrivate || safeFolder === 'onboarding' || safeFolder === 'documents' || safeFolder === 'kyc';
    const key = requiresPrivateStorage ? `private/${safeFolder}/${fileName}` : `${safeFolder}/${fileName}`;
    const targetBucket = requiresPrivateStorage ? (this.privateBucketName || this.bucketName) : this.bucketName;

    if (this.s3Client && targetBucket) {
      try {
        const command = new PutObjectCommand({
          Bucket: targetBucket,
          Key: key,
          Body: file.buffer,
          ContentType: contentType,
        });

        await this.s3Client.send(command);

        if (requiresPrivateStorage) {
          // Sensitive personal data (PDPA): Do NOT return public URL.
          // Return the secure canonical URI that must be converted to an expiring Presigned URL.
          return `s3://${targetBucket}/${key}`;
        }

        const customPublicUrl = this.configService.get<string>('S3_PUBLIC_URL');
        if (customPublicUrl) {
          return `${customPublicUrl.replace(/\/$/, '')}/${key}`;
        }
        const endpoint = this.configService.get<string>('S3_ENDPOINT') || this.configService.get<string>('AWS_ENDPOINT_URL');
        if (endpoint && endpoint.includes('r2.cloudflarestorage.com')) {
          return `https://${this.bucketName}.r2.cloudflarestorage.com/${key}`;
        }
        return `https://${this.bucketName}.s3.amazonaws.com/${key}`;
      } catch (error) {
        this.logger.error(`S3 Upload failed: ${error.message}`);
        throw new InternalServerErrorException('Could not upload file to S3');
      }
    } else {
      // Local Fallback
      const uploadDir = join(process.cwd(), 'uploads', safeFolder);
      if (!existsSync(uploadDir)) {
        mkdirSync(uploadDir, { recursive: true });
      }

      const filePath = join(uploadDir, fileName);
      writeFileSync(filePath, file.buffer);

      this.logger.log(`File saved locally: /uploads/${safeFolder}/${fileName}`);
      return `/uploads/${safeFolder}/${fileName}`;
    }
  }

  /**
   * Generates a temporary, secure pre-signed GET URL for sensitive PDPA files
   * (e.g. driver national ID cards, driving licenses, vehicle registrations).
   * @param keyOrUrl S3 key (e.g., 'private/onboarding/uuid.jpg') or s3:// URI
   * @param expiresInSeconds Duration before URL expires (default: 900s / 15 mins)
   */
  async getPresignedUrl(keyOrUrl: string, expiresInSeconds: number = 900): Promise<string> {
    if (!keyOrUrl) return '';

    // If it's a local upload path, return the authenticated API endpoint path
    if (keyOrUrl.startsWith('/uploads/')) {
      return `/upload/file${keyOrUrl.replace('/uploads', '')}`;
    }

    if (!this.s3Client) {
      return keyOrUrl;
    }

    let targetBucket = this.privateBucketName || this.bucketName;
    let key = keyOrUrl;

    if (keyOrUrl.startsWith('s3://')) {
      const parts = keyOrUrl.replace('s3://', '').split('/');
      const requestedBucket = parts[0];
      const allowedBuckets = [this.bucketName, this.privateBucketName].filter(Boolean);
      if (allowedBuckets.length > 0 && !allowedBuckets.includes(requestedBucket)) {
        throw new BadRequestException('Unauthorized S3 bucket target');
      }
      targetBucket = requestedBucket;
      key = parts.slice(1).join('/');
    } else if (keyOrUrl.startsWith('http://') || keyOrUrl.startsWith('https://')) {
      try {
        const parsed = new URL(keyOrUrl);
        key = parsed.pathname.replace(/^\//, '');
      } catch {
        key = keyOrUrl;
      }
    }

    try {
      const command = new GetObjectCommand({
        Bucket: targetBucket,
        Key: key,
      });

      const presignedUrl = await getSignedUrl(this.s3Client as any, command, {
        expiresIn: expiresInSeconds,
      });

      return presignedUrl;
    } catch (error) {
      this.logger.error(`Failed to generate presigned URL for ${key}: ${error.message}`);
      throw new InternalServerErrorException('Could not generate secure file access URL');
    }
  }

  /** Contents of a stored private file, for a route that has already checked who may see it. */
  async readFile(storedKey: string): Promise<Buffer> {
    const local = this.resolveLocalPath(storedKey);
    if (local) {
      if (!existsSync(local)) throw new NotFoundException('File not found');
      return readFileSync(local);
    }
    const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(storedKey);
    if (!m || !this.s3Client || ![this.bucketName, this.privateBucketName].includes(m[1])) throw new NotFoundException('File not found');
    const res = await this.s3Client.send(new GetObjectCommand({ Bucket: m[1], Key: m[2] }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  /** Absolute local path for the authenticated file-serving endpoint. Returns null for non-local (S3) keys. */
  resolveLocalPath(storedKey: string): string | null {
    const m = /^\/uploads\/([a-zA-Z0-9_-]+)\/([0-9a-f-]{36}\.(jpg|png|gif|webp|pdf))$/.exec(storedKey);
    if (!m) return null;
    return join(process.cwd(), 'uploads', m[1], m[2]);
  }
}
