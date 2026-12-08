import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { TenantRlsService } from '../public-platform/tenant-rls.service';

/**
 * Ensures the authenticated NETWORK_PROVIDER maps to an ACTIVE hospital_staff_profiles
 * row within req.tenant.organizationId, blocking PENDING/SUSPENDED/INACTIVE staff immediately.
 */
@Injectable()
export class HospitalActiveStaffGuard implements CanActivate {
  constructor(private readonly rls: TenantRlsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const providerId: string | undefined = req.user?.id;
    const orgId: string | undefined = req.tenant?.organizationId || req.user?.orgId;

    if (!providerId || !orgId) {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'HOSPITAL_STAFF_NOT_ACTIVE',
        message: 'ไม่พบข้อมูลบัญชีพนักงานโรงพยาบาล',
      });
    }

    const staff = await this.rls.runInTenantTx(orgId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT s.*
         FROM hospital_staff_profiles s
         WHERE s.provider_id = $1 AND s.organization_id = $2
         LIMIT 1`,
        [providerId, orgId],
      );
      return rows?.[0] || null;
    });

    if (!staff || staff.status !== 'ACTIVE') {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'HOSPITAL_STAFF_NOT_ACTIVE',
        message: 'บัญชีพนักงานโรงพยาบาลยังไม่เปิดใช้งานหรือถูกระงับสิทธิ์แล้ว',
      });
    }

    req.hospitalStaff = staff;
    return true;
  }
}
