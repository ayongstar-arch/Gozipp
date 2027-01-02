import { Body, Controller, Delete, Injectable, Logger, OnModuleDestroy, Post, Req, UseGuards } from '@nestjs/common';
import Redis from 'ioredis';
import { getMessaging } from 'firebase-admin/messaging';
import { AuthGuard } from './common/guards';
import { PushService } from './common/push.service';

const TOKEN_TTL_SECONDS = 60 * 86400;
const keyFor = (passengerId: string) => `passenger:push:tokens:${passengerId}`;
const ownerKey = (token: string) => `passenger:push:owner:${token}`;

/** Web Push for passengers (FCM). Without Firebase credentials it sends nothing and never throws. */
@Injectable()
export class PassengerPushService implements OnModuleDestroy {
  private readonly logger = new Logger(PassengerPushService.name);
  private redis: Redis;

  constructor(private readonly push: PushService) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  /** A device belongs to the last passenger who signed in on it, so nobody gets another account's alerts. */
  async addToken(passengerId: string, token: string) {
    const previous = await this.redis.get(ownerKey(token));
    if (previous && previous !== passengerId) await this.redis.srem(keyFor(previous), token);
    await this.redis.set(ownerKey(token), passengerId, 'EX', TOKEN_TTL_SECONDS);
    await this.redis.sadd(keyFor(passengerId), token);
    await this.redis.expire(keyFor(passengerId), TOKEN_TTL_SECONDS);
  }

  async removeToken(passengerId: string, token: string) {
    await this.redis.srem(keyFor(passengerId), token);
  }

  async tokens(passengerId: string): Promise<string[]> {
    return await this.redis.smembers(keyFor(passengerId));
  }

  notifyTopupConfirmed(passengerId: string, paymentRef: string, points: number) {
    return this.send(passengerId, { type: 'TOPUP_CONFIRMED', paymentRef }, `topup-${paymentRef}`,
      'เติมแต้มสำเร็จ', `ได้รับ ${points} แต้มเข้ากระเป๋า GOZIPP แล้ว`);
  }

  notifyPassConfirmed(passengerId: string, paymentRef: string, days: number) {
    return this.send(passengerId, { type: 'PASS_CONFIRMED', paymentRef }, `pass-${paymentRef}`,
      'ซื้อ GOZIPP Pass สำเร็จ', `เพิ่มวันใช้งาน ${days} วันแล้ว`);
  }

  notifySlipRejected(passengerId: string, paymentRef: string, final: boolean) {
    return this.send(passengerId, { type: 'SLIP_REJECTED', paymentRef }, `slip-${paymentRef}`,
      final ? 'การซื้อ GOZIPP Pass ไม่ผ่านการตรวจสอบ' : 'กรุณาแนบสลิปใหม่',
      'เปิดแอป GOZIPP เพื่อดูเหตุผล');
  }

  notifyPassExpiring(passengerId: string, onTrial: boolean) {
    return this.send(passengerId, { type: 'PASS_EXPIRING' }, 'pass-expiring',
      onTrial ? 'ช่วงทดลองใช้ฟรีใกล้หมด' : 'GOZIPP Pass ใกล้หมด',
      onTrial
        ? 'วันทดลองจะหมดภายใน 2 วัน เปิดแอปเพื่อดูแพ็กเกจ GOZIPP Pass'
        : 'วันใช้งานจะหมดภายใน 2 วัน ซื้อเพิ่มได้เลย วันเดิมไม่หาย');
  }

  private async send(
    passengerId: string, data: Record<string, string>, tag: string, title: string, body: string,
  ): Promise<{ sent: number }> {
    if (process.env.PUSH_ENABLED === 'false') return { sent: 0 };
    try {
      if (!this.push.ensureFirebase()) return { sent: 0 };
      const tokens = await this.tokens(passengerId);
      if (!tokens.length) return { sent: 0 };
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || '';
      const res = await getMessaging().sendEachForMulticast({
        tokens,
        data,
        webpush: {
          headers: { Urgency: 'high', TTL: '86400' },
          notification: {
            title,
            body,
            tag,
            icon: '/icons/icon-192.png',
          },
          // FCM only accepts absolute https links.
          ...(appUrl.startsWith('https://') ? { fcmOptions: { link: appUrl } } : {}),
        },
      });
      res.responses.forEach((r, i) => {
        const code = r.error?.code || '';
        if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token')) {
          void this.removeToken(passengerId, tokens[i]).catch(() => undefined);
        }
      });
      return { sent: res.successCount };
    } catch (err: any) {
      this.logger.warn(`Push ${tag} failed: ${err?.message || err}`);
      return { sent: 0 };
    }
  }
}

@Controller('passenger/push-token')
@UseGuards(AuthGuard)
export class PassengerPushTokenController {
  constructor(private readonly push: PassengerPushService) {}

  @Post()
  async register(@Req() req: any, @Body() body: { token?: string }) {
    const token = String(body?.token || '').trim();
    if (token.length < 20 || token.length > 4096) return { success: false };
    await this.push.addToken(req.user.sub, token);
    return { success: true };
  }

  @Delete()
  async unregister(@Req() req: any, @Body() body: { token?: string }) {
    if (body?.token) await this.push.removeToken(req.user.sub, String(body.token));
    return { success: true };
  }
}
