import { MigrationInterface, QueryRunner } from 'typeorm';

export class M001AddPublicTenantAndPortalColumns1764700001000 implements MigrationInterface {
  name = 'M001AddPublicTenantAndPortalColumns1764700001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS slug VARCHAR(80);`);
    await queryRunner.query(`ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS access_mode VARCHAR(30) NOT NULL DEFAULT 'MEMBERS_ONLY';`);
    await queryRunner.query(`ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS funding_model VARCHAR(40) NOT NULL DEFAULT 'FIXED_CONTRACT';`);
    await queryRunner.query(`ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS max_active_vehicles INTEGER NOT NULL DEFAULT 5;`);
    await queryRunner.query(`ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS max_daily_requests INTEGER NOT NULL DEFAULT 250;`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_public_orgs_slug ON public_organizations(slug) WHERE slug IS NOT NULL;`);

    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS username VARCHAR(100);`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS password_hash TEXT;`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE;`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS org_role VARCHAR(30) NOT NULL DEFAULT 'ORG_VIEWER';`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;`);
    await queryRunner.query(`ALTER TABLE public_organization_members ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_public_org_members_username ON public_organization_members(username) WHERE username IS NOT NULL;`);

    await queryRunner.query(`ALTER TABLE public_audit_logs ADD COLUMN IF NOT EXISTS organization_id UUID;`);
    await queryRunner.query(`ALTER TABLE public_audit_logs ADD COLUMN IF NOT EXISTS actor_role VARCHAR(50);`);
    await queryRunner.query(`ALTER TABLE public_audit_logs ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64);`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_public_audit_org_created ON public_audit_logs(organization_id, created_at DESC);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_public_audit_org_created;`);
    await queryRunner.query(`ALTER TABLE public_audit_logs DROP COLUMN IF EXISTS ip_address;`);
    await queryRunner.query(`ALTER TABLE public_audit_logs DROP COLUMN IF EXISTS actor_role;`);
    await queryRunner.query(`ALTER TABLE public_audit_logs DROP COLUMN IF EXISTS organization_id;`);

    await queryRunner.query(`DROP INDEX IF EXISTS uq_public_org_members_username;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS last_login_at;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS locked_until;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS failed_attempts;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS org_role;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS mfa_enabled;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS totp_secret_enc;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS password_hash;`);
    await queryRunner.query(`ALTER TABLE public_organization_members DROP COLUMN IF EXISTS username;`);

    await queryRunner.query(`DROP INDEX IF EXISTS uq_public_orgs_slug;`);
    await queryRunner.query(`ALTER TABLE public_organizations DROP COLUMN IF EXISTS max_daily_requests;`);
    await queryRunner.query(`ALTER TABLE public_organizations DROP COLUMN IF EXISTS max_active_vehicles;`);
    await queryRunner.query(`ALTER TABLE public_organizations DROP COLUMN IF EXISTS funding_model;`);
    await queryRunner.query(`ALTER TABLE public_organizations DROP COLUMN IF EXISTS access_mode;`);
    await queryRunner.query(`ALTER TABLE public_organizations DROP COLUMN IF EXISTS slug;`);
  }
}
