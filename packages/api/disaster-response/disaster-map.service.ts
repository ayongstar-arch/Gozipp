import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface DisasterMapLayers {
  incidents: Array<{
    id: string;
    category: string;
    priority: string;
    incidentState: string;
    affectedCount: number;
    lat: number | null;
    lng: number | null;
    addressText: string | null;
    createdAt: Date;
  }>;
  teams: Array<{
    providerId: string;
    displayName: string;
    status: string;
    lat: number | null;
    lng: number | null;
    updatedAt: Date;
  }>;
  shelters: Array<{
    id: string;
    kind: string;
    name: string;
    status: string;
    capacity: number | null;
    occupancy: number | null;
    lat: number | null;
    lng: number | null;
    observedAt: Date | null;
  }>;
  hazards: Array<{
    id: string;
    kind: string;
    severity: number;
    passable: boolean;
    sourceName: string;
    observedAt: Date;
    expiresAt: Date | null;
    lat: number | null;
    lng: number | null;
  }>;
}

/**
 * Map layers for the Disaster Command Center (DAR §9.2).
 *
 * Admin-only. Coordinates are returned as simple lat/lng so the existing map
 * component can render them without a GIS client.
 */
@Injectable()
export class DisasterMapService {
  constructor(private readonly dataSource: DataSource) {}

  async layers(): Promise<DisasterMapLayers> {
    const [incidents, teams, shelters, hazards] = await Promise.all([
      this.dataSource.query(
        `SELECT i.id, i.category, i.priority, i.incident_state AS "incidentState",
                i.affected_count AS "affectedCount", i.address_text AS "addressText",
                i.created_at AS "createdAt",
                ST_Y(i.geom::geometry) AS lat, ST_X(i.geom::geometry) AS lng
           FROM public_incident_details i
          WHERE i.incident_state NOT IN ('RESOLVED','CANCELLED','REFERRED','UNABLE_TO_COMPLETE')
          ORDER BY CASE i.priority WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'P3' THEN 3 ELSE 4 END,
                   i.created_at ASC
          LIMIT 500`,
      ),
      this.dataSource.query(
        `SELECT p.id AS "providerId", p.display_name AS "displayName",
                pa.status, pa.updated_at AS "updatedAt",
                pa.lat, pa.lng
           FROM public_provider_availability pa
           JOIN public_providers p ON p.id = pa.provider_id
          WHERE pa.status IN ('AVAILABLE','ASSIGNED','ON_MISSION')
          LIMIT 500`,
      ),
      this.dataSource.query(
        `SELECT id, kind, name, status, capacity, occupancy,
                observed_at AS "observedAt",
                ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng
           FROM public_shelters
          WHERE status <> 'CLOSED'
          LIMIT 500`,
      ),
      this.dataSource.query(
        `SELECT id, kind, severity, passable, source_name AS "sourceName",
                observed_at AS "observedAt", expires_at AS "expiresAt",
                ST_Y(ST_Centroid(geom::geometry)) AS lat,
                ST_X(ST_Centroid(geom::geometry)) AS lng
           FROM public_hazard_zones
          WHERE expires_at IS NULL OR expires_at > now()
          LIMIT 500`,
      ),
    ]);

    return {
      incidents: incidents.map((row: any) => ({ ...row, lat: num(row.lat), lng: num(row.lng) })),
      teams: teams.map((row: any) => ({ ...row, lat: num(row.lat), lng: num(row.lng) })),
      shelters: shelters.map((row: any) => ({ ...row, lat: num(row.lat), lng: num(row.lng) })),
      hazards: hazards.map((row: any) => ({ ...row, lat: num(row.lat), lng: num(row.lng) })),
    };
  }

  /** KPI counters for the Command Center header (DAR §9.1, §16). */
  async counters(): Promise<Record<string, number>> {
    const rows = await this.dataSource.query(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE incident_state = 'SUBMITTED')::int AS new_requests,
         count(*) FILTER (WHERE incident_state IN ('RECEIVED','UNDER_VERIFICATION'))::int AS awaiting_verification,
         count(*) FILTER (WHERE incident_state IN ('PRIORITIZED','AWAITING_ASSIGNMENT'))::int AS without_team,
         count(*) FILTER (WHERE incident_state = 'ASSIGNED')::int AS assigned,
         count(*) FILTER (WHERE incident_state IN ('IN_PROGRESS','DELIVERED'))::int AS in_progress,
         count(*) FILTER (WHERE incident_state = 'RESOLVED')::int AS resolved,
         count(*) FILTER (WHERE incident_state = 'REFERRED')::int AS referred,
         count(*) FILTER (WHERE priority = 'P1')::int AS p1_open
       FROM public_incident_details`,
    );
    const teams = await this.dataSource.query(
      `SELECT
         count(*) FILTER (WHERE status = 'AVAILABLE')::int AS available,
         count(*) FILTER (WHERE status = 'ON_MISSION')::int AS on_mission
       FROM public_provider_availability`,
    );
    return { ...rows[0], ...teams[0] };
  }
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
