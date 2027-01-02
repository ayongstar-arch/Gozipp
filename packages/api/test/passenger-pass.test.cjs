// GOZIPP Pass. The database tests run only against a throwaway PostgreSQL given in PASS_TEST_DATABASE_URL
// (the database must be empty; the test creates its own minimal tables).
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('reflect-metadata');
const { validateSync } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { BuyPassDto } = require('../dist/dtos.js');
const { CreditService } = require('../dist/credit.service.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { PassengerPassService } = require('../dist/passenger-pass.service.js');
const { PassengerPassController } = require('../dist/passenger-pass.controller.js');
const { DatabaseMigrationService } = require('../dist/database/database-migration.service.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const DB = process.env.PASS_TEST_DATABASE_URL;
const db = (name, fn) => test(name, { skip: DB ? false : 'PASS_TEST_DATABASE_URL not set' }, fn);
process.env.PASSENGER_PASS_ENABLED = 'true';
process.env.PAYMENT_PROVIDER = 'OMISE';
process.env.OMISE_SECRET_KEY = 'skey_test_x';

let ds, passes, credits;

test.before(async () => {
  if (!DB) return;
  const { DataSource } = require('typeorm');
  ds = await new DataSource({ type: 'postgres', url: DB }).initialize();
  await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await ds.query(`
    CREATE TYPE trip_status AS ENUM ('SEARCHING','ACCEPTED','DRIVER_ARRIVED','IN_PROGRESS','COMPLETED','CANCELLED','TIMEOUT_NO_DRIVER','SCHEDULED');
    CREATE TYPE wallet_txn_type AS ENUM ('TOPUP','DEDUCT','REFUND','BONUS');
    CREATE TABLE passengers (id UUID PRIMARY KEY, points_balance NUMERIC(10,2) NOT NULL DEFAULT 0, total_rides INT DEFAULT 0,
      free_rides_remaining INT DEFAULT 3, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE trips (id UUID PRIMARY KEY, passenger_id UUID, status trip_status NOT NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      scheduled_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, cancel_reason TEXT);
    CREATE TABLE wallet (passenger_id UUID PRIMARY KEY, point_balance NUMERIC(10,2) NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE wallet_transactions (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), passenger_id UUID, type wallet_txn_type NOT NULL,
      point_change NUMERIC(10,2) NOT NULL, amount_baht NUMERIC(10,2), reference_id VARCHAR(100), trip_id UUID, status VARCHAR(20),
      signature TEXT, note TEXT, created_at TIMESTAMPTZ);
    CREATE TABLE payment_transactions (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), passenger_id UUID NOT NULL, payment_ref VARCHAR(100) UNIQUE NOT NULL,
      idempotency_key VARCHAR(100), provider_name VARCHAR(50), payment_method VARCHAR(50), amount_baht NUMERIC(10,2) NOT NULL, bonus_points NUMERIC(10,2) DEFAULT 0,
      status VARCHAR(20) NOT NULL, provider_payload JSONB, signature TEXT, confirmed_at TIMESTAMPTZ, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ);`);
  // The real migration creates the pass tables; unrelated statements fail quietly on this minimal schema.
  const m = Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: quiet });
  await m.onModuleInit();

  passes = new PassengerPassService(ds);
  passes.logger = quiet;
  credits = Object.assign(Object.create(CreditService.prototype), {
    dataSource: ds, logger: quiet, txSecret: 't', paymentProvider: 'OMISE', paymentWebhookSecret: 'w',
    configService: { get: () => undefined }, promotionService: { evaluateTopup: () => ({ bonus: 0 }) },
    redis: { set: async () => 'OK', del: async () => 1 },
  });
});
test.after(async () => { await ds?.destroy(); });

const newPassenger = async (ageDays, points = 0) => {
  const id = randomUUID();
  await ds.query(`INSERT INTO passengers (id, points_balance, created_at) VALUES ($1, $2, NOW() - make_interval(days => $3::int))`, [id, points, ageDays]);
  if (points) await ds.query(`INSERT INTO wallet (passenger_id, point_balance) VALUES ($1, $2)`, [id, points]);
  return id;
};
const ride = async (p, status = 'COMPLETED', scheduled = false) => {
  const id = randomUUID();
  const access = await passes.authorizeRide(p, id, scheduled);
  await ds.query(
    `INSERT INTO trips (id, passenger_id, status, cancelled_at, cancel_reason) VALUES ($1, $2, $3::trip_status,
       CASE WHEN $3 = 'CANCELLED' THEN NOW() END, CASE WHEN $3 = 'CANCELLED' THEN 'PASSENGER_CANCELLED' END)`, [id, p, status]);
  return { id, access };
};
const days = async (p) => (await passes.getStatus(p)).daysLeft;
const buy = async (p, pkg) => {
  const real = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ id: `chrg_${randomUUID()}`, source: { scannable_code: { image: { download_uri: 'https://api.omise.co/q.svg' } } } }) });
  try { return await credits.requestPassPurchase(p, pkg); } finally { global.fetch = real; }
};
const chargeFor = (b, amount = b.amount) => ({ id: b.omise.chargeId, status: 'successful', paid: true, currency: 'THB', amount: amount * 100, metadata: { payment_ref: b.paymentRef } });

test('passes are on unless switched off, and new passengers then get no welcome points', () => {
  const { passengerPassEnabled } = require('../dist/payments/pass-packages.js');
  const welcome = () => Object.create(PassengerService.prototype).getWelcomePromotionPoints();
  delete process.env.PASSENGER_PASS_ENABLED;
  assert.equal(passengerPassEnabled(), true);
  assert.equal(welcome(), 0);
  process.env.PASSENGER_PASS_ENABLED = 'false';
  assert.ok(welcome() > 0);
  process.env.PASSENGER_PASS_ENABLED = 'true';
});

test('the client sends an id and what it displayed, nothing that sets the price', () => {
  const errs = (o) => validateSync(plainToInstance(BuyPassDto, o), { whitelist: true, forbidNonWhitelisted: true }).length;
  assert.equal(errs({ packageId: 'S' }), 0);
  assert.equal(errs({ packageId: 'S', shownAmountBaht: 50, shownDays: 14 }), 0);
  assert.ok(errs({ packageId: 'S', days: 999 }) && errs({ packageId: 'S', amountBaht: 1 }) && errs({}));
});

test('controller dependencies resolve (no circular import)', () => {
  assert.deepEqual(Reflect.getMetadata('design:paramtypes', PassengerPassController), [PassengerPassService, CreditService]);
});

test('switched off: no status, no purchase, no conversion', async () => {
  process.env.PASSENGER_PASS_ENABLED = 'false';
  try {
    assert.deepEqual(await new PassengerPassService({}).getStatus('x'), { enabled: false });
    const c = Object.create(CreditService.prototype);
    await assert.rejects(c.requestPassPurchase('p', 'S'), (e) => e.getStatus() === 400);
    await assert.rejects(c.redeemPointsForDays('p', { points: 3, shownDays: 1, requestId: randomUUID() }), (e) => e.getStatus() === 400);
  } finally { process.env.PASSENGER_PASS_ENABLED = 'true'; }
});

db('the public catalogue follows the switch and holds the packages on sale', async () => {
  const s = passes;
  const on = await s.getCatalog();
  assert.deepEqual(on.packages.map((p) => [p.id, p.amountBaht, p.days]), [['MINI', 20, 3], ['S', 50, 14], ['M', 99, 30], ['L', 269, 90]]);
  assert.equal(on.trialDays, 14);
  process.env.PASSENGER_PASS_ENABLED = 'false';
  try { assert.deepEqual(await s.getCatalog(), { enabled: false }); } finally { process.env.PASSENGER_PASS_ENABLED = 'true'; }
});

test('switched on: points are no longer sold', async () => {
  const c = Object.create(CreditService.prototype);
  assert.deepEqual(c.listTopupPackages('p'), []);
  await assert.rejects(c.requestTopup('p', { packageId: 'P100' }), (e) => e.getStatus() === 400);
});

db('new passengers get 14 days once; older accounts get two free rides a month', async () => {
  const fresh = await newPassenger(0);
  const st = await passes.getStatus(fresh);
  assert.equal(st.onTrial && st.active, true);
  assert.equal(st.daysLeft, 14);
  assert.equal((await ride(fresh)).access, 'PASS');

  const old = await newPassenger(40);
  assert.equal((await passes.getStatus(old)).active, false);
  assert.equal((await ride(old)).access, 'FREE');
  assert.equal((await ride(old, 'TIMEOUT_NO_DRIVER')).access, 'FREE'); // does not use up a free ride
  assert.equal((await passes.getStatus(old)).freeRidesLeft, 1);
  assert.equal((await ride(old)).access, 'FREE');
  assert.equal((await passes.getStatus(old)).freeRidesLeft, 0);
  await assert.rejects(ride(old), /GOZIPP Pass/);
});

db('last month\'s free rides do not count this month', async () => {
  const p = await newPassenger(90);
  await ride(p); await ride(p);
  await ds.query(`UPDATE passenger_ride_access SET created_at = created_at - INTERVAL '32 days' WHERE passenger_id = $1`, [p]);
  assert.equal((await passes.getStatus(p)).freeRidesLeft, 2);
});

db('a paid charge adds the bought days exactly once and no points', async () => {
  const p = await newPassenger(40);
  const b = await buy(p, 'S');
  assert.equal(b.amount, 50);
  assert.equal(await days(p), 0); // an unpaid QR gives nothing
  await assert.rejects(credits.settleOmiseCharge(chargeFor(b, 20)));
  assert.equal(await days(p), 0);
  await Promise.all([1, 2, 3].map(() => credits.settleOmiseCharge(chargeFor(b))));
  assert.equal(await days(p), 14);
  assert.equal(await credits.getBalance(p), 0);
  const again = await buy(p, 'MINI');
  await credits.settleOmiseCharge(chargeFor(again));
  assert.equal(await days(p), 17); // added to the end, nothing lost
  assert.equal((await ride(p)).access, 'PASS');
});

db('days bought during the trial start after it; finance approval grants days too', async () => {
  const p = await newPassenger(4);
  const b = await buy(p, 'M');
  await credits.adminVerifyTopup(b.paymentRef, 'admin');
  await credits.adminVerifyTopup(b.paymentRef, 'admin');
  assert.equal(await days(p), 40);
  assert.equal(await credits.getBalance(p), 0);
});

const redeem = (p, points, shownDays, requestId = randomUUID()) => credits.redeemPointsForDays(p, { points, shownDays, requestId });
const refused = (re) => (e) => e.getStatus() === 400 && re.test(e.message);
const offer = (o) => passes.savePointOffer({ name: 'โปร', points: 1, days: 2, active: true, endsOn: null, ...o }, 'admin');

db('the passenger chooses the points; the normal rate is 3 points = 1 day', async () => {
  const p = await newPassenger(40, 10);
  const s = await passes.getStatus(p);
  assert.deepEqual([s.points, s.pointRate.points, s.pointRate.days, s.pointRate.promoName], [10, 3, 1, null]);
  assert.deepEqual(await redeem(p, 6, 2), { pointsUsed: 6, daysAdded: 2 });
  assert.equal(await days(p), 2);
  assert.equal(await credits.getBalance(p), 4);
  await assert.rejects(redeem(p, 4, 1), refused(/อัตรา/)); // not a whole step
  await assert.rejects(redeem(p, 6, 2), refused(/ไม่พอ/));
  await assert.rejects(redeem(p, -3, -1), refused(/อัตรา/));
  await assert.rejects(redeem(await newPassenger(40), 3, 1), refused(/ไม่พอ/)); // no wallet at all
  const [t] = await ds.query(`SELECT SUM(point_change)::float s FROM wallet_transactions WHERE passenger_id = $1`, [p]);
  assert.equal(t.s, -6);
});

db('an admin promotion sets the rate until it is closed or past its last day', async () => {
  const p = await newPassenger(40, 20);
  try {
    await offer({});
    assert.equal((await passes.getStatus(p)).pointRate.promoName, 'โปร');
    await assert.rejects(redeem(p, 3, 1), refused(/อัตรา/)); // the app still showed the old rate
    assert.deepEqual(await redeem(p, 5, 10), { pointsUsed: 5, daysAdded: 10 });
    await assert.rejects(offer({ endsOn: '2020-01-01' }), refused(/ผ่านไปแล้ว/));
    const [{ today }] = await ds.query(`SELECT to_char(NOW() AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS today`);
    await offer({ endsOn: today }); // the last day still counts
    assert.equal((await passes.getStatus(p)).pointRate.endsOn, today);
    await ds.query(`UPDATE pass_point_offer SET ends_on = '2020-01-01'`);
    assert.equal((await passes.getStatus(p)).pointRate.points, 3);
    const { before, after } = await offer({ active: false });
    assert.equal(before.endsOn, '2020-01-01');
    assert.deepEqual([after.active, after.running, after.endsOn], [false, false, null]);
    assert.deepEqual(await redeem(p, 3, 1), { pointsUsed: 3, daysAdded: 1 });
  } finally { await ds.query(`DELETE FROM pass_point_offer`); }
});

db('double taps and parallel requests never spend points twice', async () => {
  const p = await newPassenger(40, 6);
  const id = randomUUID();
  const same = await Promise.all([redeem(p, 3, 1, id), redeem(p, 3, 1, id), redeem(p, 3, 1, id)]);
  assert.deepEqual(same, Array(3).fill({ pointsUsed: 3, daysAdded: 1 }));
  assert.equal(await credits.getBalance(p), 3);
  const other = await Promise.allSettled([redeem(p, 3, 1), redeem(p, 3, 1)]);
  assert.equal(other.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await credits.getBalance(p), 0);
  assert.equal(await days(p), 2);
});

db('one exchange cannot exceed 365 days', async () => {
  const p = await newPassenger(40, 3 * 366);
  await assert.rejects(redeem(p, 3 * 366, 366), refused(/365/));
  assert.equal((await redeem(p, 3 * 365, 365)).daysAdded, 365);
});

db('invite codes: unique in the database, repeats get a new code, old repeats are cleaned up', async () => {
  const { withNewReferralCode } = require('../dist/common/referral-code.js');
  const [a, b, c] = [await newPassenger(3), await newPassenger(2), await newPassenger(1)];
  const set = (id, code) => ds.query(`UPDATE passengers SET referral_code = $2 WHERE id = $1`, [id, code]);
  await set(a, 'P-AAAAAA');
  await assert.rejects(set(b, 'P-AAAAAA'), /uq_passengers_referral_code/);
  const codes = ['P-AAAAAA', 'P-AAAAAA', 'P-BBBBBB'];
  assert.equal(await withNewReferralCode(async (code) => { await set(b, code); return code; }, () => codes.shift()), 'P-BBBBBB');
  await assert.rejects(withNewReferralCode((code) => set(b, code), () => 'P-AAAAAA')); // gives up, never loops
  let other = 0;
  await assert.rejects(withNewReferralCode(async () => { other++; throw Object.assign(new Error('phone'), { code: '23505', constraint: 'passengers_phone_key' }); }));
  assert.equal(other, 1, 'other errors are not retried');

  await ds.query(`DROP INDEX uq_passengers_referral_code`);
  await set(c, 'P-AAAAAA');
  const errors = [];
  const m = Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: { ...quiet, debug() {}, error: (e) => errors.push(e) } });
  await m.ensureUniqueReferralCodes();
  const code = async (id) => (await ds.query(`SELECT referral_code FROM passengers WHERE id = $1`, [id]))[0].referral_code;
  assert.deepEqual([await code(a), await code(b), await code(c)], ['P-AAAAAA', 'P-BBBBBB', null]);
  assert.deepEqual(errors, []);
  await assert.rejects(set(c, 'P-BBBBBB'), /uq_passengers_referral_code/);
});

db('admin referral report: who invited whom, status, and what the ledgers really paid', async () => {
  const { ReferralService } = require('../dist/referral.service.js');
  const svc = new ReferralService(ds);
  const inviter = await newPassenger(40);
  await ds.query(`UPDATE passengers SET name = 'Somchai 100%', phone = '0811112222', referral_code = 'P-1A2B3C' WHERE id = $1`, [inviter]);
  const friend = async (name, phone, extra) => {
    const id = await newPassenger(1);
    await ds.query(`UPDATE passengers SET name = $2, phone = $3, referred_by_id = $4, ${extra} WHERE id = $1`, [id, name, phone, inviter]);
    return id;
  };
  await friend('Waiting', '0820000001', 'total_rides = 0');
  await friend('Unproven', '0820000002', 'total_rides = 1');
  const paid = await friend('Paid', '0820000003', 'total_rides = 2, referral_rewarded_at = NOW()');
  await passes.reward(inviter, 3, 'REFERRAL', `REF-${paid}`, 'x');
  await credits.addBonusPoints(inviter, 5, 'x', `REFP-${paid}`);

  const all = await svc.report({});
  assert.deepEqual({ ...all.summary }, { invited: 3, inviters: 1, rewarded: 1, waiting: 1, unproven: 1, review: 0, days: 3, points: 5 });
  assert.equal(all.topInviters[0].id, inviter);
  assert.equal(all.topInviters[0].days, 3);
  const row = all.items.find((r) => r.id === paid);
  assert.deepEqual([row.status, row.days, row.points, row.friend.phone, row.inviter.code], ['REWARDED', 3, 5, '082-xxx-0003', 'P-1A2B3C']);
  assert.ok(!JSON.stringify(all).includes('0811112222'), 'full phone numbers stay on the server');

  assert.equal((await svc.report({ status: 'WAITING' })).total, 1);
  assert.equal((await svc.report({ search: '1a2b3c' })).total, 3, 'by code');
  assert.equal((await svc.report({ search: '082-000-0002' })).total, 1, 'by phone');
  assert.equal((await svc.report({ search: '100%' })).total, 3, 'percent is text, not a wildcard');
  assert.equal((await svc.report({ search: '%' , status: 'WAITING' })).total, 1);
  assert.equal((await svc.report({ search: "x' OR 1=1 --" })).total, 0);
  assert.equal((await svc.report({ page: 9 })).items.length, 0);

  assert.deepEqual(await svc.checkCode(' p1a2b3c '), { valid: true, inviter: 'PASSENGER' });
  for (const bad of ['P-FFFFFF', '', undefined, ['P-1A2B3C'], 'x'.repeat(99)]) assert.deepEqual(await svc.checkCode(bad), { valid: false });
});

db('driver invites: own short code, points once per passenger, shown in the admin report', async () => {
  const { ReferralService } = require('../dist/referral.service.js');
  const svc = Object.assign(new ReferralService(ds), { redis: { get: async (k) => (k === 'config:driver_referral_points' ? '7' : null) } });
  const driver = randomUUID();
  await ds.query(`INSERT INTO drivers (id, phone, name, plate) VALUES ($1, '0891112222', 'Win', '1กก 1234')`, [driver]);
  const [first, second] = await Promise.all([svc.forDriver(driver), svc.forDriver(driver)]);
  assert.match(first.code, /^D-[0-9A-F]{6}$/);
  assert.equal(second.code, first.code, 'two opens at once still give one code');
  assert.deepEqual([first.invited, first.pointsPerPassenger, first.pointsBalance], [0, 7, 0]);
  assert.deepEqual(await svc.checkCode(first.code.toLowerCase().replace('-', '')), { valid: true, inviter: 'DRIVER' });

  const add = async (extra) => {
    const id = await newPassenger(1);
    await ds.query(`UPDATE passengers SET name = 'New', referred_by_driver_id = $2, ${extra} WHERE id = $1`, [id, driver]);
    return id;
  };
  const paid = await add('total_rides = 1, referral_review_at = NOW(), referral_rewarded_at = NOW()');
  await add('total_rides = 1, referral_review_at = NOW()');
  await add('total_rides = 1, referral_review_at = NOW(), referral_rejected_at = NOW()');
  const pay = () => credits.addDriverBonusPoints(driver, 7, 'x', `REFD-${paid}`, 'REFERRAL');
  await Promise.all([pay(), pay()]);
  await pay();
  const mine = await svc.forDriver(driver);
  assert.deepEqual([mine.invited, mine.completed, mine.reviewing, mine.pointsBalance], [3, 1, 1, 7]);

  const report = await svc.report({ inviterType: 'DRIVER' });
  assert.equal(report.total, 3);
  assert.deepEqual(report.items.map((r) => r.status).sort(), ['REJECTED', 'REVIEW', 'REWARDED']);
  const row = report.items.find((r) => r.id === paid);
  assert.deepEqual([row.points, row.days, row.inviter.type, row.inviter.plate, row.inviter.code], [7, 0, 'DRIVER', '1กก 1234', first.code]);
  assert.equal((await svc.report({ search: first.code, status: 'REVIEW' })).total, 1);
});

db('referral points are paid once per new passenger, next to the days', async () => {
  const inviter = await newPassenger(40);
  const friend = randomUUID();
  const conf = { 'config:referral_days': '0', 'config:referral_bonus_points': '5' };
  const svc = Object.assign(Object.create(PassengerService.prototype), { passService: passes, creditService: credits, redis: { get: async (k) => conf[k] ?? null } });
  await Promise.all([svc.rewardReferral(inviter, friend), svc.rewardReferral(inviter, friend)]);
  await svc.rewardReferral(inviter, friend);
  assert.equal(await credits.getBalance(inviter), 5);
  assert.equal(await days(inviter), 0);
});

test('point exchange input is validated', () => {
  const { RedeemPointsDto, AdminPointOfferDto } = require('../dist/dtos.js');
  const n = (C, o) => validateSync(plainToInstance(C, o)).length;
  const r = { points: 1, shownDays: 2, requestId: randomUUID() };
  assert.equal(n(RedeemPointsDto, r), 0);
  for (const bad of [{ points: 0 }, { points: 1.5 }, { points: '1' }, { requestId: 'x' }]) assert.equal(n(RedeemPointsDto, { ...r, ...bad }), 1);
  const o = { name: 'โปร', points: 1, days: 2, active: true, endsOn: null };
  assert.equal(n(AdminPointOfferDto, o), 0);
  assert.equal(n(AdminPointOfferDto, { ...o, endsOn: '2027-01-31' }), 0);
  for (const bad of [{ points: 0 }, { days: 366 }, { name: '' }, { endsOn: '31/01/2027' }, { active: 'yes' }]) assert.equal(n(AdminPointOfferDto, { ...o, ...bad }), 1, JSON.stringify(bad));
});

test('staff day changes are validated, and points can no longer be handed out', async () => {
  const { AdminAdjustPassDto } = require('../dist/dtos.js');
  const ok = { passengerId: randomUUID(), days: 5, reason: 'ชดเชย', requestId: randomUUID() };
  const errors = (o) => validateSync(plainToInstance(AdminAdjustPassDto, { ...ok, ...o })).length;
  assert.equal(errors({}), 0);
  for (const bad of [{ days: 0 }, { days: 1.5 }, { days: 366 }, { reason: '' }, { requestId: undefined }, { tripId: 'x' }]) {
    assert.equal(errors(bad), 1, JSON.stringify(bad));
  }
  const svc = Object.create(CreditService.prototype);
  await assert.rejects(svc.adminAdjustPoints(ok.passengerId, 5, 'x'), /วันใช้งาน/);
  await assert.rejects(svc.adminRefundPoints({ passengerId: ok.passengerId, points: 5, reason: 'x' }), /วันใช้งาน/);
});

test('referral days: admin setting wins, otherwise 3; the old points setting is ignored', async () => {
  const { readReferralDays } = require('../dist/payments/pass-packages.js');
  const redis = (o) => ({ get: async (k) => o[k] ?? null });
  assert.equal(await readReferralDays(redis({})), 3);
  assert.equal(await readReferralDays(redis({ 'config:referral_points': '30' })), 3);
  assert.equal(await readReferralDays(redis({ 'config:referral_points': '30', 'config:referral_days': '0' })), 0);
});

db('staff add and take back days once per reference; trial days cannot be taken', async () => {
  const p = await newPassenger(40);
  const adjust = (days, referenceId) => passes.adminAdjustDays({ passengerId: p, days, reason: 'test', actor: 'fin', referenceId });
  await assert.rejects(adjust(-1, 'r0'), (e) => e.getStatus() === 400);
  const refs = [randomUUID(), randomUUID(), randomUUID()];
  const twice = await Promise.all([adjust(10, refs[0]), adjust(10, refs[0])]);
  assert.deepEqual(twice.map((r) => r.applied).sort(), [false, true]);
  assert.equal(await days(p), 10);
  assert.equal((await adjust(-4, refs[1])).applied, true);
  assert.equal((await adjust(-4, refs[1])).applied, false);
  assert.equal(await days(p), 6);
  await adjust(-300, refs[2]);
  assert.equal(await days(p), 0);
  const trial = await newPassenger(0);
  await assert.rejects(passes.adminAdjustDays({ passengerId: trial, days: -1, reason: 'x', actor: 'a', referenceId: randomUUID() }), /ทดลอง/);
  await assert.rejects(passes.adminAdjustDays({ passengerId: randomUUID(), days: 1, reason: 'x', actor: 'a', referenceId: randomUUID() }), /ไม่พบ/);
  const s = await passes.getSummaries([p, trial]);
  assert.equal(s.get(p).active, false);
  assert.deepEqual([s.get(trial).onTrial, s.get(trial).daysLeft], [true, 14]);
});

db('referral reward is days, once per new passenger', async () => {
  const inviter = await newPassenger(40);
  const friend = randomUUID();
  const svc = Object.assign(Object.create(PassengerService.prototype), { passService: passes, redis: { get: async (k) => (k === 'config:referral_days' ? '7' : null) } });
  await svc.rewardReferral(inviter, friend);
  await svc.rewardReferral(inviter, friend);
  assert.equal(await days(inviter), 7);
});

db('a support case compensates its own reporter once', async () => {
  const { SupportGovernanceService } = require('../dist/support-governance.service.js');
  await ds.query(`DELETE FROM support_tickets`);
  const p = await newPassenger(40);
  await ds.query(`INSERT INTO support_tickets (ticket_no, reporter_id, reporter_role, category, priority, subject, status) VALUES ('T-1', $1, 'PASSENGER', 'OTHER', 'NORMAL', 's', 'OPEN')`, [p]);
  const svc = Object.assign(Object.create(SupportGovernanceService.prototype), { dataSource: ds, passService: passes, ticketsFallback: [] });
  const resolve = () => svc.resolveTicket('T-1', { status: 'RESOLVED', resolutionNote: 'ok', compensationDays: 3, adminActor: 'sup' });
  assert.equal((await resolve()).ticketNo, 'T-1');
  assert.equal(await days(p), 3);
  await assert.rejects(resolve(), /ไปแล้ว/);
  assert.equal(await days(p), 3);
});

db('admin overview and daily sales count confirmed pass payments only', async () => {
  const before = await passes.getAdminOverview();
  const p = await newPassenger(40);
  const pay = (status, pkg, baht, at) => ds.query(
    `INSERT INTO payment_transactions (passenger_id, payment_ref, amount_baht, status, pass_package_id, pass_days, confirmed_at, created_at)
     VALUES ($1, $2, $3, $4, $5, 30, ${at}, ${at})`, [p, randomUUID(), baht, status, pkg]);
  await pay('CONFIRMED', 'M', 99, 'NOW()');
  await pay('PENDING', 'M', 99, 'NOW()');
  await pay('CONFIRMED', null, 500, 'NOW()');
  await pay('CONFIRMED', 'M', 99, `'2020-01-01T18:00:00Z'::timestamptz`); // already 2 January in Bangkok
  const after = await passes.getAdminOverview();
  assert.equal(after.salesBaht.today - before.salesBaht.today, 99);
  assert.equal(after.salesBaht.last30Days - before.salesBaht.last30Days, 99);
  assert.equal(after.salesBaht.total - before.salesBaht.total, 198);
  assert.equal(after.packages.find((x) => x.id === 'M').sold30Days - before.packages.find((x) => x.id === 'M').sold30Days, 1);
  assert.equal(await passes.getSalesBaht('2020-01-02'), 99);
  assert.equal(await passes.getSalesBaht('2020-01-01'), 0);
});

db('daily close seals that day only: pass sales, trips and fares', async () => {
  const { AdminService } = require('../dist/admin.service.js');
  await ds.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS fare NUMERIC(10,2), ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`);
  const p = await newPassenger(40);
  const date = new Date().toISOString().split('T')[0]; // the service closes this date
  const noon = `('${date} 12:00'::timestamp AT TIME ZONE 'Asia/Bangkok')`;
  for (const at of [noon, `${noon} - INTERVAL '3 days'`]) {
    await ds.query(`INSERT INTO trips (id, passenger_id, status, fare, completed_at) VALUES ($1, $2, 'COMPLETED', 45, ${at})`, [randomUUID(), p]);
  }
  await ds.query(`INSERT INTO payment_transactions (passenger_id, payment_ref, amount_baht, status, pass_package_id, pass_days, confirmed_at) VALUES ($1, $2, 107, 'CONFIRMED', 'M', 30, ${noon})`, [p, randomUUID()]);
  const sales = await passes.getSalesBaht(date);
  let sealed;
  const svc = Object.assign(Object.create(AdminService.prototype), {
    logger: quiet, passService: passes, tripRepo: ds, redis: { get: async () => null, set: async (_k, v) => { sealed = JSON.parse(v); } },
    getFinancialLedger: async () => ({ summary: { totalGrossVolume: 9999, totalPlatformFeesCollected: 9999 }, ledgerEntries: [] }),
  });
  await svc.performDailyClose({ date, confirmedBy: 'fin' });
  assert.equal(sealed.platformFees, sales);
  assert.ok(sales >= 107);
  assert.equal(sealed.grossVolume, 45);
  svc.passService = { getSalesBaht: async () => { throw new Error('db down'); } };
  await assert.rejects(svc.performDailyClose({ date, confirmedBy: 'fin' }), /db down/);
});

test('package edits are limited to sane values', () => {
  const { AdminPassPackageDto } = require('../dist/dtos.js');
  const ok = { name: 'XL', amountBaht: 499, days: 180, tagline: '', recommended: false, active: true, sortOrder: 50 };
  const errors = (o) => validateSync(plainToInstance(AdminPassPackageDto, { ...ok, ...o })).length;
  assert.equal(errors({}), 0);
  for (const bad of [{ amountBaht: 19 }, { amountBaht: 99.5 }, { amountBaht: '99' }, { days: 0 }, { days: 366 }, { name: '' }, { active: 'yes' }]) {
    assert.equal(errors(bad), 1, JSON.stringify(bad));
  }
});

db('admins edit packages; started payments keep their price and days', async () => {
  const list = () => passes.getCatalog().then((c) => c.packages);
  const [mini, , m] = await list();
  const p = await newPassenger(40);
  const started = await buy(p, 'MINI');
  const { id: _id, ...edit } = mini;
  await passes.savePackage('MINI', { ...edit, amountBaht: 35, days: 5 }, 'fin');
  assert.deepEqual((await list()).filter((x) => x.id === 'MINI').map((x) => [x.amountBaht, x.days]), [[35, 5]]);
  const [row] = await ds.query(`SELECT amount_baht, pass_days FROM payment_transactions WHERE payment_ref = $1`, [started.paymentRef]);
  assert.deepEqual([Number(row.amount_baht), row.pass_days], [20, 3]);
  // The passenger still sees the old price: refused, not charged the new one.
  await assert.rejects(credits.requestPassPurchase(p, 'MINI', undefined, { amountBaht: 20, days: 3 }), /เพิ่งเปลี่ยน/);

  const { after: xl } = await passes.savePackage(null, { name: 'XL', amountBaht: 499, days: 180, tagline: '', recommended: true, active: true, sortOrder: 50 }, 'fin');
  let now = await list();
  assert.deepEqual(now.map((x) => x.name), ['Mini', 'S', 'M', 'L', 'XL']);
  assert.deepEqual(now.filter((x) => x.recommended).map((x) => x.id), [xl.id]);
  await assert.rejects(passes.savePackage(null, { ...edit, name: 'xl' }, 'fin'), /ชื่อนี้/);
  await assert.rejects(passes.savePackage('NOPE', edit, 'fin'), /ไม่พบ/);

  // Closing: gone from sale, and parallel closes cannot empty the shop.
  const closes = await Promise.allSettled(now.map(({ id, ...x }) => passes.savePackage(id, { ...x, active: false }, 'fin')));
  assert.equal(closes.filter((c) => c.status === 'rejected').length, 1);
  now = await list();
  assert.equal(now.length, 1);
  const closed = ['MINI', 'S', 'M', 'L'].find((id) => id !== now[0].id);
  await assert.rejects(credits.requestPassPurchase(p, closed), /ปิดขาย/);
  assert.equal((await passes.getAdminOverview()).packages.length, 5);

  // A restart must not undo admin edits.
  const m2 = Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: quiet });
  await m2.onModuleInit();
  assert.equal((await list()).length, 1);
  await ds.query(`DELETE FROM pass_packages`);
  await m2.onModuleInit(); // back to defaults for the tests below
  assert.equal((await list()).find((x) => x.id === 'M').amountBaht, m.amountBaht);
});

db('one ride at a time, even for parallel requests; free rides cannot be overspent', async () => {
  const p = await newPassenger(0);
  const r = await Promise.allSettled([1, 2, 3, 4].map(() => passes.authorizeRide(p, randomUUID(), false)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);

  const old = await newPassenger(40);
  const s = await Promise.allSettled([1, 2, 3, 4].map(() => passes.authorizeRide(old, randomUUID(), true)));
  assert.equal(s.filter((x) => x.status === 'fulfilled').length, 2);
});

db('scheduled rides are capped and do not block an immediate ride', async () => {
  const p = await newPassenger(0);
  for (let i = 0; i < 3; i++) await ride(p, 'SCHEDULED', true);
  await assert.rejects(ride(p, 'SCHEDULED', true), /ไม่เกิน 3/);
  assert.equal((await ride(p, 'SEARCHING')).access, 'PASS');
  await assert.rejects(ride(p), /กำลังดำเนินการ/);
});

db('five cancellations within an hour pause new requests', async () => {
  const p = await newPassenger(0);
  for (let i = 0; i < 5; i++) await ride(p, 'CANCELLED');
  await assert.rejects(ride(p), /ยกเลิก/);
  await ds.query(`UPDATE trips SET cancelled_at = NOW() - INTERVAL '61 minutes' WHERE passenger_id = $1`, [p]);
  assert.equal((await ride(p)).access, 'PASS');
});

db('a pass ride never takes or returns points, whatever the driver side asks for', async () => {
  const p = await newPassenger(0, 100);
  const { id } = await ride(p);
  assert.equal(await credits.deductForRide(p, id, 5), true);
  assert.equal(await credits.refundForRide(p, id, 5), true);
  assert.equal(await credits.getBalance(p), 100);
  assert.equal(await credits.deductForRide(p, randomUUID(), 5), true); // a points ride is still charged
  assert.equal(await credits.getBalance(p), 95);
});

const reminder = async (p) => (await passes.claimExpiryReminders()).find((r) => r.passengerId === p);
db('admins change the trial length for later sign-ups only', async () => {
  const { AdminTrialDaysDto } = require('../dist/dtos.js');
  const errors = (d) => validateSync(plainToInstance(AdminTrialDaysDto, { days: d })).length;
  assert.deepEqual([0, 14, 365].map(errors), [0, 0, 0]);
  for (const bad of [-1, 366, 7.5, '7', null, undefined]) assert.ok(errors(bad), String(bad));

  const [old, expired] = [await newPassenger(0), await newPassenger(20)];
  try {
    assert.deepEqual(await passes.saveTrialDays(30, 'fin'), { before: 14, after: 30 });
    const long = await newPassenger(0);
    assert.deepEqual([await days(long), await days(old), await days(expired)], [30, 14, 0]);
    assert.equal((await passes.getCatalog()).trialDays, 30);
    assert.equal((await passes.getAdminOverview()).rules.trialDays, 30);

    await passes.saveTrialDays(0, 'fin'); // no trial at all: only the monthly free rides are left
    const none = await newPassenger(0);
    const s = await passes.getStatus(none);
    assert.deepEqual([s.active, s.onTrial, s.daysLeft, s.freeRidesLeft], [false, false, 0, 2]);
    assert.equal((await ride(none)).access, 'FREE');
    assert.deepEqual([await days(long), await days(old)], [30, 14]);
    assert.equal(await reminder(none), undefined);

    // Days bought during a trial still start after that passenger's own trial.
    await credits.settleOmiseCharge(chargeFor(await buy(long, 'S')));
    assert.equal(await days(long), 44);

    const count = async () => (await ds.query(`SELECT COUNT(*)::int AS n FROM pass_trial_rules`))[0].n;
    const n = await count();
    await passes.saveTrialDays(0, 'fin');
    assert.equal(await count(), n); // saving the same number adds nothing
  } finally { await ds.query(`DELETE FROM pass_trial_rules`); }
});

db('expiry reminder is claimed once per expiry date', async () => {
  const p = await newPassenger(40);
  await credits.settleOmiseCharge(chargeFor(await buy(p, 'MINI')));
  assert.ok(!(await reminder(p)));
  await ds.query(`UPDATE passenger_pass_state SET expires_at = NOW() + INTERVAL '1 day' WHERE passenger_id = $1`, [p]);
  assert.ok((await reminder(p)));
  assert.ok(!(await reminder(p)));
});

db('the free trial ending is reminded once, also for a passenger who never got extra days', async () => {
  const [fresh, ending, over] = [await newPassenger(5), await newPassenger(13), await newPassenger(15)];
  const first = await passes.claimExpiryReminders();
  const of = (p) => first.find((r) => r.passengerId === p);
  assert.equal(of(fresh), undefined);
  assert.equal(of(over), undefined);
  assert.equal(of(ending).onTrial, true);
  assert.equal(await reminder(ending), undefined);
  assert.equal((await passes.getStatus(ending)).onTrial, true); // the reminder itself changes no days

  // Buying during the trial adds days after it: no trial reminder, then one for the pass.
  const buyer = await newPassenger(13);
  await credits.settleOmiseCharge(chargeFor(await buy(buyer, 'MINI')));
  assert.equal(await reminder(buyer), undefined);
  await ds.query(`UPDATE passenger_pass_state SET expires_at = NOW() + INTERVAL '40 hours' WHERE passenger_id = $1`, [buyer]);
  assert.equal((await reminder(buyer)).onTrial, false);
  assert.equal(await reminder(buyer), undefined);
});

db('requestRide: no points needed with days left; refused and not saved without', async () => {
  const saved = [];
  const mk = (p) => Object.assign(Object.create(PassengerService.prototype), {
    logger: quiet, passService: passes,
    passengerRepo: { findOne: async () => ({ id: p, points_balance: 0, free_rides_remaining: 0 }) },
    tripRepo: { findOne: async () => null, save: async (t) => { saved.push(t); await ds.query(`INSERT INTO trips (id, passenger_id, status) VALUES ($1, $2, 'COMPLETED')`, [t.id, p]); } },
    mapService: { getRoutingInfo: async () => ({ distanceKm: 2, durationMins: 5 }) },
    creditService: { getBalance: async () => { throw new Error('must not be read'); } },
    servicePricingService: { buildTripPricingSnapshot: () => ({ baseFeePoints: 2, netFeePoints: 2, chargeTrigger: 'ON_DRIVER_ACCEPT' }) },
    getPricingConfig: async () => ({ motoFeePoints: 2, emergencyOverdraftLimit: 5 }),
    redis: { hset: async () => 1, publish: async () => 1 }, setupTimeout() {},
  });
  const dto = (p, extra) => ({ passengerId: p, pickupLat: 13, pickupLng: 100, destLat: 13, destLng: 100, serviceType: 'MOTO', ...extra });
  const fresh = await newPassenger(0);
  const res = await mk(fresh).requestRide(dto(fresh));
  assert.equal(res.creditsUsed, 0);
  assert.equal(res.rideAccess, 'PASS');
  assert.equal(saved[0].credits_used, 0);
  assert.equal(saved[0].points_charge_status, 'WAIVED');
  assert.equal(saved[0].pricing_snapshot.chargeTrigger, 'ON_TRIP_COMPLETED');

  const old = await newPassenger(40);
  await mk(old).requestRide(dto(old));
  await mk(old).requestRide(dto(old));
  const before = saved.length;
  await assert.rejects(mk(old).requestRide(dto(old, { isEmergency: true })), /GOZIPP Pass/); // the client flag is no way around it
  assert.equal(saved.length, before);
});

test('DatabaseMigrationService creates payment_transactions and missing entity schema before ALTERs', async () => {
  const executed = [];
  const mockDs = { query: async (sql) => { executed.push(sql); return []; } };
  const mig = Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: mockDs, logger: quiet });
  await mig.onModuleInit();

  const createPayIdx = executed.findIndex((s) => s.includes('CREATE TABLE IF NOT EXISTS payment_transactions'));
  const alterPassPkgIdx = executed.findIndex((s) => s.includes('ALTER TABLE payment_transactions ADD COLUMN IF NOT EXISTS pass_package_id'));
  assert.ok(createPayIdx >= 0, 'must create payment_transactions');
  assert.ok(alterPassPkgIdx > createPayIdx, 'payment_transactions must be created before ALTER TABLE pass_package_id');
  for (const col of ['amount_baht', 'bonus_points', 'provider_payload', 'pass_package_id', 'pass_days', 'confirmed_at', 'updated_at']) {
    assert.ok(executed[createPayIdx].includes(col), `payment_transactions missing column ${col}`);
  }

  const addPickupLocIdx = executed.findIndex((s) => s.includes('ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_location GEOMETRY(POINT, 4326)'));
  const addDestLocIdx = executed.findIndex((s) => s.includes('ALTER TABLE trips ADD COLUMN IF NOT EXISTS dest_location GEOMETRY(POINT, 4326)'));
  const dropPickupNotNullIdx = executed.findIndex((s) => s.includes('ALTER TABLE trips ALTER COLUMN pickup_location DROP NOT NULL'));
  assert.ok(addPickupLocIdx >= 0, 'must add trips.pickup_location');
  assert.ok(addDestLocIdx >= 0, 'must add trips.dest_location');
  assert.ok(dropPickupNotNullIdx > addPickupLocIdx, 'pickup_location must be added before DROP NOT NULL');

  assert.ok(executed.some((s) => s.includes('ALTER TABLE drivers ADD COLUMN IF NOT EXISTS location GEOMETRY(POINT, 4326)')), 'must add drivers.location');
  assert.ok(executed.some((s) => s.includes('ALTER TABLE drivers ADD COLUMN IF NOT EXISTS preferences JSONB')), 'must add drivers.preferences');
  assert.ok(executed.some((s) => s.includes('ALTER TABLE drivers ADD COLUMN IF NOT EXISTS training_statuses JSONB')), 'must add drivers.training_statuses');
  for (const tbl of ['chat_messages', 'driver_documents', 'driver_preferences', 'driver_training_statuses']) {
    assert.ok(executed.some((s) => s.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`)), `must create ${tbl}`);
  }
});
