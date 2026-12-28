const COMMON = ['123321', '112233', '332211', '159753', '147258', '258369', '246810', '102030', '131313', '520520'];

/** Same rule as packages/api/common/pin-policy.ts, so people hear about it before they confirm the PIN. */
export function isWeakPin(pin: string): boolean {
  if (COMMON.includes(pin)) return true;
  if (/^(\d)\1{5}$/.test(pin) || /^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return true;
  const steps = pin.split('').slice(1).map((d, i) => (Number(d) - Number(pin[i]) + 10) % 10);
  return steps.every((s) => s === 1) || steps.every((s) => s === 9);
}

export const WEAK_PIN_MESSAGE = 'PIN นี้เดาง่ายเกินไป กรุณาเลี่ยงเลขเรียงหรือเลขซ้ำ';
