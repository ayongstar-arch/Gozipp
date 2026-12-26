// Phase 0: Firebase phone login must reject forged or phone-less tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FirebaseService } = require('../dist/auth/firebase.service.js');
const { AuthService } = require('../dist/auth/auth.service.js');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
// Unsigned token with correct-looking claims: the old fallback accepted this.
const forged = `${b64({ alg: 'none' })}.${b64({ iss: 'https://securetoken.google.com/gozipp-706bd', aud: 'gozipp-706bd', exp: now + 3600, sub: 'attacker', phone_number: '+66812345678' })}.x`;

function svcWith(auth) {
  const s = Object.create(FirebaseService.prototype);
  s.logger = { warn() {}, error() {}, log() {} };
  s.getAuth = () => auth;
  return s;
}

test('forged unsigned token is rejected when the SDK rejects it', async () => {
  const s = svcWith({ verifyIdToken: async () => { throw Object.assign(new Error('bad sig'), { code: 'auth/argument-error' }); } });
  await assert.rejects(s.verifyIdToken(forged), (e) => e.getStatus() === 401);
});

test('no SDK available -> 503, never decode claims locally', async () => {
  await assert.rejects(svcWith(null).verifyIdToken(forged), (e) => e.getStatus() === 503);
});

test('valid token passes through SDK result', async () => {
  const s = svcWith({ verifyIdToken: async () => ({ uid: 'u1', phone_number: '+66812345678' }) });
  assert.deepEqual(await s.verifyIdToken('real'), { uid: 'u1', phone_number: '+66812345678' });
});

function authWith(decoded) {
  const a = Object.create(AuthService.prototype);
  a.logger = { warn() {}, error() {}, log() {} };
  a.firebaseService = { verifyIdToken: async () => decoded, toLocalPhone: FirebaseService.prototype.toLocalPhone };
  return a;
}

test('token without phone_number cannot log in as the phone sent in the body', async () => {
  await assert.rejects(authWith({ uid: 'x' }).verifyFirebaseLogin('tok', '0812345678', 'A B', 'PASSENGER'), (e) => e.getStatus() === 401);
});

test('account is looked up by the verified token phone, not the phone in the body', async () => {
  const a = authWith({ uid: 'x', phone_number: '+66899999999' });
  let looked;
  a.passengerRepo = { findOne: async ({ where }) => { looked = where.phone; throw new Error('stop'); } };
  a.dataSource = { query: async () => { throw new Error('stop'); } };
  await a.verifyFirebaseLogin('tok', '0812345678', 'A B', 'PASSENGER').catch(() => {});
  assert.equal(looked, '0899999999');
});

test('setPin enforces exactly 6 digits (rejects 4-digit PIN, accepts 6-digit PIN)', async () => {
  const a = Object.create(AuthService.prototype);
  let savedHash = null;
  a.passengerRepo = { update: async (_id, patch) => { savedHash = patch.pin_hash; } };
  a.driverRepo = { update: async (_id, patch) => { savedHash = patch.pin_hash; } };
  a.auditLog = { log: async () => {} };

  await assert.rejects(a.setPin('u1', '1234', 'PASSENGER'), (e) => e.getStatus() === 400);
  assert.equal(savedHash, null);

  const prevPepper = process.env.PIN_PEPPER;
  process.env.PIN_PEPPER = 'test-pepper-0123456789abcdef0123456789abcdef';
  try {
    const res = await a.setPin('u1', '123456', 'PASSENGER');
    assert.deepEqual(res, { success: true });
    assert.ok(typeof savedHash === 'string' && savedHash.length > 20);
  } finally {
    if (prevPepper === undefined) delete process.env.PIN_PEPPER;
    else process.env.PIN_PEPPER = prevPepper;
  }
});

test('OTP production contracts: BFF consent forwarding, CSP reCAPTCHA, Driver API base URL and 6-digit PIN', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '../../..');

  const route = fs.readFileSync(path.join(root, 'apps/web-passenger/src/app/api/v1/auth/firebase-verify/route.ts'), 'utf8');
  for (const field of ['acceptTerms', 'marketingOptIn', 'trafficAnalysisOptIn', 'x-client-platform']) {
    assert.ok(route.includes(field), `firebase-verify BFF route must forward ${field}`);
  }

  const nextConfig = fs.readFileSync(path.join(root, 'apps/web-passenger/next.config.js'), 'utf8');
  const scriptSrc = nextConfig.match(/script-src[^\r\n]*/)?.[0] || '';
  const frameSrc = nextConfig.match(/frame-src[^\r\n]*/)?.[0] || '';
  for (const host of ['https://www.google.com', 'https://www.recaptcha.net']) {
    assert.ok(scriptSrc.includes(host), `CSP script-src must allow ${host}`);
    assert.ok(frameSrc.includes(host), `CSP frame-src must allow ${host}`);
  }

  const driverApp = fs.readFileSync(path.join(root, 'apps/mobile-driver/src/components/DriverApp.tsx'), 'utf8');
  assert.ok(driverApp.includes('`${API_BASE_URL}/api/v1/auth/firebase-verify`'), 'DriverApp must call firebase-verify with API_BASE_URL');
  assert.ok(!driverApp.includes("fetch('/api/v1/auth/firebase-verify'"), 'DriverApp must not call relative /api/v1/auth/firebase-verify');
  assert.ok(driverApp.includes("useState(['', '', '', '', '', ''])"), 'DriverApp pinCode must default to 6 digits');
  assert.ok(!driverApp.includes("useState(['', '', '', ''])"), 'DriverApp must not use 4-digit pinCode state');
});
