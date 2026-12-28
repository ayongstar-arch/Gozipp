// A PIN alone opens a passenger account only on a device that already proved the phone number.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../dist/auth/auth.service.js');
const { OtpController } = require('../dist/otp.controller.js');
const { hashPin } = require('../dist/common/pin-crypto.js');
const { isWeakPin } = require('../dist/common/pin-policy.js');

const PHONE = '0812345678';
const PIN = '482913';
const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);

async function setup({ risk = false } = {}) {
  const s = Object.create(AuthService.prototype);
  const kv = new Map();
  const rows = []; // refresh_tokens: { userId, device, revoked }
  const user = { id: 'p1', phone: PHONE, name: 'A', pin_hash: await hashPin(PIN) };
  const state = { risk, sms: 0 };
  s.logger = { log() {}, warn() {}, error() {} };
  s.redis = {
    get: async (k) => kv.get(k) ?? null, set: async (k, v) => kv.set(k, v),
    del: async (k) => (kv.delete(k) ? 1 : 0), exists: async (k) => (kv.has(k) ? 1 : 0),
    incr: async (k) => { const n = Number(kv.get(k) || 0) + 1; kv.set(k, String(n)); return n; }, expire: async () => 1,
  };
  const find = async ({ where }) => (where.phone === PHONE || where.id === 'p1' ? user : null);
  s.passengerRepo = { findOne: find, update: async (_, p) => Object.assign(user, p) };
  s.driverRepo = { findOne: find, update: async () => ({}) };
  s.refreshRepo = { update: async () => ({}), find: async () => [] };
  s.auditLog = { log: async () => {} };
  s.riskEngine = { evaluateLoginRisk: async () => ({ highRisk: state.risk }) };
  s.firebaseService = { verifyIdToken: async (t) => ({ uid: 'u', phone_number: t === 'good' ? '+66812345678' : '+66899999999' }) };
  s.dataSource = { query: async (sql, [, a, b]) => {
    if (sql.startsWith('SELECT')) {
      const mine = rows.filter((r) => r.device === b);
      return [{ trusted: mine.length ? mine.some((r) => !r.revoked) : null }];
    }
    rows.filter((r) => (!a || r.device === a) && (!b || r.device !== b)).forEach((r) => { r.revoked = true; });
    return [];
  } };
  s.issueTokens = async (_, role, meta) => { state.role = role; rows.push({ device: meta.deviceId, revoked: false }); return { accessToken: 'a', refreshToken: 'r' }; };
  const otp = { purposes: [] };
  const passenger = {
    requestOtp: async (_, purpose) => { state.sms++; otp.purposes.push(purpose); return { success: true, otpRequestId: 'r1' }; },
    verifyOtp: async (_, code) => { if (code !== '777777') throw Object.assign(new Error('bad otp'), { getStatus: () => 400 }); },
  };
  return { s, rows, state, otp, ctl: new OtpController(passenger, s) };
}
const enforceDrivers = async (fn) => { process.env.PIN_NEW_DEVICE_OTP_DRIVER = 'true'; try { await fn(); } finally { delete process.env.PIN_NEW_DEVICE_OTP_DRIVER; } };
const login = (s, device, pin = PIN, role = 'PASSENGER') => s.validatePinLogin(PHONE, pin, role, { deviceId: device, ipAddress: '1.1.1.1' });
const ticketOf = async (p) => { try { await p; } catch (e) { assert.equal(status(e), 403); assert.equal(e.getResponse().message, 'REQUIRE_OTP'); return e.getResponse().deviceTicket; } assert.fail('expected REQUIRE_OTP'); };
const req = (device) => ({ headers: { 'x-device-id': device } });
const verify = (ctl, device, body) => ctl.verifyOtp({ phoneNumber: PHONE, purpose: 'VERIFY_DEVICE', ...body }, req(device));

test('new device: PIN then OTP opens the session, and the next PIN needs no OTP', async () => {
  const { s, ctl, state, rows } = await setup();
  const deviceTicket = await ticketOf(login(s, 'new'));
  assert.equal(rows.length, 0);
  await ctl.requestOtp({ phoneNumber: PHONE, purpose: 'VERIFY_DEVICE', deviceTicket }, req('new'));
  assert.equal(state.sms, 1);
  await assert.rejects(verify(ctl, 'new', { deviceTicket, otp: '000000' }));
  const res = await verify(ctl, 'new', { deviceTicket, otp: '777777' });
  assert.equal(res.user.id, 'p1');
  assert.equal((await login(s, 'new')).success, true);
  await assert.rejects(verify(ctl, 'new', { deviceTicket, otp: '777777' }), (e) => e.getResponse().code === 'DEVICE_TICKET_EXPIRED');
});

test('a ticket cannot be skipped, guessed or used from another device, and sends no SMS', async () => {
  const { s, ctl, state } = await setup();
  const deviceTicket = await ticketOf(login(s, 'new'));
  for (const [d, t] of [['other', deviceTicket], ['new', undefined], ['new', 'f'.repeat(64)]]) {
    await assert.rejects(ctl.requestOtp({ phoneNumber: PHONE, purpose: 'VERIFY_DEVICE', deviceTicket: t }, req(d)), (e) => status(e) === 400);
    await assert.rejects(verify(ctl, d, { deviceTicket: t, otp: '777777' }), (e) => status(e) === 400);
  }
  assert.equal(state.sms, 0);
});

test('Firebase proof must be for the same phone number', async () => {
  const { s, ctl } = await setup();
  const deviceTicket = await ticketOf(login(s, 'new'));
  await assert.rejects(verify(ctl, 'new', { deviceTicket, idToken: 'other-phone' }), (e) => status(e) === 400);
  assert.equal((await verify(ctl, 'new', { deviceTicket, idToken: 'good' })).success, true);
});

test('risky sign-in: repeating the PIN does not get past the OTP', async () => {
  const { s, rows, state } = await setup({ risk: true });
  rows.push({ device: 'mine', revoked: false });
  await ticketOf(login(s, 'mine'));
  state.risk = false;
  await ticketOf(login(s, 'mine'));
});

test('signing other devices out makes them prove the phone again; this one keeps working', async () => {
  const { s, rows } = await setup();
  rows.push({ device: 'a', revoked: false }, { device: 'b', revoked: false });
  await s.revokeOtherSessions('p1', 'a');
  assert.equal((await login(s, 'a')).success, true);
  await ticketOf(login(s, 'b'));
});

test('staff recovery (lost SIM) lets that device in once without an OTP', async () => {
  const { s, rows } = await setup();
  rows.push({ device: 'lost', revoked: false });
  await s.redis.set('pin_recovery:ABCDEFGH', JSON.stringify({ userId: 'p1', role: 'PASSENGER', phone: PHONE, status: 'PENDING', expiresAt: Date.now() + 1e5 }));
  await s.redeemPinRecovery(PHONE, 'PASSENGER', 'ABCDEFGH', '730518', { deviceId: 'fresh' });
  await ticketOf(login(s, 'lost', '730518'));
  assert.equal((await login(s, 'fresh', '730518')).success, true);
});

test('drivers and the off switch keep PIN-only sign-in', async () => {
  const { s } = await setup();
  assert.equal((await login(s, undefined, PIN, 'DRIVER')).success, true);
  process.env.PIN_NEW_DEVICE_OTP = 'false';
  try { assert.equal((await login(s, 'new')).success, true); } finally { delete process.env.PIN_NEW_DEVICE_OTP; }
});

test('driver switch on: new device needs PIN + OTP and gets a DRIVER session', () => enforceDrivers(async () => {
  const { s, ctl, state } = await setup();
  const deviceTicket = await ticketOf(login(s, 'new', PIN, 'DRIVER'));
  await verify(ctl, 'new', { deviceTicket, otp: '777777', role: 'PASSENGER' }); // the ticket decides the role, not the body
  assert.equal(state.role, 'DRIVER');
}));

test('a device a driver used before the switch needs no OTP after it', async () => {
  const { s } = await setup();
  await login(s, 'mine', PIN, 'DRIVER');
  await enforceDrivers(async () => assert.equal((await login(s, 'mine', PIN, 'DRIVER')).success, true));
});

test('wrong PIN says how many tries are left, then locks on the fifth', async () => {
  const { s } = await setup();
  for (const left of [4, 3, 2, 1]) await assert.rejects(login(s, 'x', '000001'), new RegExp(`อีก ${left} ครั้ง`));
  await assert.rejects(login(s, 'x', '000001'), (e) => status(e) === 429);
  await assert.rejects(login(s, 'x'), (e) => status(e) === 429);
});

test('easy PINs are refused when setting a new one', async () => {
  for (const p of ['123456', '987654', '789012', '111111', '121212', '123123', '112233']) assert.equal(isWeakPin(p), true, p);
  for (const p of [PIN, '730518', '135790']) assert.equal(isWeakPin(p), false, p);
  const { s } = await setup();
  await assert.rejects(s.setPin('p1', '123456', 'PASSENGER'), (e) => status(e) === 400);
});

test('an account without a PIN is told apart from a wrong PIN, and the profile says so', async () => {
  const { s } = await setup();
  const { PassengerService } = require('../dist/passenger.service.js');
  const profiles = Object.create(PassengerService.prototype);
  profiles.passengerRepo = { findOne: async ({ where }) => ({ ...(await s.passengerRepo.findOne({ where })), points_balance: 5, referral_code: 'P-TEST01' }) };
  assert.equal((await profiles.getProfile('p1')).hasPin, true);
  await s.passengerRepo.update('p1', { pin_hash: null });
  const profile = await profiles.getProfile('p1');
  assert.equal(profile.hasPin, false);
  assert.equal('pin_hash' in profile, false);
  await assert.rejects(login(s, 'new'), (e) => status(e) === 401 && e.getResponse().code === 'PIN_NOT_SET');
});
