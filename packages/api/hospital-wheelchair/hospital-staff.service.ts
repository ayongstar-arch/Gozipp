import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { OrgActorContext } from '../public-platform/org-portal.service';
import { PublicNetworkGateway } from '../public-platform/public-network.gateway';
import {
  CreateHospitalStaffDto,
  InviteHospitalStaffDto,
  StaffPresenceDto,
  UpdateHospitalStaffStatusDto,
} from './hospital-wheelchair.dtos';
import {
  formatUnknownError,
  HOSPITAL_SERVICE_MODES,
  hospitalRedisKeys,
} from './hospital-wheelchair.constants';

export interface HospitalStaffContext {
  staffId: string;
  providerId: string;
  organizationId: string;
  employeeCode: string;
  status: string;
}

@Injectable()
export class HospitalStaffService {
  private readonly logger = new Logger(HospitalStaffService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  async listStaff(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT s.*, p.display_name, p.phone, p.status AS provider_status,
                (p.pin_hash IS NOT NULL) AS pin_configured,
                z.name AS current_zone_name
         FROM hospital_staff_profiles s
         JOIN public_providers p ON p.id = s.provider_id
         LEFT JOIN hospital_zones z ON z.id = s.current_zone_id
         WHERE s.organization_id = $1
         ORDER BY s.created_at DESC`,
        [organizationId],
      ),
    );
  }

  /**
   * Closed Hospital Staff Provisioning (Admin-only). Zero self-registration allowed.
   * Never stores plaintext passwords — returns a one-time setup token stored hashed in Redis.
   */
  async createStaff(ctx: OrgActorContext, dto: CreateHospitalStaffDto) {
    const cleanPhone = dto.phone.trim();
    const employeeCode = dto.employeeCode.trim().toUpperCase();
    const activateNow = dto.activateImmediately ?? false;
    const staffStatus = activateNow ? 'ACTIVE' : 'PENDING';
    const providerStatus = activateNow ? 'ACTIVE' : 'UNDER_REVIEW';

    const dupPhone = await this.dataSource.query(
      `SELECT id FROM public_providers WHERE phone = $1 LIMIT 1`,
      [cleanPhone],
    );
    if (dupPhone?.length) {
      throw new ConflictException(`เบอร์โทรศัพท์ "${cleanPhone}" ถูกใช้ลงทะเบียนพนักงานไว้แล้ว`);
    }

    const dupEmp = await this.rls.runInTenantTx(ctx.organizationId, (mgr) =>
      mgr.query(
        `SELECT id FROM hospital_staff_profiles WHERE organization_id = $1 AND employee_code = $2 LIMIT 1`,
        [ctx.organizationId, employeeCode],
      ),
    );
    if (dupEmp?.length) {
      throw new ConflictException(`รหัสพนักงาน "${employeeCode}" มีอยู่ในโรงพยาบาลนี้แล้ว`);
    }

    const certified =
      dto.certifiedAssistanceTypes && dto.certifiedAssistanceTypes.length > 0
        ? dto.certifiedAssistanceTypes
        : [...HOSPITAL_SERVICE_MODES];

    const provRows = await this.dataSource.query(
      `INSERT INTO public_providers
        (category, organization_id, display_name, phone, status, eligible_domains, current_status)
       VALUES ('HOSPITAL_STAFF', $1, $2, $3, $4, '["HOSPITAL"]'::jsonb, 'OFFLINE')
       RETURNING *`,
      [ctx.organizationId, dto.displayName.trim(), cleanPhone, providerStatus],
    );
    const provider = provRows[0];

    const profile = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `INSERT INTO hospital_staff_profiles
          (organization_id, provider_id, employee_code, department, assigned_zone_ids,
           hospital_role, certified_assistance_types, status, is_online)
         VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7::jsonb, $8, FALSE)
         RETURNING *`,
        [
          ctx.organizationId,
          provider.id,
          employeeCode,
          dto.department.trim(),
          dto.assignedZoneIds || [],
          dto.hospitalRole || 'WHEELCHAIR_STAFF',
          JSON.stringify(certified),
          staffStatus,
        ],
      );
      return rows[0];
    });

    const setupToken = await this.issueSetupToken(cleanPhone);

    await this.audit.record(
      'ORG_MEMBER',
      ctx.actorId,
      'HOSPITAL_STAFF_CREATED',
      'hospital_staff_profile',
      profile.id,
      {
        organizationId: ctx.organizationId,
        employeeCode,
        status: staffStatus,
      },
    );

    return {
      ...profile,
      displayName: provider.display_name,
      phone: provider.phone,
      ...(setupToken ? { initialSetupToken: setupToken } : {}),
    };
  }

  async inviteStaff(ctx: OrgActorContext, staffId: string, dto: InviteHospitalStaffDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT s.*, p.phone, p.display_name
         FROM hospital_staff_profiles s
         JOIN public_providers p ON p.id = s.provider_id
         WHERE s.id = $1 AND s.organization_id = $2
         LIMIT 1`,
        [staffId, ctx.organizationId],
      );
      const staff = rows?.[0];
      if (!staff) {
        throw new NotFoundException('ไม่พบพนักงานในโรงพยาบาลนี้');
      }
      if (staff.status === 'SUSPENDED' || staff.status === 'INACTIVE') {
        throw new ForbiddenException('ไม่สามารถส่งคำเชิญให้พนักงานที่ถูกระงับหรือพ้นสภาพได้');
      }

      if (dto.activateAccount && staff.status === 'PENDING') {
        await mgr.query(
          `UPDATE hospital_staff_profiles SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`,
          [staffId],
        );
        await this.dataSource.query(
          `UPDATE public_providers SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`,
          [staff.provider_id],
        );
      }

      const setupToken = await this.issueSetupToken(staff.phone);
      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'HOSPITAL_STAFF_INVITED',
        'hospital_staff_profile',
        staffId,
        { organizationId: ctx.organizationId, activated: Boolean(dto.activateAccount) },
      );

      return {
        staffId,
        employeeCode: staff.employee_code,
        phone: staff.phone,
        displayName: staff.display_name,
        ...(setupToken ? { initialSetupToken: setupToken } : {}),
      };
    });
  }

  async updateStaffStatus(
    ctx: OrgActorContext,
    staffId: string,
    dto: UpdateHospitalStaffStatusDto,
  ) {
    const result = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT * FROM hospital_staff_profiles WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [staffId, ctx.organizationId],
      );
      const current = rows?.[0];
      if (!current) {
        throw new NotFoundException('ไม่พบพนักงานในโรงพยาบาลนี้');
      }

      const nextStatus = dto.status;
      const shouldDisableOnline = nextStatus !== 'ACTIVE';

      const updatedRows = await mgr.query(
        `UPDATE hospital_staff_profiles
         SET status = $2,
             is_online = CASE WHEN $3 THEN FALSE ELSE is_online END,
             updated_at = NOW()
         WHERE id = $1 AND organization_id = $4
         RETURNING *`,
        [staffId, nextStatus, shouldDisableOnline, ctx.organizationId],
      );

      if (shouldDisableOnline) {
        await mgr.query(
          `UPDATE hospital_wheelchair_offers
           SET status = 'CANCELLED', responded_at = NOW()
           WHERE organization_id = $1 AND staff_id = $2 AND status = 'PENDING'`,
          [ctx.organizationId, staffId],
        );
      }

      return {
        previousStatus: current.status,
        previousZoneId: current.current_zone_id,
        assignedZoneIds: current.assigned_zone_ids || [],
        updated: updatedRows[0],
      };
    });

    const mappedProviderStatus =
      dto.status === 'ACTIVE'
        ? 'ACTIVE'
        : dto.status === 'PENDING'
          ? 'UNDER_REVIEW'
          : 'SUSPENDED';

    await this.dataSource.query(
      `UPDATE public_providers
       SET status = $2,
           current_status = CASE WHEN $2 <> 'ACTIVE' THEN 'OFFLINE' ELSE current_status END,
           updated_at = NOW()
       WHERE id = $1`,
      [result.updated.provider_id, mappedProviderStatus],
    );

    if (dto.status !== 'ACTIVE') {
      await this.clearStaffRedisPresence(
        ctx.organizationId,
        staffId,
        [result.previousZoneId, ...result.assignedZoneIds].filter(Boolean),
      );
      this.gateway?.emitHospitalStaffRevoked(result.updated.provider_id, ctx.organizationId, {
        staffId,
        status: dto.status,
        reason: dto.reason || 'ACCOUNT_REVOKED',
      });
    }

    await this.audit.record(
      'ORG_MEMBER',
      ctx.actorId,
      'HOSPITAL_STAFF_STATUS_UPDATED',
      'hospital_staff_profile',
      staffId,
      {
        organizationId: ctx.organizationId,
        fromStatus: result.previousStatus,
        toStatus: dto.status,
        reason: dto.reason || null,
      },
    );

    return result.updated;
  }

  async getStaffPortalContext(ctx: HospitalStaffContext) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const [profileRows, zones, availableAssets, pendingOffers, activeRequestRows] =
        await Promise.all([
          mgr.query(
            `SELECT s.*, p.display_name, p.phone, o.name AS hospital_name
             FROM hospital_staff_profiles s
             JOIN public_providers p ON p.id = s.provider_id
             JOIN public_organizations o ON o.id = s.organization_id
             WHERE s.id = $1 AND s.organization_id = $2
             LIMIT 1`,
            [ctx.staffId, ctx.organizationId],
          ),
          mgr.query(
            `SELECT z.id, z.zone_code, z.name, f.floor_number, f.label AS floor_label, b.name AS building_name
             FROM hospital_zones z
             JOIN hospital_floors f ON f.id = z.floor_id
             JOIN hospital_buildings b ON b.id = z.building_id
             WHERE z.organization_id = $1 AND z.is_active = TRUE
             ORDER BY b.code ASC, f.floor_number ASC, z.zone_code ASC`,
            [ctx.organizationId],
          ),
          mgr.query(
            `SELECT id, asset_code, wheelchair_type, current_zone_id, status
             FROM hospital_wheelchair_assets
             WHERE organization_id = $1 AND status = 'AVAILABLE'
             ORDER BY asset_code ASC`,
            [ctx.organizationId],
          ),
          mgr.query(
            `SELECT o.*, r.service_mode, r.priority, r.requested_wheelchair_type, r.patient_display_label,
                    r.destination_label, r.mobility_flags,
                    pp.label AS pickup_label, pp.point_code AS pickup_code,
                    pz.name AS pickup_zone_name, pf.floor_number AS pickup_floor_number,
                    pb.name AS pickup_building_name,
                    dp.label AS dest_point_label
             FROM hospital_wheelchair_offers o
             JOIN hospital_wheelchair_requests r ON r.id = o.request_id
             JOIN hospital_pickup_points pp ON pp.id = r.pickup_point_id
             JOIN hospital_zones pz ON pz.id = r.pickup_zone_id
             JOIN hospital_floors pf ON pf.id = pz.floor_id
             JOIN hospital_buildings pb ON pb.id = pz.building_id
             LEFT JOIN hospital_pickup_points dp ON dp.id = r.destination_point_id
             WHERE o.organization_id = $1
               AND o.staff_id = $2
               AND o.status = 'PENDING'
               AND o.expires_at > NOW()
             ORDER BY o.created_at DESC`,
            [ctx.organizationId, ctx.staffId],
          ),
          mgr.query(
            `SELECT r.id, r.service_mode, r.priority, r.status, r.requested_wheelchair_type,
                    r.patient_display_label, r.destination_label, r.mobility_flags,
                    r.safety_hold_reason, r.accepted_at, r.arrived_at, r.patient_confirmed_at, r.in_service_at,
                    pp.label AS pickup_label, pp.point_code AS pickup_code,
                    pz.name AS pickup_zone_name, pf.label AS pickup_floor_label, pb.name AS pickup_building_name,
                    dp.label AS dest_point_label,
                    a.asset_code, a.wheelchair_type AS asset_type
             FROM hospital_wheelchair_requests r
             JOIN hospital_staff_active_assignments aa ON aa.request_id = r.id
             JOIN hospital_pickup_points pp ON pp.id = r.pickup_point_id
             JOIN hospital_zones pz ON pz.id = r.pickup_zone_id
             JOIN hospital_floors pf ON pf.id = pz.floor_id
             JOIN hospital_buildings pb ON pb.id = pz.building_id
             LEFT JOIN hospital_pickup_points dp ON dp.id = r.destination_point_id
             LEFT JOIN hospital_wheelchair_assets a ON a.id = r.assigned_asset_id
             WHERE aa.staff_id = $1 AND r.organization_id = $2
             LIMIT 1`,
            [ctx.staffId, ctx.organizationId],
          ),
        ]);

      return {
        profile: profileRows?.[0] || null,
        zones,
        availableAssets,
        pendingOffers,
        activeRequest: activeRequestRows?.[0] || null,
      };
    });
  }

  async updatePresence(ctx: HospitalStaffContext, dto: StaffPresenceDto) {
    const updated = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT * FROM hospital_staff_profiles WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [ctx.staffId, ctx.organizationId],
      );
      const staff = rows?.[0];
      if (!staff || staff.status !== 'ACTIVE') {
        throw new ForbiddenException('บัญชีพนักงานไม่พร้อมใช้งาน');
      }

      if (dto.currentZoneId) {
        const zRows = await mgr.query(
          `SELECT id FROM hospital_zones WHERE id = $1 AND organization_id = $2 AND is_active = TRUE LIMIT 1`,
          [dto.currentZoneId, ctx.organizationId],
        );
        if (!zRows?.length) {
          throw new NotFoundException('ไม่พบ Service Zone ที่เลือก');
        }
      }

      if (dto.boundAssetId) {
        const aRows = await mgr.query(
          `SELECT id, status FROM hospital_wheelchair_assets WHERE id = $1 AND organization_id = $2 LIMIT 1`,
          [dto.boundAssetId, ctx.organizationId],
        );
        if (!aRows?.length || aRows[0].status === 'RETIRED' || aRows[0].status === 'MAINTENANCE') {
          throw new ConflictException('รถเข็นที่เลือกไม่พร้อมใช้งาน');
        }
      }

      const nextZoneId = dto.currentZoneId ?? staff.current_zone_id ?? staff.assigned_zone_ids?.[0] ?? null;
      const savedRows = await mgr.query(
        `UPDATE hospital_staff_profiles
         SET is_online = $2,
             current_zone_id = $3,
             bound_asset_id = CASE WHEN $4::uuid IS NOT NULL THEN $4::uuid ELSE bound_asset_id END,
             last_active_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND organization_id = $5
         RETURNING *`,
        [ctx.staffId, dto.isOnline, nextZoneId, dto.boundAssetId || null, ctx.organizationId],
      );

      return { previousZoneId: staff.current_zone_id, staff: savedRows[0] };
    });

    await this.dataSource.query(
      `UPDATE public_providers SET current_status = $2, last_seen_at = NOW() WHERE id = $1`,
      [ctx.providerId, dto.isOnline ? 'ONLINE' : 'OFFLINE'],
    ).catch((err: unknown) => {
      this.logger.warn(`Failed syncing public_providers status for ${ctx.providerId}: ${formatUnknownError(err)}`);
    });

    if (this.redis) {
      try {
        if (updated.previousZoneId && updated.previousZoneId !== updated.staff.current_zone_id) {
          await this.redis.srem(
            hospitalRedisKeys.onlineZoneSet(ctx.organizationId, updated.previousZoneId),
            ctx.staffId,
          );
        }
        if (dto.isOnline) {
          if (updated.staff.current_zone_id) {
            await this.redis.sadd(
              hospitalRedisKeys.onlineZoneSet(ctx.organizationId, updated.staff.current_zone_id),
              ctx.staffId,
            );
          }
          await this.redis.set(
            hospitalRedisKeys.staffHeartbeat(ctx.organizationId, ctx.staffId),
            String(Date.now()),
            'EX',
            90,
          );
        } else {
          await this.clearStaffRedisPresence(
            ctx.organizationId,
            ctx.staffId,
            [updated.previousZoneId, updated.staff.current_zone_id].filter(Boolean),
          );
        }
      } catch (err: unknown) {
        this.logger.warn(`Failed updating Redis presence for staff ${ctx.staffId}: ${formatUnknownError(err)}`);
      }
    }

    return updated.staff;
  }

  private async issueSetupToken(phone: string): Promise<string | undefined> {
    if (!this.redis) return undefined;
    const token = randomBytes(16).toString('hex');
    const tokenHash = createHash('sha256').update(`${token}:${phone}`).digest('hex');
    try {
      await this.redis.set(`network:provider:setup:${phone}`, tokenHash, 'EX', 86400);
      return token;
    } catch (err: unknown) {
      this.logger.warn(`Failed storing hospital staff setup token in Redis: ${formatUnknownError(err)}`);
      return undefined;
    }
  }

  private async clearStaffRedisPresence(orgId: string, staffId: string, zoneIds: string[]) {
    if (!this.redis) return;
    try {
      await this.redis.del(hospitalRedisKeys.staffHeartbeat(orgId, staffId));
      for (const z of zoneIds) {
        if (z) {
          await this.redis.srem(hospitalRedisKeys.onlineZoneSet(orgId, z), staffId);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(`Failed clearing Redis presence for staff ${staffId}: ${formatUnknownError(err)}`);
    }
  }
}
