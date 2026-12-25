import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { TenantRlsService } from '../public-platform/tenant-rls.service';
import { HospitalStaffRequest } from './hospital-wheelchair.constants';

interface StaffProfileRow {
  id: string;
  employee_code: string;
  status: string;
}

/**
 * Ensures the authenticated NETWORK_PROVIDER maps to an ACTIVE hospital_staff_profiles
 * row within req.tenant.organizationId, blocking PENDING/SUSPENDED/INACTIVE staff immediately.
 */
@Injectable()
export class HospitalActiveStaffGuard implements CanActivate {
  constructor(private readonly rls: TenantRlsService) {}

  private throwNotActive(message: string): never {
    throw new ForbiddenException({
      statusCode: 403,
      errorCode: 'HOSPITAL_STAFF_NOT_ACTIVE',
      message,
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HospitalStaffRequest>();
    const providerId = req.user?.id;
    const resolvedOrgId = req.tenant?.organizationId || (req as { user?: { orgId?: string } }).user?.orgId;

    if (!providerId || !resolvedOrgId) {
      this.throwNotActive('ไม่พบข้อมูลบัญชีพนักงานโรงพยาบาล');
    }

    const staff = await this.rls.runInTenantTx(resolvedOrgId, async (mgr) => {
      const rows = (await mgr.query(
        `SELECT s.*
         FROM hospital_staff_profiles s
         WHERE s.provider_id = $1 AND s.organization_id = $2
         LIMIT 1`,
        [providerId, resolvedOrgId],
      )) as StaffProfileRow[];
      return rows?.[0] || null;
    });

    if (!staff || staff.status !== 'ACTIVE') {
      this.throwNotActive('บัญชีพนักงานโรงพยาบาลยังไม่เปิดใช้งานหรือถูกระงับสิทธิ์แล้ว');
    }

    req.hospitalStaff = staff;
    return true;
  }
}
