import { Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TenantRlsService } from './tenant-rls.service';
import { PublicAuditService } from './public-audit.service';
import { PublicNetworkGateway } from './public-network.gateway';
import { Emergency1669HandoffDto } from './r1-foundation.dtos';

/**
 * ADR-003 Emergency 1669 Information & Coordinate Handoff Service.
 * Strictly provides citizen coordinates, tel:1669 URI, and an audit trail —
 * never dispatches an ambulance or creates dispatch requests.
 */
@Injectable()
export class EmergencyHandoffService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  async create1669Handoff(passengerId: string, dto: Emergency1669HandoffDto) {
    let matchedOrg: { organization_id: string; name: string } | null = null;

    try {
      const areas = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
        mgr.query(
          `SELECT sa.organization_id, o.name
           FROM public_service_areas sa
           JOIN public_organizations o ON o.id = sa.organization_id
           WHERE sa.is_active = TRUE
             AND o.status = 'ACTIVE'
             AND (
               (sa.boundary IS NOT NULL AND ST_Covers(sa.boundary::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography))
               OR (sa.boundary IS NULL AND ST_DWithin(
                 ST_SetSRID(ST_MakePoint(sa.center_lng, sa.center_lat), 4326)::geography,
                 ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
                 sa.radius_m
               ))
             )
           LIMIT 1`,
          [dto.lng, dto.lat],
        ),
      );
      if (areas?.length) {
        matchedOrg = areas[0];
      }
    } catch {
      matchedOrg = null;
    }

    const inserted = await this.dataSource.query(
      `INSERT INTO public_emergency_handoff_logs
        (organization_id, passenger_id, caller_location, accuracy_m, resolved_address, handoff_target, org_alerted)
       VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, $5, $6, 'EMS_1669', $7)
       RETURNING id, created_at`,
      [
        matchedOrg?.organization_id ?? null,
        passengerId,
        dto.lng,
        dto.lat,
        dto.accuracyMeters ?? null,
        dto.resolvedAddress || null,
        matchedOrg !== null,
      ],
    );

    const handoffId = inserted?.[0]?.id || null;
    await this.audit.record(
      'SYSTEM',
      passengerId,
      'NETWORK_EMERGENCY_1669_HANDOFF',
      'EMERGENCY_HANDOFF',
      handoffId,
      { organizationId: matchedOrg?.organization_id ?? null, orgAlerted: matchedOrg !== null },
    );

    const createdAt = inserted?.[0]?.created_at || new Date().toISOString();
    if (matchedOrg?.organization_id) {
      this.gateway?.emitEmergencyDeskAlert(matchedOrg.organization_id, {
        handoffId,
        lat: Number(dto.lat.toFixed(6)),
        lng: Number(dto.lng.toFixed(6)),
        accuracyMeters: dto.accuracyMeters ?? null,
        resolvedAddress: dto.resolvedAddress || null,
        createdAt,
      });
    }

    return {
      handoffId,
      dialNumber: '1669',
      telUri: 'tel:1669',
      coordinates: {
        lat: Number(dto.lat.toFixed(6)),
        lng: Number(dto.lng.toFixed(6)),
        accuracyMeters: dto.accuracyMeters ?? null,
      },
      resolvedAddress: dto.resolvedAddress || null,
      nearestOrganization: matchedOrg?.name || null,
      orgDeskNotified: matchedOrg !== null,
      disclaimerTh:
        'ระบบนี้แสดงพิกัดเพื่อช่วยแจ้งเหตุต่อสายด่วน 1669 เท่านั้น แอปพลิเคชันไม่ได้จัดส่งรถพยาบาลหรือทีมกู้ชีพโดยตรง โปรดกดโทร 1669 ทันที',
      disclaimerEn:
        'Coordinate assistance only. No ambulance has been dispatched by the app. Call 1669 immediately.',
      createdAt,
    };
  }
}
