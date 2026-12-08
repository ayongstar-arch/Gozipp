import { MigrationInterface, QueryRunner } from 'typeorm';

export const HOSPITAL_RLS_TABLES = [
  'hospital_buildings',
  'hospital_floors',
  'hospital_zones',
  'hospital_pickup_points',
  'hospital_staff_profiles',
  'hospital_wheelchair_assets',
  'hospital_wheelchair_requests',
  'hospital_wheelchair_offers',
  'hospital_staff_active_assignments',
  'hospital_wheelchair_events',
] as const;

export const HOSPITAL_MIGRATION_STATEMENTS: readonly string[] = [
  `CREATE EXTENSION IF NOT EXISTS "uuid-ossp";`,
  `CREATE TABLE IF NOT EXISTS hospital_buildings (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, code)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_buildings_org ON hospital_buildings(organization_id);`,

  `CREATE TABLE IF NOT EXISTS hospital_floors (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    building_id UUID NOT NULL REFERENCES hospital_buildings(id) ON DELETE CASCADE,
    floor_number INT NOT NULL,
    label VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, building_id, floor_number)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_floors_org_building ON hospital_floors(organization_id, building_id);`,

  `CREATE TABLE IF NOT EXISTS hospital_zones (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    building_id UUID NOT NULL REFERENCES hospital_buildings(id) ON DELETE CASCADE,
    floor_id UUID NOT NULL REFERENCES hospital_floors(id) ON DELETE CASCADE,
    zone_code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    sla_target_seconds INT NOT NULL DEFAULT 300,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, zone_code)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_zones_org ON hospital_zones(organization_id, is_active);`,

  `CREATE TABLE IF NOT EXISTS hospital_pickup_points (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    zone_id UUID NOT NULL REFERENCES hospital_zones(id) ON DELETE CASCADE,
    point_code VARCHAR(50) NOT NULL,
    label VARCHAR(150) NOT NULL,
    qr_token_hash VARCHAR(64) NOT NULL UNIQUE,
    qr_hint VARCHAR(24),
    is_destination_allowed BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, point_code)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_pickup_points_org_zone ON hospital_pickup_points(organization_id, zone_id);`,

  `CREATE TABLE IF NOT EXISTS hospital_staff_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    provider_id UUID NOT NULL REFERENCES public_providers(id) ON DELETE CASCADE,
    employee_code VARCHAR(50) NOT NULL,
    department VARCHAR(120) NOT NULL,
    assigned_zone_ids UUID[] NOT NULL DEFAULT '{}',
    hospital_role VARCHAR(40) NOT NULL DEFAULT 'WHEELCHAIR_STAFF',
    certified_assistance_types JSONB NOT NULL DEFAULT '["STAFF_ONLY","WHEELCHAIR_AND_STAFF","PERSONAL_CHAIR_ASSIST"]'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    is_online BOOLEAN NOT NULL DEFAULT FALSE,
    current_zone_id UUID REFERENCES hospital_zones(id) ON DELETE SET NULL,
    bound_asset_id UUID,
    last_active_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, provider_id),
    UNIQUE(organization_id, employee_code)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_staff_org_status ON hospital_staff_profiles(organization_id, status);`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_staff_online ON hospital_staff_profiles(organization_id, is_online, current_zone_id);`,

  `CREATE TABLE IF NOT EXISTS hospital_wheelchair_assets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    asset_code VARCHAR(50) NOT NULL,
    wheelchair_type VARCHAR(30) NOT NULL DEFAULT 'STANDARD',
    home_zone_id UUID REFERENCES hospital_zones(id) ON DELETE SET NULL,
    current_zone_id UUID REFERENCES hospital_zones(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE',
    assigned_request_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organization_id, asset_code)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_assets_org_status ON hospital_wheelchair_assets(organization_id, status);`,

  `CREATE TABLE IF NOT EXISTS hospital_wheelchair_requests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    service_mode VARCHAR(30) NOT NULL,
    priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL',
    pickup_point_id UUID NOT NULL REFERENCES hospital_pickup_points(id),
    destination_point_id UUID REFERENCES hospital_pickup_points(id),
    destination_label VARCHAR(150),
    pickup_zone_id UUID NOT NULL REFERENCES hospital_zones(id),
    requested_wheelchair_type VARCHAR(30) NOT NULL DEFAULT 'STANDARD',
    patient_display_label VARCHAR(80) NOT NULL,
    patient_phone_enc TEXT,
    mobility_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    requester_channel VARCHAR(20) NOT NULL DEFAULT 'QR_WEB',
    tracking_token_hash VARCHAR(64) NOT NULL UNIQUE,
    assigned_staff_id UUID REFERENCES hospital_staff_profiles(id) ON DELETE SET NULL,
    assigned_asset_id UUID REFERENCES hospital_wheelchair_assets(id) ON DELETE SET NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'REQUESTED',
    safety_hold_reason TEXT,
    cancel_reason TEXT,
    accepted_at TIMESTAMPTZ,
    arrived_at TIMESTAMPTZ,
    patient_confirmed_at TIMESTAMPTZ,
    in_service_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    pii_anonymized_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_requests_org_status ON hospital_wheelchair_requests(organization_id, status);`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_requests_created ON hospital_wheelchair_requests(organization_id, created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS hospital_wheelchair_offers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    request_id UUID NOT NULL REFERENCES hospital_wheelchair_requests(id) ON DELETE CASCADE,
    staff_id UUID NOT NULL REFERENCES hospital_staff_profiles(id) ON DELETE CASCADE,
    round_number INT NOT NULL DEFAULT 1,
    score_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    expires_at TIMESTAMPTZ NOT NULL,
    responded_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_offers_org_status ON hospital_wheelchair_offers(organization_id, status);`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_offers_request ON hospital_wheelchair_offers(request_id);`,

  `CREATE TABLE IF NOT EXISTS hospital_staff_active_assignments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    staff_id UUID NOT NULL UNIQUE REFERENCES hospital_staff_profiles(id) ON DELETE CASCADE,
    request_id UUID NOT NULL UNIQUE REFERENCES hospital_wheelchair_requests(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE TABLE IF NOT EXISTS hospital_wheelchair_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
    request_id UUID NOT NULL REFERENCES hospital_wheelchair_requests(id) ON DELETE CASCADE,
    actor_type VARCHAR(30) NOT NULL,
    actor_id VARCHAR(100),
    from_status VARCHAR(30),
    to_status VARCHAR(30) NOT NULL,
    reason TEXT,
    metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hospital_events_request ON hospital_wheelchair_events(request_id, created_at ASC);`,
];

export class H001CreateHospitalWheelchairTables1764900001000 implements MigrationInterface {
  name = 'H001CreateHospitalWheelchairTables1764900001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const stmt of HOSPITAL_MIGRATION_STATEMENTS) {
      await queryRunner.query(stmt);
    }

    for (const table of HOSPITAL_RLS_TABLES) {
      await queryRunner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`
        CREATE POLICY tenant_isolation_${table} ON ${table}
        USING (
          current_setting('app.bypass_rls', true) = 'on'
          OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.bypass_rls', true) = 'on'
          OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
        );
      `);
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.${table} TO gozipp_public_rls;
          END IF;
        END $$;
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [...HOSPITAL_RLS_TABLES].reverse()) {
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`);
      await queryRunner.query(`DROP TABLE IF EXISTS ${table} CASCADE;`);
    }
  }
}
