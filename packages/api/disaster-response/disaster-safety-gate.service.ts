import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { formatUnknownError } from './disaster-response.constants';
import {
  SafetyCheck,
  SafetyGateVerdict,
  capabilityRequirementsSatisfied,
  safetyGateVerdict,
} from './disaster-policy';

/**
 * Safety gate (DAR §7.4) — fail-closed by construction.
 *
 * A check that has no evidence returns UNKNOWN, and UNKNOWN blocks the
 * assignment exactly like FAIL. A routing engine producing a path is not
 * evidence that the path is safe, so nothing here infers safety from geometry
 * alone.
 */
@Injectable()
export class DisasterSafetyGateService {
  private readonly logger = new Logger(DisasterSafetyGateService.name);

  constructor(private readonly dataSource: DataSource) {}

  async evaluate(incidentId: string, providerId: string): Promise<SafetyGateVerdict> {
    const incident = await this.loadIncident(incidentId);
    const provider = await this.loadProvider(providerId);
    const checks: SafetyCheck[] = [];

    // 1. Capability (DAR §6.2)
    const capabilities = await this.loadCapabilities(providerId);
    const capable = capabilityRequirementsSatisfied(incident.category, capabilities);
    checks.push({
      name: 'CAPABILITY',
      status: capable ? 'PASS' : 'FAIL',
      detail: capable
        ? `Holds ${capabilities.join(', ')}`
        : `Missing a capability required for ${incident.category}`,
    });

    // 2. Operational availability (DAR §6.3)
    const availability = await this.loadAvailabilityStatus(providerId);
    if (!availability) {
      checks.push({ name: 'AVAILABILITY', status: 'UNKNOWN', detail: 'Provider never reported availability' });
    } else {
      checks.push({
        name: 'AVAILABILITY',
        status: availability === 'AVAILABLE' ? 'PASS' : 'FAIL',
        detail: `Provider is ${availability}`,
      });
    }

    // 3. Area risk around the incident (DAR §7.4)
    const areaRisk = await this.areaRisk(incidentId);
    checks.push({
      name: 'AREA_RISK',
      status: areaRisk.blocking > 0 ? 'FAIL' : areaRisk.total === 0 ? 'UNKNOWN' : 'PASS',
      detail:
        areaRisk.total === 0
          ? 'No hazard report covers this area: safety not confirmed'
          : areaRisk.blocking > 0
            ? `${areaRisk.blocking} impassable hazard zone(s) within 1 km`
            : `${areaRisk.total} hazard report(s) checked, none impassable nearby`,
    });

    // 4. Route access (DAR §7.4)
    const route = await this.routeAccess(providerId);
    checks.push({
      name: 'ROUTE_ACCESS',
      status: route.blocked > 0 ? 'FAIL' : route.hasPosition === false ? 'UNKNOWN' : route.total === 0 ? 'UNKNOWN' : 'PASS',
      detail: !route.hasPosition
        ? 'Provider position unknown: route cannot be verified'
        : route.total === 0
          ? 'No road status evidence: route not confirmed'
          : route.blocked > 0
            ? 'A closed road is reported near the team'
            : 'No closed road reported near the team',
    });

    // 5. Accountable organization (DAR §14 — someone must own the operation)
    const organization = await this.loadOrganizationState(providerId);
    checks.push({
      name: 'RESPONSIBLE_ORGANIZATION',
      status:
        organization === null ? 'UNKNOWN' : organization === 'ACTIVE' ? 'PASS' : 'FAIL',
      detail:
        organization === null
          ? 'Individual volunteer: no organization accountable for this mission'
          : organization === 'ACTIVE'
            ? 'Provider belongs to an active organization'
            : `Organization is ${organization}`,
    });

    return safetyGateVerdict(checks);
  }

  private async loadIncident(incidentId: string): Promise<{ category: string; priority: string }> {
    const rows = await this.dataSource.query(
      `SELECT category, priority FROM public_incident_details WHERE id = $1`,
      [incidentId],
    );
    if (!rows.length) throw new NotFoundException('Incident not found');
    return rows[0];
  }

  private async loadProvider(providerId: string): Promise<any> {
    const rows = await this.dataSource.query(
      `SELECT id, status, organization_id FROM public_providers WHERE id = $1`,
      [providerId],
    );
    if (!rows.length) throw new NotFoundException('Provider not found');
    return rows[0];
  }

  private async loadCapabilities(providerId: string): Promise<string[]> {
    try {
      const rows = await this.dataSource.query(
        `SELECT capability FROM public_provider_capabilities
          WHERE provider_id = $1 AND status = 'ACTIVE'
            AND (expires_at IS NULL OR expires_at > now())`,
        [providerId],
      );
      return rows.map((row: any) => row.capability);
    } catch (err) {
      this.logger.warn(`Capability lookup failed: ${formatUnknownError(err)}`);
      return [];
    }
  }

  private async loadAvailabilityStatus(providerId: string): Promise<string | null> {
    try {
      const rows = await this.dataSource.query(
        `SELECT status FROM public_provider_availability WHERE provider_id = $1`,
        [providerId],
      );
      return rows.length ? rows[0].status : null;
    } catch {
      return null;
    }
  }

  private async loadOrganizationState(providerId: string): Promise<string | null> {
    const rows = await this.dataSource.query(
      `SELECT o.status AS status
         FROM public_providers p
         LEFT JOIN public_organizations o ON o.id = p.organization_id
        WHERE p.id = $1`,
      [providerId],
    );
    if (!rows.length || !rows[0].status) return null;
    return rows[0].status;
  }

  private async areaRisk(incidentId: string): Promise<{ total: number; blocking: number }> {
    try {
      const rows = await this.dataSource.query(
        `WITH pt AS (SELECT geom FROM public_incident_details WHERE id = $1)
         SELECT
           count(*) AS total,
           count(*) FILTER (
             WHERE h.passable = FALSE
               AND h.kind IN ('FLOOD', 'DANGER', 'RESTRICTED')
           ) AS blocking
           FROM public_hazard_zones h, pt
          WHERE pt.geom IS NOT NULL
            AND (h.expires_at IS NULL OR h.expires_at > now())
            AND ST_DWithin(h.geom, pt.geom, 1000)`,
        [incidentId],
      );
      return { total: Number(rows[0]?.total ?? 0), blocking: Number(rows[0]?.blocking ?? 0) };
    } catch (err) {
      this.logger.warn(`Area risk lookup failed: ${formatUnknownError(err)}`);
      return { total: 0, blocking: 0 };
    }
  }

  private async routeAccess(providerId: string): Promise<{ hasPosition: boolean; total: number; blocked: number }> {
    try {
      const rows = await this.dataSource.query(
        `WITH pos AS (SELECT geom FROM public_provider_availability WHERE provider_id = $1)
         SELECT
           (SELECT geom FROM pos) IS NOT NULL AS has_position,
           count(*) AS total,
           count(*) FILTER (WHERE h.kind = 'ROAD_CLOSED') AS blocked
           FROM public_hazard_zones h, pos
          WHERE pos.geom IS NOT NULL
            AND (h.expires_at IS NULL OR h.expires_at > now())
            AND ST_DWithin(h.geom, pos.geom, 3000)`,
        [providerId],
      );
      if (!rows.length) return { hasPosition: false, total: 0, blocked: 0 };
      return {
        hasPosition: rows[0].has_position === true,
        total: Number(rows[0].total ?? 0),
        blocked: Number(rows[0].blocked ?? 0),
      };
    } catch (err) {
      this.logger.warn(`Route lookup failed: ${formatUnknownError(err)}`);
      return { hasPosition: false, total: 0, blocked: 0 };
    }
  }
}
