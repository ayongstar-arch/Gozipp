/**
 * GOZIPP Pass: days of app use. These only fill an empty pass_packages table on first start;
 * from then on admins edit the packages there, and the table alone decides price and days.
 */
export const DEFAULT_PASS_PACKAGES = [
  { id: 'MINI', name: 'Mini', amountBaht: 20, days: 3, tagline: 'เหมาะสำหรับลองใช้', recommended: false },
  { id: 'S', name: 'S', amountBaht: 50, days: 14, tagline: 'ใช้งานระยะสั้น', recommended: false },
  { id: 'M', name: 'M', amountBaht: 99, days: 30, tagline: 'คุ้มค่าสำหรับใช้งานประจำ', recommended: true },
  { id: 'L', name: 'L', amountBaht: 269, days: 90, tagline: 'เหมาะสำหรับใช้งานต่อเนื่อง', recommended: false },
];

/** Limits for admin edits. 20 baht is the smallest PromptPay charge Omise accepts. */
export const PASS_PACKAGE_LIMITS = { minBaht: 20, maxBaht: 10000, maxDays: 365 };

export const PASS_RULES = {
  trialDays: 14, // counted from passengers.created_at, so it can never be claimed twice
  freeRidesPerMonth: 2, // without a pass, Bangkok calendar month; cancelled / unmatched rides do not count
  maxScheduledRides: 3,
  cancelLimit: 5,
  cancelWindowMinutes: 60,
  pointsPerDay: 3, // points -> days, see pointsToDays
  remindHoursBefore: 48,
  referralDays: 3, // default reward per invited passenger; admins can change it
};

/** Passes are how passengers pay. PASSENGER_PASS_ENABLED=false is the way back to points per ride. */
export const passengerPassEnabled = () => process.env.PASSENGER_PASS_ENABLED !== 'false';

/** Days an inviter earns per new passenger: the admin setting, otherwise PASS_RULES.referralDays. */
export async function readReferralDays(redis: { get(key: string): Promise<string | null> }): Promise<number> {
  const days = await redis.get('config:referral_days');
  if (days === null || days === undefined) return PASS_RULES.referralDays;
  return Math.max(0, parseInt(days, 10) || 0);
}

/**
 * The first conversion rounds up, as promised to holders of old points. Later ones (referral / share rewards)
 * use whole days only and keep the rest, otherwise every single point could be turned into a full day.
 */
export function pointsToDays(points: number, convertedBefore: boolean): { days: number; pointsUsed: number } {
  if (!(points > 0)) return { days: 0, pointsUsed: 0 };
  if (!convertedBefore) return { days: Math.ceil(points / PASS_RULES.pointsPerDay), pointsUsed: points };
  const days = Math.floor(points / PASS_RULES.pointsPerDay);
  return { days, pointsUsed: days * PASS_RULES.pointsPerDay };
}
