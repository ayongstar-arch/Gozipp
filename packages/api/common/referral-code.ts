import { randomUUID } from 'crypto';

/** Unique indexes on referral_code (created by the migration). */
export const REFERRAL_CODE_INDEX = 'uq_passengers_referral_code';
export const DRIVER_REFERRAL_CODE_INDEX = 'uq_drivers_referral_code';

const newCode = (prefix: 'P' | 'D') => `${prefix}-${randomUUID().toUpperCase().slice(0, 6)}`;
/** A passenger's own invite code, e.g. P-3F9A1C; a driver's starts with D. */
export const newReferralCode = () => newCode('P');
export const newDriverReferralCode = () => newCode('D');
export const isDriverReferralCode = (code: string) => /^D-[0-9A-F]{6}$/.test(code);

/** What people type or paste, in the stored form: " p3f9a1c " and "3F9A1C" both become P-3F9A1C. */
export function normalizeReferralCode(input: string): string {
  const code = input.trim().toUpperCase();
  const short = /^(?:([PD])[-\s]?)?([0-9A-F]{6})$/.exec(code);
  return short ? `${short[1] ?? 'P'}-${short[2]}` : code;
}

type Finder = { findOne(options: any): Promise<any> };

/** Who gets the credit for a new passenger. A driver cannot invite their own phone number. */
export async function findInviter(input: string, newPhone: string, passengers: Finder, drivers: Finder) {
  const code = normalizeReferralCode(input);
  if (isDriverReferralCode(code)) {
    const driver = await drivers.findOne({ where: { referral_code: code } });
    return driver && driver.phone !== newPhone ? { referred_by_driver_id: driver.id as string } : {};
  }
  const passenger = await passengers.findOne({ where: { referral_code: code } });
  return passenger ? { referred_by_id: passenger.id as string } : {};
}

const isCodeTaken = (err: any) =>
  (err?.code ?? err?.driverError?.code) === '23505' &&
  [REFERRAL_CODE_INDEX, DRIVER_REFERRAL_CODE_INDEX].includes(err?.constraint ?? err?.driverError?.constraint);

/** Runs a write with a fresh code, and again with another one while the code belongs to somebody else. */
export async function withNewReferralCode<T>(write: (code: string) => Promise<T>, makeCode = newReferralCode): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write(makeCode());
    } catch (err) {
      if (attempt >= 5 || !isCodeTaken(err)) throw err;
    }
  }
}
