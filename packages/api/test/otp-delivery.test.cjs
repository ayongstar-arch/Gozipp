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

function mockRes() {
  const cookies = {};
  return {
    cookies,
    cookie(name, val, opts) { cookies[name] = { val, opts }; },
  };
}

test('OtpController.verifyOtp sets HttpOnly cookies, forwards otpRequestId, and strips tokens for web', async () => {
  const { OtpController } = require('../dist/otp.controller.js');
  let registeredDto = null;
  const ctl = new OtpController(
    {
      register: async (dto) => {
        registeredDto = dto;
        return { success: true, passengerId: 'p1', accessToken: 'acc-p', refreshToken: 'ref-p' };
      },
      resetPinWithOtp: async () => ({ success: true, passengerId: 'p1', accessToken: 'acc-r', refreshToken: 'ref-r' }),
      verifyOtp: async () => ({ success: true }),
    },
    {
      checkUserStatus: async () => ({ exists: false }),
      registerDriver: async () => ({ id: 'd1', name: 'D', phone: '0812345678', pin_hash: null }),
      issueTokens: async () => ({ accessToken: 'acc-d', refreshToken: 'ref-d' }),
    },
  );

  // Passenger REGISTER (web): sets cookies, passes otpRequestId, strips raw tokens
  const resP = mockRes();
  const outP = await ctl.verifyOtp(
    { phoneNumber: '0812345678', otp: '123456', otpRequestId: 'req-99', purpose: 'REGISTER', name: 'Test User' },
    { headers: { 'x-client-platform': 'web' } },
    resP,
  );
  assert.equal(registeredDto.otpRequestId, 'req-99');
  assert.equal(resP.cookies.access_token.val, 'acc-p');
  assert.equal(resP.cookies.refresh_token.val, 'ref-p');
  assert.equal(outP.accessToken, undefined);
  assert.equal(outP.refreshToken, undefined);
  assert.equal(outP.purpose, 'REGISTER');

  // Driver REGISTER (non-web): sets cookies AND keeps accessToken
  const resD = mockRes();
  const outD = await ctl.verifyOtp(
    { phoneNumber: '0812345678', otp: '123456', otpRequestId: 'req-d', purpose: 'REGISTER', role: 'DRIVER', name: 'Driver A' },
    { headers: {} },
    resD,
  );
  assert.equal(resD.cookies.access_token.val, 'acc-d');
  assert.equal(resD.cookies.refresh_token.val, 'ref-d');
  assert.equal(outD.accessToken, 'acc-d');
  assert.equal(outD.driverId, 'd1');

  // RESET_PIN (web): sets cookies and strips raw tokens
  const resR = mockRes();
  const outR = await ctl.verifyOtp(
    { phoneNumber: '0812345678', otp: '123456', purpose: 'RESET_PIN', newPin: '654321' },
    { headers: { 'x-client-platform': 'web' } },
    resR,
  );
  assert.equal(resR.cookies.access_token.val, 'acc-r');
  assert.equal(resR.cookies.refresh_token.val, 'ref-r');
  assert.equal(outR.accessToken, undefined);
  assert.equal(outR.purpose, 'RESET_PIN');
});

test('ThaiBulkSMS default provider contract across apps and build configs', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '../../..');

  const pClient = fs.readFileSync(path.join(root, 'apps/web-passenger/src/lib/otpClient.ts'), 'utf8');
  assert.ok(pClient.includes('export async function resolveOtpProvider'));
  assert.ok(pClient.includes("process.env.NEXT_PUBLIC_OTP_PROVIDER || 'thaibulksms'"));

  const dClient = fs.readFileSync(path.join(root, 'apps/mobile-driver/src/lib/otpClient.ts'), 'utf8');
  assert.ok(dClient.includes('export async function resolveOtpProvider'));
  assert.ok(dClient.includes("process.env.NEXT_PUBLIC_OTP_PROVIDER || 'thaibulksms'"));

  const regView = fs.readFileSync(path.join(root, 'apps/web-passenger/src/features/auth/RegisterView.tsx'), 'utf8');
  assert.ok(regView.includes('resolveOtpProvider()'));
  assert.ok(regView.includes('if (shouldUseFirebase)'));
  assert.ok(regView.includes('if (usedBackendFallback || !shouldUseFirebase)'));

  const driverApp = fs.readFileSync(path.join(root, 'apps/mobile-driver/src/components/DriverApp.tsx'), 'utf8');
  assert.ok(driverApp.includes("role: 'DRIVER'"));
  assert.ok(driverApp.includes('await resolveOtpProvider()'));
  assert.ok(!driverApp.includes("process.env.NEXT_PUBLIC_OTP_PROVIDER || 'firebase'"));

  const ci = fs.readFileSync(path.join(root, '.github/workflows/build-images.yml'), 'utf8');
  assert.ok(ci.includes("vars.NEXT_PUBLIC_OTP_PROVIDER || 'thaibulksms'"));
  assert.ok(ci.includes('NEXT_PUBLIC_OTP_PROVIDER:=thaibulksms'));

  const dfP = fs.readFileSync(path.join(root, 'Dockerfile.passenger'), 'utf8');
  const dfD = fs.readFileSync(path.join(root, 'Dockerfile.driver'), 'utf8');
  assert.ok(dfP.includes('ARG NEXT_PUBLIC_OTP_PROVIDER=thaibulksms'));
  assert.ok(dfD.includes('ARG NEXT_PUBLIC_OTP_PROVIDER=thaibulksms'));

  const compose = fs.readFileSync(path.join(root, 'docker-compose.aws.yml'), 'utf8');
  const matches = compose.match(/NEXT_PUBLIC_OTP_PROVIDER:\s*\$\{NEXT_PUBLIC_OTP_PROVIDER:-thaibulksms\}/g) || [];
  assert.equal(matches.length, 2, 'docker-compose.aws.yml must default NEXT_PUBLIC_OTP_PROVIDER to thaibulksms for both passenger and driver');
});
