import { ForbiddenException } from '@nestjs/common';
import type { DriverService } from '../driver.service';

/**
 * Only approved drivers may go online or accept jobs. OTP proves the phone only;
 * KYC approval is what makes a driver eligible. DRIVER_WORK_ALLOWED_STATUSES
 * (default APPROVED,ACTIVE) lists the approval_status values allowed to work.
 */
export async function assertDriverMayWork(driverService: Pick<DriverService, 'getProfile'> & Partial<Pick<DriverService, 'assertNotRiding'>>, driverId: string): Promise<void> {
  const allowed = (process.env.DRIVER_WORK_ALLOWED_STATUSES || 'APPROVED,ACTIVE').split(',').map((v) => v.trim());
  const profile: any = await driverService.getProfile(driverId);
  if (profile?.currentStatus === 'SUSPENDED') {
    throw new ForbiddenException('บัญชีคนขับถูกระงับ กรุณาติดต่อศูนย์ช่วยเหลือ');
  }
  if (!allowed.includes(profile?.approvalStatus)) {
    throw new ForbiddenException('บัญชีคนขับยังไม่ผ่านการอนุมัติ กรุณารอการตรวจสอบเอกสารให้เสร็จก่อนรับงาน');
  }
  await driverService.assertNotRiding?.(driverId);
}
