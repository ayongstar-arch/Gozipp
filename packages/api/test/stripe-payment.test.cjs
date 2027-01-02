// Stripe PromptPay for GOZIPP Pass. Stripe itself is a small in-memory fake; the database tests run only against
// a throwaway, empty PostgreSQL given in STRIPE_TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
require('reflect-metadata');
const { validateSync } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { AdminPaymentRefundDto } = require('../dist/dtos.js');
const { CreditService } = require('../dist/credit.service.js');
const { PassengerPassService } = require('../dist/passenger-pass.service.js');
const { DatabaseMigrationService } = require('../dist/database/database-migration.service.js');
const stripe = require('../dist/payments/stripe.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const DB = process.env.STRIPE_TEST_DATABASE_URL;
const db = (name, fn) => test(name, { skip: DB ? false : 'STRIPE_TEST_DATABASE_URL not set' }, fn);
Object.assign(process.env, {
  PASSENGER_PASS_ENABLED: 'true', PAYMENT_PROVIDER: 'STRIPE', STRIPE_SECRET_KEY: 'sk_test_x',
  STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_BILLING_EMAIL: 'billing@example.com',
});

// --- fake Stripe ---
const intents = new Map();
const refunds = new Map();
const byKey = new Map();
let outage = null; // (method, path) => 'lost' (done, answer lost) | number (HTTP error, nothing done) | undefined
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  const { pathname, searchParams } = new URL(String(url));
  assert.equal(new URL(String(url)).host, 'api.stripe.com');
  assert.equal(init.headers.Authorization, 'Bearer sk_test_x');
  const path = pathname.replace('/v1', '');
  const form = Object.fromEntries(new URLSearchParams(init.body || ''));
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const trouble = outage?.(init.method, path);
  if (typeof trouble === 'number') return reply(trouble, { error: { code: 'x', message: 'refused' } });
  const key = init.headers['Idempotency-Key'];
  const run = () => {
    if (init.method === 'POST' && path === '/payment_intents') {
      assert.equal(form['payment_method_data[billing_details][email]'], 'billing@example.com');
      assert.equal(form['allowed_payment_method_types[]'], 'promptpay');
      assert.equal(form['payment_method_types[]'], undefined); // Stripe refuses the old name
      const i = {
        id: `pi_${randomUUID().replace(/-/g, '')}`, object: 'payment_intent', amount: +form.amount, amount_received: 0, currency: form.currency,
        status: 'requires_action', metadata: { payment_ref: form['metadata[payment_ref]'] },
        next_action: { promptpay_display_qr_code: { data: 'https://example.com/test-qr' } },
      };
      intents.set(i.id, i);
      return reply(200, i);
    }
    if (path === '/balance') return reply(200, { available: [{ amount: 12345, currency: 'thb' }, { amount: 999, currency: 'usd' }], pending: [{ amount: -50, currency: 'thb' }] });
    if (path === '/payouts') {
      assert.equal(init.method, 'GET'); // the admin page must never start a transfer
      return reply(200, { data: [
        { id: 'po_1', amount: 5000, currency: 'thb', status: 'paid', arrival_date: 1798848000, destination: { bank_name: 'TEST BANK', last4: '6789', routing_number: 'hidden' } },
        { id: 'po_2', amount: 700, currency: 'thb', status: 'failed', arrival_date: 1798848000, destination: 'ba_1', failure_message: 'closed' },
        { id: 'po_3', amount: 1, currency: 'usd', status: 'paid', arrival_date: 1798848000, destination: null },
      ] });
    }
    const [, kind, id, action] = path.split('/');
    if (kind === 'payment_intents') {
      const i = intents.get(id);
      if (action === 'cancel') {
        if (i.status !== 'requires_action') return reply(400, { error: { code: 'payment_intent_unexpected_state' } });
        i.status = 'canceled';
      }
      return reply(200, { ...i });
    }
    if (init.method === 'GET' && id) return reply(200, { ...refunds.get(id) });
    if (init.method === 'GET') return reply(200, { data: [...refunds.values()].filter((r) => r.payment_intent === searchParams.get('payment_intent')) });
    const r = { id: `re_${randomUUID().replace(/-/g, '')}`, object: 'refund', amount: intents.get(form.payment_intent).amount, status: 'requires_action', payment_intent: form.payment_intent, email: form.instructions_email };
    refunds.set(r.id, r);
    return reply(200, r);
  };
  const res = key && byKey.has(key) ? byKey.get(key) : run();
  if (key) byKey.set(key, res);
  if (trouble === 'lost') throw new Error('socket hang up');
  return res;
};
const during = async (fault, fn) => { outage = fault; try { return await fn(); } finally { outage = null; } };
const sign = (body, secret = 'whsec_test', t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const status = (code, re = /./) => (e) => e.getStatus?.() === code && re.test(e.message);

const withEnv = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
};

// --- no database ---
test('webhook signature: only an untouched body, the right secret and a recent time pass', () => {
  const body = '{"a":1}';
  const old = Math.floor(Date.now() / 1000) - 600;
  assert.ok(stripe.verifyStripeWebhookSignature(Buffer.from(body), sign(body)));
  assert.ok(stripe.verifyStripeWebhookSignature(body, `${sign(body)},v1=${'0'.repeat(64)}`)); // secret rotation
  for (const [b, h] of [['{"a":2}', sign(body)], [body, sign(body, 'whsec_other')], [body, sign(body, 'whsec_test', old)],
    [body, sign(body).replace('v1=', 'v0=')], [body, 'junk'], [body, ''], [undefined, sign(body)]]) {
    assert.equal(stripe.verifyStripeWebhookSignature(b, h), false);
  }
  assert.equal(stripe.verifyStripeWebhookSignature(body, sign(body, ''), ''), false); // no secret configured
});

test('a test key never sells in production unless a staging server allows it', async () => {
  assert.equal(stripe.stripeEnabled(), true);
  await withEnv({ NODE_ENV: 'production' }, () => assert.equal(stripe.stripeEnabled(), false));
  await withEnv({ NODE_ENV: 'production', STRIPE_ALLOW_TEST_KEY: 'true' }, () => assert.equal(stripe.stripeEnabled(), true));
  await withEnv({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_live_x' }, () => assert.equal(stripe.stripeEnabled(), true));
  for (const STRIPE_SECRET_KEY of ['', 'pk_live_x', 'whsec_x']) await withEnv({ STRIPE_SECRET_KEY }, () => assert.equal(stripe.stripeEnabled(), false));
});

test('the refund form needs a real email and a reason', () => {
  const errs = (o) => validateSync(plainToInstance(AdminPaymentRefundDto, o), { whitelist: true, forbidNonWhitelisted: true }).length;
  assert.equal(errs({ email: 'a@example.com', reason: 'x' }), 0);
  for (const bad of [{ email: 'a', reason: 'x' }, { email: 'a@example.com' }, { email: 'a@example.com', reason: 'x', amount: 1 }]) assert.ok(errs(bad));
});

test('the finance overview shows THB only, and never more of the bank account than its last digits', async () => {
  const svc = Object.assign(Object.create(CreditService.prototype), { logger: quiet });
  const o = await svc.stripeOverview();
  assert.deepEqual([o.connected, o.testMode, o.availableBaht, o.pendingBaht], [true, true, 123.45, -0.5]);
  assert.deepEqual(o.payouts.map((p) => [p.id, p.amountBaht, p.status, p.bankLast4, p.failureMessage]),
    [['po_1', 50, 'paid', '6789', null], ['po_2', 7, 'failed', null, 'closed']]);
  assert.ok(!JSON.stringify(o).includes('hidden'));
  await withEnv({ STRIPE_SECRET_KEY: '' }, async () => assert.deepEqual(await svc.stripeOverview(), { connected: false }));
  for (const fault of [403, 500, 'lost']) await during(() => fault, () => assert.rejects(svc.stripeOverview(), status(503)));
});

test('only finance and super admins may open the Stripe overview', () => {
  const { AdminController } = require('../dist/admin.controller.js');
  const { ROLES_KEY } = require('../dist/common/guards.js');
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY || 'roles', AdminController.prototype.getStripeMoney), ['FINANCE', 'SUPER_ADMIN']);
});

// --- database ---
let ds, passes, credits;
test.before(async () => {
  if (!DB) return;
  const { DataSource } = require('typeorm');
  ds = await new DataSource({ type: 'postgres', url: DB }).initialize();
  await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await ds.query(`
    CREATE TYPE trip_status AS ENUM ('SEARCHING','ACCEPTED','DRIVER_ARRIVED','IN_PROGRESS','COMPLETED','CANCELLED','TIMEOUT_NO_DRIVER','SCHEDULED');
    CREATE TABLE passengers (id UUID PRIMARY KEY, name TEXT, phone TEXT, points_balance NUMERIC(10,2) NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE trips (id UUID PRIMARY KEY, passenger_id UUID, status trip_status NOT NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), scheduled_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, cancel_reason TEXT);
    CREATE TABLE wallet (passenger_id UUID PRIMARY KEY, point_balance NUMERIC(10,2) NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT NOW());`);
  const m = Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: quiet });
  await m.onModuleInit();
  passes = new PassengerPassService(ds);
  passes.logger = quiet;
  credits = Object.assign(Object.create(CreditService.prototype), {
    dataSource: ds, logger: quiet, txSecret: 't', paymentProvider: 'STRIPE', paymentWebhookSecret: 'w',
    configService: { get: () => undefined }, promotionService: { evaluateTopup: () => ({ bonus: 0 }) },
  });
});
test.after(async () => { global.fetch = realFetch; await ds?.destroy(); });

const newPassenger = async () => {
  const id = randomUUID();
  await ds.query(`INSERT INTO passengers (id, created_at) VALUES ($1, NOW() - INTERVAL '40 days')`, [id]); // trial is over
  return id;
};
const days = async (p) => (await passes.getStatus(p)).daysLeft;
const row = async (ref) => (await ds.query(`SELECT * FROM payment_transactions WHERE payment_ref = $1`, [ref]))[0];
const buy = async (p, pkg = 'S', key) => {
  const b = await credits.requestPassPurchase(p, pkg, key);
  return { ...b, intent: intents.get((await row(b.paymentRef)).provider_payload.intentId) };
};
const pay = (i, satang = i.amount) => Object.assign(i, { status: 'succeeded', amount_received: satang });
const hook = (type, object) => {
  const body = JSON.stringify({ type, data: { object } });
  return credits.handleStripeWebhook(Buffer.from(body), sign(body));
};
const paid = async (pkg = 'S') => {
  const p = await newPassenger();
  const b = await buy(p, pkg);
  await hook('payment_intent.succeeded', pay(b.intent));
  return { p, ...b };
};
const refund = (b, email = 'customer@example.com') => credits.adminRefundPayment({ paymentRef: b.paymentRef, email, reason: 'ทดสอบ', adminActor: 'fin' });
const refundsOf = (b) => [...refunds.values()].filter((r) => r.payment_intent === b.intent.id);

db('buying shows a QR, the Stripe receiver name and an end time; nothing is delivered yet', async () => {
  const p = await newPassenger();
  const b = await buy(p, 'S', 'key-1');
  assert.match(b.qrImageUrl, /^data:image\/png;base64,/);
  assert.equal(b.payeeName, 'STRIPE PAYMENTS (THAILAND) LTD');
  assert.ok(new Date(b.expiresAt) > new Date());
  assert.deepEqual([b.amount, b.intent.amount, b.passDays, await days(p)], [50, 5000, 14, 0]);
  const again = await buy(p, 'S', 'key-1'); // the same request repeated gets the same QR, not a second charge
  assert.deepEqual([again.paymentRef, again.qrImageUrl, again.payeeName], [b.paymentRef, b.qrImageUrl, b.payeeName]);
});

db('repeated and parallel confirmations add the days once', async () => {
  const p = await newPassenger();
  const b = await buy(p);
  pay(b.intent);
  await Promise.all([hook('payment_intent.succeeded', b.intent), hook('payment_intent.succeeded', b.intent), credits.confirmTopup(p, b.paymentRef)]);
  await hook('payment_intent.succeeded', b.intent);
  assert.equal(await days(p), 14);
});

db('a webhook is only a hint: Stripe itself must say the payment succeeded', async () => {
  const p = await newPassenger();
  const b = await buy(p);
  await hook('payment_intent.succeeded', { ...b.intent, status: 'succeeded', amount_received: 5000 });
  assert.equal(await days(p), 0);
  const body = JSON.stringify({ type: 'payment_intent.succeeded', data: { object: b.intent } });
  await assert.rejects(credits.handleStripeWebhook(Buffer.from(body), sign(body, 'whsec_wrong')), status(400));
  assert.deepEqual(await hook('payment_intent.succeeded', { id: 'pi_other', metadata: {} }), { received: true, ignored: 'not_ours' });
});

db('a wrong amount, or a payment that belongs to another purchase, delivers nothing', async () => {
  const p = await newPassenger();
  const b = await buy(p);
  await assert.rejects(hook('payment_intent.succeeded', pay(b.intent, 4999)), status(400, /amount/));
  const other = await buy(p, 'MINI');
  pay(other.intent, 5000).metadata.payment_ref = b.paymentRef;
  await assert.rejects(hook('payment_intent.succeeded', other.intent), status(400, /belong/));
  assert.equal(await days(p), 0);
  assert.equal((await row(b.paymentRef)).status, 'PENDING');
});

db('lost webhook: the worker delivers it; an old QR is closed at Stripe; a late payment still counts', async () => {
  const p = await newPassenger();
  const [lost, old, fresh, raced] = [await buy(p), await buy(p, 'MINI'), await buy(p), await buy(p, 'MINI')];
  const age = (b, minutes) => ds.query(`UPDATE payment_transactions SET created_at = NOW() - make_interval(mins => $2::int) WHERE payment_ref = $1`, [b.paymentRef, minutes]);
  await age(lost, 5); await age(old, 31); await age(fresh, 5); await age(raced, 31);
  pay(lost.intent);
  // paid between our status check and our cancel request
  await during((m, path) => { if (path === `/payment_intents/${raced.intent.id}/cancel`) pay(raced.intent); }, () => credits.reconcilePendingPayments());
  assert.equal(await days(p), 14);
  assert.deepEqual([old.intent.status, fresh.intent.status], ['canceled', 'requires_action']);
  const statuses = async () => Promise.all([lost, old, fresh, raced].map(async (b) => (await row(b.paymentRef)).status));
  assert.deepEqual(await statuses(), ['CONFIRMED', 'FAILED', 'PENDING', 'PENDING']);
  await credits.reconcilePendingPayments();
  assert.equal(await days(p), 17);
  await ds.query(`UPDATE payment_transactions SET status = 'FAILED' WHERE payment_ref = $1`, [fresh.paymentRef]);
  await hook('payment_intent.succeeded', pay(fresh.intent));
  assert.equal(await days(p), 31);
});

db('staff cannot approve an unpaid Stripe purchase by hand; the button re-checks instead', async () => {
  const p = await newPassenger();
  const b = await buy(p);
  await assert.rejects(credits.adminVerifyTopup(b.paymentRef, 'fin'), status(400, /ยังไม่ได้รับเงิน/));
  pay(b.intent);
  assert.equal((await credits.adminVerifyTopup(b.paymentRef, 'fin')).success, true);
  assert.equal(await days(p), 14);
});

db('a refund pays back once, takes the days once, and a late success event does not bring them back', async () => {
  const b = await paid();
  assert.equal(await days(b.p), 14);
  const r = await refund(b);
  assert.deepEqual([r.status, r.refundStatus, await days(b.p)], ['REFUNDED', 'requires_action', 0]);
  assert.equal(refundsOf(b)[0].email, 'customer@example.com');
  await assert.rejects(refund(b), status(400, /คืนเงินไปแล้ว/));
  await hook('payment_intent.succeeded', b.intent);
  refundsOf(b)[0].status = 'succeeded';
  await hook('refund.updated', refundsOf(b)[0]);
  assert.deepEqual([(await row(b.paymentRef)).status, await days(b.p), refundsOf(b).length], ['REFUNDED', 0, 1]);
  const [listed] = (await credits.listAdminTopups('REFUNDED')).filter((t) => t.paymentRef === b.paymentRef);
  assert.equal(listed.refundStatus, 'succeeded');
});

db('only the refunded purchase\'s days go; other days stay', async () => {
  const b = await paid();
  const more = await buy(b.p, 'MINI');
  await hook('payment_intent.succeeded', pay(more.intent));
  await refund(b);
  assert.equal(await days(b.p), 3);
});

db('two staff pressing refund together still pay back once', async () => {
  const b = await paid();
  await Promise.allSettled([refund(b), refund(b)]);
  assert.deepEqual([refundsOf(b).length, (await row(b.paymentRef)).status, await days(b.p)], [1, 'REFUNDED', 0]);
});

db('answer lost: pressing again finishes the same refund; refused: nothing changes', async () => {
  const b = await paid();
  await assert.rejects(during((m, path) => (m === 'POST' && path === '/refunds' ? 'lost' : undefined), () => refund(b)), status(503));
  assert.deepEqual([(await row(b.paymentRef)).status, await days(b.p)], ['REFUNDING', 14]);
  assert.equal((await refund(b, 'corrected@example.com')).status, 'REFUNDED');
  assert.deepEqual([refundsOf(b).length, await days(b.p)], [1, 0]);

  const c = await paid();
  await assert.rejects(during((m, path) => (m === 'POST' && path === '/refunds' ? 400 : undefined), () => refund(c)), status(400, /ไม่รับคำขอ.*refused/));
  assert.deepEqual([(await row(c.paymentRef)).status, await days(c.p)], ['CONFIRMED', 14]);
});

db('a refund that fails later is flagged and can be tried again without taking days twice', async () => {
  const b = await paid();
  const keep = await buy(b.p, 'MINI');
  await hook('payment_intent.succeeded', pay(keep.intent));
  await refund(b);
  const [first] = refundsOf(b);
  first.status = 'failed';
  await hook('refund.failed', first);
  assert.equal((await row(b.paymentRef)).status, 'REFUND_FAILED');
  assert.equal((await refund(b)).status, 'REFUNDED');
  await hook('refund.failed', first); // a late repeat about the first attempt
  assert.deepEqual([(await row(b.paymentRef)).status, refundsOf(b).length, await days(b.p)], ['REFUNDED', 2, 3]);
});

db('refunds made in the Stripe Dashboard: full ones take the days, partial ones are left to staff', async () => {
  const full = await paid();
  const part = await paid();
  const make = (b, amount) => { const r = { id: `re_${randomUUID().slice(0, 8)}`, object: 'refund', amount, status: 'succeeded', payment_intent: b.intent.id }; refunds.set(r.id, r); return r; };
  await hook('refund.created', make(full, 5000));
  await hook('refund.created', make(part, 1000));
  assert.deepEqual([(await row(full.paymentRef)).status, await days(full.p)], ['REFUNDED', 0]);
  assert.deepEqual([(await row(part.paymentRef)).status, await days(part.p)], ['CONFIRMED', 14]);
});

db('an unpaid purchase cannot be refunded; a Stripe outage while buying leaves a failed row, not a QR', async () => {
  const p = await newPassenger();
  await assert.rejects(refund(await buy(p)), status(400, /ยังไม่ได้รับชำระเงิน/));
  await assert.rejects(during(() => 500, () => credits.requestPassPurchase(p, 'S')), status(503));
  await withEnv({ STRIPE_SECRET_KEY: '' }, () => assert.rejects(credits.requestPassPurchase(p, 'S'), status(503)));
  const rows = await ds.query(`SELECT status FROM payment_transactions WHERE passenger_id = $1 ORDER BY created_at`, [p]);
  assert.deepEqual(rows.map((r) => r.status), ['PENDING', 'FAILED']); // without a key nothing is even recorded
});
