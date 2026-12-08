import { MigrationInterface, QueryRunner } from 'typeorm';

export class M002CreatePublicShuttleAndHandoffTables1764700002000 implements MigrationInterface {
  name = 'M002CreatePublicShuttleAndHandoffTables1764700002000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_shuttle_routes (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        service_area_id UUID NOT NULL REFERENCES public_service_areas(id) ON DELETE RESTRICT,
        code VARCHAR(30) NOT NULL,
        name_th VARCHAR(200) NOT NULL,
        name_en VARCHAR(200),
        route_mode VARCHAR(30) NOT NULL DEFAULT 'FIXED_LOOP' CHECK (route_mode IN ('FIXED_LOOP', 'POINT_TO_POINT', 'FLEX_ZONE')),
        headway_mins INTEGER DEFAULT 15,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_public_shuttle_route_org_code UNIQUE (organization_id, code)
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_public_shuttle_routes_org ON public_shuttle_routes(organization_id, is_active);`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_shuttle_stops (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        route_id UUID NOT NULL REFERENCES public_shuttle_routes(id) ON DELETE CASCADE,
        stop_sequence INTEGER NOT NULL,
        name_th VARCHAR(200) NOT NULL,
        name_en VARCHAR(200),
        location GEOGRAPHY(Point, 4326) NOT NULL,
        geofence_radius_m INTEGER NOT NULL DEFAULT 60 CHECK (geofence_radius_m >= 10 AND geofence_radius_m <= 500),
        is_accessible BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_public_shuttle_stop_seq UNIQUE (route_id, stop_sequence)
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_public_shuttle_stops_loc ON public_shuttle_stops USING GIST (location);`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_provider_active_assignments (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        provider_id UUID NOT NULL UNIQUE REFERENCES public_providers(id) ON DELETE RESTRICT,
        request_id UUID NOT NULL UNIQUE REFERENCES public_service_requests(id) ON DELETE CASCADE,
        state VARCHAR(30) NOT NULL,
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_emergency_handoff_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID REFERENCES public_organizations(id) ON DELETE RESTRICT,
        passenger_id UUID NOT NULL,
        caller_location GEOGRAPHY(Point, 4326) NOT NULL,
        accuracy_m DOUBLE PRECISION,
        resolved_address TEXT,
        handoff_target VARCHAR(40) NOT NULL DEFAULT 'EMS_1669' CHECK (handoff_target IN ('EMS_1669', 'LOCAL_MUNICIPAL_DESK')),
        org_alerted BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_public_emg_handoff_org_created ON public_emergency_handoff_logs(organization_id, created_at DESC);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public_emergency_handoff_logs;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_provider_active_assignments;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_shuttle_stops;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_shuttle_routes;`);
  }
}
