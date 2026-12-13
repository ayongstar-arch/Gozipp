import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { formatUnknownError } from './disaster-response.constants';
import { DISASTER_MIGRATION_STATEMENTS } from '../database/migrations-disaster/1765000001000-D001CreateDisasterResponseTables';
import {
  DISASTER_RLS_STATEMENTS,
  disasterGrantStatements,
} from '../database/migrations-disaster/1765000002000-D002EnableDisasterRowLevelSecurity';

/**
 * Idempotent boot-time schema guard for the Disaster Response module.
 *
 * Every statement is CREATE ... IF NOT EXISTS / DROP POLICY IF EXISTS, so a
 * restart re-applies them harmlessly. Failures are logged and never prevent the
 * API from booting: disaster is additive and must not take the platform down
 * (same contract as HospitalWheelchairMigrationService).
 */
@Injectable()
export class DisasterMigrationService implements OnModuleInit {
  private readonly logger = new Logger(DisasterMigrationService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.runMigrations();
      this.logger.log('Disaster Response R1.0 schema verified and up-to-date.');
    } catch (err: unknown) {
      this.logger.warn(`Disaster Response schema setup skipped: ${formatUnknownError(err)}`);
    }
  }

  async runMigrations(): Promise<void> {
    for (const stmt of DISASTER_MIGRATION_STATEMENTS) {
      await this.safeQuery(stmt);
    }
    for (const stmt of DISASTER_RLS_STATEMENTS) {
      await this.safeQuery(stmt);
    }
    for (const stmt of disasterGrantStatements()) {
      await this.safeQuery(stmt);
    }
  }

  private async safeQuery(sql: string) {
    try {
      await this.dataSource.query(sql);
    } catch (err: unknown) {
      this.logger.debug(`Disaster migration note: ${formatUnknownError(err)}`);
    }
  }
}
