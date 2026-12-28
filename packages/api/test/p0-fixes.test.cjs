// P0-1 set-pin / driver-register takeover, P0-2 free top-up, P0-3 points vs cash fare.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { verifyOmiseWebhookSignature } = require('../dist/payments/omise.js');
const { CreditService } = require('../dist/credit.service.js');
const { AuthController } = require('../dist/auth/auth.controller.js');
const { DriverService } = require('../dist/driver.service.js');
const { PassengerController } = require('../dist/passenger.controller.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { AuthGuard } = require('../dist/common/guards.js');

const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);

test('P0-1: set-pin without a session cannot target another account by userId/phone', async () => {
  let pinSet = false;
  const auth = { findOrCreateUserByPhone: async () => ({ id: 'victim' }), findUserById: async () => ({ id: 'victim' }), setPin: async () => { pinSet = true; }, issueTokens: async () => ({}) };
  const ctl = new AuthController(auth, {}, { verifyAsync: async () => { throw new Error('no token'); } });
  await assert.rejects(ctl.setPin({ pin: '123456', userId: 'victim', phoneNumber: '0812345678' }, { headers: {}, cookies: {} }, {}), (e) => status(e) === 401);
  assert.equal(pinSet, false);
});

test('P0-1: set-pin cannot overwrite an existing PIN', async () => {
  const auth = { findUserById: async () => ({ id: 'me', pin_hash: 'x' }), setPin: async () => { throw new Error('must not be called'); } };
  const ctl = new AuthController(auth, {}, {});
  await assert.rejects(ctl.setPin({ pin: '123456' }, { user: { sub: 'me', role: 'PASSENGER' }, headers: {}, cookies: {} }, {}), (e) => status(e) === 401);
});

test('P0-1: driver-register requires a driver session and ignores the phone in the body', async () => {
  let usedPhone;
  const auth = { findUserById: async () => ({ phone: '0811111111' }), registerDriver: async (d) => { usedPhone = d.phoneNumber; return {}; } };
  const ctl = new AuthController(auth, {}, {});
  await assert.rejects(ctl.driverRegister({ phoneNumber: '0899999999' }, {}), (e) => status(e) === 401);
  await ctl.driverRegister({ phoneNumber: '0899999999' }, { user: { sub: 'd1', role: 'DRIVER' } });
  assert.equal(usedPhone, '0811111111');
});

test('P0-2: passenger "I paid" never credits points without a provider confirmation', async () => {
  process.env.PAYMENT_PROVIDER = 'NONE';
  const s = Object.create(CreditService.prototype);
  s.logger = { log() {}, warn() {}, error() {} };
  s.dataSource = { query: async () => [{ payment_ref: 'TP1', status: 'PENDING', provider_name: 'PROMPTPAY', provider_payload: null }] };
  s.creditWalletFromPayment = async () => { throw new Error('must not credit'); };
  s.getTopupStatus = async () => ({ status: 'PENDING', paymentRef: 'TP1' });
  const res = await s.confirmTopup('p1', 'TP1');
  assert.equal(res.status, 'PENDING');
});

test('P0-2: Omise webhook signature (hex HMAC-SHA256 over "ts.body", base64 key, rotation, replay window)', () => {
  const secret = Buffer.from('test-webhook-secret').toString('base64');
  const body = Buffer.from('{"key":"charge.complete","data":{"object":"charge","id":"chrg_test_1"}}');
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(`${ts}.${body}`).digest('hex');
  assert.equal(verifyOmiseWebhookSignature(body, sig, ts, secret), true);
  assert.equal(verifyOmiseWebhookSignature(body, `${'0'.repeat(64)},${sig}`, ts, secret), true);
  assert.equal(verifyOmiseWebhookSignature(Buffer.from(body.toString().replace('chrg_test_1', 'chrg_test_2')), sig, ts, secret), false);
  assert.equal(verifyOmiseWebhookSignature(body, sig, String(Number(ts) - 3600), secret), false);
  assert.equal(verifyOmiseWebhookSignature(body, 'zz', ts, secret), false);
});

test('P0-2: Omise settlement rejects an amount that does not match the top-up', async () => {
  const s = Object.create(CreditService.prototype);
  s.logger = { log() {}, warn() {}, error() {} };
  const qr = { connect: async () => {}, startTransaction: async () => {}, commitTransaction: async () => {}, rollbackTransaction: async () => {}, release: async () => {},
    query: async () => [{ status: 'PENDING', amount_baht: '100', provider_payload: JSON.stringify({ chargeId: 'chrg_1' }), passenger_id: 'p1' }] };
  s.dataSource = { createQueryRunner: () => qr };
  s.creditWalletFromPayment = async () => { throw new Error('must not credit'); };
  await assert.rejects(s.settleOmiseCharge({ id: 'chrg_1', status: 'successful', paid: true, currency: 'thb', amount: 2000, metadata: { payment_ref: 'TP1' } }), (e) => status(e) === 400);
});

test('P0-3: accepting a trip charges credits_used points, not the cash fare', async () => {
  const d = Object.create(DriverService.prototype);
  let charged;
  d.assignmentRepo = null;
  d.redis = { set: async () => 'OK', del: async () => 1, hget: async (k, f) => (f === 'passengerId' ? 'p1' : f === 'fare' ? '180' : 'false') };
  d.tripRepo = { findOne: async () => ({ id: 't1', status: 'SEARCHING', fare: 180, credits_used: 5 }) };
  d.creditService = { deductForRide: async (p, t, amount) => { charged = amount; return false; } };
  await assert.rejects(d.acceptTrip({ driverId: 'd1', tripId: 't1' }));
  assert.equal(charged, 5);
});

test('S1: passenger driver search and candidates require AuthGuard and strip phone numbers', async () => {
  const searchGuards = Reflect.getMetadata('__guards__', PassengerController.prototype.searchDrivers) || [];
  const candidateGuards = Reflect.getMetadata('__guards__', PassengerController.prototype.getFavoriteCandidates) || [];
  assert.equal(searchGuards.includes(AuthGuard), true);
  assert.equal(candidateGuards.includes(AuthGuard), true);

  const andWhereClauses = [];
  const sampleDriver = {
    id: 'drv-1',
    name: 'สมชาย ใจดี',
    nickname: 'สมชาย',
    plate: '1กข 1234',
    phone: '0812345678',
    rating: '4.9',
    station_id: 'WIN-01',
    total_trips: 42,
  };
  const makeQb = () => ({
    where() { return this; },
    andWhere(sql) { andWhereClauses.push(sql); return this; },
    addSelect() { return this; },
    orderBy() { return this; },
    limit() { return this; },
    take() { return this; },
    async getMany() { return [sampleDriver]; },
  });

  const svc = Object.create(PassengerService.prototype);
  svc.driverRepo = { createQueryBuilder: makeQb };

  const searchRes = await svc.lookupDrivers('สมชาย');
  assert.equal(searchRes.length, 1);
  assert.equal('phone' in searchRes[0], false);
  assert.equal(andWhereClauses.some((sql) => sql.includes('driver.phone')), false);

  const candRes = await svc.getFavoriteCandidates('WIN-01');
  assert.equal(candRes.length, 1);
  assert.equal('phone' in candRes[0], false);
});
