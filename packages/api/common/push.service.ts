import { Body, Controller, Delete, Injectable, Logger, OnModuleDestroy, OnModuleInit, Post, Req, UseGuards } from '@nestjs/common';
import Redis from 'ioredis';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import * as fs from 'fs';
import * as path from 'path';
import { getMessaging } from 'firebase-admin/messaging';
import { AuthGuard, RolesGuard } from './guards';
import { Roles } from './decorators';

/**
 * Web Push for drivers via Firebase Cloud Messaging, so a job offer still alerts the driver
 * when the app is in the background (Google Maps open, screen locked).
 * - Drivers register FCM tokens with POST /driver/push-token (kept 60 days in Redis).
 * - The gateway publishes 'push:job-offer'; this service sends the push.
 * Needs Firebase Admin credentials (service account) on the API, and on the driver app
 * NEXT_PUBLIC_FIREBASE_VAPID_KEY (Firebase console > Cloud Messaging > Web Push certificates).
 */
const TOKEN_TTL_SECONDS = 60 * 86400;
const keyFor = (userId: string) => `push:tokens:${userId}`;

@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushService.name);
  readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
  private sub?: Redis;

  async onModuleInit() {
    if (process.env.PUSH_ENABLED === 'false') return;
    try {
      this.sub = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
      await this.sub.subscribe('push:job-offer', 'ride:pickup-changed');
      this.sub.on('message', (channel, msg) => {
        try {
          const e = JSON.parse(msg);
          if (channel === 'ride:pickup-changed') {
            // Google Maps is likely in front and still guiding to the old point. The address stays inside the app.
            void this.send(e.driverId, {
              type: 'PICKUP_CHANGED', tripId: e.tripId, title: '📍 ผู้โดยสารเปลี่ยนจุดรับ',
              body: 'แตะเพื่อดูจุดรับใหม่และเริ่มนำทางอีกครั้ง', tag: `pickup-${e.tripId}`, ttlSeconds: 600,
            });
            return;
          }
          void this.notifyJobOffer(e.driverId, e.tripId, e.serviceType, e.pickupAddress, e.expiresInSeconds);
        } catch { /* ignore malformed */ }
      });
    } catch (err: any) {
      this.logger.warn(`Push subscriber not started: ${err?.message || err}`);
    }
  }

  onModuleDestroy() {
    this.sub?.disconnect();
    this.redis.disconnect();
  }

  async addToken(userId: string, token: string) {
    await this.redis.sadd(keyFor(userId), token);
    await this.redis.expire(keyFor(userId), TOKEN_TTL_SECONDS);
  }

  async removeToken(userId: string, token: string) {
    await this.redis.srem(keyFor(userId), token);
  }

  /** Firebase Admin needs a service account to send. Reuses the app FirebaseService created, if any. */
  ensureFirebase(): boolean {
    if (getApps().length) return true;
    try {
      let credential: any = null;
      if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        credential = cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON));
      } else {
        const file = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || 'firebase-service-account.json');
        if (fs.existsSync(file)) credential = cert(JSON.parse(fs.readFileSync(file, 'utf8')));
      }
      if (!credential) return false;
      initializeApp({ credential, projectId: process.env.FIREBASE_PROJECT_ID });
      return true;
    } catch (err: any) {
      this.logger.warn(`Firebase Admin not available for push: ${err?.message || err}`);
      return false;
    }
  }

  /** Sends a high-priority job-offer push to every registered device of the driver. */
  async notifyJobOffer(driverId: string, tripId: string, serviceType = 'MOTO', pickupAddress?: string, expiresInSeconds = 15) {
    const title = serviceType === 'TAXI' ? '🚕 มีงานแท็กซี่ใหม่' : '🛵 มีงานใหม่เข้ามา';
    const body = `${pickupAddress ? `รับที่ ${pickupAddress.slice(0, 80)} · ` : ''}กดเพื่อเปิดแอปและรับงานภายใน ${expiresInSeconds} วินาที`;
    return this.send(driverId, {
      type: 'JOB_OFFER', tripId, title, body, tag: `offer-${tripId}`, ttlSeconds: Math.max(expiresInSeconds, 10), data: { serviceType },
    });
  }

  private async send(driverId: string, push: {
    type: string; tripId: string; title: string; body: string; tag: string; ttlSeconds: number; data?: Record<string, string>;
  }) {
    if (!driverId || !this.ensureFirebase()) return { sent: 0 };
    const tokens = await this.redis.smembers(keyFor(driverId)).catch(() => [] as string[]);
    if (!tokens.length) return { sent: 0 };
    try {
      const res = await getMessaging().sendEachForMulticast({
        tokens,
        data: { type: push.type, tripId: push.tripId, ...push.data },
        webpush: {
          headers: { Urgency: 'high', TTL: String(push.ttlSeconds) },
          notification: { title: push.title, body: push.body, tag: push.tag, renotify: true, requireInteraction: true, icon: '/icon-192.png' },
          fcmOptions: { link: '/driver' },
        },
        android: { priority: 'high', ttl: push.ttlSeconds * 1000 },
      });
      // Drop tokens the browser has revoked.
      res.responses.forEach((r, i) => {
        const code = r.error?.code || '';
        if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) {
          void this.removeToken(driverId, tokens[i]);
        }
      });
      return { sent: res.successCount };
    } catch (err: any) {
      this.logger.warn(`Push to ${driverId} failed: ${err?.message || err}`);
      return { sent: 0 };
    }
  }
}

@Controller('driver/push-token')
@UseGuards(AuthGuard, RolesGuard)
export class PushTokenController {
  constructor(private readonly push: PushService) {}

  @Post()
  @Roles('DRIVER')
  async register(@Req() req: any, @Body() body: { token?: string }) {
    const token = String(body?.token || '').trim();
    if (token.length < 20 || token.length > 4096) return { success: false };
    await this.push.addToken(req.user.sub, token);
    return { success: true };
  }

  @Delete()
  @Roles('DRIVER')
  async unregister(@Req() req: any, @Body() body: { token?: string }) {
    if (body?.token) await this.push.removeToken(req.user.sub, String(body.token));
    return { success: true };
  }
}
