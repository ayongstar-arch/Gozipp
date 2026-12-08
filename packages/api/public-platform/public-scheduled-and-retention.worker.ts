import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Inject,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { TenantRlsService } from './tenant-rls.service';
import { isNetworkKillSwitchEnabled } from './network-tenant.guards';
import { PublicShuttleDispatchEngine } from './public-shuttle-dispatch.service';

export const NETWORK_SCHEDULED_LOCK_KEY = 'network:scheduled:lock';

/**
 * Handles background promotion of due SCHEDULED shuttle requests (15 min ahead)
 * and PDPA retention anonymization/purging across the Public platform.
 */
@Injectable()
export class PublicScheduledAndRetentionWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PublicScheduledAndRetentionWorker.name);
  private scheduledInterval: NodeJS.Timeout | null = null;
  private retentionInterval: NodeJS.Timeout | null = null;

  constructor(
    private readonly rls: TenantRlsService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly dispatchEngine?: PublicShuttleDispatchEngine,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.scheduledInterval = setInterval(() => {
      void this.promoteDueScheduledRequests();
    }, 20_000);
    this.retentionInterval = setInterval(() => {
      void this.runRetentionSweep();
    }, 6 * 3600 * 1000);
    if (this.scheduledInterval.unref) this.scheduledInterval.unref();
    if (this.retentionInterval.unref) this.retentionInterval.unref();
  }

  onModuleDestroy() {
    if (this.scheduledInterval) clearInterval(this.scheduledInterval);
    if (this.retentionInterval) clearInterval(this.retentionInterval);
    this.scheduledInterval = null;
    this.retentionInterval = null;
  }

  async promoteDueScheduledRequests(): Promise<{
    promotedIds: string[];
    skipped?: boolean;
    lockedByPeer?: boolean;
  }> {
    if (!(await isNetworkKillSwitchEnabled(this.redis))) {
      return { promotedIds: [], skipped: true };
    }

    if (this.redis) {
      try {
        const lock = await this.redis.set(NETWORK_SCHEDULED_LOCK_KEY, '1', 'EX', 18, 'NX');
        if (!lock) {
          return { promotedIds: [], lockedByPeer: true };
        }
      } catch {
        // Proceed if Redis is unavailable in isolated test
      }
    }

    const rows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `UPDATE public_service_requests
         SET status = 'DISPATCHING', updated_at = NOW()
         WHERE status = 'SCHEDULED'
           AND scheduled_for <= NOW() + INTERVAL '15 minutes'
         RETURNING id, organization_id`,
      ),
    );

    const promotedIds = (rows || []).map((r: any) => r.id);
    if (promotedIds.length > 0) {
      this.logger.log(`Promoted ${promotedIds.length} scheduled shuttle request(s) to DISPATCHING`);
      if (this.dispatchEngine) {
        for (const row of rows || []) {
          await this.dispatchEngine
            .dispatchNextCandidate(row.id, row.organization_id)
            .catch((err) =>
              this.logger.warn(
                `Scheduled dispatch failed for ${row.id}: ${err?.message || err}`,
              ),
            );
        }
      }
    }
    return { promotedIds };
  }

  async runRetentionSweep(): Promise<{ anonymizedRequests: number; purgedHandoffs: number }> {
    return this.rls.runWithDiscoveryRlsBypass(async (mgr) => {
      const anonymized = await mgr.query(
        `UPDATE public_service_requests
         SET pickup_lat = ROUND(pickup_lat::numeric, 3)::double precision,
             pickup_lng = ROUND(pickup_lng::numeric, 3)::double precision,
             dropoff_lat = CASE WHEN dropoff_lat IS NOT NULL THEN ROUND(dropoff_lat::numeric, 3)::double precision ELSE NULL END,
             dropoff_lng = CASE WHEN dropoff_lng IS NOT NULL THEN ROUND(dropoff_lng::numeric, 3)::double precision ELSE NULL END,
             need_description = NULL
         WHERE status IN ('COMPLETED', 'CANCELLED', 'UNFULFILLED', 'NO_SHOW')
           AND created_at < NOW() - INTERVAL '180 days'
           AND need_description IS NOT NULL
         RETURNING id`,
      );

      const purged = await mgr.query(
        `DELETE FROM public_emergency_handoff_logs
         WHERE created_at < NOW() - INTERVAL '365 days'
         RETURNING id`,
      );

      return {
        anonymizedRequests: (anonymized || []).length,
        purgedHandoffs: (purged || []).length,
      };
    });
  }
}
