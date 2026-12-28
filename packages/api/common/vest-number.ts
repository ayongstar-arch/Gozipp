import { BadRequestException } from '@nestjs/common';

/** Number printed on a win driver's vest, e.g. "12" or "A-07". Empty clears it. */
export function parseVestNumber(value: unknown): string | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^[0-9A-Za-zก-ฮ][0-9A-Za-zก-ฮ/-]{0,9}$/.test(text)) {
    throw new BadRequestException('เบอร์เสื้อใช้ได้เฉพาะตัวเลข ตัวอักษร - และ / ไม่เกิน 10 ตัว');
  }
  return text.toUpperCase();
}
