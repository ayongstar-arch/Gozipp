import { BadRequestException } from '@nestjs/common';

/**
 * Private cars registered for hire through an app (DLT type รย.18) need a platform certified by the
 * Department of Land Transport. GOZIPP is not certified, so they stay off unless this is set to true.
 */
export function privateCarEnabled(): boolean {
  return process.env.PRIVATE_CAR_ENABLED === 'true';
}

export function assertVehicleCategoryOpen(category?: string | null): void {
  if (category === 'PRIVATE_CAR_FOR_HIRE' && !privateCarEnabled()) {
    throw new BadRequestException('ขณะนี้ยังไม่เปิดรับรถยนต์ส่วนบุคคลรับจ้างผ่านแอป (รย.18) รับเฉพาะวินมอเตอร์ไซค์และแท็กซี่');
  }
}
