// Phase 1: SMS-pumping limits, atomic attempt counting and OTP request binding.
const test = require('node:test');
const assert = require('node:assert/strict');
const argon2 = require('argon2');
const { enforceOtpRequestGuards } = require('../dist/common/otp-guard.js');
const { PassengerService } = require('../dist/passenger.service.js');

function fakeRedis() {
  const kv = new Map(), h = new Map();
  return {
    async incr(k) { const v = (kv.get(k) || 0) + 1; kv.set(k, v); return v; },
    async expire() { return 1; },
    async hgetall(k) { return { ...(h.get(k) || {}) }; },
    async hincrby(k, f, n) { const o = h.get(k) || {}; o[f] = String((parseInt(o[f] || '0', 10)) + n); h.set(k, o); return parseInt(o[f], 10); },
    async hset(k, f, v) { const o = h.get(k) || {}; o[f] = v; h.set(k, o); },
    async del(k) { h.delete(k); kv.delete(k); },
    _h: h,
  };
}
const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);

test('per-IP limit blocks the 11th OTP request in an hour', async () => {
  const r = fakeRedis();
  for (let i = 0; i < 10; i++) await enforceOtpRequestGuards(r, { ip: '1.2.3.4' });
  await assert.rejects(enforceOtpRequestGuards(r, { ip: '1.2.3.4' }), (e) => status(e) === 429);
});

test('daily SMS budget stops sending with 503', async () => {
  process.env.OTP_DAILY_SMS_BUDGET = '3';
  const r = fakeRedis();
  for (let i = 0; i < 3; i++) await enforceOtpRequestGuards(r, {});
  await assert.rejects(enforceOtpRequestGuards(r, {}), (e) => status(e) === 503);
  delete process.env.OTP_DAILY_SMS_BUDGET;
});

test('captcha required when TURNSTILE_SECRET_KEY is set', async () => {
  process.env.TURNSTILE_SECRET_KEY = 'x';
  await assert.rejects(enforceOtpRequestGuards(fakeRedis(), {}), (e) => status(e) === 400);
  delete process.env.TURNSTILE_SECRET_KEY;
});

async function svcWithOtp(code, requestId) {
  const s = Object.create(PassengerService.prototype);
  s.redis = fakeRedis();
  s.logger = { log() {}, warn() {}, error() {} };
  s.redis._h.set('otp:passenger:0812345678', { otp_hash: await argon2.hash(code), purpose: 'REGISTER', request_id: requestId, attempt_count: '0' });
  return s;
}

test('parallel wrong guesses cannot exceed 5 attempts', async () => {
  const s = await svcWithOtp('111111', 'req-1');
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => s.verifyOtp('0812345678', '999999', 'REGISTER')));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 0);
  await assert.rejects(s.verifyOtp('0812345678', '111111', 'REGISTER')); // code burned after the limit
});

test('OTP must match its request id when one is sent', async () => {
  const s = await svcWithOtp('111111', 'req-1');
  await assert.rejects(s.verifyOtp('0812345678', '111111', 'REGISTER', 'req-other'), (e) => status(e) === 400);
  assert.deepEqual(await s.verifyOtp('0812345678', '111111', 'REGISTER', 'req-1'), { success: true });
});
