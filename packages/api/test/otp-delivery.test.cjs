// Phase 3: one-segment WebOTP SMS, no fake "sent" in production, funnel metrics.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SmsService, buildOtpMessage } = require('../dist/sms.service.js');
const { recordOtpEvent } = require('../dist/common/otp-metrics.js');

test('SMS fits one Thai segment and ends with the WebOTP line', () => {
  process.env.OTP_WEBOTP_DOMAIN = 'gozipp.app';
  const m = buildOtpMessage('123456');
  assert.ok([...m].length <= 70, `length ${[...m].length}`);
  assert.match(m.split('\n').at(-1), /^@gozipp\.app #123456$/);
  delete process.env.OTP_WEBOTP_DOMAIN;
});

test('production without SMS keys reports failure instead of logging the code', async () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const s = Object.create(SmsService.prototype);
  s.logger = { log() { throw new Error('OTP must not be logged'); }, error() {}, warn() {} };
  assert.equal(await s.sendOtp('0812345678', '123456'), false);
  process.env.NODE_ENV = prev;
});

test('funnel counters increment per event', async () => {
  const h = {};
  const redis = { async hincrby(k, f, n) { h[f] = (h[f] || 0) + n; return h[f]; }, async expire() {}, async hget(k, f) { return String(h[f] || 0); } };
  await recordOtpEvent(redis, 'requested');
  await recordOtpEvent(redis, 'requested');
  await recordOtpEvent(redis, 'sent');
  assert.deepEqual(h, { requested: 2, sent: 1 });
});
