import { randomUUID } from 'crypto';

/** A passenger's own invite code, e.g. P-3F9A1C. */
export const newReferralCode = () => `P-${randomUUID().toUpperCase().slice(0, 6)}`;
