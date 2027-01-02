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

export const MAX_TRIAL_DAYS = 365;

export const PASS_RULES = {
  // Until an admin sets another length (pass_trial_rules). Counted from passengers.created_at, so never claimed twice.
  trialDays: 14,
  freeRidesPerMonth: 2, // without a pass, Bangkok calendar month; cancelled / unmatched rides do not count
  maxScheduledRides: 3,
  cancelLimit: 5,
  cancelWindowMinutes: 60,
  pointsPerDay: 3, // normal points -> days rate, used when no admin promotion is running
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

/** Points an inviter earns per new passenger on top of the days. Off until an admin sets it. */
export async function readReferralBonusPoints(redis: { get(key: string): Promise<string | null> }): Promise<number> {
  return Math.max(0, parseInt((await redis.get('config:referral_bonus_points')) ?? '0', 10) || 0);
}

/** Points a driver earns per new passenger they brought. Off until an admin sets it. */
export async function readDriverReferralPoints(redis: { get(key: string): Promise<string | null> }): Promise<number> {
  return Math.max(0, parseInt((await redis.get('config:driver_referral_points')) ?? '0', 10) || 0);
}

/** How points are exchanged: every `points` points give `days` days. */
export interface PointRate {
  points: number;
  days: number;
}

export const MAX_DAYS_PER_REDEEM = 365;

/** Days for exactly this many points, or null when they are not a whole number of steps. */
export function daysForPoints(points: number, rate: PointRate): number | null {
  if (!Number.isInteger(points) || points <= 0 || points % rate.points !== 0) return null;
  return (points / rate.points) * rate.days;
}
