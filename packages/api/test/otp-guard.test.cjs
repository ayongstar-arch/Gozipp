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

test('OTP_DAILY_BUDGET alias enforces daily cap when OTP_DAILY_SMS_BUDGET is unset', async () => {
  const prevAlias = process.env.OTP_DAILY_BUDGET;
  const prevPrimary = process.env.OTP_DAILY_SMS_BUDGET;
  delete process.env.OTP_DAILY_SMS_BUDGET;
  process.env.OTP_DAILY_BUDGET = '2';
  try {
    const r = fakeRedis();
    await enforceOtpRequestGuards(r, {});
    await enforceOtpRequestGuards(r, {});
    await assert.rejects(enforceOtpRequestGuards(r, {}), (e) => status(e) === 503);
  } finally {
    if (prevAlias === undefined) delete process.env.OTP_DAILY_BUDGET;
    else process.env.OTP_DAILY_BUDGET = prevAlias;
    if (prevPrimary === undefined) delete process.env.OTP_DAILY_SMS_BUDGET;
    else process.env.OTP_DAILY_SMS_BUDGET = prevPrimary;
  }
});

test('verifyCaptcha enforces token length, urlencoded form, action, hostname, and fails closed', async () => {
  const { verifyCaptcha, TURNSTILE_OTP_ACTION } = require('../dist/common/otp-guard.js');
  const origFetch = global.fetch;
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;
  const prevHosts = process.env.TURNSTILE_HOSTNAMES;
  process.env.TURNSTILE_SECRET_KEY = 'unit-test-secret';
  process.env.TURNSTILE_HOSTNAMES = 'gozipp.app,driver.gozipp.app';
  let calls = 0;
  try {
    global.fetch = async () => { calls++; throw new Error('must not be called'); };
    await assert.rejects(verifyCaptcha('a'.repeat(2049), '1.2.3.4'), (e) => status(e) === 400);
    assert.equal(calls, 0);

    let captured = null;
    global.fetch = async (url, init) => {
      captured = { url, init };
      return {
        ok: true,
        json: async () => ({ success: true, hostname: 'gozipp.app', action: TURNSTILE_OTP_ACTION }),
      };
    };
    await verifyCaptcha('good-token', '203.0.113.10');
    assert.equal(captured.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.ok(captured.init.signal, 'siteverify fetch must pass AbortSignal timeout');
    assert.equal(captured.init.body.get('secret'), 'unit-test-secret');
    assert.equal(captured.init.body.get('response'), 'good-token');
    assert.equal(captured.init.body.get('remoteip'), '203.0.113.10');

    // Mismatched hostname rejected
    global.fetch = async () => ({
      ok: true,
      json: async () => ({ success: true, hostname: 'evil.example', action: TURNSTILE_OTP_ACTION }),
    });
    await assert.rejects(verifyCaptcha('tok', '1.2.3.4'), (e) => status(e) === 400);

    // Mismatched action rejected
    global.fetch = async () => ({
      ok: true,
      json: async () => ({ success: true, hostname: 'gozipp.app', action: 'other_action' }),
    });
    await assert.rejects(verifyCaptcha('tok', '1.2.3.4'), (e) => status(e) === 400);

    // Upstream HTTP 500 fails closed
    global.fetch = async () => ({ ok: false, status: 500, json: async () => ({ success: true }) });
    await assert.rejects(verifyCaptcha('tok', '1.2.3.4'), (e) => status(e) === 400);

    // Network error fails closed
    global.fetch = async () => { throw new Error('network down'); };
    await assert.rejects(verifyCaptcha('tok', '1.2.3.4'), (e) => status(e) === 400);
  } finally {
    global.fetch = origFetch;
    if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevSecret;
    if (prevHosts === undefined) delete process.env.TURNSTILE_HOSTNAMES;
    else process.env.TURNSTILE_HOSTNAMES = prevHosts;
  }
});

test('OtpController.otpConfig exposes only public fields (no secrets)', async () => {
  const { OtpController } = require('../dist/otp.controller.js');
  const prevProv = process.env.OTP_PROVIDER;
  const prevSite = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;
  process.env.OTP_PROVIDER = 'thaibulksms';
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = '0x4AAAAAApublic';
  process.env.TURNSTILE_SECRET_KEY = 'super-secret-value';
  try {
    const ctl = new OtpController({}, {});
    const cfg = await ctl.otpConfig();
    assert.deepEqual(cfg, {
      otpProvider: 'thaibulksms',
      turnstileSiteKey: '0x4AAAAAApublic',
      turnstileEnabled: true,
    });
    assert.equal(JSON.stringify(cfg).includes('super-secret-value'), false);
  } finally {
    if (prevProv === undefined) delete process.env.OTP_PROVIDER;
    else process.env.OTP_PROVIDER = prevProv;
    if (prevSite === undefined) delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    else process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = prevSite;
    if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevSecret;
  }
});

test('OtpProviderService & AdminController SUPER_ADMIN toggle, guards, and audit log', async () => {
  const { OtpProviderService, OTP_PROVIDER_REDIS_KEY } = require('../dist/common/otp-provider.service.js');
  const { OtpController } = require('../dist/otp.controller.js');
  const { AdminController } = require('../dist/admin.controller.js');
  const { AdminAction } = require('../dist/common/audit-log.service.js');

  const store = new Map();
  const mockRedis = {
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async set(k, v) { store.set(k, v); return 'OK'; },
  };

  const prevEnv = {
    OTP_PROVIDER: process.env.OTP_PROVIDER,
    FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    THAIBULKSMS_APP_KEY: process.env.THAIBULKSMS_APP_KEY,
    THAIBULKSMS_APP_SECRET: process.env.THAIBULKSMS_APP_SECRET,
  };

  try {
    process.env.OTP_PROVIDER = 'firebase';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.THAIBULKSMS_APP_KEY;
    delete process.env.THAIBULKSMS_APP_SECRET;

    const svc = new OtpProviderService(mockRedis);
    assert.deepEqual(await svc.getActiveProvider(), { provider: 'firebase', source: 'env_default' });

    // Safety guards reject switching to unconfigured providers
    await assert.rejects(svc.setActiveProvider('thaibulksms'), (e) => status(e) === 400);
    await assert.rejects(svc.setActiveProvider('firebase'), (e) => status(e) === 400);

    // Configure both providers and verify AdminController toggle + audit log + otpConfig parity
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{"project_id":"test"}';
    process.env.THAIBULKSMS_APP_KEY = 'k';
    process.env.THAIBULKSMS_APP_SECRET = 's';

    const audits = [];
    const adminCtl = new AdminController(
      {}, {}, {}, {},
      { logAdminAction: async (entry) => audits.push(entry) },
      {}, {}, undefined, undefined, undefined, undefined, undefined, undefined,
      svc,
    );
    const otpCtl = new OtpController({}, {}, svc);

    const switched = await adminCtl.setOtpProvider(
      { provider: 'thaibulksms' },
      { user: { id: 'adm-1', role: 'SUPER_ADMIN' }, ip: '203.0.113.9' },
    );
    assert.equal(switched.previousProvider, 'firebase');
    assert.equal(switched.activeProvider, 'thaibulksms');
    assert.equal(store.get(OTP_PROVIDER_REDIS_KEY), 'thaibulksms');
    assert.equal((await otpCtl.otpConfig()).otpProvider, 'thaibulksms');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, AdminAction.CONFIG_CHANGED);
    assert.equal(audits[0].resourceType, 'OTP_PROVIDER');
    assert.deepEqual(audits[0].metadata, { previousProvider: 'firebase', newProvider: 'thaibulksms' });

    // STRICT RBAC: only SUPER_ADMIN may read or switch OTP provider
    assert.deepEqual(Reflect.getMetadata('roles', AdminController.prototype.getOtpProvider), ['SUPER_ADMIN']);
    assert.deepEqual(Reflect.getMetadata('roles', AdminController.prototype.setOtpProvider), ['SUPER_ADMIN']);

    // NestJS DI metadata: constructor param 0 must be @Optional() @Inject('REDIS_CLIENT')
    assert.deepEqual(Reflect.getMetadata('optional:paramtypes', OtpProviderService), [0]);
    assert.deepEqual(Reflect.getMetadata('self:paramtypes', OtpProviderService), [{ index: 0, param: 'REDIS_CLIENT' }]);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Turnstile client contracts bind action otp_request and support runtime otp-config', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '../../..');

  const pClient = fs.readFileSync(path.join(root, 'apps/web-passenger/src/lib/otpClient.ts'), 'utf8');
  assert.ok(pClient.includes("TURNSTILE_OTP_ACTION = 'otp_request'"));
  assert.ok(pClient.includes("fetch('/api/v1/auth/otp-config'"));

  const dClient = fs.readFileSync(path.join(root, 'apps/mobile-driver/src/lib/otpClient.ts'), 'utf8');
  assert.ok(dClient.includes("TURNSTILE_OTP_ACTION = 'otp_request'"));
  assert.ok(dClient.includes('`${API_BASE_URL}/api/v1/auth/otp-config`'));
});
