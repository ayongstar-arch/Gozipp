import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make Row-Level Security actually apply to GOZIPP Public tenant queries.
 *
 * PostgreSQL never applies RLS to superusers or BYPASSRLS roles, and the docker-compose
 * files create the app's DB user (POSTGRES_USER) as the bootstrap superuser. So the
 * M003 policies were bypassed for every app query. This migration creates a plain,
 * non-login role with no BYPASSRLS, grants it only what tenant transactions need, and
 * makes the migrating user a member of it. TenantRlsService then runs
 * `SET LOCAL ROLE gozipp_public_rls` inside each tenant transaction, so the policies hold
 * for that transaction only. Commercial MOTO/TAXI queries never switch role and are
 * unaffected.
 *
 * hospital_* tables (Hospital Wheelchair module) are covered too, whichever of M006 or
 * H001 runs first; H001 and the hospital boot guard also grant when the role exists.
 *
 * Grants are explicit on purpose (no ALTER DEFAULT PRIVILEGES): a future public_* table
 * that tenant transactions must read needs its own GRANT in its own migration.
 *
 * If the app connects as a different DB user than the one running this migration, also run:
 *   GRANT gozipp_public_rls TO <app_db_user>;
 */
export class M006CreatePublicRlsAppRole1764700006000 implements MigrationInterface {
  name = 'M006CreatePublicRlsAppRole1764700006000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
          CREATE ROLE gozipp_public_rls NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF;
      END
      $$;
    `);
    await queryRunner.query(`GRANT gozipp_public_rls TO CURRENT_USER;`);
    await queryRunner.query(`GRANT USAGE ON SCHEMA public TO gozipp_public_rls;`);
    await queryRunner.query(`
      DO $$
      DECLARE t text;
      BEGIN
        FOR t IN
          SELECT tablename FROM pg_tables
          WHERE schemaname = 'public'
            AND (tablename LIKE 'public!_%' ESCAPE '!' OR tablename LIKE 'hospital!_%' ESCAPE '!')
        LOOP
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO gozipp_public_rls', t);
        END LOOP;
      END
      $$;
    `);
    // Deliberately no grant on any commercial table (passengers, drivers, trips, wallet...):
    // tenant transactions read only public_* tables; passenger lookups happen outside them.
    await queryRunner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO gozipp_public_rls;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
          EXECUTE 'DROP OWNED BY gozipp_public_rls';
          EXECUTE 'DROP ROLE gozipp_public_rls';
        END IF;
      END
      $$;
    `);
  }
}
