import { MigrationInterface, QueryRunner } from 'typeorm';

export class M007AddPublicVehiclesAndDispatchColumns1764700007000 implements MigrationInterface {
  name = 'M007AddPublicVehiclesAndDispatchColumns1764700007000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_vehicles (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        assigned_provider_id UUID REFERENCES public_providers(id) ON DELETE SET NULL,
        plate VARCHAR(30) NOT NULL,
        vehicle_type VARCHAR(40) NOT NULL DEFAULT 'EV_GOLF_SHUTTLE' CHECK (vehicle_type IN ('EV_GOLF_SHUTTLE', 'VAN', 'MINIBUS', 'SEDAN', 'WHEELCHAIR_VAN')),
        seat_capacity INTEGER NOT NULL DEFAULT 4 CHECK (seat_capacity >= 1 AND seat_capacity <= 60),
        wheelchair_slots INTEGER NOT NULL DEFAULT 0 CHECK (wheelchair_slots >= 0 AND wheelchair_slots <= 10),
        verification_status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING', 'VERIFIED', 'SUSPENDED')),
        insurance_expiry_date DATE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_public_vehicle_org_plate UNIQUE (organization_id, plate)
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_vehicles_org_active ON public_vehicles(organization_id, is_active, verification_status);`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_vehicle_documents (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        vehicle_id UUID NOT NULL REFERENCES public_vehicles(id) ON DELETE CASCADE,
        doc_type VARCHAR(40) NOT NULL,
        file_url TEXT NOT NULL,
        expiry_date DATE,
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'VERIFIED', 'REJECTED')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_vehicle_docs_vehicle ON public_vehicle_documents(vehicle_id);`,
    );

    for (const table of ['public_vehicles', 'public_vehicle_documents']) {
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
    }

    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.public_vehicles, public.public_vehicle_documents TO gozipp_public_rls';
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS license_expiry_date DATE;`);
    await queryRunner.query(
      `ALTER TABLE public_provider_shifts ADD COLUMN IF NOT EXISTS vehicle_id UUID REFERENCES public_vehicles(id) ON DELETE RESTRICT;`,
    );
    await queryRunner.query(
      `ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS assigned_vehicle_id UUID REFERENCES public_vehicles(id) ON DELETE SET NULL;`,
    );
    await queryRunner.query(`ALTER TABLE public_service_requests ALTER COLUMN status TYPE VARCHAR(40);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public_service_requests ALTER COLUMN status TYPE VARCHAR(20);`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS assigned_vehicle_id;`);
    await queryRunner.query(`ALTER TABLE public_provider_shifts DROP COLUMN IF EXISTS vehicle_id;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS license_expiry_date;`);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
          EXECUTE 'REVOKE ALL ON TABLE public.public_vehicles, public.public_vehicle_documents FROM gozipp_public_rls';
        END IF;
      END
      $$;
    `);

    for (const table of ['public_vehicle_documents', 'public_vehicles']) {
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`);
    }

    await queryRunner.query(`DROP TABLE IF EXISTS public_vehicle_documents;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_vehicles;`);
  }
}
