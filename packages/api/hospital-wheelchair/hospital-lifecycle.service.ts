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
import Redis from 'ioredis';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicNetworkGateway } from '../public-platform/public-network.gateway';
import { HospitalAssetService } from './hospital-asset.service';
import { HospitalStaffContext } from './hospital-staff.service';
import { TransitionHospitalRequestDto } from './hospital-wheelchair.dtos';
import {
  formatUnknownError,
  HOSPITAL_ALLOWED_STAFF_TRANSITIONS,
  HospitalRequestStatus,
  hospitalRedisKeys,
} from './hospital-wheelchair.constants';

@Injectable()
export class HospitalLifecycleService {
  private readonly logger = new Logger(HospitalLifecycleService.name);

  constructor(
    private readonly rls: TenantRlsService,
    private readonly assets: HospitalAssetService,
    private readonly audit: PublicAuditService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  async transitionByStaff(
    ctx: HospitalStaffContext,
    requestId: string,
    dto: TransitionHospitalRequestDto,
  ) {
    const toStatus = dto.toStatus;
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';

    if (toStatus === 'SAFETY_HOLD' && reason.length < 3) {
      throw new BadRequestException('กรุณาระบุเหตุผลเมื่อหยุดให้บริการเพื่อความปลอดภัย (SAFETY_HOLD)');
    }

    const result = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT r.*, dp.zone_id AS destination_zone_id
         FROM hospital_wheelchair_requests r
         LEFT JOIN hospital_pickup_points dp ON dp.id = r.destination_point_id
         WHERE r.id = $1 AND r.organization_id = $2
         LIMIT 1`,
        [requestId, ctx.organizationId],
      );
      const current = rows?.[0];
      if (!current) {
        throw new NotFoundException('ไม่พบคำขอเคลื่อนย้ายในโรงพยาบาลนี้');
      }
      if (current.assigned_staff_id !== ctx.staffId) {
        throw new ForbiddenException('คำขอนี้ไม่ได้มอบหมายให้คุณ');
      }

      if (current.status === 'SAFETY_HOLD') {
        throw new ConflictException({
          statusCode: 409,
          errorCode: 'SAFETY_HOLD_ACTIVE',
          message: 'งานอยู่ในสถานะหยุดเพื่อความปลอดภัย ต้องรอ Supervisor ตรวจสอบก่อนดำเนินการต่อ',
        });
      }

      if (current.status === 'STAFF_ARRIVED' && toStatus === 'IN_SERVICE') {
        throw new ConflictException({
          statusCode: 409,
          errorCode: 'PATIENT_CONFIRMATION_REQUIRED',
          message:
            'ต้องยืนยันตัวตนและความพร้อมของผู้ป่วย (PATIENT_CONFIRMED) ก่อนเริ่มเคลื่อนย้าย (IN_SERVICE)',
        });
      }

      const allowedNext = HOSPITAL_ALLOWED_STAFF_TRANSITIONS[current.status] || [];
      if (!allowedNext.includes(toStatus)) {
        throw new ConflictException(
          `ไม่อนุญาตให้เปลี่ยนสถานะจาก ${current.status} เป็น ${toStatus}`,
        );
      }

      const updatedRows = await mgr.query(
        `UPDATE hospital_wheelchair_requests
         SET status = $2::varchar,
             safety_hold_reason = CASE WHEN $2::varchar = 'SAFETY_HOLD' THEN $3 ELSE safety_hold_reason END,
             arrived_at = CASE WHEN $2::varchar = 'STAFF_ARRIVED' THEN COALESCE(arrived_at, NOW()) ELSE arrived_at END,
             patient_confirmed_at = CASE WHEN $2::varchar = 'PATIENT_CONFIRMED' THEN COALESCE(patient_confirmed_at, NOW()) ELSE patient_confirmed_at END,
             in_service_at = CASE WHEN $2::varchar = 'IN_SERVICE' THEN COALESCE(in_service_at, NOW()) ELSE in_service_at END,
             completed_at = CASE WHEN $2::varchar = 'COMPLETED' THEN NOW() ELSE completed_at END,
             updated_at = NOW()
         WHERE id = $1 AND organization_id = $4
         RETURNING *`,
        [requestId, toStatus, reason || null, ctx.organizationId],
      );
      const updated = updatedRows[0];

      if (toStatus === 'COMPLETED') {
        await mgr.query(
          `DELETE FROM hospital_staff_active_assignments WHERE request_id = $1`,
          [requestId],
        );
        await this.assets.releaseAssetForRequest(
          mgr,
          ctx.organizationId,
          requestId,
          current.destination_zone_id || current.pickup_zone_id,
        );
        await mgr.query(
          `UPDATE hospital_staff_profiles
           SET last_active_at = NOW(),
               current_zone_id = COALESCE($2, current_zone_id),
               updated_at = NOW()
           WHERE id = $1`,
          [ctx.staffId, current.destination_zone_id || current.pickup_zone_id],
        );
      }

      await mgr.query(
        `INSERT INTO hospital_wheelchair_events
          (organization_id, request_id, actor_type, actor_id, from_status, to_status, reason)
         VALUES ($1, $2, 'WHEELCHAIR_STAFF', $3, $4, $5, $6)`,
        [ctx.organizationId, requestId, ctx.staffId, current.status, toStatus, reason || null],
      );

      return { fromStatus: current.status as HospitalRequestStatus, updated };
    });

    if (toStatus === 'COMPLETED' && this.redis) {
      try {
        const key = hospitalRedisKeys.staffMetrics(ctx.organizationId, ctx.staffId);
        await this.redis.hincrby(key, 'completed_count', 1);
        await this.redis.expire(key, 86400);
      } catch (err: unknown) {
        this.logger.warn(`Failed incrementing Redis metrics for staff ${ctx.staffId}: ${formatUnknownError(err)}`);
      }
    }

    if (toStatus === 'SAFETY_HOLD') {
      await this.audit.record(
        'PROVIDER',
        ctx.providerId,
        'HOSPITAL_WHEELCHAIR_SAFETY_HOLD',
        'hospital_wheelchair_request',
        requestId,
        {
          organizationId: ctx.organizationId,
          staffId: ctx.staffId,
          reason,
          fromStatus: result.fromStatus,
        },
      );
      this.gateway?.emitHospitalSupervisorAlert(ctx.organizationId, {
        kind: 'SAFETY_HOLD',
        requestId,
        staffId: ctx.staffId,
        reason,
      });
    }

    this.gateway?.emitHospitalRequestUpdated(
      ctx.organizationId,
      requestId,
      ctx.providerId,
      {
        status: toStatus,
        fromStatus: result.fromStatus,
        safetyHoldReason: result.updated.safety_hold_reason || null,
      },
    );

    const sanitized = { ...result.updated };
    delete sanitized.patient_phone_enc;
    return sanitized;
  }
}
