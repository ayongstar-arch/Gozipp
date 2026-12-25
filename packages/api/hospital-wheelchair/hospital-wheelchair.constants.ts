import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

export const HOSPITAL_SERVICE_MODES = [
  'STAFF_ONLY',
  'WHEELCHAIR_AND_STAFF',
  'PERSONAL_CHAIR_ASSIST',
] as const;
export type HospitalServiceMode = (typeof HOSPITAL_SERVICE_MODES)[number];

export const HOSPITAL_WHEELCHAIR_TYPES = [
  'STANDARD',
  'BARIATRIC',
  'RECLINING',
  'OXYGEN_EQUIPPED',
] as const;
export type HospitalWheelchairType = (typeof HOSPITAL_WHEELCHAIR_TYPES)[number];

export const HOSPITAL_ASSET_STATUSES = [
  'AVAILABLE',
  'IN_USE',
  'MAINTENANCE',
  'RETIRED',
] as const;
export type HospitalAssetStatus = (typeof HOSPITAL_ASSET_STATUSES)[number];

export const HOSPITAL_STAFF_STATUSES = [
  'PENDING',
  'ACTIVE',
  'SUSPENDED',
  'INACTIVE',
] as const;
export type HospitalStaffStatus = (typeof HOSPITAL_STAFF_STATUSES)[number];

export const HOSPITAL_PRIORITIES = ['NORMAL', 'URGENT'] as const;
export type HospitalPriority = (typeof HOSPITAL_PRIORITIES)[number];

export const HOSPITAL_CHANNELS = ['QR_WEB', 'LINE_MINI', 'STAFF_DESK'] as const;
export type HospitalChannel = (typeof HOSPITAL_CHANNELS)[number];

export const HOSPITAL_STAFF_ROLES = [
  'WHEELCHAIR_STAFF',
  'SENIOR_PORTER',
  'EMERGENCY_SUPPORT_EXCLUDED',
] as const;
export type HospitalStaffRole = (typeof HOSPITAL_STAFF_ROLES)[number];

export const HOSPITAL_REQUEST_STATUSES = [
  'REQUESTED',
  'SEARCHING_STAFF',
  'OFFERED',
  'ACCEPTED',
  'STAFF_EN_ROUTE',
  'STAFF_ARRIVED',
  'PATIENT_CONFIRMED',
  'IN_SERVICE',
  'COMPLETED',
  'NO_STAFF_AVAILABLE',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'NEEDS_SUPERVISOR',
  'SAFETY_HOLD',
] as const;
export type HospitalRequestStatus = (typeof HOSPITAL_REQUEST_STATUSES)[number];

export const HOSPITAL_TERMINAL_STATUSES = new Set<HospitalRequestStatus>([
  'COMPLETED',
  'CANCELLED',
]);

export const HOSPITAL_ALLOWED_STAFF_TRANSITIONS: Record<string, HospitalRequestStatus[]> = {
  ACCEPTED: ['STAFF_EN_ROUTE', 'SAFETY_HOLD'],
  STAFF_EN_ROUTE: ['STAFF_ARRIVED', 'SAFETY_HOLD'],
  STAFF_ARRIVED: ['PATIENT_CONFIRMED', 'SAFETY_HOLD'],
  PATIENT_CONFIRMED: ['IN_SERVICE', 'SAFETY_HOLD'],
  IN_SERVICE: ['COMPLETED', 'SAFETY_HOLD'],
};

export const HOSPITAL_OFFER_TIMEOUT_SECONDS = 20;
export const HOSPITAL_MAX_OFFER_CANDIDATES = 3;
export const HOSPITAL_DEFAULT_ZONE_SLA_SECONDS = 300;
export const HOSPITAL_RETENTION_DAYS = Math.max(
  30,
  Math.min(3650, parseInt(process.env.HOSPITAL_RETENTION_DAYS || '90', 10) || 90),
);

export const HOSPITAL_OFFER_DECISIONS = ['ACCEPT', 'REJECT'] as const;
export type HospitalOfferDecision = (typeof HOSPITAL_OFFER_DECISIONS)[number];

export const HOSPITAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HospitalOrgRequest {
  tenant?: { organizationId?: string };
  user?: { id?: string; role?: string };
}

export interface HospitalStaffRequest extends HospitalOrgRequest {
  hospitalStaff?: {
    id?: string;
    employee_code?: string;
    status?: string;
  };
}

export function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === '23505',
  );
}

export function formatUnknownError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const HOSPITAL_EMERGENCY_NOTICE = {
  emergencyCallNumber: '1669',
  messageTh:
    'หากมีอาการฉุกเฉินทางการแพทย์ กรุณาติดต่อเจ้าหน้าที่/จุดฉุกเฉินโรงพยาบาลทันที หรือโทร 1669 — บริการนี้สำหรับการเคลื่อนย้ายด้วยรถเข็นเท่านั้น',
  messageEn:
    'For medical emergencies, please alert nearby hospital staff immediately or call 1669. GOZIPP Wheelchair Service does not replace emergency clinical response.',
} as const;

export const hospitalRedisKeys = {
  onlineZoneSet: (orgId: string, zoneId: string) =>
    `hospital:${orgId}:staff:online:${zoneId}`,
  staffHeartbeat: (orgId: string, staffId: string) =>
    `hospital:${orgId}:staff:heartbeat:${staffId}`,
  dispatchLock: (orgId: string, requestId: string) =>
    `hospital:${orgId}:dispatch:lock:${requestId}`,
  offerExpiringZset: (orgId: string) =>
    `hospital:${orgId}:offer:expiring`,
  staffMetrics: (orgId: string, staffId: string) =>
    `hospital:${orgId}:staff:metrics:${staffId}`,
  activeOfferOrgsSet: 'hospital:index:active_offer_orgs',
} as const;

export function hashOpaqueToken(raw: string): string {
  return createHash('sha256').update(String(raw || '').trim()).digest('hex');
}

export function generateOpaqueToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Production requires a dedicated HOSPITAL_PII_KEY (>= 32 chars). It must never fall back to
 * the published dev constant, and must not reuse JWT_SECRET / WALLET_SECRET: rotating those
 * would make every stored patient phone undecryptable. Throwing here fails only the hospital
 * request that needs encryption; MOTO/TAXI keep running.
 */
function resolvePiiKey(): Buffer {
  const dedicated = (process.env.HOSPITAL_PII_KEY || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (dedicated.length < 32) {
      throw new Error('HOSPITAL_PII_KEY (>= 32 chars) is required in production');
    }
    return createHash('sha256').update(dedicated).digest();
  }
  const secret =
    dedicated ||
    process.env.WALLET_SECRET ||
    process.env.JWT_SECRET ||
    'gozipp-hospital-dev-pii-key-do-not-use-in-prod';
  return createHash('sha256').update(secret).digest();
}

/** True when patient-phone encryption can run in this environment (used by boot checks). */
export function isHospitalPiiKeyConfigured(): boolean {
  try {
    resolvePiiKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptPatientPhone(phone?: string | null): string | null {
  const clean = typeof phone === 'string' ? phone.trim() : '';
  if (!clean) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', resolvePiiKey(), iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPatientPhone(payload?: string | null): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      resolvePiiKey(),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

export function maskPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const clean = phone.trim();
  if (clean.length < 7) return '***';
  return `${clean.slice(0, 3)}-XXX-${clean.slice(-4)}`;
}
