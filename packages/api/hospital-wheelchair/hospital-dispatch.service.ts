import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import Redis from 'ioredis';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { OrgActorContext } from '../public-platform/org-portal.service';
import { PublicNetworkGateway } from '../public-platform/public-network.gateway';
import { HospitalTopologyService } from './hospital-topology.service';
import { HospitalAssetService } from './hospital-asset.service';
import { HospitalStaffContext } from './hospital-staff.service';
import {
  CreatePublicWheelchairRequestDto,
  CreateSupervisorAssistedRequestDto,
  RespondHospitalOfferDto,
  SupervisorCancelRequestDto,
  SupervisorManualAssignDto,
} from './hospital-wheelchair.dtos';
import {
  decryptPatientPhone,
  formatUnknownError,
  generateOpaqueToken,
  hashOpaqueToken,
  HOSPITAL_DEFAULT_ZONE_SLA_SECONDS,
  HOSPITAL_EMERGENCY_NOTICE,
  HOSPITAL_MAX_OFFER_CANDIDATES,
  HOSPITAL_OFFER_TIMEOUT_SECONDS,
  hospitalRedisKeys,
  encryptPatientPhone,
  maskPhone,
} from './hospital-wheelchair.constants';

@Injectable()
export class HospitalDispatchService {
  private readonly logger = new Logger(HospitalDispatchService.name);

  constructor(
    private readonly rls: TenantRlsService,
    private readonly topology: HospitalTopologyService,
    private readonly assets: HospitalAssetService,
    private readonly audit: PublicAuditService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  private async withDispatchLock<T>(
    organizationId: string,
    requestId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!this.redis) {
      return fn();
    }
    const lockKey = hospitalRedisKeys.dispatchLock(organizationId, requestId);
    let acquired = false;
    try {
      const res = await this.redis.set(lockKey, '1', 'PX', 10_000, 'NX');
      if (!res) {
        throw new ConflictException({
          statusCode: 409,
          errorCode: 'HOSPITAL_DISPATCH_LOCKED',
          message: 'คำขอนี้กำลังอยู่ระหว่างดำเนินการจัดสรร กรุณาลองอีกครั้ง',
        });
      }
      acquired = true;
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      this.logger.warn(`Dispatch Redis lock unavailable for ${requestId}: ${formatUnknownError(err)}`);
    }

    try {
      return await fn();
    } finally {
      if (acquired) {
        await this.redis.del(lockKey).catch((err: unknown) => {
          this.logger.warn(`Failed releasing dispatch lock ${lockKey}: ${formatUnknownError(err)}`);
        });
      }
    }
  }

  /**
   * Creates a zero-GPS hospital wheelchair request from QR/LINE MINI/Patient web
   * and triggers automatic indoor hybrid dispatch.
   */
  async createPublicRequest(dto: CreatePublicWheelchairRequestDto) {
    const resolved = await this.topology.resolveQrToken(dto.qrToken);
    const organizationId = resolved.organizationId;
    const rawTrackingToken = `htrk_${generateOpaqueToken(24)}`;
    const trackingTokenHash = hashOpaqueToken(rawTrackingToken);
    const encryptedPhone = encryptPatientPhone(dto.patientPhone);
    const wheelchairType = dto.requestedWheelchairType || 'STANDARD';
    const mobilityFlags = Array.isArray(dto.mobilityFlags) ? dto.mobilityFlags : [];

    const created = await this.rls.runInTenantTx(organizationId, async (mgr) => {
      let destLabel = dto.destinationLabel?.trim() || null;
      if (dto.destinationPointId) {
        const destRows = await mgr.query(
          `SELECT id, label, is_active, is_destination_allowed
           FROM hospital_pickup_points
           WHERE id = $1 AND organization_id = $2
           LIMIT 1`,
          [dto.destinationPointId, organizationId],
        );
        const dest = destRows?.[0];
        if (!dest || !dest.is_active || !dest.is_destination_allowed) {
          throw new NotFoundException('ไม่พบจุดส่งปลายทางที่เลือกในโรงพยาบาลนี้');
        }
        destLabel = destLabel || dest.label;
      }

      const reqRows = await mgr.query(
        `INSERT INTO hospital_wheelchair_requests
          (organization_id, service_mode, priority, pickup_point_id, destination_point_id,
           destination_label, pickup_zone_id, requested_wheelchair_type, patient_display_label,
           patient_phone_enc, mobility_flags, requester_channel, tracking_token_hash, status)
         VALUES ($1, $2, 'NORMAL', $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, 'REQUESTED')
         RETURNING id, organization_id, service_mode, priority, pickup_point_id, destination_point_id,
                   destination_label, pickup_zone_id, requested_wheelchair_type, patient_display_label,
                   mobility_flags, requester_channel, status, created_at`,
        [
          organizationId,
          dto.serviceMode,
          resolved.pickupPoint.id,
          dto.destinationPointId || null,
          destLabel,
          resolved.pickupPoint.zoneId,
          wheelchairType,
          dto.patientDisplayLabel.trim(),
          encryptedPhone,
          JSON.stringify(mobilityFlags),
          dto.requesterChannel || 'QR_WEB',
          trackingTokenHash,
        ],
      );
      const reqRow = reqRows[0];

      await mgr.query(
        `INSERT INTO hospital_wheelchair_events
          (organization_id, request_id, actor_type, actor_id, from_status, to_status, metadata)
         VALUES ($1, $2, 'PASSENGER', NULL, NULL, 'REQUESTED', $3::jsonb)`,
        [
          organizationId,
          reqRow.id,
          JSON.stringify({ channel: dto.requesterChannel || 'QR_WEB' }),
        ],
      );

      return reqRow;
    });

    this.gateway?.emitHospitalRequestUpdated(organizationId, created.id, null, {
      status: 'REQUESTED',
      pickupPointLabel: resolved.pickupPoint.label,
    });

    const dispatchOutcome = await this.dispatchNextCandidate(created.id, organizationId);

    return {
      request: created,
      trackingToken: rawTrackingToken,
      dispatch: dispatchOutcome,
      pricingPoints: 0,
      emergencyNotice: HOSPITAL_EMERGENCY_NOTICE,
    };
  }

  async getPublicTracking(trackingToken: string) {
    const clean = typeof trackingToken === 'string' ? trackingToken.trim() : '';
    if (!clean) {
      throw new BadRequestException('กรุณาระบุ trackingToken');
    }
    const tokenHash = hashOpaqueToken(clean);

    return this.rls.runWithDiscoveryRlsBypass(async (mgr) => {
      const rows = await mgr.query(
        `SELECT r.id, r.organization_id, r.service_mode, r.priority, r.status,
                r.requested_wheelchair_type, r.patient_display_label, r.destination_label,
                r.mobility_flags, r.safety_hold_reason, r.cancel_reason,
                r.accepted_at, r.arrived_at, r.patient_confirmed_at, r.in_service_at,
                r.completed_at, r.cancelled_at, r.created_at, r.updated_at,
                o.name AS hospital_name,
                pp.label AS pickup_label, pp.point_code AS pickup_code,
                pz.name AS pickup_zone_name, pf.label AS pickup_floor_label, pb.name AS pickup_building_name,
                dp.label AS destination_point_label,
                s.employee_code AS staff_employee_code,
                p.display_name AS staff_display_name,
                a.asset_code AS wheelchair_asset_code, a.wheelchair_type AS wheelchair_asset_type
         FROM hospital_wheelchair_requests r
         JOIN public_organizations o ON o.id = r.organization_id
         JOIN hospital_pickup_points pp ON pp.id = r.pickup_point_id
         JOIN hospital_zones pz ON pz.id = r.pickup_zone_id
         JOIN hospital_floors pf ON pf.id = pz.floor_id
         JOIN hospital_buildings pb ON pb.id = pz.building_id
         LEFT JOIN hospital_pickup_points dp ON dp.id = r.destination_point_id
         LEFT JOIN hospital_staff_profiles s ON s.id = r.assigned_staff_id
         LEFT JOIN public_providers p ON p.id = s.provider_id
         LEFT JOIN hospital_wheelchair_assets a ON a.id = r.assigned_asset_id
         WHERE r.tracking_token_hash = $1
         LIMIT 1`,
        [tokenHash],
      );
      const row = rows?.[0];
      if (!row) {
        throw new NotFoundException('ไม่พบคำขอเคลื่อนย้ายจากรหัสติดตามนี้');
      }

      const events = await mgr.query(
        `SELECT to_status, from_status, reason, created_at
         FROM hospital_wheelchair_events
         WHERE request_id = $1 AND organization_id = $2
         ORDER BY created_at ASC`,
        [row.id, row.organization_id],
      );

      return {
        request: row,
        events,
        pricingPoints: 0,
        emergencyNotice: HOSPITAL_EMERGENCY_NOTICE,
      };
    });
  }

  async cancelPublicRequest(trackingToken: string, reason?: string) {
    const clean = typeof trackingToken === 'string' ? trackingToken.trim() : '';
    if (!clean) {
      throw new BadRequestException('กรุณาระบุ trackingToken');
    }
    const tokenHash = hashOpaqueToken(clean);
    const meta = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT id, organization_id FROM hospital_wheelchair_requests WHERE tracking_token_hash = $1 LIMIT 1`,
        [tokenHash],
      ),
    );
    const found = meta?.[0];
    if (!found) {
      throw new NotFoundException('ไม่พบคำขอเคลื่อนย้ายจากรหัสติดตามนี้');
    }

    const cleanReason = reason?.trim() || 'ผู้รับบริการยกเลิกคำขอ';

    return this.withDispatchLock(found.organization_id, found.id, async () => {
      const outcome = await this.rls.runInTenantTx(found.organization_id, async (mgr) => {
        const rows = await mgr.query(
          `SELECT r.*, s.provider_id AS staff_provider_id
           FROM hospital_wheelchair_requests r
           LEFT JOIN hospital_staff_profiles s ON s.id = r.assigned_staff_id
           WHERE r.id = $1 AND r.organization_id = $2
           LIMIT 1`,
          [found.id, found.organization_id],
        );
        const current = rows?.[0];
        if (!current) {
          throw new NotFoundException('ไม่พบคำขอเคลื่อนย้าย');
        }
        if (['IN_SERVICE', 'COMPLETED', 'CANCELLED'].includes(current.status)) {
          throw new ConflictException(
            `ไม่สามารถยกเลิกคำขอในสถานะ ${current.status} ได้ กรุณาติดต่อเจ้าหน้าที่`,
          );
        }

        await mgr.query(
          `UPDATE hospital_wheelchair_offers
           SET status = 'CANCELLED', responded_at = NOW()
           WHERE request_id = $1 AND status = 'PENDING'`,
          [current.id],
        );
        await mgr.query(
          `DELETE FROM hospital_staff_active_assignments WHERE request_id = $1`,
          [current.id],
        );
        await this.assets.releaseAssetForRequest(mgr, found.organization_id, current.id);

        const updated = await mgr.query(
          `UPDATE hospital_wheelchair_requests
           SET status = 'CANCELLED', cancel_reason = $2, cancelled_at = NOW(), updated_at = NOW()
           WHERE id = $1
           RETURNING id, organization_id, status, cancel_reason, cancelled_at`,
          [current.id, cleanReason],
        );
        await mgr.query(
          `INSERT INTO hospital_wheelchair_events
            (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
           VALUES ($1, $2, 'PASSENGER', NULL, $3, 'CANCELLED', $4)`,
          [found.organization_id, current.id, current.status, cleanReason],
        );
        return {
          previousStatus: current.status,
          providerId: current.staff_provider_id,
          updated: updated[0],
        };
      });

      this.gateway?.emitHospitalRequestUpdated(
        found.organization_id,
        found.id,
        outcome.providerId,
        {
          status: 'CANCELLED',
          fromStatus: outcome.previousStatus,
          reason: cleanReason,
        },
      );

      return outcome.updated;
    });
  }

  /**
   * Hybrid Indoor Dispatch Engine (zero GPS dependency).
   * Evaluates ZoneMatch, FloorProximity, WorkloadBalance, and IdleFairness,
   * dispatches timed offers (20s), and escalates to NO_STAFF_AVAILABLE -> NEEDS_SUPERVISOR
   * when candidates or matching wheelchair assets are exhausted.
   */
  async dispatchNextCandidate(
    requestId: string,
    organizationId: string,
  ): Promise<{
    dispatched: boolean;
    offerId?: string;
    staffId?: string;
    escalatedStatus?: string;
    reason?: string;
  }> {
    return this.withDispatchLock(organizationId, requestId, async () => {
      type DispatchTxOutcome = {
        dispatched: boolean;
        offerId?: string;
        staffId?: string;
        providerId?: string;
        expiresAt?: Date;
        roundNumber?: number;
        scoreSnapshot?: Record<string, number>;
        escalatedStatus?: string;
        reason?: string;
      };
      const outcome: DispatchTxOutcome = await this.rls.runInTenantTx<DispatchTxOutcome>(
        organizationId,
        async (mgr) => {
        const reqRows = await mgr.query(
          `SELECT r.*, z.building_id AS pickup_building_id, f.floor_number AS pickup_floor_number
           FROM hospital_wheelchair_requests r
           JOIN hospital_zones z ON z.id = r.pickup_zone_id
           JOIN hospital_floors f ON f.id = z.floor_id
           WHERE r.id = $1 AND r.organization_id = $2
           LIMIT 1`,
          [requestId, organizationId],
        );
        const reqRow = reqRows?.[0];
        if (!reqRow) {
          throw new NotFoundException('ไม่พบคำขอเคลื่อนย้าย');
        }
        if (!['REQUESTED', 'SEARCHING_STAFF', 'REJECTED', 'EXPIRED'].includes(reqRow.status)) {
          return { dispatched: false, reason: `SKIPPED_STATUS_${reqRow.status}` };
        }

        const existingOfferRows = await mgr.query(
          `SELECT staff_id, round_number FROM hospital_wheelchair_offers
           WHERE request_id = $1 AND organization_id = $2`,
          [requestId, organizationId],
        );
        const triedStaffIds = new Set<string>(
          (existingOfferRows || []).map((r: any) => String(r.staff_id)),
        );
        const nextRound = (existingOfferRows?.length || 0) + 1;

        if (nextRound > HOSPITAL_MAX_OFFER_CANDIDATES) {
          return this.escalateToSupervisorTx(
            mgr,
            organizationId,
            reqRow,
            'MAX_OFFER_CANDIDATES_EXHAUSTED',
          );
        }

        if (reqRow.service_mode === 'WHEELCHAIR_AND_STAFF') {
          const assetCountRows = await mgr.query(
            `SELECT COUNT(*)::int AS cnt FROM hospital_wheelchair_assets
             WHERE organization_id = $1 AND status = 'AVAILABLE' AND wheelchair_type = $2`,
            [organizationId, reqRow.requested_wheelchair_type || 'STANDARD'],
          );
          if (Number(assetCountRows?.[0]?.cnt || 0) === 0) {
            return this.escalateToSupervisorTx(
              mgr,
              organizationId,
              reqRow,
              'NO_WHEELCHAIR_ASSET_AVAILABLE',
            );
          }
        }

        const candidateRows = await mgr.query(
          `SELECT s.*, p.status AS provider_status,
                  sz.building_id AS staff_building_id,
                  sf.floor_number AS staff_floor_number
           FROM hospital_staff_profiles s
           JOIN public_providers p ON p.id = s.provider_id
           LEFT JOIN hospital_staff_active_assignments aa ON aa.staff_id = s.id
           LEFT JOIN hospital_zones sz ON sz.id = s.current_zone_id
           LEFT JOIN hospital_floors sf ON sf.id = sz.floor_id
           WHERE s.organization_id = $1
             AND s.status = 'ACTIVE'
             AND p.status = 'ACTIVE'
             AND s.is_online = TRUE
             AND s.hospital_role <> 'EMERGENCY_SUPPORT_EXCLUDED'
             AND aa.id IS NULL`,
          [organizationId],
        );

        const nowMs = Date.now();
        const eligible: Array<{ staff: any; score: number; breakdown: Record<string, number> }> =
          [];

        for (const staff of candidateRows || []) {
          if (triedStaffIds.has(String(staff.id))) continue;

          const certs = Array.isArray(staff.certified_assistance_types)
            ? staff.certified_assistance_types
            : [];
          if (certs.length > 0 && !certs.includes(reqRow.service_mode)) {
            continue;
          }

          if (this.redis) {
            let hasFreshHeartbeat = false;
            try {
              const hb = await this.redis.get(
                hospitalRedisKeys.staffHeartbeat(organizationId, staff.id),
              );
              hasFreshHeartbeat = Boolean(hb);
            } catch (err: unknown) {
              this.logger.warn(`Failed checking Redis heartbeat for staff ${staff.id}: ${formatUnknownError(err)}`);
            }
            const lastActiveMs = staff.last_active_at
              ? new Date(staff.last_active_at).getTime()
              : 0;
            if (!hasFreshHeartbeat && lastActiveMs > 0 && nowMs - lastActiveMs > 120_000) {
              continue;
            }
          }

          const assignedZones: string[] = Array.isArray(staff.assigned_zone_ids)
            ? staff.assigned_zone_ids
            : [];
          const zoneMatch =
            staff.current_zone_id === reqRow.pickup_zone_id
              ? 1.0
              : assignedZones.includes(reqRow.pickup_zone_id)
                ? 0.7
                : 0.1;

          let floorProximity = 0.15;
          if (
            staff.staff_building_id &&
            staff.staff_building_id === reqRow.pickup_building_id &&
            staff.staff_floor_number != null &&
            reqRow.pickup_floor_number != null
          ) {
            const diff = Math.abs(
              Number(staff.staff_floor_number) - Number(reqRow.pickup_floor_number),
            );
            floorProximity = Math.max(0, 1 - diff * 0.25);
          } else if (!staff.staff_building_id && assignedZones.includes(reqRow.pickup_zone_id)) {
            floorProximity = 0.7;
          }

          let completedCount = 0;
          if (this.redis) {
            try {
              const cnt = await this.redis.hget(
                hospitalRedisKeys.staffMetrics(organizationId, staff.id),
                'completed_count',
              );
              completedCount = Number(cnt || 0);
            } catch (err: unknown) {
              this.logger.warn(`Failed reading Redis metrics for staff ${staff.id}: ${formatUnknownError(err)}`);
            }
          }
          const workloadBalance = 1 / (1 + completedCount * 0.25);

          const idleMinutes = staff.last_active_at
            ? Math.max(0, (nowMs - new Date(staff.last_active_at).getTime()) / 60_000)
            : 25;
          const idleFairness = Math.min(1, idleMinutes / 30);

          const totalScore = Number(
            (
              40 * zoneMatch +
              25 * floorProximity +
              20 * workloadBalance +
              15 * idleFairness
            ).toFixed(2),
          );

          eligible.push({
            staff,
            score: totalScore,
            breakdown: {
              zoneMatch,
              floorProximity,
              workloadBalance,
              idleFairness,
              totalScore,
            },
          });
        }

        if (eligible.length === 0) {
          return this.escalateToSupervisorTx(
            mgr,
            organizationId,
            reqRow,
            'NO_ELIGIBLE_ONLINE_STAFF',
          );
        }

        eligible.sort((a, b) => b.score - a.score);
        const top = eligible[0];
        const expiresAt = new Date(nowMs + HOSPITAL_OFFER_TIMEOUT_SECONDS * 1000);

        if (reqRow.status !== 'SEARCHING_STAFF') {
          await mgr.query(
            `UPDATE hospital_wheelchair_requests SET status = 'SEARCHING_STAFF', updated_at = NOW() WHERE id = $1`,
            [requestId],
          );
          await mgr.query(
            `INSERT INTO hospital_wheelchair_events
              (organization_id, request_id, actor_type, actor_id, from_status, to_status)
             VALUES ($1, $2, 'SYSTEM', NULL, $3, 'SEARCHING_STAFF')`,
            [organizationId, requestId, reqRow.status],
          );
        }

        const offerRows = await mgr.query(
          `INSERT INTO hospital_wheelchair_offers
            (organization_id, request_id, staff_id, round_number, score_snapshot, status, expires_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'PENDING', $6)
           RETURNING *`,
          [
            organizationId,
            requestId,
            top.staff.id,
            nextRound,
            JSON.stringify(top.breakdown),
            expiresAt,
          ],
        );
        const offer = offerRows[0];

        await mgr.query(
          `UPDATE hospital_wheelchair_requests SET status = 'OFFERED', updated_at = NOW() WHERE id = $1`,
          [requestId],
        );
        await mgr.query(
          `INSERT INTO hospital_wheelchair_events
            (organization_id, request_id, actor_type, actor_id, from_status, to_status, metadata)
           VALUES ($1, $2, 'SYSTEM', NULL, 'SEARCHING_STAFF', 'OFFERED', $3::jsonb)`,
          [
            organizationId,
            requestId,
            JSON.stringify({ offerId: offer.id, staffId: top.staff.id, round: nextRound }),
          ],
        );

        return {
          dispatched: true,
          offerId: offer.id,
          staffId: top.staff.id,
          providerId: top.staff.provider_id,
          expiresAt,
          roundNumber: nextRound,
          scoreSnapshot: top.breakdown,
        };
      });

      if (outcome.dispatched && outcome.offerId && outcome.expiresAt) {
        if (this.redis) {
          try {
            await this.redis.zadd(
              hospitalRedisKeys.offerExpiringZset(organizationId),
              String(new Date(outcome.expiresAt).getTime()),
              outcome.offerId,
            );
            await this.redis.sadd(hospitalRedisKeys.activeOfferOrgsSet, organizationId);
          } catch (err: unknown) {
            this.logger.warn(`Failed tracking offer expiry ${outcome.offerId} in Redis: ${formatUnknownError(err)}`);
          }
        }
        this.gateway?.emitHospitalOffer((outcome as any).providerId, organizationId, {
          offerId: outcome.offerId,
          requestId,
          staffId: outcome.staffId,
          roundNumber: (outcome as any).roundNumber,
          expiresAt: outcome.expiresAt,
          scoreSnapshot: (outcome as any).scoreSnapshot,
        });
      } else if ((outcome as any).escalatedStatus) {
        this.gateway?.emitHospitalSupervisorAlert(organizationId, {
          kind: 'NO_STAFF_AVAILABLE',
          requestId,
          status: (outcome as any).escalatedStatus,
          reason: outcome.reason,
        });
      }

      return {
        dispatched: outcome.dispatched,
        ...(outcome.offerId ? { offerId: outcome.offerId } : {}),
        ...(outcome.staffId ? { staffId: outcome.staffId } : {}),
        ...((outcome as any).escalatedStatus
          ? { escalatedStatus: (outcome as any).escalatedStatus }
          : {}),
        ...(outcome.reason ? { reason: outcome.reason } : {}),
      };
    });
  }

  private async escalateToSupervisorTx(
    mgr: EntityManager,
    organizationId: string,
    reqRow: any,
    reason: string,
  ) {
    await mgr.query(
      `INSERT INTO hospital_wheelchair_events
        (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
       VALUES ($1, $2, 'SYSTEM', NULL, $3, 'NO_STAFF_AVAILABLE', $4)`,
      [organizationId, reqRow.id, reqRow.status, reason],
    );
    await mgr.query(
      `UPDATE hospital_wheelchair_requests SET status = 'NEEDS_SUPERVISOR', updated_at = NOW() WHERE id = $1`,
      [reqRow.id],
    );
    await mgr.query(
      `INSERT INTO hospital_wheelchair_events
        (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
       VALUES ($1, $2, 'SYSTEM', NULL, 'NO_STAFF_AVAILABLE', 'NEEDS_SUPERVISOR', $3)`,
      [organizationId, reqRow.id, reason],
    );
    return {
      dispatched: false,
      escalatedStatus: 'NEEDS_SUPERVISOR',
      reason,
    };
  }

  async respondToOffer(
    ctx: HospitalStaffContext,
    offerId: string,
    dto: RespondHospitalOfferDto,
  ) {
    const offerMeta = await this.rls.runInTenantTx(ctx.organizationId, (mgr) =>
      mgr.query(
        `SELECT * FROM hospital_wheelchair_offers WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [offerId, ctx.organizationId],
      ),
    );
    const offer = offerMeta?.[0];
    if (!offer) {
      throw new NotFoundException('ไม่พบข้อเสนองานในโรงพยาบาลนี้');
    }
    if (offer.staff_id !== ctx.staffId) {
      throw new ForbiddenException('ข้อเสนองานนี้ไม่ได้ส่งถึงคุณ');
    }

    const res = await this.withDispatchLock(ctx.organizationId, offer.request_id, async () => {
      return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
        const freshOfferRows = await mgr.query(
          `SELECT * FROM hospital_wheelchair_offers WHERE id = $1 AND organization_id = $2 LIMIT 1`,
          [offerId, ctx.organizationId],
        );
        const freshOffer = freshOfferRows?.[0];
        if (!freshOffer || freshOffer.status !== 'PENDING') {
          throw new ConflictException('ข้อเสนองานนี้ถูกตอบรับหรือหมดอายุไปแล้ว');
        }
        if (new Date(freshOffer.expires_at).getTime() <= Date.now()) {
          await mgr.query(
            `UPDATE hospital_wheelchair_offers SET status = 'EXPIRED', responded_at = NOW() WHERE id = $1`,
            [offerId],
          );
          throw new ConflictException('ข้อเสนองานหมดเวลาตอบรับแล้ว');
        }

        const reqRows = await mgr.query(
          `SELECT r.*, s.bound_asset_id AS staff_bound_asset_id
           FROM hospital_wheelchair_requests r
           JOIN hospital_staff_profiles s ON s.id = $2
           WHERE r.id = $1 AND r.organization_id = $3
           LIMIT 1`,
          [freshOffer.request_id, ctx.staffId, ctx.organizationId],
        );
        const reqRow = reqRows?.[0];
        if (!reqRow || reqRow.status !== 'OFFERED') {
          throw new ConflictException('คำขอนี้ไม่ได้อยู่ในสถานะรอตอบรับอีกต่อไป');
        }

        if (dto.decision === 'REJECT') {
          await mgr.query(
            `UPDATE hospital_wheelchair_offers SET status = 'REJECTED', responded_at = NOW() WHERE id = $1`,
            [offerId],
          );
          await mgr.query(
            `UPDATE hospital_wheelchair_requests SET status = 'SEARCHING_STAFF', updated_at = NOW() WHERE id = $1`,
            [reqRow.id],
          );
          await mgr.query(
            `INSERT INTO hospital_wheelchair_events
              (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
             VALUES
              ($1, $2, 'WHEELCHAIR_STAFF', $3, 'OFFERED', 'REJECTED', $4),
              ($1, $2, 'SYSTEM', NULL, 'REJECTED', 'SEARCHING_STAFF', $4)`,
            [ctx.organizationId, reqRow.id, ctx.staffId, dto.reason?.trim() || 'STAFF_DECLINED'],
          );
          return { action: 'REJECTED' as const, requestId: reqRow.id };
        }

        // ACCEPT branch with DB active-assignment uniqueness guard
        try {
          await mgr.query(
            `INSERT INTO hospital_staff_active_assignments (organization_id, staff_id, request_id)
             VALUES ($1, $2, $3)`,
            [ctx.organizationId, ctx.staffId, reqRow.id],
          );
        } catch (err: any) {
          // Only a unique violation means "already holding a job / already assigned".
          // Anything else (permission, FK, connection) must surface, not look like a 409.
          if (err?.code !== '23505' && err?.driverError?.code !== '23505') throw err;
          throw new ConflictException({
            statusCode: 409,
            errorCode: 'HOSPITAL_DOUBLE_ACCEPT_CONFLICT',
            message: 'คุณมีงานอื่นที่กำลังรับผิดชอบอยู่ หรือคำขอนี้ถูกมอบหมายให้พนักงานท่านอื่นแล้ว',
          });
        }

        let reservedAssetId: string | null = null;
        if (reqRow.service_mode === 'WHEELCHAIR_AND_STAFF') {
          reservedAssetId = await this.assets.reserveAssetForRequest(
            mgr,
            ctx.organizationId,
            reqRow.id,
            reqRow.staff_bound_asset_id,
            reqRow.requested_wheelchair_type,
            reqRow.pickup_zone_id,
          );
          if (!reservedAssetId) {
            throw new ConflictException('ไม่มีรถเข็นประเภทที่ต้องการพร้อมให้บริการในขณะนี้');
          }
        }

        await mgr.query(
          `UPDATE hospital_wheelchair_offers SET status = 'ACCEPTED', responded_at = NOW() WHERE id = $1`,
          [offerId],
        );
        const updatedReqRows = await mgr.query(
          `UPDATE hospital_wheelchair_requests
           SET status = 'ACCEPTED',
               assigned_staff_id = $2,
               assigned_asset_id = $3,
               accepted_at = COALESCE(accepted_at, NOW()),
               updated_at = NOW()
           WHERE id = $1 AND organization_id = $4
           RETURNING id, organization_id, status, assigned_staff_id, assigned_asset_id, accepted_at`,
          [reqRow.id, ctx.staffId, reservedAssetId, ctx.organizationId],
        );
        await mgr.query(
          `INSERT INTO hospital_wheelchair_events
            (organization_id, request_id, actor_type, actor_id, from_status, to_status, metadata)
           VALUES ($1, $2, 'WHEELCHAIR_STAFF', $3, 'OFFERED', 'ACCEPTED', $4::jsonb)`,
          [
            ctx.organizationId,
            reqRow.id,
            ctx.staffId,
            JSON.stringify({ offerId, assetId: reservedAssetId }),
          ],
        );

        return {
          action: 'ACCEPTED' as const,
          requestId: reqRow.id,
          request: updatedReqRows[0],
        };
      });
    });

    if (this.redis) {
      await this.redis
        .zrem(hospitalRedisKeys.offerExpiringZset(ctx.organizationId), offerId)
        .catch((err: unknown) => {
          this.logger.warn(`Failed removing responded offer ${offerId} from ZSET: ${formatUnknownError(err)}`);
        });
    }

    if (res.action === 'REJECTED') {
      const nextDispatch = await this.dispatchNextCandidate(res.requestId, ctx.organizationId);
      return { status: 'REJECTED', nextDispatch };
    }

    this.gateway?.emitHospitalRequestUpdated(
      ctx.organizationId,
      res.requestId,
      ctx.providerId,
      {
        status: 'ACCEPTED',
        assignedStaffId: ctx.staffId,
        assignedAssetId: res.request.assigned_asset_id,
      },
    );

    return { status: 'ACCEPTED', request: res.request };
  }

  async supervisorCreateAssistedRequest(
    ctx: OrgActorContext,
    dto: CreateSupervisorAssistedRequestDto,
  ) {
    const rawTrackingToken = `htrk_${generateOpaqueToken(24)}`;
    const trackingTokenHash = hashOpaqueToken(rawTrackingToken);
    const encryptedPhone = encryptPatientPhone(dto.patientPhone);

    const created = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const pickupRows = await mgr.query(
        `SELECT p.id, p.zone_id, p.label
         FROM hospital_pickup_points p
         WHERE p.id = $1 AND p.organization_id = $2 AND p.is_active = TRUE
         LIMIT 1`,
        [dto.pickupPointId, ctx.organizationId],
      );
      const pickup = pickupRows?.[0];
      if (!pickup) {
        throw new NotFoundException('ไม่พบจุดรับที่ระบุในโรงพยาบาลนี้');
      }

      let destLabel = dto.destinationLabel?.trim() || null;
      if (dto.destinationPointId) {
        const destRows = await mgr.query(
          `SELECT id, label FROM hospital_pickup_points
           WHERE id = $1 AND organization_id = $2 AND is_active = TRUE LIMIT 1`,
          [dto.destinationPointId, ctx.organizationId],
        );
        if (!destRows?.length) {
          throw new NotFoundException('ไม่พบจุดส่งปลายทางที่ระบุ');
        }
        destLabel = destLabel || destRows[0].label;
      }

      const reqRows = await mgr.query(
        `INSERT INTO hospital_wheelchair_requests
          (organization_id, service_mode, priority, pickup_point_id, destination_point_id,
           destination_label, pickup_zone_id, requested_wheelchair_type, patient_display_label,
           patient_phone_enc, mobility_flags, requester_channel, tracking_token_hash, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, 'STAFF_DESK', $12, 'REQUESTED')
         RETURNING id, organization_id, service_mode, priority, pickup_point_id, destination_point_id,
                   destination_label, pickup_zone_id, requested_wheelchair_type, patient_display_label,
                   mobility_flags, requester_channel, status, created_at`,
        [
          ctx.organizationId,
          dto.serviceMode,
          dto.priority || 'NORMAL',
          pickup.id,
          dto.destinationPointId || null,
          destLabel,
          pickup.zone_id,
          dto.requestedWheelchairType || 'STANDARD',
          dto.patientDisplayLabel.trim(),
          encryptedPhone,
          JSON.stringify(dto.mobilityFlags || []),
          trackingTokenHash,
        ],
      );
      const reqRow = reqRows[0];

      await mgr.query(
        `INSERT INTO hospital_wheelchair_events
          (organization_id, request_id, actor_type, actor_id, from_status, to_status, metadata)
         VALUES ($1, $2, 'SUPERVISOR', $3, NULL, 'REQUESTED', '{"channel":"STAFF_DESK"}'::jsonb)`,
        [ctx.organizationId, reqRow.id, ctx.actorId],
      );
      return reqRow;
    });

    await this.audit.record(
      'ORG_MEMBER',
      ctx.actorId,
      'HOSPITAL_SUPERVISOR_ASSISTED_REQUEST_CREATED',
      'hospital_wheelchair_request',
      created.id,
      { organizationId: ctx.organizationId, priority: created.priority },
    );

    const dispatch = await this.dispatchNextCandidate(created.id, ctx.organizationId);
    return { request: created, trackingToken: rawTrackingToken, dispatch };
  }

  async supervisorManualAssign(
    ctx: OrgActorContext,
    requestId: string,
    dto: SupervisorManualAssignDto,
  ) {
    const cleanReason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (cleanReason.length < 3) {
      throw new BadRequestException('Supervisor ต้องระบุเหตุผลในการมอบหมายงานทุกครั้ง');
    }

    return this.withDispatchLock(ctx.organizationId, requestId, async () => {
      const outcome = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
        const reqRows = await mgr.query(
          `SELECT * FROM hospital_wheelchair_requests WHERE id = $1 AND organization_id = $2 LIMIT 1`,
          [requestId, ctx.organizationId],
        );
        const reqRow = reqRows?.[0];
        if (!reqRow) {
          throw new NotFoundException('ไม่พบคำขอเคลื่อนย้ายในโรงพยาบาลนี้');
        }
        if (['IN_SERVICE', 'COMPLETED', 'CANCELLED'].includes(reqRow.status)) {
          throw new ConflictException(
            `ไม่สามารถมอบหมายหรือเปลี่ยนผู้รับผิดชอบเมื่อคำขออยู่ในสถานะ ${reqRow.status}`,
          );
        }

        const staffRows = await mgr.query(
          `SELECT s.*, p.status AS provider_status
           FROM hospital_staff_profiles s
           JOIN public_providers p ON p.id = s.provider_id
           WHERE s.id = $1 AND s.organization_id = $2
           LIMIT 1`,
          [dto.staffId, ctx.organizationId],
        );
        const targetStaff = staffRows?.[0];
        if (!targetStaff || targetStaff.status !== 'ACTIVE' || targetStaff.provider_status !== 'ACTIVE') {
          throw new ForbiddenException('พนักงานที่เลือกไม่อยู่ในสถานะ ACTIVE');
        }

        // Release prior active assignment & asset if reassigning
        await mgr.query(
          `DELETE FROM hospital_staff_active_assignments WHERE request_id = $1`,
          [requestId],
        );
        if (reqRow.assigned_asset_id) {
          await this.assets.releaseAssetForRequest(mgr, ctx.organizationId, requestId);
        }

        try {
          await mgr.query(
            `INSERT INTO hospital_staff_active_assignments (organization_id, staff_id, request_id)
             VALUES ($1, $2, $3)`,
            [ctx.organizationId, dto.staffId, requestId],
          );
        } catch (err: any) {
          if (err?.code !== '23505' && err?.driverError?.code !== '23505') throw err;
          throw new ConflictException('พนักงานที่เลือกกำลังถือครองงานอื่นอยู่แล้ว');
        }

        let assignedAssetId: string | null = dto.assetId || null;
        if (reqRow.service_mode === 'WHEELCHAIR_AND_STAFF' || dto.assetId) {
          assignedAssetId = await this.assets.reserveAssetForRequest(
            mgr,
            ctx.organizationId,
            requestId,
            dto.assetId || targetStaff.bound_asset_id,
            reqRow.requested_wheelchair_type,
            reqRow.pickup_zone_id,
          );
          if (reqRow.service_mode === 'WHEELCHAIR_AND_STAFF' && !assignedAssetId) {
            throw new ConflictException('ไม่มีรถเข็นที่ตรงประเภทและพร้อมใช้งานในโรงพยาบาล');
          }
        }

        const pendingOfferRows = await mgr.query(
          `UPDATE hospital_wheelchair_offers
           SET status = 'CANCELLED', responded_at = NOW()
           WHERE request_id = $1 AND status = 'PENDING'
           RETURNING id`,
          [requestId],
        );

        const updatedRows = await mgr.query(
          `UPDATE hospital_wheelchair_requests
           SET status = 'ACCEPTED',
               assigned_staff_id = $2,
               assigned_asset_id = $3,
               accepted_at = COALESCE(accepted_at, NOW()),
               safety_hold_reason = NULL,
               updated_at = NOW()
           WHERE id = $1
           RETURNING id, organization_id, status, assigned_staff_id, assigned_asset_id, accepted_at`,
          [requestId, dto.staffId, assignedAssetId],
        );

        await mgr.query(
          `INSERT INTO hospital_wheelchair_events
            (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason, metadata)
           VALUES ($1, $2, 'SUPERVISOR', $3, $4, 'ACCEPTED', $5, $6::jsonb)`,
          [
            ctx.organizationId,
            requestId,
            ctx.actorId,
            reqRow.status,
            cleanReason,
            JSON.stringify({
              previousStaffId: reqRow.assigned_staff_id,
              newStaffId: dto.staffId,
              assetId: assignedAssetId,
            }),
          ],
        );

        return {
          previousStatus: reqRow.status,
          previousStaffId: reqRow.assigned_staff_id,
          providerId: targetStaff.provider_id,
          cancelledOfferIds: (pendingOfferRows || []).map((o: any) => o.id),
          updated: updatedRows[0],
        };
      });

      if (this.redis && outcome.cancelledOfferIds.length > 0) {
        await this.redis
          .zrem(
            hospitalRedisKeys.offerExpiringZset(ctx.organizationId),
            ...outcome.cancelledOfferIds,
          )
          .catch((err: unknown) => {
            this.logger.warn(`Failed removing superseded offers during assign for ${requestId}: ${formatUnknownError(err)}`);
          });
      }

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'HOSPITAL_SUPERVISOR_MANUAL_ASSIGN',
        'hospital_wheelchair_request',
        requestId,
        {
          organizationId: ctx.organizationId,
          actorRole: ctx.actorRole,
          reason: cleanReason,
          fromStatus: outcome.previousStatus,
          toStatus: 'ACCEPTED',
          previousStaffId: outcome.previousStaffId,
          newStaffId: dto.staffId,
        },
      );

      this.gateway?.emitHospitalRequestUpdated(
        ctx.organizationId,
        requestId,
        outcome.providerId,
        {
          status: 'ACCEPTED',
          fromStatus: outcome.previousStatus,
          assignedStaffId: dto.staffId,
          assignedAssetId: outcome.updated.assigned_asset_id,
          manualAssignReason: cleanReason,
        },
      );

      return outcome.updated;
    });
  }

  async supervisorCancelRequest(
    ctx: OrgActorContext,
    requestId: string,
    dto: SupervisorCancelRequestDto,
  ) {
    const cleanReason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (cleanReason.length < 3) {
      throw new BadRequestException('Supervisor ต้องระบุเหตุผลในการยกเลิกคำขอทุกครั้ง');
    }

    return this.withDispatchLock(ctx.organizationId, requestId, async () => {
      const outcome = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
        const reqRows = await mgr.query(
          `SELECT r.*, s.provider_id AS staff_provider_id
           FROM hospital_wheelchair_requests r
           LEFT JOIN hospital_staff_profiles s ON s.id = r.assigned_staff_id
           WHERE r.id = $1 AND r.organization_id = $2
           LIMIT 1`,
          [requestId, ctx.organizationId],
        );
        const reqRow = reqRows?.[0];
        if (!reqRow) {
          throw new NotFoundException('ไม่พบคำขอเคลื่อนย้ายในโรงพยาบาลนี้');
        }
        if (reqRow.status === 'COMPLETED' || reqRow.status === 'CANCELLED') {
          throw new ConflictException(`คำขออยู่ในสถานะสุดท้าย ${reqRow.status} แล้ว`);
        }

        const pendingOffers = await mgr.query(
          `UPDATE hospital_wheelchair_offers
           SET status = 'CANCELLED', responded_at = NOW()
           WHERE request_id = $1 AND status = 'PENDING'
           RETURNING id`,
          [requestId],
        );
        await mgr.query(
          `DELETE FROM hospital_staff_active_assignments WHERE request_id = $1`,
          [requestId],
        );
        await this.assets.releaseAssetForRequest(mgr, ctx.organizationId, requestId);

        const updatedRows = await mgr.query(
          `UPDATE hospital_wheelchair_requests
           SET status = 'CANCELLED', cancel_reason = $2, cancelled_at = NOW(), updated_at = NOW()
           WHERE id = $1
           RETURNING id, organization_id, status, cancel_reason, cancelled_at`,
          [requestId, cleanReason],
        );
        await mgr.query(
          `INSERT INTO hospital_wheelchair_events
            (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
           VALUES ($1, $2, 'SUPERVISOR', $3, $4, 'CANCELLED', $5)`,
          [ctx.organizationId, requestId, ctx.actorId, reqRow.status, cleanReason],
        );

        return {
          previousStatus: reqRow.status,
          providerId: reqRow.staff_provider_id,
          cancelledOfferIds: (pendingOffers || []).map((o: any) => o.id),
          updated: updatedRows[0],
        };
      });

      if (this.redis && outcome.cancelledOfferIds.length > 0) {
        await this.redis
          .zrem(
            hospitalRedisKeys.offerExpiringZset(ctx.organizationId),
            ...outcome.cancelledOfferIds,
          )
          .catch((err: unknown) => {
            this.logger.warn(`Failed removing superseded offers during cancel for ${requestId}: ${formatUnknownError(err)}`);
          });
      }

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'HOSPITAL_SUPERVISOR_CANCELLED_REQUEST',
        'hospital_wheelchair_request',
        requestId,
        {
          organizationId: ctx.organizationId,
          actorRole: ctx.actorRole,
          reason: cleanReason,
          fromStatus: outcome.previousStatus,
          toStatus: 'CANCELLED',
        },
      );

      this.gateway?.emitHospitalRequestUpdated(
        ctx.organizationId,
        requestId,
        outcome.providerId,
        {
          status: 'CANCELLED',
          fromStatus: outcome.previousStatus,
          reason: cleanReason,
        },
      );

      return outcome.updated;
    });
  }

  async getSupervisorBoard(organizationId: string, viewerRole: string) {
    const maskAll = viewerRole === 'ORG_VIEWER';
    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const [openRequests, staffList, assets, zones] = await Promise.all([
        mgr.query(
          `SELECT r.id, r.service_mode, r.priority, r.requested_wheelchair_type,
                  r.patient_display_label, r.patient_phone_enc, r.destination_label,
                  r.mobility_flags, r.requester_channel, r.status, r.safety_hold_reason,
                  r.assigned_staff_id, r.assigned_asset_id, r.created_at, r.accepted_at,
                  r.arrived_at, r.patient_confirmed_at, r.in_service_at,
                  pp.label AS pickup_label, pp.point_code AS pickup_code,
                  pz.name AS pickup_zone_name, pz.sla_target_seconds,
                  dp.label AS destination_point_label,
                  sp.employee_code AS staff_employee_code, prov.display_name AS staff_display_name,
                  a.asset_code AS wheelchair_asset_code
           FROM hospital_wheelchair_requests r
           JOIN hospital_pickup_points pp ON pp.id = r.pickup_point_id
           JOIN hospital_zones pz ON pz.id = r.pickup_zone_id
           LEFT JOIN hospital_pickup_points dp ON dp.id = r.destination_point_id
           LEFT JOIN hospital_staff_profiles sp ON sp.id = r.assigned_staff_id
           LEFT JOIN public_providers prov ON prov.id = sp.provider_id
           LEFT JOIN hospital_wheelchair_assets a ON a.id = r.assigned_asset_id
           WHERE r.organization_id = $1
             AND r.status NOT IN ('COMPLETED', 'CANCELLED')
           ORDER BY
             (CASE WHEN r.priority = 'URGENT' THEN 0 ELSE 1 END) ASC,
             r.created_at ASC
           LIMIT 200`,
          [organizationId],
        ),
        mgr.query(
          `SELECT s.id, s.employee_code, s.department, s.assigned_zone_ids, s.hospital_role,
                  s.status, s.is_online, s.current_zone_id, s.bound_asset_id, s.last_active_at,
                  p.display_name,
                  aa.request_id AS active_request_id,
                  z.name AS current_zone_name
           FROM hospital_staff_profiles s
           JOIN public_providers p ON p.id = s.provider_id
           LEFT JOIN hospital_staff_active_assignments aa ON aa.staff_id = s.id
           LEFT JOIN hospital_zones z ON z.id = s.current_zone_id
           WHERE s.organization_id = $1 AND s.status = 'ACTIVE'
           ORDER BY s.is_online DESC, s.employee_code ASC`,
          [organizationId],
        ),
        mgr.query(
          `SELECT status, COUNT(*)::int AS count
           FROM hospital_wheelchair_assets
           WHERE organization_id = $1
           GROUP BY status`,
          [organizationId],
        ),
        mgr.query(
          `SELECT id, zone_code, name, sla_target_seconds FROM hospital_zones WHERE organization_id = $1`,
          [organizationId],
        ),
      ]);

      const nowMs = Date.now();
      const formattedRequests = (openRequests || []).map((r: any) => {
        const plainPhone = decryptPatientPhone(r.patient_phone_enc);
        const slaTarget = Number(r.sla_target_seconds || HOSPITAL_DEFAULT_ZONE_SLA_SECONDS);
        const waitSec = Math.max(
          0,
          Math.floor((nowMs - new Date(r.created_at).getTime()) / 1000),
        );
        const isSlaBreached = !r.accepted_at && waitSec > slaTarget;
        const copy = { ...r };
        delete copy.patient_phone_enc;
        return {
          ...copy,
          patient_phone: maskAll ? maskPhone(plainPhone) : plainPhone,
          waitSeconds: waitSec,
          isSlaBreached,
        };
      });

      const alerts = formattedRequests.filter(
        (r: any) =>
          ['NO_STAFF_AVAILABLE', 'NEEDS_SUPERVISOR', 'SAFETY_HOLD'].includes(r.status) ||
          r.isSlaBreached,
      );

      return {
        openRequests: formattedRequests,
        alerts,
        staffList,
        assetSummary: assets,
        zones,
      };
    });
  }

  async getSlaReport(organizationId: string, fromIso?: string, toIso?: string) {
    const fromDate = fromIso ? new Date(fromIso) : new Date(Date.now() - 30 * 86400_000);
    const toDate = toIso ? new Date(toIso) : new Date();

    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const summaryRows = await mgr.query(
        `SELECT
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_requests,
           COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_requests,
           COUNT(*) FILTER (WHERE safety_hold_reason IS NOT NULL)::int AS safety_hold_incidents,
           COALESCE(AVG(EXTRACT(EPOCH FROM (accepted_at - created_at))) FILTER (WHERE accepted_at IS NOT NULL), 0)::float AS avg_dispatch_seconds,
           COALESCE(AVG(EXTRACT(EPOCH FROM (arrived_at - accepted_at))) FILTER (WHERE arrived_at IS NOT NULL AND accepted_at IS NOT NULL), 0)::float AS avg_arrival_seconds,
           COALESCE(AVG(EXTRACT(EPOCH FROM (completed_at - in_service_at))) FILTER (WHERE completed_at IS NOT NULL AND in_service_at IS NOT NULL), 0)::float AS avg_service_seconds
         FROM hospital_wheelchair_requests
         WHERE organization_id = $1 AND created_at >= $2 AND created_at <= $3`,
        [organizationId, fromDate, toDate],
      );

      const zoneRows = await mgr.query(
        `SELECT z.zone_code, z.name AS zone_name, COUNT(r.id)::int AS request_count,
                COUNT(r.id) FILTER (WHERE r.status = 'COMPLETED')::int AS completed_count
         FROM hospital_zones z
         LEFT JOIN hospital_wheelchair_requests r
           ON r.pickup_zone_id = z.id AND r.created_at >= $2 AND r.created_at <= $3
         WHERE z.organization_id = $1
         GROUP BY z.id, z.zone_code, z.name
         ORDER BY z.zone_code ASC`,
        [organizationId, fromDate, toDate],
      );

      const supervisorOverrideRows = await mgr.query(
        `SELECT COUNT(*)::int AS override_count
         FROM hospital_wheelchair_events
         WHERE organization_id = $1
           AND actor_type = 'SUPERVISOR'
           AND created_at >= $2 AND created_at <= $3`,
        [organizationId, fromDate, toDate],
      );

      const recentHistory = await mgr.query(
        `SELECT r.id, r.service_mode, r.priority, r.status, r.requester_channel,
                r.patient_display_label, r.destination_label, r.cancel_reason, r.safety_hold_reason,
                r.created_at, r.accepted_at, r.completed_at, r.pii_anonymized_at,
                pp.label AS pickup_label, pz.name AS zone_name,
                sp.employee_code AS staff_employee_code, prov.display_name AS staff_display_name
         FROM hospital_wheelchair_requests r
         JOIN hospital_pickup_points pp ON pp.id = r.pickup_point_id
         JOIN hospital_zones pz ON pz.id = r.pickup_zone_id
         LEFT JOIN hospital_staff_profiles sp ON sp.id = r.assigned_staff_id
         LEFT JOIN public_providers prov ON prov.id = sp.provider_id
         WHERE r.organization_id = $1 AND r.created_at >= $2 AND r.created_at <= $3
         ORDER BY r.created_at DESC
         LIMIT 100`,
        [organizationId, fromDate, toDate],
      );

      const s = summaryRows?.[0] || {};
      return {
        organizationId,
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        totalRequests: Number(s.total_requests || 0),
        completedRequests: Number(s.completed_requests || 0),
        cancelledRequests: Number(s.cancelled_requests || 0),
        safetyHoldIncidents: Number(s.safety_hold_incidents || 0),
        supervisorOverrideCount: Number(supervisorOverrideRows?.[0]?.override_count || 0),
        avgDispatchSeconds: Math.round(Number(s.avg_dispatch_seconds || 0)),
        avgArrivalSeconds: Math.round(Number(s.avg_arrival_seconds || 0)),
        avgServiceSeconds: Math.round(Number(s.avg_service_seconds || 0)),
        byZone: zoneRows,
        recentHistory,
      };
    });
  }
}
