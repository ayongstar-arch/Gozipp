import * as crypto from 'crypto';

/**
 * Minimal Omise (Opn Payments) client for PromptPay top-ups.
 * Env: PAYMENT_PROVIDER=OMISE, OMISE_SECRET_KEY (skey_...), OMISE_WEBHOOK_SECRET (base64, from
 * Dashboard > Webhooks > Roll secret), OMISE_PROMPTPAY_EXPIRE_MINUTES (default 30).
 * Docs: https://docs.omise.co/promptpay , https://docs.omise.co/api-webhooks
 */
const API = 'https://api.omise.co';

export interface OmiseCharge {
  id: string;
  object: 'charge';
  amount: number; // satang
  currency: string;
  status: 'pending' | 'successful' | 'failed' | 'expired' | 'reversed' | string;
  paid: boolean;
  metadata?: Record<string, string>;
  source?: { scannable_code?: { image?: { download_uri?: string } } };
  expires_at?: string;
  failure_code?: string | null;
}

export const omiseEnabled = () =>
  (process.env.PAYMENT_PROVIDER || '').toUpperCase() === 'OMISE' && !!process.env.OMISE_SECRET_KEY;

async function call<T>(method: 'GET' | 'POST', path: string, form?: Record<string, string>): Promise<T> {
  const key = process.env.OMISE_SECRET_KEY || '';
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.object === 'error') {
    throw new Error(`Omise ${method} ${path} failed: ${data?.code || res.status} ${data?.message || ''}`.trim());
  }
  return data as T;
}

/** Creates a PromptPay charge; the customer pays by scanning the returned QR image. */
export async function createPromptPayCharge(p: { amountBaht: number; paymentRef: string; passengerId: string }) {
  const minutes = parseInt(process.env.OMISE_PROMPTPAY_EXPIRE_MINUTES || '30', 10) || 30;
  const charge = await call<OmiseCharge>('POST', '/charges', {
    amount: String(Math.round(p.amountBaht * 100)),
    currency: 'thb',
    'source[type]': 'promptpay',
    expires_at: new Date(Date.now() + minutes * 60000).toISOString(),
    'metadata[payment_ref]': p.paymentRef,
    'metadata[passenger_id]': p.passengerId,
  });
  return {
    chargeId: charge.id,
    qrImageUrl: charge.source?.scannable_code?.image?.download_uri || null,
    expiresAt: charge.expires_at || null,
  };
}

export const retrieveCharge = (chargeId: string) => {
  if (!/^chrg_[A-Za-z0-9_]+$/.test(chargeId)) throw new Error('invalid charge id');
  return call<OmiseCharge>('GET', `/charges/${chargeId}`);
};

/**
 * Verifies Omise-Signature: hex HMAC-SHA256 over "<timestamp>.<raw body>" with the base64-decoded
 * webhook secret. During secret rotation the header holds two comma-separated signatures.
 */
export function verifyOmiseWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  secretBase64 = process.env.OMISE_WEBHOOK_SECRET || '',
  toleranceSeconds = 300,
): boolean {
  if (!rawBody || !signatureHeader || !timestampHeader || !secretBase64) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSeconds) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expected = crypto
    .createHmac('sha256', Buffer.from(secretBase64, 'base64'))
    .update(Buffer.concat([Buffer.from(`${timestampHeader}.`, 'utf8'), body]))
    .digest();
  return signatureHeader.split(',').some((candidate) => {
    const sig = candidate.trim();
    if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), expected);
  });
}
