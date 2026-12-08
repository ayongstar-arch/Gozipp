import { MigrationInterface, QueryRunner } from 'typeorm';

export class P001CreateServicePricingTables1764800001000 implements MigrationInterface {
  name = 'P001CreateServicePricingTables1764800001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS service_pricing_policies (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING', 'PUBLIC_PRICING')),
        service_zone_id VARCHAR(100),
        version_no INTEGER NOT NULL,
        fee_collection_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        fee_points_per_trip INTEGER NOT NULL DEFAULT 2 CHECK (fee_points_per_trip >= 0 AND fee_points_per_trip <= 500),
        point_unit_label VARCHAR(30) NOT NULL DEFAULT 'Points',
        driver_commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (driver_commission_pct >= 0 AND driver_commission_pct <= 30),
        promo_free_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        promo_starts_at TIMESTAMPTZ,
        promo_ends_at TIMESTAMPTZ,
        charge_trigger VARCHAR(40) NOT NULL DEFAULT 'ON_DRIVER_ACCEPT' CHECK (charge_trigger IN ('ON_DRIVER_ACCEPT', 'ON_TRIP_COMPLETED', 'HOLD_ON_ACCEPT_SETTLE_ON_COMPLETE')),
        cancel_refund_rule VARCHAR(40) NOT NULL DEFAULT 'REFUND_BEFORE_ARRIVAL' CHECK (cancel_refund_rule IN ('NO_DEDUCTION', 'REFUND_BEFORE_ARRIVAL', 'ALWAYS_REFUND')),
        effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        effective_to TIMESTAMPTZ,
        status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
        change_summary TEXT,
        created_by VARCHAR(100),
        approved_by VARCHAR(100),
        approved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_service_pricing_scope_zone_ver ON service_pricing_policies (policy_scope, COALESCE(service_zone_id, '__GLOBAL__'), version_no);`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_service_pricing_active ON service_pricing_policies (policy_scope, status, effective_from);`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS service_pricing_schedules (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING')),
        service_zone_id VARCHAR(100),
        phase_order INTEGER NOT NULL DEFAULT 1,
        phase_name VARCHAR(150) NOT NULL,
        fee_points_per_trip INTEGER NOT NULL CHECK (fee_points_per_trip >= 0 AND fee_points_per_trip <= 500),
        driver_commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00,
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ,
        approval_id UUID,
        status VARCHAR(30) NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'SUPERSEDED', 'REJECTED', 'CANCELLED')),
        created_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_service_pricing_schedules_window ON service_pricing_schedules (policy_scope, status, starts_at, ends_at);`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS service_pricing_approvals (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_id UUID,
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING')),
        service_zone_id VARCHAR(100),
        change_type VARCHAR(40) NOT NULL CHECK (change_type IN ('POLICY_VERSION', 'PHASED_SCHEDULE')),
        before_snapshot JSONB,
        after_snapshot JSONB NOT NULL,
        request_reason TEXT NOT NULL,
        requested_by VARCHAR(100) NOT NULL,
        requested_role VARCHAR(50),
        reviewed_by VARCHAR(100),
        reviewed_role VARCHAR(50),
        decision VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING', 'APPROVED', 'REJECTED')),
        review_note TEXT,
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_service_pricing_approvals_decision ON service_pricing_approvals (decision, created_at DESC);`,
    );

    await queryRunner.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_policy_id UUID;`);
    await queryRunner.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_policy_version INTEGER;`);
    await queryRunner.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_snapshot JSONB;`);
    await queryRunner.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS points_charge_status VARCHAR(30);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE trips DROP COLUMN IF EXISTS points_charge_status;`);
    await queryRunner.query(`ALTER TABLE trips DROP COLUMN IF EXISTS pricing_snapshot;`);
    await queryRunner.query(`ALTER TABLE trips DROP COLUMN IF EXISTS pricing_policy_version;`);
    await queryRunner.query(`ALTER TABLE trips DROP COLUMN IF EXISTS pricing_policy_id;`);

    await queryRunner.query(`DROP INDEX IF EXISTS idx_service_pricing_approvals_decision;`);
    await queryRunner.query(`DROP TABLE IF EXISTS service_pricing_approvals;`);

    await queryRunner.query(`DROP INDEX IF EXISTS idx_service_pricing_schedules_window;`);
    await queryRunner.query(`DROP TABLE IF EXISTS service_pricing_schedules;`);

    await queryRunner.query(`DROP INDEX IF EXISTS idx_service_pricing_active;`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_service_pricing_scope_zone_ver;`);
    await queryRunner.query(`DROP TABLE IF EXISTS service_pricing_policies;`);
  }
}
