import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { OrgActorContext } from '../public-platform/org-portal.service';
import {
  CreateHospitalBuildingDto,
  CreateHospitalFloorDto,
  CreateHospitalPickupPointDto,
  CreateHospitalZoneDto,
} from './hospital-wheelchair.dtos';
import {
  generateOpaqueToken,
  hashOpaqueToken,
  HOSPITAL_DEFAULT_ZONE_SLA_SECONDS,
  HOSPITAL_EMERGENCY_NOTICE,
  isPgUniqueViolation,
} from './hospital-wheelchair.constants';

@Injectable()
export class HospitalTopologyService {
  constructor(
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
  ) {}

  async listTopology(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const [buildings, floors, zones, pickupPoints] = await Promise.all([
        mgr.query(
          `SELECT * FROM hospital_buildings WHERE organization_id = $1 ORDER BY code ASC`,
          [organizationId],
        ),
        mgr.query(
          `SELECT * FROM hospital_floors WHERE organization_id = $1 ORDER BY building_id, floor_number ASC`,
          [organizationId],
        ),
        mgr.query(
          `SELECT z.*, b.name AS building_name, f.label AS floor_label, f.floor_number
           FROM hospital_zones z
           JOIN hospital_buildings b ON b.id = z.building_id
           JOIN hospital_floors f ON f.id = z.floor_id
           WHERE z.organization_id = $1
           ORDER BY b.code ASC, f.floor_number ASC, z.zone_code ASC`,
          [organizationId],
        ),
        mgr.query(
          `SELECT p.*, z.name AS zone_name, z.zone_code
           FROM hospital_pickup_points p
           JOIN hospital_zones z ON z.id = p.zone_id
           WHERE p.organization_id = $1
           ORDER BY z.zone_code ASC, p.point_code ASC`,
          [organizationId],
        ),
      ]);
      return { buildings, floors, zones, pickupPoints };
    });
  }

  async createBuilding(ctx: OrgActorContext, dto: CreateHospitalBuildingDto) {
    const code = dto.code.trim().toUpperCase();
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      try {
        const rows = await mgr.query(
          `INSERT INTO hospital_buildings (organization_id, code, name)
           VALUES ($1, $2, $3)
           RETURNING *`,
          [ctx.organizationId, code, dto.name.trim()],
        );
        if (!rows?.length) {
          throw new InternalServerErrorException('ไม่สามารถบันทึกข้อมูลอาคารได้');
        }
        await this.audit.record(
          'ORG_MEMBER',
          ctx.actorId,
          'HOSPITAL_BUILDING_CREATED',
          'hospital_building',
          rows[0].id,
          { organizationId: ctx.organizationId, code },
        );
        return rows[0];
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(`รหัสอาคาร "${code}" มีอยู่ในโรงพยาบาลนี้แล้ว`);
        }
        throw err;
      }
    });
  }

  async createFloor(ctx: OrgActorContext, dto: CreateHospitalFloorDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const bRows = await mgr.query(
        `SELECT id FROM hospital_buildings WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [dto.buildingId, ctx.organizationId],
      );
      if (!bRows?.length) {
        throw new NotFoundException('ไม่พบอาคารในโรงพยาบาลนี้');
      }
      try {
        const rows = await mgr.query(
          `INSERT INTO hospital_floors (organization_id, building_id, floor_number, label)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [ctx.organizationId, dto.buildingId, dto.floorNumber, dto.label.trim()],
        );
        if (!rows?.length) {
          throw new InternalServerErrorException('ไม่สามารถบันทึกข้อมูลชั้นได้');
        }
        return rows[0];
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(`ชั้น ${dto.floorNumber} มีอยู่ในอาคารนี้แล้ว`);
        }
        throw err;
      }
    });
  }

  async createZone(ctx: OrgActorContext, dto: CreateHospitalZoneDto) {
    const zoneCode = dto.zoneCode.trim().toUpperCase();
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const floorRows = await mgr.query(
        `SELECT id, building_id FROM hospital_floors
         WHERE id = $1 AND building_id = $2 AND organization_id = $3 LIMIT 1`,
        [dto.floorId, dto.buildingId, ctx.organizationId],
      );
      if (!floorRows?.length) {
        throw new NotFoundException('ไม่พบชั้นและอาคารที่ระบุในโรงพยาบาลนี้');
      }
      try {
        const rows = await mgr.query(
          `INSERT INTO hospital_zones
            (organization_id, building_id, floor_id, zone_code, name, sla_target_seconds)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING *`,
          [
            ctx.organizationId,
            dto.buildingId,
            dto.floorId,
            zoneCode,
            dto.name.trim(),
            dto.slaTargetSeconds ?? HOSPITAL_DEFAULT_ZONE_SLA_SECONDS,
          ],
        );
        if (!rows?.length) {
          throw new InternalServerErrorException('ไม่สามารถบันทึก Service Zone ได้');
        }
        await this.audit.record(
          'ORG_MEMBER',
          ctx.actorId,
          'HOSPITAL_ZONE_CREATED',
          'hospital_zone',
          rows[0].id,
          { organizationId: ctx.organizationId, zoneCode },
        );
        return rows[0];
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(`รหัสโซน "${zoneCode}" มีอยู่ในโรงพยาบาลนี้แล้ว`);
        }
        throw err;
      }
    });
  }

  async createPickupPoint(ctx: OrgActorContext, dto: CreateHospitalPickupPointDto) {
    const pointCode = dto.pointCode.trim().toUpperCase();
    const rawQrToken = `hpq_${generateOpaqueToken(18)}`;
    const qrTokenHash = hashOpaqueToken(rawQrToken);
    const qrHint = rawQrToken.slice(0, 12);

    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const zRows = await mgr.query(
        `SELECT id FROM hospital_zones WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [dto.zoneId, ctx.organizationId],
      );
      if (!zRows?.length) {
        throw new NotFoundException('ไม่พบ Service Zone ในโรงพยาบาลนี้');
      }
      try {
        const rows = await mgr.query(
          `INSERT INTO hospital_pickup_points
            (organization_id, zone_id, point_code, label, qr_token_hash, qr_hint, is_destination_allowed)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            ctx.organizationId,
            dto.zoneId,
            pointCode,
            dto.label.trim(),
            qrTokenHash,
            qrHint,
            dto.isDestinationAllowed ?? true,
          ],
        );
        if (!rows?.length) {
          throw new InternalServerErrorException('ไม่สามารถบันทึกจุดรับรถเข็นได้');
        }
        await this.audit.record(
          'ORG_MEMBER',
          ctx.actorId,
          'HOSPITAL_PICKUP_POINT_CREATED',
          'hospital_pickup_point',
          rows[0].id,
          { organizationId: ctx.organizationId, pointCode },
        );
        return {
          ...rows[0],
          qrToken: rawQrToken,
        };
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(`รหัสจุดรับ "${pointCode}" มีอยู่ในโรงพยาบาลนี้แล้ว`);
        }
        throw err;
      }
    });
  }

  async regeneratePickupQr(ctx: OrgActorContext, pickupPointId: string) {
    const rawQrToken = `hpq_${generateOpaqueToken(18)}`;
    const qrTokenHash = hashOpaqueToken(rawQrToken);
    const qrHint = rawQrToken.slice(0, 12);

    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `UPDATE hospital_pickup_points
         SET qr_token_hash = $2, qr_hint = $3
         WHERE id = $1 AND organization_id = $4
         RETURNING *`,
        [pickupPointId, qrTokenHash, qrHint, ctx.organizationId],
      );
      if (!rows?.length) {
        throw new NotFoundException('ไม่พบจุดรับในโรงพยาบาลนี้');
      }
      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'HOSPITAL_PICKUP_QR_REGENERATED',
        'hospital_pickup_point',
        pickupPointId,
        { organizationId: ctx.organizationId },
      );
      return {
        ...rows[0],
        qrToken: rawQrToken,
      };
    });
  }

  /**
   * Public zero-GPS QR pickup resolution. Returns only non-PII hospital indoor point
   * metadata, valid destinations within the same hospital, and emergency boundaries.
   */
  async resolveQrToken(qrToken: string) {
    const clean = typeof qrToken === 'string' ? qrToken.trim() : '';
    if (!clean) {
      throw new BadRequestException('กรุณาระบุ qrToken');
    }
    const tokenHash = hashOpaqueToken(clean);

    return this.rls.runWithDiscoveryRlsBypass(async (mgr) => {
      const rows = await mgr.query(
        `SELECT
           p.id AS pickup_point_id,
           p.organization_id,
           p.point_code,
           p.label AS pickup_label,
           p.is_active AS point_active,
           z.id AS zone_id,
           z.zone_code,
           z.name AS zone_name,
           z.is_active AS zone_active,
           f.id AS floor_id,
           f.floor_number,
           f.label AS floor_label,
           b.id AS building_id,
           b.code AS building_code,
           b.name AS building_name,
           b.is_active AS building_active,
           o.name AS hospital_name,
           o.status AS org_status,
           o.primary_domain
         FROM hospital_pickup_points p
         JOIN hospital_zones z ON z.id = p.zone_id
         JOIN hospital_floors f ON f.id = z.floor_id
         JOIN hospital_buildings b ON b.id = z.building_id
         JOIN public_organizations o ON o.id = p.organization_id
         WHERE p.qr_token_hash = $1
         LIMIT 1`,
        [tokenHash],
      );

      const point = rows?.[0];
      if (!point) {
        throw new NotFoundException('ไม่พบจุดรับรถเข็นจาก QR Code นี้');
      }
      if (
        point.org_status !== 'ACTIVE' ||
        point.primary_domain !== 'HOSPITAL' ||
        !point.point_active ||
        !point.zone_active ||
        !point.building_active
      ) {
        throw new NotFoundException('จุดรับหรือโรงพยาบาลนี้ยังไม่เปิดให้บริการ');
      }

      const destinations = await mgr.query(
        `SELECT p.id, p.point_code, p.label, z.zone_code, z.name AS zone_name,
                f.floor_number, f.label AS floor_label, b.name AS building_name
         FROM hospital_pickup_points p
         JOIN hospital_zones z ON z.id = p.zone_id
         JOIN hospital_floors f ON f.id = z.floor_id
         JOIN hospital_buildings b ON b.id = z.building_id
         WHERE p.organization_id = $1
           AND p.is_active = TRUE
           AND p.is_destination_allowed = TRUE
           AND p.id <> $2
         ORDER BY b.code ASC, f.floor_number ASC, p.point_code ASC`,
        [point.organization_id, point.pickup_point_id],
      );

      return {
        organizationId: point.organization_id,
        hospitalName: point.hospital_name,
        pickupPoint: {
          id: point.pickup_point_id,
          pointCode: point.point_code,
          label: point.pickup_label,
          zoneId: point.zone_id,
          zoneCode: point.zone_code,
          zoneName: point.zone_name,
          floorId: point.floor_id,
          floorNumber: Number(point.floor_number),
          floorLabel: point.floor_label,
          buildingId: point.building_id,
          buildingCode: point.building_code,
          buildingName: point.building_name,
        },
        destinations,
        pricingPoints: 0,
        emergencyNotice: HOSPITAL_EMERGENCY_NOTICE,
      };
    });
  }
}
