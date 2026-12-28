// Phase 4: OTP alone cannot take over an account that has a PIN or has been dormant.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassengerService } = require('../dist/passenger.service.js');
const { AuthController } = require('../dist/auth/auth.controller.js');
const { OtpController } = require('../dist/otp.controller.js');

const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);
const DAY = 86400000;

function resetSvc(lastActive) {
  const s = Object.create(PassengerService.prototype);
  const calls = [];
  s.logger = { log() {}, warn() {}, error() {} };
  s.passengerRepo = {
    findOne: async () => ({ id: 'p1', name: 'A', updated_at: new Date(lastActive), free_rides_remaining: 0 }),
    update: async () => calls.push('pin-updated'),
  };
  s.verifyOtp = async () => ({ success: true });
  s.authService = {
    lastActivityAt: async () => new Date(lastActive),
    revokeOtherSessions: async () => calls.push('sessions-revoked'),
    issueTokens: async () => ({ accessToken: 'a', refreshToken: 'r' }),
  };
  return { s, calls };
}

test('dormant account (>180 days) cannot reset PIN by OTP', async () => {
  const { s, calls } = resetSvc(Date.now() - 200 * DAY);
  await assert.rejects(s.resetPinWithOtp('0812345678', '123456', '482913'), (e) => status(e) === 403);
  assert.deepEqual(calls, []);
});

test('active account reset revokes all existing sessions before issuing new tokens', async () => {
  const { s, calls } = resetSvc(Date.now() - 2 * DAY);
  const res = await s.resetPinWithOtp('0812345678', '123456', '482913');
  assert.equal(res.success, true);
  assert.deepEqual(calls, ['pin-updated', 'sessions-revoked']);
});

test('driver can reset the PIN by OTP; the driver account is the one changed', async () => {
  const { s, calls } = resetSvc(Date.now() - 2 * DAY);
  s.passengerRepo = {};
  s.driverRepo = { findOne: async () => ({ id: 'd1', name: 'D', phone: '0812345678' }), update: async (id) => calls.push(`driver-pin:${id}`) };
  let role;
  s.authService.issueTokens = async (_, r) => { role = r; return { accessToken: 'a', refreshToken: 'r' }; };
  const res = await s.resetPinWithOtp('0812345678', '123456', '482913', {}, { role: 'DRIVER' });
  assert.deepEqual(calls, ['driver-pin:d1', 'sessions-revoked']);
  assert.equal(role, 'DRIVER');
  assert.equal(res.user.id, 'd1');
});

test('PIN reset with a Firebase token for another phone is refused', async () => {
  const { s, calls } = resetSvc(Date.now() - 2 * DAY);
  s.authService.assertFirebasePhone = async () => { throw new Error('phone mismatch'); };
  await assert.rejects(s.resetPinWithOtp('0812345678', '', '482913', {}, { idToken: 'x' }), /mismatch/);
  assert.deepEqual(calls, []);
});

test('refresh returns new tokens only to a client that sent its token in the body', async () => {
  const ctl = new AuthController({ refreshTokens: async () => ({ accessToken: 'a2', refreshToken: 'r2' }) }, {}, {});
  ctl.getDeviceMeta = () => ({});
  const res = { cookie() {} };
  assert.equal((await ctl.refresh({ refreshToken: 'r1' }, {}, res)).accessToken, 'a2');
  assert.deepEqual(await ctl.refresh({}, { cookies: { refresh_token: 'r1' } }, res), {});
});

test('Firebase OTP cannot open an existing account that has a PIN (409)', async () => {
  let verified = false;
  const ctl = new AuthController({ checkUserStatus: async () => ({ exists: true, hasPin: true }), verifyFirebaseLogin: async () => { verified = true; } }, {}, {});
  ctl.getDeviceMeta = () => ({});
  await assert.rejects(ctl.firebaseVerify({ idToken: 't', phoneNumber: '0812345678', role: 'PASSENGER' }, { headers: {} }, {}), (e) => status(e) === 409);
  assert.equal(verified, false);
});

test('driver OTP "register" cannot overwrite an existing driver that has a PIN (409)', async () => {
  let touched = false;
  const ctl = new OtpController(
    { verifyOtp: async () => { touched = true; } },
    { checkUserStatus: async () => ({ exists: true, hasPin: true }), registerDriver: async () => { touched = true; } },
  );
  await assert.rejects(ctl.verifyOtp({ phoneNumber: '0812345678', otp: '123456', role: 'DRIVER', purpose: 'REGISTER' }), (e) => status(e) === 409);
  assert.equal(touched, false);
});
