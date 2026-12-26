import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { resolveDailySmsBudget } from './otp-guard';

export const OTP_PROVIDER_REDIS_KEY = 'config:otp_provider';
export type OtpProviderName = 'firebase' | 'thaibulksms';

export interface OtpProviderAdminStatus {
  activeProvider: OtpProviderName;
  source: 'redis_override' | 'env_default';
  envDefault: OtpProviderName;
  firebaseConfigured: boolean;
  thaibulksmsConfigured: boolean;
  thaibulksmsSenderName: string;
  dailySmsBudget: number;
  dailySmsUsed: number;
  turnstileEnabled: boolean;
  turnstileSiteKeyConfigured: boolean;
  thaibulksmsCredit?: { standard: number; corporate: number } | { error: string };
}

@Injectable()
export class OtpProviderService {
  private readonly logger = new Logger(OtpProviderService.name);
  private redis: Redis;

  constructor(@Optional() @Inject('REDIS_CLIENT') redisClient?: Redis) {
    if (redisClient) {
      this.redis = redisClient;
      if (typeof (this.redis as any).on === 'function' && ((this.redis as any).listenerCount?.('error') ?? 0) === 0) {
        (this.redis as any).on('error', (err: any) => {
          this.logger.debug(`Redis non-fatal notice in OtpProviderService: ${err?.message || err}`);
        });
      }
      return;
    }
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis non-fatal notice in OtpProviderService: ${err.message}`);
    });
    if (process.env.NODE_ENV === 'production') {
      this.redis.connect().catch(() => {});
    }
  }

  getEnvDefaultProvider(): OtpProviderName {
    const raw = (process.env.OTP_PROVIDER || 'thaibulksms').trim().toLowerCase();
    return raw === 'firebase' ? 'firebase' : 'thaibulksms';
  }

  isFirebaseConfigured(): boolean {
    return Boolean(
      (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim(),
    );
  }

  isThaiBulkSmsConfigured(): boolean {
    const key = (process.env.THAIBULKSMS_APP_KEY || process.env.SMS_API_KEY || '').trim();
    const secret = (process.env.THAIBULKSMS_APP_SECRET || process.env.SMS_API_SECRET || '').trim();
    return Boolean(key && secret);
  }

  async getActiveProvider(): Promise<{ provider: OtpProviderName; source: 'redis_override' | 'env_default' }> {
    try {
      const override = (await this.redis.get(OTP_PROVIDER_REDIS_KEY))?.trim().toLowerCase();
      if (override === 'firebase' || override === 'thaibulksms') {
        return { provider: override, source: 'redis_override' };
      }
    } catch (err: any) {
      this.logger.debug(`Failed reading ${OTP_PROVIDER_REDIS_KEY} from Redis: ${err?.message || err}`);
    }
    return { provider: this.getEnvDefaultProvider(), source: 'env_default' };
  }

  async fetchThaiBulkSmsCredit(): Promise<{ standard: number; corporate: number } | { error: string }> {
    if (!this.isThaiBulkSmsConfigured()) {
      return { error: 'ยังไม่ได้ตั้งค่าคีย์ ThaiBulkSMS บนเซิร์ฟเวอร์' };
    }
    const key = (process.env.THAIBULKSMS_APP_KEY || process.env.SMS_API_KEY || '').trim();
    const secret = (process.env.THAIBULKSMS_APP_SECRET || process.env.SMS_API_SECRET || '').trim();
    const auth = Buffer.from(`${key}:${secret}`).toString('base64');
    try {
      const res = await fetch('https://api-v2.thaibulksms.com/credit', {
        method: 'GET',
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { error: `ไม่สามารถตรวจสอบเครดิตได้ (HTTP ${res.status})` };
      }
      const data: any = await res.json().catch(() => null);
      return {
        standard: Number(data?.remaining_credit?.standard ?? 0),
        corporate: Number(data?.remaining_credit?.corporate ?? 0),
      };
    } catch {
      return { error: 'เชื่อมต่อ ThaiBulkSMS ไม่สำเร็จ' };
    }
  }

  async getAdminStatus(options?: { checkCredit?: boolean }): Promise<OtpProviderAdminStatus> {
    const { provider, source } = await this.getActiveProvider();
    const dayKey = new Date().toISOString().slice(0, 10);
    let dailySmsUsed = 0;
    try {
      const raw = await this.redis.get(`otp_budget:${dayKey}`);
      const parsed = parseInt(raw || '0', 10);
      dailySmsUsed = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      dailySmsUsed = 0;
    }

    let thaibulksmsCredit: OtpProviderAdminStatus['thaibulksmsCredit'];
    if (options?.checkCredit && this.isThaiBulkSmsConfigured()) {
      thaibulksmsCredit = await this.fetchThaiBulkSmsCredit();
    }

    return {
      activeProvider: provider,
      source,
      envDefault: this.getEnvDefaultProvider(),
      firebaseConfigured: this.isFirebaseConfigured(),
      thaibulksmsConfigured: this.isThaiBulkSmsConfigured(),
      thaibulksmsSenderName: (process.env.THAIBULKSMS_SENDER_NAME || process.env.SMS_SENDER_NAME || 'OTP').trim(),
      dailySmsBudget: resolveDailySmsBudget(),
      dailySmsUsed,
      turnstileEnabled: Boolean((process.env.TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET || '').trim()),
      turnstileSiteKeyConfigured: Boolean(
        (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY || '').trim(),
      ),
      ...(thaibulksmsCredit !== undefined ? { thaibulksmsCredit } : {}),
    };
  }

  async setActiveProvider(provider: OtpProviderName) {
    if (provider !== 'firebase' && provider !== 'thaibulksms') {
      throw new BadRequestException('ผู้ให้บริการ OTP ต้องเป็น firebase หรือ thaibulksms');
    }
    if (provider === 'firebase' && !this.isFirebaseConfigured()) {
      throw new BadRequestException('ยังไม่ได้ตั้งค่า Firebase Service Account บนเซิร์ฟเวอร์');
    }
    if (provider === 'thaibulksms' && !this.isThaiBulkSmsConfigured()) {
      throw new BadRequestException('ยังไม่ได้ตั้งค่าคีย์ ThaiBulkSMS (API Key / API Secret) บนเซิร์ฟเวอร์');
    }

    const { provider: previousProvider } = await this.getActiveProvider();
    await this.redis.set(OTP_PROVIDER_REDIS_KEY, provider);
    this.logger.log(`OTP provider switched: ${previousProvider} -> ${provider}`);

    return {
      success: true,
      previousProvider,
      activeProvider: provider,
      source: 'redis_override' as const,
    };
  }
}
