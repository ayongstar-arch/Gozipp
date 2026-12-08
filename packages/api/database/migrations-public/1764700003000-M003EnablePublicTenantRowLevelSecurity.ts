import { MigrationInterface, QueryRunner } from 'typeorm';

const TENANT_SCOPED_TABLES = [
  'public_organization_members',
  'public_shuttle_routes',
  'public_shuttle_stops',
  'public_provider_active_assignments',
  'public_service_areas',
  'public_service_requests',
] as const;

export class M003EnablePublicTenantRowLevelSecurity1764700003000 implements MigrationInterface {
  name = 'M003EnablePublicTenantRowLevelSecurity1764700003000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TENANT_SCOPED_TABLES) {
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
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [...TENANT_SCOPED_TABLES].reverse()) {
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`);
    }
  }
}
