import * as crypto from 'crypto';

/**
 * Minimal Stripe client for PromptPay payments (GOZIPP Pass).
 * Env: PAYMENT_PROVIDER=STRIPE, STRIPE_SECRET_KEY (sk_... or rk_...), STRIPE_WEBHOOK_SECRET (whsec_...),
 * STRIPE_BILLING_EMAIL (a GOZIPP mailbox), STRIPE_PROMPTPAY_EXPIRE_MINUTES (default 30).
 * Docs: https://docs.stripe.com/payments/promptpay , https://docs.stripe.com/refunds
 */
const API = 'https://api.stripe.com/v1';
const API_VERSION = '2026-09-30.endive';

/** What the passenger's banking app shows as the receiver; PromptPay ignores custom descriptors. */
export const STRIPE_PAYEE_NAME = 'STRIPE PAYMENTS (THAILAND) LTD';

export interface StripePaymentIntent {
  id: string;
  object: 'payment_intent';
  amount: number; // satang
  amount_received: number;
  currency: string;
  status: 'requires_payment_method' | 'requires_confirmation' | 'requires_action' | 'processing' | 'succeeded' | 'canceled' | string;
  metadata?: Record<string, string>;
  next_action?: { promptpay_display_qr_code?: { data?: string } } | null;
}

export interface StripeRefund {
  id: string;
  object: 'refund';
  amount: number; // satang
  status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled' | string;
  payment_intent: string | null;
}

/** `definite` means Stripe answered and refused, so nothing happened; otherwise the outcome is unknown. */
export class StripeError extends Error {
  constructor(message: string, readonly definite: boolean, readonly reason = '') {
    super(message);
  }
}

const secretKey = () => (process.env.STRIPE_SECRET_KEY || '').trim();
const isTestKey = (key: string) => /^(sk|rk)_test_/.test(key);

export const stripeSelected = () => (process.env.PAYMENT_PROVIDER || '').trim().toUpperCase() === 'STRIPE';

/**
 * Anyone can "pay" a test-mode QR without money, so a test key must never sell real days:
 * production ignores it unless STRIPE_ALLOW_TEST_KEY=true (a staging server).
 */
export function stripeKeyUsable(): boolean {
  const key = secretKey();
  if (!/^(sk|rk)_(test|live)_/.test(key)) return false;
  return !isTestKey(key) || process.env.NODE_ENV !== 'production' || process.env.STRIPE_ALLOW_TEST_KEY === 'true';
}

/** True when new payments may be created. Payments already made only need stripeKeyUsable(). */
export const stripeEnabled = () => stripeSelected() && stripeKeyUsable() && !!process.env.STRIPE_BILLING_EMAIL;

export const stripeExpireMinutes = () => Math.max(5, parseInt(process.env.STRIPE_PROMPTPAY_EXPIRE_MINUTES || '30', 10) || 30);

async function call<T>(method: 'GET' | 'POST', path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<T> {
  if (!stripeKeyUsable()) throw new StripeError('Stripe key is missing or not allowed here', true);
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      'Stripe-Version': API_VERSION,
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data) {
    const e = data?.error;
    // 409 (same key still running), 429 and 5xx say nothing about whether the request took effect.
    const definite = res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 429;
    throw new StripeError(`Stripe ${method} ${path.split('?')[0]} failed: ${e?.code || e?.type || res.status} ${e?.message || ''}`.trim(), definite, e?.message || '');
  }
  return data as T;
}

const checkId = (id: string, prefix: string) => {
  if (!new RegExp(`^(?:${prefix})_[A-Za-z0-9_]+$`).test(id)) throw new StripeError(`invalid ${prefix} id`, true);
  return id;
};

/** Creates and confirms a PromptPay payment; the returned text is what the QR must contain. */
export async function createStripePromptPay(p: { amountBaht: number; paymentRef: string; passengerId: string }) {
  const intent = await call<StripePaymentIntent>('POST', '/payment_intents', {
    amount: String(Math.round(p.amountBaht * 100)),
    currency: 'thb',
    confirm: 'true',
    'allowed_payment_method_types[]': 'promptpay',
    'payment_method_data[type]': 'promptpay',
    // Required by Stripe. Passengers sign up by phone, so this is our mailbox; a refund uses the customer's own address.
    'payment_method_data[billing_details][email]': process.env.STRIPE_BILLING_EMAIL || '',
    description: `GOZIPP ${p.paymentRef}`,
    'metadata[payment_ref]': p.paymentRef,
    'metadata[passenger_id]': p.passengerId,
  }, `pay-${p.paymentRef}`);
  return {
    intentId: intent.id,
    qrData: intent.next_action?.promptpay_display_qr_code?.data || null,
    expiresAt: new Date(Date.now() + stripeExpireMinutes() * 60_000).toISOString(),
  };
}

// async, so that a malformed id rejects like any other failure
export const retrieveStripeIntent = async (id: string) =>
  call<StripePaymentIntent>('GET', `/payment_intents/${checkId(id, 'pi')}`);

/** Closes an unpaid QR. Stripe refuses when it was paid a moment ago, which is what makes expiry safe. */
export const cancelStripeIntent = async (id: string) =>
  call<StripePaymentIntent>('POST', `/payment_intents/${checkId(id, 'pi')}/cancel`, {});

export const retrieveStripeRefund = async (id: string) => call<StripeRefund>('GET', `/refunds/${checkId(id, 're|pyr')}`);

/**
 * Refunds a payment in full, once: a refund that is already running or done is returned instead.
 * The key changes after a failed refund or a corrected address; Stripe never refunds more than was paid.
 * Stripe emails `email` to ask for the bank account, because PromptPay has no native refund.
 */
export async function refundStripeIntent(p: { intentId: string; paymentRef: string; email: string }): Promise<StripeRefund> {
  const intentId = checkId(p.intentId, 'pi');
  const { data } = await call<{ data: StripeRefund[] }>('GET', `/refunds?payment_intent=${intentId}&limit=100`);
  const live = data.find((r) => r.status !== 'failed' && r.status !== 'canceled');
  if (live) return live;
  return call<StripeRefund>('POST', '/refunds', {
    payment_intent: intentId,
    reason: 'requested_by_customer',
    instructions_email: p.email,
    'metadata[payment_ref]': p.paymentRef,
  }, `refund-${p.paymentRef}-${data.length}-${crypto.createHash('sha256').update(p.email).digest('hex').slice(0, 12)}`);
}

interface StripePayout {
  id: string;
  amount: number; // satang
  currency: string;
  status: 'pending' | 'in_transit' | 'paid' | 'failed' | 'canceled' | string;
  arrival_date: number;
  failure_message?: string | null;
  destination?: { bank_name?: string | null; last4?: string | null } | string | null;
}

/** Read-only view of our own Stripe balance and the latest transfers to our bank (THB). */
export async function stripeMoneyOverview() {
  type Funds = Array<{ amount: number; currency: string }>;
  const [balance, payouts] = await Promise.all([
    call<{ available: Funds; pending: Funds }>('GET', '/balance'),
    call<{ data: StripePayout[] }>('GET', '/payouts?limit=10&expand[]=data.destination'),
  ]);
  const baht = (funds: Funds) => funds.filter((f) => f.currency === 'thb').reduce((sum, f) => sum + f.amount, 0) / 100;
  return {
    testMode: isTestKey(secretKey()),
    availableBaht: baht(balance.available),
    pendingBaht: baht(balance.pending),
    payouts: payouts.data.filter((p) => p.currency === 'thb').map((p) => {
      const bank = p.destination && typeof p.destination === 'object' ? p.destination : null;
      return {
        id: p.id,
        amountBaht: p.amount / 100,
        status: p.status,
        arrivalDate: new Date(p.arrival_date * 1000).toISOString(),
        bankName: bank?.bank_name || null,
        bankLast4: bank?.last4 || null,
        failureMessage: p.failure_message || null,
      };
    }),
  };
}

/** Verifies Stripe-Signature ("t=...,v1=..."): hex HMAC-SHA256 over "<t>.<raw body>" with the whsec_ secret. */
export function verifyStripeWebhookSignature(
  rawBody: Buffer | string | undefined,
  header: string | undefined,
  secret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim(),
  toleranceSeconds = 300,
): boolean {
  if (!rawBody || !header || !secret) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1] || '';
  if (!/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), body])).digest();
  return parts.some(([k, sig]) =>
    k === 'v1' && /^[0-9a-f]{64}$/i.test(sig || '') && crypto.timingSafeEqual(Buffer.from(sig, 'hex'), expected));
}
