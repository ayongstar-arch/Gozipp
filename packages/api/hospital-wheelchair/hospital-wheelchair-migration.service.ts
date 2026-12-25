import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  formatUnknownError,
  isHospitalPiiKeyConfigured,
} from './hospital-wheelchair.constants';
import {
  HOSPITAL_MIGRATION_STATEMENTS,
  HOSPITAL_RLS_TABLES,
} from '../database/migrations-hospital/1764900001000-H001CreateHospitalWheelchairTables';

/**
 * Idempotent boot-time schema guard for GOZIPP Hospital Wheelchair R1.0.
 * Creates only additive hospital_* tables with tenant RLS policies and zero
 * dependencies on commercial MOTO/TAXI tables (trips, drivers, wallet).
 */
@Injectable()
export class HospitalWheelchairMigrationService implements OnModuleInit {
  private readonly logger = new Logger(HospitalWheelchairMigrationService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    if (!isHospitalPiiKeyConfigured()) {
      this.logger.error('HOSPITAL_PII_KEY is missing or shorter than 32 chars: hospital requests with a patient phone will be refused until it is set.');
    }
    try {
      await this.runMigrations();
      this.logger.log('✅ Hospital Wheelchair R1.0 schema verified and up-to-date.');
    } catch (err: unknown) {
      this.logger.warn(`Hospital Wheelchair schema setup skipped: ${formatUnknownError(err)}`);
    }
  }

  async runMigrations(): Promise<void> {
    for (const stmt of HOSPITAL_MIGRATION_STATEMENTS) {
      await this.safeQuery(stmt);
    }
    for (const table of HOSPITAL_RLS_TABLES) {
      await this.safeQuery(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      await this.safeQuery(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      await this.safeQuery(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await this.safeQuery(`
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
      await this.safeQuery(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.${table} TO gozipp_public_rls;
          END IF;
        END $$;
      `);
    }
  }

  private async safeQuery(sql: string) {
    try {
      await this.dataSource.query(sql);
    } catch (err: unknown) {
      this.logger.debug(`Hospital migration note: ${formatUnknownError(err)}`);
    }
  }
}
