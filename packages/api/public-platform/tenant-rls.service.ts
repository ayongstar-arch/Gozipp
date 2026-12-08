import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Executes queries inside a PostgreSQL transaction with transaction-local
 * Row-Level Security (`app.current_org_id` or narrow discovery bypass).
 *
 * RLS never applies to superusers or BYPASSRLS roles, and the app's DB user is the
 * bootstrap superuser in the docker-compose setups. So each tenant transaction also
 * runs `SET LOCAL ROLE <NETWORK_RLS_ROLE>` (default `gozipp_public_rls`, created by
 * migration M006) when that role exists and the session may assume it. If it cannot,
 * the service logs a warning once and relies on the explicit organization_id filters
 * in every tenant query — unless NETWORK_RLS_ENFORCE=strict, which refuses instead.
 */
@Injectable()
export class TenantRlsService {
  private readonly logger = new Logger(TenantRlsService.name);
  private readonly rlsRole = (process.env.NETWORK_RLS_ROLE || 'gozipp_public_rls').trim();
  private readonly strict =
    (process.env.NETWORK_RLS_ENFORCE || (process.env.NODE_ENV === 'production' ? 'strict' : ''))
      .toLowerCase() === 'strict';
  private roleAvailable: Promise<boolean> | null = null;

  constructor(private readonly dataSource: DataSource) {}

  /** Whether this session can SET ROLE to the RLS role. Checked once, then cached. */
  private isRlsRoleAvailable(): Promise<boolean> {
    if (!this.roleAvailable) {
      this.roleAvailable = (async () => {
        if (!ROLE_NAME_RE.test(this.rlsRole)) {
          this.logger.error(`NETWORK_RLS_ROLE "${this.rlsRole}" is not a valid role name; RLS role switch disabled`);
          return false;
        }
        try {
          const rows = await this.dataSource.query(
            `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)
                    AND pg_has_role(current_user, (SELECT oid FROM pg_roles WHERE rolname = $1), 'MEMBER') AS ok`,
            [this.rlsRole],
          );
          const ok = rows?.[0]?.ok === true;
          if (!ok) {
            this.logger.warn(
              `RLS role "${this.rlsRole}" is missing or not granted to the app DB user; tenant isolation ` +
                'relies on explicit organization_id filters only. Run migration M006 (npm run migration:public:run).',
            );
          }
          return ok;
        } catch (err: any) {
          this.logger.warn(`Could not check RLS role "${this.rlsRole}": ${err?.message || err}`);
          this.roleAvailable = null; // retry on the next tenant transaction
          return false;
        }
      })();
    }
    return this.roleAvailable;
  }

  async runInTenantTx<T>(
    organizationId: string,
    fn: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (!organizationId || !UUID_RE.test(organizationId)) {
      throw new Error('TenantRlsService requires a valid UUID organizationId');
    }

    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(`SELECT set_config('app.current_org_id', $1, true)`, [organizationId]);
      if (await this.isRlsRoleAvailable()) {
        await qr.query(`SET LOCAL ROLE ${this.rlsRole}`);
      } else if (this.strict) {
        throw new Error('NETWORK_RLS_ENFORCE=strict but the RLS role is unavailable; refusing tenant query');
      }
      const result = await fn(qr.manager);
      await qr.commitTransaction();
      return result;
    } catch (err) {
      await qr.rollbackTransaction().catch((rbErr) => {
        this.logger.warn(`Rollback warning in tenant tx: ${rbErr?.message}`);
      });
      throw err;
    } finally {
      await qr.release();
    }
  }

  /**
   * Narrow transaction-local RLS bypass for geographic zone discovery only.
   */
  async runWithDiscoveryRlsBypass<T>(
    fn: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(`SELECT set_config('app.bypass_rls', 'on', true)`);
      const result = await fn(qr.manager);
      await qr.commitTransaction();
      return result;
    } catch (err) {
      await qr.rollbackTransaction().catch(() => {});
      throw err;
    } finally {
      await qr.release();
    }
  }
}
