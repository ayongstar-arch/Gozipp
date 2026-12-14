import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Web Push for the Disaster Response context (DAR §12) — the channel that still
 * works when nobody has a tab open.
 *
 * The commercial PushService is MOTO-only (`notifyJobOffer`, DRIVER tokens) and
 * must not be repurposed, so disaster delivery gets its own token sets and its
 * own sender:
 *   disaster:push:tokens:user:<userId>        citizens
 *   disaster:push:tokens:provider:<providerId> rescue teams
 *   disaster:push:tokens:admin                dispatch desk
 *
 * Transport is Firebase Cloud Messaging, the same transport the driver app
 * already uses, so no extra VAPID key or SDK is introduced. When Firebase
 * credentials are absent the sender is a no-op and the socket + inbox channels
 * still deliver.
 */

export type PushAudience = 'user' | 'provider' | 'admin';

const TOKEN_TTL_SECONDS = 60 * 86400;

@Injectable()
export class DisasterPushService {
  private readonly logger = new Logger(DisasterPushService.name);
  private readonly memory = new Map<string, Set<string>>();

  constructor(
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  key(audience: PushAudience, id?: string): string {
    return audience === 'admin'
      ? 'disaster:push:tokens:admin'
      : `disaster:push:tokens:${audience}:${id}`;
  }

  async addToken(audience: PushAudience, id: string | undefined, token: string): Promise<void> {
    const key = this.key(audience, id);
    try {
      if (this.redis) {
        await this.redis.sadd(key, token);
        await this.redis.expire(key, TOKEN_TTL_SECONDS);
        return;
      }
    } catch (err) {
      this.logger.warn(`Push token store fell back to memory for ${key}: ${String(err)}`);
    }
    const set = this.memory.get(key) ?? new Set<string>();
    set.add(token);
    this.memory.set(key, set);
  }

  async removeToken(audience: PushAudience, id: string | undefined, token: string): Promise<void> {
    const key = this.key(audience, id);
    try {
      if (this.redis) {
        await this.redis.srem(key, token);
        return;
      }
    } catch (err) {
      this.logger.warn(`Push token removal fell back to memory for ${key}: ${String(err)}`);
    }
    this.memory.get(key)?.delete(token);
  }

  async tokens(audience: PushAudience, id?: string): Promise<string[]> {
    const key = this.key(audience, id);
    try {
      if (this.redis) return await this.redis.smembers(key);
    } catch (err) {
      this.logger.warn(`Push token read fell back to memory for ${key}: ${String(err)}`);
    }
    return [...(this.memory.get(key) ?? [])];
  }

  /** Firebase Admin needs a service account; reuses the app-level Firebase app if present. */
  private ensureFirebase(): boolean {
    if (getApps().length) return true;
    try {
      let credential: any = null;
      if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        credential = cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON));
      } else {
        const file = path.resolve(
          process.env.FIREBASE_SERVICE_ACCOUNT_PATH || 'firebase-service-account.json',
        );
        if (fs.existsSync(file)) credential = cert(JSON.parse(fs.readFileSync(file, 'utf8')));
      }
      if (!credential) return false;
      initializeApp({ credential, projectId: process.env.FIREBASE_PROJECT_ID });
      return true;
    } catch (err: any) {
      this.logger.warn(`Firebase Admin not available for disaster push: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * Send one notification to every registered device of a recipient.
   * Returns { sent } — a missing credential or an empty token set is a normal
   * "0 sent", never an exception that would fail the business call.
   */
  async send(
    audience: PushAudience,
    id: string | undefined,
    payload: { title: string; body: string; link?: string; tag?: string },
  ): Promise<{ sent: number }> {
    if (process.env.DISASTER_PUSH_ENABLED === 'false') return { sent: 0 };
    if (!this.ensureFirebase()) return { sent: 0 };

    const tokens = await this.tokens(audience, id);
    if (!tokens.length) return { sent: 0 };

    try {
      const res = await getMessaging().sendEachForMulticast({
        tokens,
        data: {
          type: 'DISASTER_NOTIFICATION',
          audience,
          recipientId: id ?? 'admin',
          link: payload.link ?? '/disaster',
        },
        webpush: {
          headers: { Urgency: 'high', TTL: '86400' },
          notification: {
            title: payload.title,
            body: payload.body,
            tag: payload.tag,
            renotify: Boolean(payload.tag),
            icon: '/icon-192.png',
          },
          fcmOptions: { link: payload.link ?? '/disaster' },
        },
      });

      // Drop tokens the browser has revoked, so a stale device stops costing sends.
      res.responses.forEach((response, index) => {
        const code = response.error?.code || '';
        if (
          code.includes('registration-token-not-registered') ||
          code.includes('invalid-registration-token') ||
          code.includes('invalid-argument')
        ) {
          void this.removeToken(audience, id, tokens[index]);
        }
      });

      return { sent: res.successCount };
    } catch (err: any) {
      this.logger.warn(`Disaster push to ${audience}/${id ?? '-'} failed: ${err?.message || err}`);
      return { sent: 0 };
    }
  }
}
