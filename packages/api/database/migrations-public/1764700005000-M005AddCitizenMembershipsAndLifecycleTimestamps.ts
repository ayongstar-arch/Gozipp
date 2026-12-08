import { MigrationInterface, QueryRunner } from 'typeorm';

export class M005AddCitizenMembershipsAndLifecycleTimestamps1764700005000 implements MigrationInterface {
  name = 'M005AddCitizenMembershipsAndLifecycleTimestamps1764700005000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_citizen_memberships (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        passenger_id UUID NOT NULL,
        member_code VARCHAR(80),
        unit_or_household VARCHAR(120) NOT NULL,
        verification_status VARCHAR(30) NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING', 'APPROVED', 'REVOKED')),
        approved_by UUID,
        approved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_pub_citizen_membership UNIQUE (organization_id, passenger_id)
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_pub_citizen_memberships_org_status ON public_citizen_memberships(organization_id, verification_status);`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_pub_citizen_memberships_passenger ON public_citizen_memberships(passenger_id);`);

    await queryRunner.query(`ALTER TABLE public_citizen_memberships ENABLE ROW LEVEL SECURITY;`);
    await queryRunner.query(`ALTER TABLE public_citizen_memberships FORCE ROW LEVEL SECURITY;`);
    await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_public_citizen_memberships ON public_citizen_memberships;`);
    await queryRunner.query(`
      CREATE POLICY tenant_isolation_public_citizen_memberships ON public_citizen_memberships
      USING (
        current_setting('app.bypass_rls', true) = 'on'
        OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
      )
      WITH CHECK (
        current_setting('app.bypass_rls', true) = 'on'
        OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
      );
    `);

    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS boarded_at TIMESTAMPTZ;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS arrival_verified BOOLEAN NOT NULL DEFAULT FALSE;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS arrival_distance_m DOUBLE PRECISION;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS arrival_distance_m;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS arrival_verified;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS completed_at;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS boarded_at;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS arrived_at;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS accepted_at;`);

    await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_public_citizen_memberships ON public_citizen_memberships;`);
    await queryRunner.query(`ALTER TABLE public_citizen_memberships NO FORCE ROW LEVEL SECURITY;`);
    await queryRunner.query(`ALTER TABLE public_citizen_memberships DISABLE ROW LEVEL SECURITY;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_citizen_memberships;`);
  }
}
