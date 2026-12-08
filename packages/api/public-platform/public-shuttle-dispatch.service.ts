import { Injectable, Inject, Logger, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { EntityManager } from 'typeorm';
import { TenantRlsService } from './tenant-rls.service';
import { PublicAuditService } from './public-audit.service';
import { PublicNetworkGateway } from './public-network.gateway';
import { haversineMeters } from './geo.util';

export const NETWORK_EXPIRING_OFFERS_ZSET = 'network:offers:expiring';

export async function trackExpiringOffer(
  redis: Redis | undefined,
  offerId: string,
  expiresAt: Date,
): Promise<void> {
  if (!redis) return;
  try {
    await redis.zadd(NETWORK_EXPIRING_OFFERS_ZSET, String(expiresAt.getTime()), offerId);
    await redis.expire(NETWORK_EXPIRING_OFFERS_ZSET, 86400);
  } catch {}
}

export async function untrackExpiringOffer(
  redis: Redis | undefined,
  offerId: string,
): Promise<void> {
  if (!redis) return;
  try {
    await redis.zrem(NETWORK_EXPIRING_OFFERS_ZSET, offerId);
  } catch {}
}

const DISPATCH_ROUNDS = [
  { roundNo: 1, maxRadiusM: 1500, timeoutSec: 20 },
  { roundNo: 2, maxRadiusM: 3000, timeoutSec: 20 },
  { roundNo: 3, maxRadiusM: 50000, timeoutSec: 25 },
] as const;

export interface DispatchNextResult {
  action: 'OFFERED' | 'ALREADY_OFFERED' | 'NO_PROVIDER_AVAILABLE' | 'SKIPPED';
  roundNo?: number;
  offer?: any;
}

/**
 * Mode B Progressive 3-Round Shuttle Dispatch Engine (06_DISPATCH_DESIGN.md).
 * Runs strictly within tenant RLS context and isolated public_* tables (ADR-001).
 */
@Injectable()
export class PublicShuttleDispatchEngine {
  private readonly logger = new Logger(PublicShuttleDispatchEngine.name);

  constructor(
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    @Optional() private readonly gateway?: PublicNetworkGateway,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  async dispatchNextCandidate(
    requestId: string,
    organizationId?: string,
    opts?: { manager?: EntityManager; requestRow?: any },
  ): Promise<DispatchNextResult> {
    let req = opts?.requestRow;
    if (!req) {
      const reqRows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
        mgr.query(
          `SELECT id, organization_id, status, booking_mode, pickup_lat, pickup_lng,
                  passenger_count, mobility_aid_needed
           FROM public_service_requests
           WHERE id = $1
           LIMIT 1`,
          [requestId],
        ),
      );
      req = reqRows?.[0];
    }

    if (!req) return { action: 'SKIPPED' };
    const orgId = organizationId || req.organization_id;
    if (!orgId) return { action: 'SKIPPED' };
    if (req.status !== 'DISPATCHING' && req.status !== 'REQUESTED') {
      return { action: 'SKIPPED' };
    }
    if (req.booking_mode && req.booking_mode !== 'ON_DEMAND' && req.booking_mode !== 'SCHEDULED') {
      return { action: 'SKIPPED' };
    }
    if (req.pickup_lat == null || req.pickup_lng == null) {
      return { action: 'SKIPPED' };
    }

    const executeInTx = async (mgr: EntityManager): Promise<DispatchNextResult> => {
      const priorOffers = await mgr.query(
        `SELECT id, provider_id, round_no, state, expires_at
         FROM public_dispatch_offers
         WHERE request_id = $1`,
        [requestId],
      );

      const nowMs = Date.now();
      const activeOffer = (priorOffers || []).find(
        (o: any) => o.state === 'OFFERED' && new Date(o.expires_at).getTime() > nowMs,
      );
      if (activeOffer) {
        return { action: 'ALREADY_OFFERED', offer: activeOffer };
      }

      const offeredProviderIds = new Set<string>(
        (priorOffers || []).map((o: any) => String(o.provider_id)),
      );
      const startRound = (priorOffers || []).reduce(
        (maxR: number, o: any) => Math.max(maxR, Number(o.round_no || 1)),
        1,
      );

      const candidateRows = await mgr.query(
        `SELECT p.id, p.last_lat, p.last_lng, p.license_expiry_date,
                s.started_at AS shift_started_at, s.vehicle_id,
                v.seat_capacity, v.wheelchair_slots, v.verification_status AS vehicle_verification_status,
                v.insurance_expiry_date, v.is_active AS vehicle_is_active
         FROM public_providers p
         JOIN public_provider_shifts s ON s.provider_id = p.id AND s.ended_at IS NULL AND s.shift_mode = 'ON_DEMAND_POOL'
         LEFT JOIN public_provider_active_assignments a ON a.provider_id = p.id
         LEFT JOIN public_vehicles v ON v.id = s.vehicle_id
         WHERE p.organization_id = $1
           AND p.status = 'ACTIVE'
           AND p.current_status = 'IDLE'
           AND p.last_seen_at >= NOW() - INTERVAL '180 seconds'
           AND a.id IS NULL
         ORDER BY p.last_seen_at DESC
         LIMIT 25`,
        [orgId],
      );

      const todayStartMs = new Date().setUTCHours(0, 0, 0, 0);
      const paxCount = Math.max(1, Number(req.passenger_count || 1));
      const needsWheelchair = Boolean(req.mobility_aid_needed);

      const eligibleScored = (candidateRows || [])
        .filter((c: any) => {
          if (offeredProviderIds.has(String(c.id))) return false;
          if (c.license_expiry_date && new Date(c.license_expiry_date).getTime() < todayStartMs) {
            return false;
          }
          if (c.vehicle_id) {
            if (c.vehicle_is_active === false) return false;
            if (c.vehicle_verification_status && c.vehicle_verification_status !== 'VERIFIED') {
              return false;
            }
            if (c.insurance_expiry_date && new Date(c.insurance_expiry_date).getTime() < todayStartMs) {
              return false;
            }
            if (Number(c.seat_capacity || 4) < paxCount) return false;
            if (needsWheelchair && Number(c.wheelchair_slots || 0) < 1) return false;
          }
          return true;
        })
        .map((c: any) => {
          const distanceM =
            c.last_lat != null && c.last_lng != null
              ? haversineMeters(
                  Number(req.pickup_lat),
                  Number(req.pickup_lng),
                  Number(c.last_lat),
                  Number(c.last_lng),
                )
              : 9999;

          const proximity = 60 * (1 - Math.min(distanceM, 8000) / 8000);
          const idleMins = Math.max(
            0,
            (nowMs - new Date(c.shift_started_at || nowMs).getTime()) / 60_000,
          );
          const fairness = 25 * (Math.min(idleMins, 60) / 60);
          const wcSlots = Number(c.wheelchair_slots || 0);
          const vehicleFit = needsWheelchair
            ? wcSlots >= 1
              ? 15
              : 8
            : c.vehicle_id
              ? wcSlots > 0
                ? 7.5
                : 15
              : 12;

          const score = Number((proximity + fairness + vehicleFit).toFixed(2));
          return { ...c, distanceM, score };
        });

      for (const round of DISPATCH_ROUNDS) {
        if (round.roundNo < startRound) continue;
        const inRadius = eligibleScored
          .filter((c: any) => c.distanceM <= round.maxRadiusM)
          .sort((a: any, b: any) => b.score - a.score || a.distanceM - b.distanceM);

        if (inRadius.length > 0) {
          const best = inRadius[0];
          const expiresAt = new Date(Date.now() + round.timeoutSec * 1000);
          const offerRows = await mgr.query(
            `INSERT INTO public_dispatch_offers
              (organization_id, request_id, provider_id, round_no, distance_m, score, state, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'OFFERED', $7)
             RETURNING *`,
            [
              orgId,
              requestId,
              best.id,
              round.roundNo,
              best.distanceM,
              best.score,
              expiresAt,
            ],
          );
          const offer = offerRows?.[0] || null;
          if (offer) {
            await trackExpiringOffer(this.redis, offer.id, expiresAt);
            await this.gateway?.emitNewOffer(best.id, orgId, {
              offerId: offer.id,
              requestId,
              roundNo: round.roundNo,
              distanceM: Math.round(best.distanceM),
              expiresAt,
            });
          }
          return { action: 'OFFERED', roundNo: round.roundNo, offer };
        }
      }

      // All 3 rounds exhausted with zero available eligible providers
      await mgr.query(
        `UPDATE public_service_requests
         SET status = 'NO_PROVIDER_AVAILABLE', updated_at = NOW()
         WHERE id = $1 AND status IN ('DISPATCHING', 'REQUESTED')`,
        [requestId],
      );
      await this.audit.record(
        'SYSTEM',
        null,
        'NETWORK_REQUEST_NO_PROVIDER_AVAILABLE',
        'public_service_request',
        requestId,
        { organizationId: orgId, offeredCount: offeredProviderIds.size },
      );
      this.gateway?.emitDispatchAlert(orgId, {
        requestId,
        status: 'NO_PROVIDER_AVAILABLE',
        message: 'ไม่มีรถรับส่งที่พร้อมรับงานในขณะนี้ โปรดจ่ายงานด้วยตนเองหรือประสานงานเจ้าหน้าที่',
      });
      this.gateway?.emitRequestStatus(requestId, orgId, null, {
        status: 'NO_PROVIDER_AVAILABLE',
      });

      this.logger.warn(`Request ${requestId} exhausted 3 dispatch rounds in org ${orgId}`);
      return { action: 'NO_PROVIDER_AVAILABLE' };
    };

    if (opts?.manager) {
      return executeInTx(opts.manager);
    }
    return this.rls.runInTenantTx(orgId, executeInTx);
  }
}
