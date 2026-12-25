import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { OrgActorContext } from '../public-platform/org-portal.service';
import {
  CreateWheelchairAssetDto,
  UpdateWheelchairAssetStatusDto,
} from './hospital-wheelchair.dtos';
import { isPgUniqueViolation } from './hospital-wheelchair.constants';

@Injectable()
export class HospitalAssetService {
  constructor(
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
  ) {}

  async listAssets(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT a.*, hz.name AS home_zone_name, cz.name AS current_zone_name
         FROM hospital_wheelchair_assets a
         LEFT JOIN hospital_zones hz ON hz.id = a.home_zone_id
         LEFT JOIN hospital_zones cz ON cz.id = a.current_zone_id
         WHERE a.organization_id = $1
         ORDER BY a.asset_code ASC`,
        [organizationId],
      ),
    );
  }

  async createAsset(ctx: OrgActorContext, dto: CreateWheelchairAssetDto) {
    const assetCode = dto.assetCode.trim().toUpperCase();
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      if (dto.homeZoneId) {
        const zRows = await mgr.query(
          `SELECT id FROM hospital_zones WHERE id = $1 AND organization_id = $2 LIMIT 1`,
          [dto.homeZoneId, ctx.organizationId],
        );
        if (!zRows?.length) {
          throw new NotFoundException('ไม่พบโซนที่ระบุในโรงพยาบาลนี้');
        }
      }
      try {
        const rows = await mgr.query(
          `INSERT INTO hospital_wheelchair_assets
            (organization_id, asset_code, wheelchair_type, home_zone_id, current_zone_id, status)
           VALUES ($1, $2, $3, $4, $4, 'AVAILABLE')
           RETURNING *`,
          [
            ctx.organizationId,
            assetCode,
            dto.wheelchairType || 'STANDARD',
            dto.homeZoneId || null,
          ],
        );
        if (!rows?.length) {
          throw new InternalServerErrorException('ไม่สามารถบันทึกข้อมูลรถเข็นได้');
        }
        await this.audit.record(
          'ORG_MEMBER',
          ctx.actorId,
          'HOSPITAL_WHEELCHAIR_ASSET_CREATED',
          'hospital_wheelchair_asset',
          rows[0].id,
          { organizationId: ctx.organizationId, assetCode },
        );
        return rows[0];
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(`รหัสรถเข็น "${assetCode}" มีอยู่ในโรงพยาบาลนี้แล้ว`);
        }
        throw err;
      }
    });
  }

  async updateAssetStatus(
    ctx: OrgActorContext,
    assetId: string,
    dto: UpdateWheelchairAssetStatusDto,
  ) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const existingRows = await mgr.query(
        `SELECT * FROM hospital_wheelchair_assets WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [assetId, ctx.organizationId],
      );
      const current = existingRows?.[0];
      if (!current) {
        throw new NotFoundException('ไม่พบข้อมูลรถเข็นในโรงพยาบาลนี้');
      }
      if (
        current.status === 'IN_USE' &&
        (dto.status === 'MAINTENANCE' || dto.status === 'RETIRED')
      ) {
        throw new ConflictException('ไม่สามารถตั้งค่ารถเข็นที่กำลังให้บริการอยู่เป็นซ่อมบำรุงหรือปลดระวางได้');
      }

      const rows = await mgr.query(
        `UPDATE hospital_wheelchair_assets
         SET status = $2,
             current_zone_id = COALESCE($3, current_zone_id),
             assigned_request_id = CASE WHEN $2 = 'AVAILABLE' THEN NULL ELSE assigned_request_id END,
             updated_at = NOW()
         WHERE id = $1 AND organization_id = $4
         RETURNING *`,
        [assetId, dto.status, dto.currentZoneId || null, ctx.organizationId],
      );
      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'HOSPITAL_WHEELCHAIR_ASSET_STATUS_UPDATED',
        'hospital_wheelchair_asset',
        assetId,
        {
          organizationId: ctx.organizationId,
          fromStatus: current.status,
          toStatus: dto.status,
          reason: dto.reason || null,
        },
      );
      return rows[0];
    });
  }

  /**
   * Reserves an AVAILABLE wheelchair asset inside an open tenant transaction.
   */
  async reserveAssetForRequest(
    mgr: EntityManager,
    organizationId: string,
    requestId: string,
    preferredAssetId: string | null | undefined,
    wheelchairType: string,
    pickupZoneId: string,
  ): Promise<string | null> {
    if (preferredAssetId) {
      const locked = await mgr.query(
        `UPDATE hospital_wheelchair_assets
         SET status = 'IN_USE', assigned_request_id = $2, updated_at = NOW()
         WHERE id = $1 AND organization_id = $3 AND status = 'AVAILABLE'
         RETURNING id`,
        [preferredAssetId, requestId, organizationId],
      );
      if (locked?.length) return locked[0].id;
    }

    const candidateRows = await mgr.query(
      `SELECT id FROM hospital_wheelchair_assets
       WHERE organization_id = $1
         AND status = 'AVAILABLE'
         AND wheelchair_type = $2
       ORDER BY (CASE WHEN current_zone_id = $3 THEN 0 ELSE 1 END), created_at ASC
       LIMIT 1`,
      [organizationId, wheelchairType || 'STANDARD', pickupZoneId],
    );
    const chosen = candidateRows?.[0];
    if (!chosen) return null;

    const locked = await mgr.query(
      `UPDATE hospital_wheelchair_assets
       SET status = 'IN_USE', assigned_request_id = $2, updated_at = NOW()
       WHERE id = $1 AND organization_id = $3 AND status = 'AVAILABLE'
       RETURNING id`,
      [chosen.id, requestId, organizationId],
    );
    return locked?.[0]?.id || null;
  }

  async releaseAssetForRequest(
    mgr: EntityManager,
    organizationId: string,
    requestId: string,
    nextZoneId?: string | null,
  ): Promise<void> {
    await mgr.query(
      `UPDATE hospital_wheelchair_assets
       SET status = 'AVAILABLE',
           assigned_request_id = NULL,
           current_zone_id = COALESCE($3, current_zone_id),
           updated_at = NOW()
       WHERE organization_id = $1 AND assigned_request_id = $2`,
      [organizationId, requestId, nextZoneId || null],
    );
  }
}
