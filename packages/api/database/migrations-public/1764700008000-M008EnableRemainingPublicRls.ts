import { MigrationInterface, QueryRunner } from 'typeorm';

const EXTRA_TENANT_TABLES = [
  'public_providers',
  'public_emergency_handoff_logs',
  'public_audit_logs',
] as const;

export class M008EnableRemainingPublicRls1764700008000 implements MigrationInterface {
  name = 'M008EnableRemainingPublicRls1764700008000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of EXTRA_TENANT_TABLES) {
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
            GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO gozipp_public_rls;
          END IF;
        END $$;
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [...EXTRA_TENANT_TABLES].reverse()) {
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`);
    }
  }
}
