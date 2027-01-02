import { Controller, Post, Get, Param, Query, UseInterceptors, UploadedFile, BadRequestException, Body, UseGuards, Res, NotFoundException, Req, ForbiddenException } from '@nestjs/common';
import { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { readFileSync, existsSync } from 'fs';
import { Throttle } from '@nestjs/throttler';
import { S3Service } from './s3.service';
import { AuthGuard, RolesGuard } from './guards';
import { Roles } from './decorators';
import { sniffFile, SafeFileKind } from './file-validation';

const KYC_VIEWER_ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'OPERATIONS',
  'SAFETY',
  'SECURITY',
  'REGIONAL_ADMIN',
  'WIN_LEADER',
];

const IMAGE_KINDS: SafeFileKind[] = ['jpg', 'png', 'gif', 'webp'];
const DOC_KINDS: SafeFileKind[] = ['jpg', 'png', 'gif', 'webp', 'pdf'];

const SERVE_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

@Controller('upload')
export class UploadController {
    constructor(private readonly s3Service: S3Service) {}

    private storeValidated(file: Express.Multer.File, folder: string, allowed: SafeFileKind[]) {
        if (!file?.buffer?.length) throw new BadRequestException('File is required');
        const sniffed = sniffFile(file.buffer, allowed);
        if (!sniffed) throw new BadRequestException('Only JPG, PNG, GIF, WebP images (and PDF for documents) are allowed');
        return { sniffed };
    }

    @Post('profile')
    @UseGuards(AuthGuard)
    @Throttle({ default: { limit: 10, ttl: 60000 } })
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 5 * 1024 * 1024 }
    }))
    async uploadProfile(@UploadedFile() file: Express.Multer.File) {
        const { sniffed } = this.storeValidated(file, 'profiles', IMAGE_KINDS);
        const url = await this.s3Service.uploadFile(file, 'profiles', sniffed.mime, sniffed.ext);
        return { url };
    }

    @Post('onboarding')
    @UseGuards(AuthGuard) // KYC/vehicle documents: only a signed-in user may upload (was open to anyone)
    @Throttle({ default: { limit: 10, ttl: 60000 } })
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 10 * 1024 * 1024 } // 10MB for docs
    }))
    async uploadOnboardingDoc(
        @UploadedFile() file: Express.Multer.File,
        @Body('type') type: string,
        @Body('driverId') driverId: string
    ) {
        // Public (pre-auth registration) but strictly validated: magic bytes only.
        const { sniffed } = this.storeValidated(file, 'onboarding', DOC_KINDS);
        const url = await this.s3Service.uploadFile(file, 'onboarding', sniffed.mime, sniffed.ext);
        return {
            url,
            type,
            driverId,
        };
    }

    /**
     * PDPA-Compliant Secure Document Access:
     * Generates a time-limited (15-min) Presigned URL for admins to inspect driver documents
     */
    @Get('presigned')
    @UseGuards(AuthGuard, RolesGuard)
    @Roles(...KYC_VIEWER_ROLES)
    async getPresignedDocUrl(@Query('key') key: string) {
        if (!key) throw new BadRequestException('File key or URI is required');
        if (/slips\//i.test(key)) throw new ForbiddenException('สลิปโอนเงินเปิดดูได้จากหน้าตรวจสลิปเท่านั้น');
        const presignedUrl = await this.s3Service.getPresignedUrl(key, 900);
        return {
            url: presignedUrl,
            expiresInSeconds: 900,
        };
    }

    /**
     * Authenticated file serving — replaces the old public /uploads static mount.
     * Key shape is strictly validated (uuid + safe ext); non-public folders (e.g. onboarding KYC)
     * are restricted strictly to authorized KYC admin reviewers under PDPA.
     */
    @Get('file/:folder/:name')
    @UseGuards(AuthGuard)
    async serveFile(
      @Param('folder') folder: string,
      @Param('name') name: string,
      @Req() req: any,
      @Res({ passthrough: true }) res: Response,
    ) {
        // Transfer slips are for finance only and have their own route.
        if (folder === 'slips') throw new ForbiddenException('สลิปโอนเงินเปิดดูได้จากหน้าตรวจสลิปเท่านั้น');
        if (folder !== 'profiles' && !KYC_VIEWER_ROLES.includes(req.user?.role)) {
            throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงเอกสาร KYC ส่วนบุคคล');
        }
        const storedKey = `/uploads/${folder}/${name}`;
        const localPath = this.s3Service.resolveLocalPath(storedKey);
        if (!localPath || !existsSync(localPath)) throw new NotFoundException('File not found');
        const ext = storedKey.split('.').pop() || '';
        res.setHeader('Content-Type', SERVE_MIME[ext] || 'application/octet-stream');
        // Never let the browser execute served files.
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', 'inline');
        return Buffer.from(readFileSync(localPath));
    }
}
