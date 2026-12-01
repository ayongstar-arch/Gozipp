import { Controller, Get, Logger, Query, UseGuards } from '@nestjs/common';
import Redis from 'ioredis';
import { AuthGuard, RolesGuard } from './guards';
import { Roles } from './decorators';

/**
 * OTP funnel metrics kept in Redis per day (90-day retention):
 * requested -> sent (or send_failed) -> verified (or verify_failed).
 * Logs OTP_DELIVERY_DEGRADED when more than 20% of sends fail after 20 requests in a day.
 */
export type OtpEvent = 'requested' | 'sent' | 'send_failed' | 'verified' | 'verify_failed';
const logger = new Logger('OtpMetrics');
const dayKey = (d = new Date()) => `otp_metrics:${d.toISOString().slice(0, 10)}`;

export async function recordOtpEvent(redis: Redis | undefined, event: OtpEvent): Promise<void> {
  if (!redis || typeof (redis as any).hincrby !== 'function') return;
  try {
    const key = dayKey();
    const n = await redis.hincrby(key, event, 1);
    if (n === 1) await redis.expire(key, 90 * 86400);
    if (event === 'send_failed') {
      const requested = parseInt((await redis.hget(key, 'requested')) || '0', 10);
      if (requested >= 20 && n / requested > 0.2) {
        logger.error(`OTP_DELIVERY_DEGRADED ${key} send_failed=${n} requested=${requested}`);
      }
    }
  } catch (err: any) {
    logger.warn(`OTP metric not recorded: ${err?.message || err}`);
  }
}

@Controller('admin/otp-metrics')
@UseGuards(AuthGuard, RolesGuard)
export class OtpMetricsController {
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });

  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATIONS', 'SUPPORT', 'AUDITOR')
  async daily(@Query('days') days = '7') {
    const n = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
    const out: Array<Record<string, number | string>> = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const h = await this.redis.hgetall(dayKey(d)).catch(() => ({} as Record<string, string>));
      const get = (k: string) => parseInt(h[k] || '0', 10);
      const requested = get('requested');
      const sent = get('sent');
      const verified = get('verified');
      out.push({
        date: d.toISOString().slice(0, 10),
        requested,
        sent,
        sendFailed: get('send_failed'),
        verified,
        verifyFailed: get('verify_failed'),
        deliveryRatePct: requested ? Math.round((sent / requested) * 1000) / 10 : 0,
        conversionPct: sent ? Math.round((verified / sent) * 1000) / 10 : 0,
      });
    }
    return { days: out };
  }
}
