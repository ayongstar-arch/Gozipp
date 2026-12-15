import { BadRequestException, HttpException, HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';

/** Request context used to stop SMS pumping (cost abuse) on OTP endpoints. */
export interface OtpRequestContext {
  ip?: string;
  deviceId?: string;
  captchaToken?: string;
  /** PDPA consent captured on the registration screen. */
  acceptTerms?: boolean;
  marketingOptIn?: boolean;
  /** PDPA purpose: driver location data used for aggregated traffic analysis. */
  trafficAnalysisOptIn?: boolean;
  role?: string;
  userAgent?: string;
}

const logger = new Logger('OtpGuard');
const num = (v: string | undefined, d: number) => {
  const n = parseInt(v || '', 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const hourKey = () => new Date().toISOString().slice(0, 13);
const dayKey = () => new Date().toISOString().slice(0, 10);

/** Throws 429 if the counter for `key` would exceed `max` within `ttlSeconds`. */
async function bump(redis: Redis, key: string, max: number, ttlSeconds: number, message: string) {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, ttlSeconds);
  if (count > max) throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
}

/**
 * Verifies a Cloudflare Turnstile token when TURNSTILE_SECRET_KEY is set.
 * With no secret configured, CAPTCHA is off (dev / until the site key is issued).
 */
export async function verifyCaptcha(token: string | undefined, ip?: string): Promise<void> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return;
  if (!token) throw new BadRequestException('กรุณายืนยันว่าไม่ใช่โปรแกรมอัตโนมัติ');
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const data: any = await res.json();
    if (!data?.success) throw new Error((data?.['error-codes'] || []).join(','));
  } catch (err: any) {
    logger.warn(`Captcha rejected: ${err?.message || err}`);
    throw new BadRequestException('การยืนยันไม่ผ่าน กรุณาลองใหม่');
  }
}

/**
 * Limits that per-phone cooldowns cannot cover: many numbers from one IP or device,
 * and a hard daily SMS budget so an attack cannot run up an unbounded bill.
 * Env: OTP_MAX_PER_IP_HOUR (10), OTP_MAX_PER_DEVICE_HOUR (5), OTP_DAILY_SMS_BUDGET (3000).
 */
export async function enforceOtpRequestGuards(redis: Redis, ctx: OtpRequestContext = {}): Promise<void> {
  await verifyCaptcha(ctx.captchaToken, ctx.ip);
  if (ctx.ip) {
    await bump(redis, `otp_ip:${ctx.ip}:${hourKey()}`, num(process.env.OTP_MAX_PER_IP_HOUR, 10), 3600,
      'มีการขอ OTP จากเครือข่ายนี้มากเกินไป กรุณาลองใหม่ภายหลัง');
  }
  if (ctx.deviceId) {
    await bump(redis, `otp_dev:${ctx.deviceId.slice(0, 128)}:${hourKey()}`, num(process.env.OTP_MAX_PER_DEVICE_HOUR, 5), 3600,
      'อุปกรณ์นี้ขอ OTP มากเกินไป กรุณาลองใหม่ภายหลัง');
  }
  const budget = num(process.env.OTP_DAILY_SMS_BUDGET, 3000);
  const sent = await redis.incr(`otp_budget:${dayKey()}`);
  if (sent === 1) await redis.expire(`otp_budget:${dayKey()}`, 172800);
  if (sent > budget) {
    logger.error(`OTP_BUDGET_EXCEEDED day=${dayKey()} budget=${budget}`);
    throw new ServiceUnavailableException('ระบบส่ง OTP ไม่พร้อมชั่วคราว กรุณาลองใหม่ภายหลัง');
  }
  if (sent === Math.floor(budget * 0.8)) logger.warn(`OTP_BUDGET_80_PERCENT day=${dayKey()} sent=${sent}/${budget}`);
}

/** Builds the context from an Express request and the request body. */
export function otpContextFrom(req: any, body: any): OtpRequestContext {
  return {
    ip: req?.ip,
    deviceId: (req?.headers?.['x-device-id'] as string | undefined) || body?.deviceId,
    captchaToken: body?.captchaToken,
    acceptTerms: body?.acceptTerms === true,
    marketingOptIn: body?.marketingOptIn === true,
    trafficAnalysisOptIn: body?.trafficAnalysisOptIn === true,
    role: body?.role,
    userAgent: req?.headers?.['user-agent'],
  };
}
