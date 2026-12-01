// Web Push for job offers: token registry, no-credential skip, and token validation.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PushService, PushTokenController } = require('../dist/common/push.service.js');

function fakeRedis() {
  const sets = new Map();
  return {
    sets,
    async sadd(k, v) { (sets.get(k) || sets.set(k, new Set()).get(k)).add(v); },
    async srem(k, v) { sets.get(k)?.delete(v); },
    async smembers(k) { return [...(sets.get(k) || [])]; },
    async expire() { return 1; },
    disconnect() {},
  };
}

function makeService() {
  const svc = new PushService();
  svc.redis.disconnect();
  Object.defineProperty(svc, 'redis', { value: fakeRedis() });
  return svc;
}

test('tokens are stored per driver and removable', async () => {
  const svc = makeService();
  await svc.addToken('d1', 'tok-aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.deepEqual(await svc.redis.smembers('push:tokens:d1'), ['tok-aaaaaaaaaaaaaaaaaaaaaaaa']);
  await svc.removeToken('d1', 'tok-aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.deepEqual(await svc.redis.smembers('push:tokens:d1'), []);
});

test('notifyJobOffer skips quietly without Firebase credentials', async () => {
  const prev = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '/nonexistent/sa.json';
  const svc = makeService();
  await svc.addToken('d1', 'tok-aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.deepEqual(await svc.notifyJobOffer('d1', 't1'), { sent: 0 });
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = prev;
});

test('controller uses the driver id from the session and rejects junk tokens', async () => {
  const svc = makeService();
  const ctl = new PushTokenController(svc);
  assert.deepEqual(await ctl.register({ user: { sub: 'd9' } }, { token: 'short' }), { success: false });
  assert.deepEqual(await ctl.register({ user: { sub: 'd9' } }, { token: 'x'.repeat(40) }), { success: true });
  assert.deepEqual(await svc.redis.smembers('push:tokens:d9'), ['x'.repeat(40)]);
});
