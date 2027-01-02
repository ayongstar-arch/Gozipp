import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * PDPA consent records (Thai Personal Data Protection Act).
 * One row per consent type per registration attempt; verified_at is set once the
 * phone number is proven by OTP. Document versions come from env so a policy
 * change can be tracked: CONSENT_TERMS_VERSION, CONSENT_PRIVACY_VERSION.
 * CONSENT_REQUIRED=false turns enforcement off (not recommended in production).
 */
export type QueryFn = (sql: string, params?: any[]) => Promise<any>;
export interface ConsentInput {
  acceptTerms?: boolean;
  marketingOptIn?: boolean;
  /** PDPA purpose: driver location data used for aggregated traffic analysis. */
  trafficAnalysisOptIn?: boolean;
  role?: 'PASSENGER' | 'DRIVER' | string;
  ip?: string;
  userAgent?: string;
  source?: string;
}

const logger = new Logger('Consent');
let tableReady = false;

export const consentRequired = () => process.env.CONSENT_REQUIRED !== 'false';
const termsVersion = () => process.env.CONSENT_TERMS_VERSION || '2027-01-02';
const privacyVersion = () => process.env.CONSENT_PRIVACY_VERSION || '2027-01-02';

export async function ensureConsentTable(query: QueryFn): Promise<void> {
  if (tableReady) return;
  await query(`CREATE TABLE IF NOT EXISTS user_consents (
    id BIGSERIAL PRIMARY KEY,
    phone VARCHAR(20) NOT NULL,
    user_type VARCHAR(20) NOT NULL,
    consent_type VARCHAR(30) NOT NULL,
    document_version VARCHAR(40),
    granted BOOLEAN NOT NULL,
    ip_address VARCHAR(64),
    user_agent VARCHAR(200),
    source VARCHAR(30),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_at TIMESTAMPTZ
  )`);
  await query(`CREATE INDEX IF NOT EXISTS idx_user_consents_phone ON user_consents (phone)`);
  tableReady = true;
}

/** Throws 400 when the user has not accepted the terms and privacy policy. */
export function assertConsent(input: ConsentInput): void {
  if (consentRequired() && input.acceptTerms !== true) {
    throw new BadRequestException('กรุณายอมรับข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัวก่อนสมัครสมาชิก');
  }
}

/** Writes consent rows. Fails closed: no record, no registration. */
export async function recordConsent(query: QueryFn, phone: string, input: ConsentInput, verified = false): Promise<void> {
  if (input.acceptTerms !== true) return;
  const role = input.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER';
  const rows: Array<[string, string | null, boolean]> = [
    ['TERMS', termsVersion(), true],
    ['PRIVACY', privacyVersion(), true],
    ['MARKETING', privacyVersion(), input.marketingOptIn === true],
  ];
  if (role === 'DRIVER') {
    rows.push(['DRIVER_DOCUMENTS', privacyVersion(), true]);
    // Explicit grant/deny record for the traffic-analysis purpose (PDPA).
    rows.push(['TRAFFIC_ANALYSIS', privacyVersion(), input.trafficAnalysisOptIn === true]);
  }
  try {
    await ensureConsentTable(query);
    for (const [type, version, granted] of rows) {
      await query(
        `INSERT INTO user_consents (phone, user_type, consent_type, document_version, granted, ip_address, user_agent, source, verified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${verified ? 'NOW()' : 'NULL'})`,
        [phone, role, type, version, granted, input.ip || null, (input.userAgent || '').slice(0, 200) || null, input.source || 'OTP'],
      );
    }
  } catch (err: any) {
    logger.error(`Consent record failed for ${phone}: ${err?.message || err}`);
    throw new ServiceUnavailableException('ไม่สามารถบันทึกความยินยอมได้ กรุณาลองใหม่');
  }
}

/** Asked for on its own, at the moment of use, and can be withdrawn. Never part of registration. */
export type OptionalConsent = 'LIVE_LOCATION';

/** Records that a signed-in user gave or withdrew an optional consent. Fails closed, like registration. */
export async function setOptionalConsent(
  query: QueryFn,
  phone: string,
  type: OptionalConsent,
  granted: boolean,
  role: 'PASSENGER' | 'DRIVER' = 'PASSENGER',
): Promise<void> {
  await ensureConsentTable(query);
  await query(
    `INSERT INTO user_consents (phone, user_type, consent_type, document_version, granted, source, verified_at)
     VALUES ($1, $2, $3, $4, $5, 'APP', NOW())`,
    [phone, role, type, privacyVersion(), granted],
  );
}

/** True when the latest answer is yes and it was given for the current privacy policy. */
export async function hasOptionalConsent(
  query: QueryFn,
  phone: string,
  type: OptionalConsent,
  role: 'PASSENGER' | 'DRIVER' = 'PASSENGER',
): Promise<boolean> {
  await ensureConsentTable(query);
  const [last] = await query(
    `SELECT granted, document_version FROM user_consents
      WHERE phone = $1 AND user_type = $2 AND consent_type = $3 ORDER BY id DESC LIMIT 1`,
    [phone, role, type],
  );
  return last?.granted === true && last.document_version === privacyVersion();
}

/** Marks pending consent rows as proven by OTP. Never throws. */
export async function markConsentVerified(query: QueryFn, phone: string): Promise<void> {
  try {
    await ensureConsentTable(query);
    await query(`UPDATE user_consents SET verified_at = NOW() WHERE phone = $1 AND verified_at IS NULL`, [phone]);
  } catch (err: any) {
    logger.warn(`Consent verify mark failed for ${phone}: ${err?.message || err}`);
  }
}
