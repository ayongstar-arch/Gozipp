import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicNetworkGateway } from '../public-platform/public-network.gateway';
import { isNetworkKillSwitchEnabled } from '../public-platform/network-tenant.guards';
import { HospitalDispatchService } from './hospital-dispatch.service';
import {
  formatUnknownError,
  HOSPITAL_RETENTION_DAYS,
  HOSPITAL_UUID_REGEX,
  hospitalRedisKeys,
} from './hospital-wheelchair.constants';

@Injectable()
export class HospitalOfferExpiryAndRetentionWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HospitalOfferExpiryAndRetentionWorker.name);
  private expiryInterval: NodeJS.Timeout | null = null;
  private retentionInterval: NodeJS.Timeout | null = null;
  private isTickRunning = false;

  constructor(
    private readonly rls: TenantRlsService,
    private readonly dispatch: HospitalDispatchService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.expiryInterval = setInterval(() => {
      void this.tickOfferExpiry();
    }, 2000);
    this.retentionInterval = setInterval(() => {
      void this.runRetentionSweep();
    }, 6 * 3600 * 1000);
    if (this.expiryInterval.unref) this.expiryInterval.unref();
    if (this.retentionInterval.unref) this.retentionInterval.unref();
  }

  onModuleDestroy() {
    if (this.expiryInterval) clearInterval(this.expiryInterval);
    if (this.retentionInterval) clearInterval(this.retentionInterval);
    this.expiryInterval = null;
    this.retentionInterval = null;
  }

  /**
   * Sweeps hospital:{orgId}:offer:expiring Redis ZSETs across active hospital tenants
   * and advances expired offers cleanly to the next candidate or supervisor queue.
   */
  async tickOfferExpiry(
    nowMs: number = Date.now(),
  ): Promise<{ expiredIds: string[]; skipped?: boolean }> {
    if (this.isTickRunning) return { expiredIds: [], skipped: true };
    this.isTickRunning = true;
    try {
      if (!(await isNetworkKillSwitchEnabled(this.redis))) {
        return { expiredIds: [], skipped: true };
      }
      if (!this.redis) {
        return { expiredIds: [] };
      }

      const rawOrgIds = await this.redis
        .smembers(hospitalRedisKeys.activeOfferOrgsSet)
        .catch((err: unknown) => {
          this.logger.warn(`Failed reading active hospital offer org index: ${formatUnknownError(err)}`);
          return [] as string[];
        });
      const orgIds = (rawOrgIds || []).filter((id) => HOSPITAL_UUID_REGEX.test(id));
      if (!orgIds.length) {
        return { expiredIds: [] };
      }

      const expiredIds: string[] = [];

      for (const orgId of orgIds) {
        const zsetKey = hospitalRedisKeys.offerExpiringZset(orgId);
        const rawCandidateIds = await this.redis
          .zrangebyscore(zsetKey, '-inf', String(nowMs), 'LIMIT', 0, 25)
          .catch((err: unknown) => {
            this.logger.warn(`Failed scanning offer ZSET for org ${orgId}: ${formatUnknownError(err)}`);
            return [] as string[];
          });

        const invalidIds = (rawCandidateIds || []).filter(
          (id) => typeof id !== 'string' || !HOSPITAL_UUID_REGEX.test(id),
        );
        if (invalidIds.length > 0) {
          this.logger.warn(`Pruning ${invalidIds.length} malformed offer id(s) from ${zsetKey}`);
          await this.redis.zrem(zsetKey, ...invalidIds).catch((err: unknown) => {
            this.logger.warn(`Failed pruning malformed offer ids in ${zsetKey}: ${formatUnknownError(err)}`);
          });
        }

        const candidateIds = (rawCandidateIds || []).filter(
          (id) => typeof id === 'string' && HOSPITAL_UUID_REGEX.test(id),
        );

        if (!candidateIds.length) {
          const remaining = await this.redis.zcard(zsetKey).catch((err: unknown) => {
            this.logger.warn(`Failed checking zcard for ${zsetKey}: ${formatUnknownError(err)}`);
            return -1;
          });
          if (remaining === 0) {
            await this.redis
              .srem(hospitalRedisKeys.activeOfferOrgsSet, orgId)
              .catch((err: unknown) => {
                this.logger.warn(`Failed removing idle org ${orgId} from offer index: ${formatUnknownError(err)}`);
              });
          }
          continue;
        }

        const expiredRows = await this.rls.runInTenantTx(orgId, async (mgr) => {
          const rows = await mgr.query(
            `UPDATE hospital_wheelchair_offers o
             SET status = 'EXPIRED', responded_at = NOW()
             WHERE o.organization_id = $1
               AND o.id = ANY($2::uuid[])
               AND o.status = 'PENDING'
               AND o.expires_at <= NOW()
             RETURNING o.id, o.request_id, o.staff_id`,
            [orgId, candidateIds],
          );

          for (const row of rows || []) {
            await mgr.query(
              `UPDATE hospital_wheelchair_requests
               SET status = 'SEARCHING_STAFF', updated_at = NOW()
               WHERE id = $1 AND organization_id = $2 AND status = 'OFFERED'`,
              [row.request_id, orgId],
            );
            await mgr.query(
              `INSERT INTO hospital_wheelchair_events
                (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
               VALUES
                ($1, $2, 'SYSTEM', NULL, 'OFFERED', 'EXPIRED', 'OFFER_TIMEOUT'),
                ($1, $2, 'SYSTEM', NULL, 'EXPIRED', 'SEARCHING_STAFF', 'RETRY_NEXT_CANDIDATE')`,
              [orgId, row.request_id],
            );
          }

          return rows || [];
        });

        await this.redis.zrem(zsetKey, ...candidateIds).catch((err: unknown) => {
          this.logger.warn(`Failed removing expired offers from ${zsetKey}: ${formatUnknownError(err)}`);
        });

        for (const row of expiredRows) {
          expiredIds.push(row.id);
          this.gateway?.emitHospitalOfferExpired(row.staff_id, orgId, {
            offerId: row.id,
            requestId: row.request_id,
          });
          await this.dispatch
            .dispatchNextCandidate(row.request_id, orgId)
            .catch((err: unknown) =>
              this.logger.warn(
                `Hospital expiry redispatch failed for ${row.request_id}: ${formatUnknownError(err)}`,
              ),
            );
        }
      }

      return { expiredIds };
    } finally {
      this.isTickRunning = false;
    }
  }

  /**
   * PDPA Retention Rule: removes encrypted patient phone and masks display label
   * on terminal requests older than HOSPITAL_RETENTION_DAYS (default 90) while
   * retaining operational SLA analytics.
   */
  async runRetentionSweep(): Promise<{ anonymizedRequests: number }> {
    return this.rls.runWithDiscoveryRlsBypass(async (mgr) => {
      const rows = await mgr.query(
        `UPDATE hospital_wheelchair_requests
         SET patient_display_label = 'ANONYMIZED',
             patient_phone_enc = NULL,
             pii_anonymized_at = NOW(),
             updated_at = NOW()
         WHERE status IN ('COMPLETED', 'CANCELLED')
           AND created_at < NOW() - ($1::int * INTERVAL '1 day')
           AND pii_anonymized_at IS NULL
         RETURNING id`,
        [HOSPITAL_RETENTION_DAYS],
      );
      return { anonymizedRequests: (rows || []).length };
    });
  }
}
