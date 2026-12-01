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
