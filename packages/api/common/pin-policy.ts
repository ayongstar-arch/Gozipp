import { BadRequestException } from '@nestjs/common';

const COMMON = new Set(['123321', '112233', '332211', '159753', '147258', '258369', '246810', '102030', '131313', '520520']);

/** PINs an attacker tries first: one digit, a run (123456, 987654), a repeated block (121212, 123123), or a known favourite. */
export function isWeakPin(pin: string): boolean {
  if (COMMON.has(pin)) return true;
  if (/^(\d)\1{5}$/.test(pin) || /^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return true;
  const steps = [...pin].slice(1).map((d, i) => (Number(d) - Number(pin[i]) + 10) % 10);
  return steps.every((s) => s === 1) || steps.every((s) => s === 9);
}

/** Every path that stores a new PIN calls this. Existing PINs still sign in. */
export function assertNewPin(pin: string): void {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw new BadRequestException('PIN ต้องเป็นตัวเลข 6 หลัก');
  if (isWeakPin(pin)) throw new BadRequestException('PIN นี้เดาง่ายเกินไป กรุณาเลี่ยงเลขเรียงหรือเลขซ้ำ');
}
