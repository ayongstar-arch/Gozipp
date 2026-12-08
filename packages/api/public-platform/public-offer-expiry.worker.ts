import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Inject,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { isNetworkKillSwitchEnabled } from './network-tenant.guards';
import {
  NETWORK_EXPIRING_OFFERS_ZSET,
  PublicShuttleDispatchEngine,
  trackExpiringOffer,
  untrackExpiringOffer,
} from './public-shuttle-dispatch.service';
import { PublicNetworkGateway } from './public-network.gateway';

export { NETWORK_EXPIRING_OFFERS_ZSET, trackExpiringOffer, untrackExpiringOffer };

/**
 * Resolves Stage 0 Risk R5: multi-replica safe offer expiration backed by
 * PostgreSQL expires_at + Redis ZSET instead of in-process setTimeout timers.
 */
@Injectable()
export class PublicOfferExpiryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PublicOfferExpiryWorker.name);
  private intervalHandle: NodeJS.Timeout | null = null;
  private isTickRunning = false;

  constructor(
    private readonly dataSource: DataSource,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly dispatchEngine?: PublicShuttleDispatchEngine,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.intervalHandle = setInterval(() => {
      void this.tick();
    }, 2000);
    if (this.intervalHandle.unref) {
      this.intervalHandle.unref();
    }
  }

  onModuleDestroy() {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  async trackOffer(offerId: string, expiresAt: Date): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.zadd(NETWORK_EXPIRING_OFFERS_ZSET, String(expiresAt.getTime()), offerId);
      await this.redis.expire(NETWORK_EXPIRING_OFFERS_ZSET, 86400);
    } catch {}
  }

  async untrackOffer(offerId: string): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.zrem(NETWORK_EXPIRING_OFFERS_ZSET, offerId);
    } catch {}
  }

  /**
   * Executes one durable expiration sweep across Redis ZSET + PostgreSQL.
   * Safe across multiple replicas because PostgreSQL checks `state = 'OFFERED' AND expires_at <= NOW()`.
   */
  async tick(nowMs: number = Date.now()): Promise<{ expiredIds: string[]; skipped?: boolean }> {
    if (this.isTickRunning) return { expiredIds: [], skipped: true };
    this.isTickRunning = true;
    try {
      if (!(await isNetworkKillSwitchEnabled(this.redis))) {
        return { expiredIds: [], skipped: true };
      }

      let candidateIds: string[] = [];
      if (this.redis) {
        try {
          candidateIds = await this.redis.zrangebyscore(
            NETWORK_EXPIRING_OFFERS_ZSET,
            '-inf',
            String(nowMs),
            'LIMIT',
            0,
            25,
          );
        } catch {
          candidateIds = [];
        }
      }

      if (!candidateIds.length) {
        return { expiredIds: [] };
      }

      const expiredRows = await this.dataSource.query(
        `UPDATE public_dispatch_offers
         SET state = 'EXPIRED', responded_at = NOW()
         WHERE id = ANY($1::uuid[])
           AND state = 'OFFERED'
           AND expires_at <= NOW()
         RETURNING id, request_id, organization_id, provider_id`,
        [candidateIds],
      );

      if (this.redis && candidateIds.length) {
        try {
          await this.redis.zrem(NETWORK_EXPIRING_OFFERS_ZSET, ...candidateIds);
        } catch {}
      }

      const expiredIds = (expiredRows || []).map((r: any) => r.id);
      if (expiredIds.length > 0) {
        this.logger.log(`Expired ${expiredIds.length} overdue Public dispatch offer(s)`);
        const handledRequests = new Set<string>();
        for (const row of expiredRows || []) {
          if (row.provider_id && row.organization_id) {
            this.gateway?.emitOfferExpired(row.provider_id, row.organization_id, {
              offerId: row.id,
              requestId: row.request_id,
            });
          }
          if (this.dispatchEngine && row.request_id && !handledRequests.has(row.request_id)) {
            handledRequests.add(row.request_id);
            await this.dispatchEngine
              .dispatchNextCandidate(row.request_id, row.organization_id)
              .catch((err) =>
                this.logger.warn(
                  `Cascade dispatch after expiry failed for ${row.request_id}: ${err?.message || err}`,
                ),
              );
          }
        }
      }
      return { expiredIds };
    } finally {
      this.isTickRunning = false;
    }
  }
}
