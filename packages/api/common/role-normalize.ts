import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * One name for the top admin role: SUPER_ADMIN.
 * SUPER and SUPERADMIN are legacy aliases. Tokens issued before the migration still carry
 * them, so the guards map them to SUPER_ADMIN; the database is migrated once at startup.
 */
export const LEGACY_SUPER_ROLES = ['SUPER', 'SUPERADMIN'] as const;

export function normalizeRole(role: string | undefined | null): string {
  // Only the two legacy aliases change; every other value passes through untouched.
  return (LEGACY_SUPER_ROLES as readonly string[]).includes(String(role || '')) ? 'SUPER_ADMIN' : (role as string);
}

@Injectable()
export class RoleNameMigration implements OnModuleInit {
  private readonly logger = new Logger(RoleNameMigration.name);
  constructor(@Optional() private readonly dataSource?: DataSource) {}

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      const res = await this.dataSource.query(
        `UPDATE admins SET role = 'SUPER_ADMIN' WHERE role IN ('SUPER', 'SUPERADMIN')`,
      );
      const count = Array.isArray(res) ? Number(res[1]) || 0 : 0;
      if (count) this.logger.log(`Renamed ${count} admin role(s) SUPER/SUPERADMIN -> SUPER_ADMIN`);
    } catch (err: any) {
      // admins table may not exist yet on a fresh database; AdminAuthService creates it.
      this.logger.debug(`Role migration skipped: ${err?.message || err}`);
    }
  }
}
