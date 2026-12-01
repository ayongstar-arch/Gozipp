// Scheduled ride worker: activates due bookings, re-offers, expires; one instance at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ScheduledRideWorker } = require('../dist/scheduled-ride.worker.js');

function setup({ lock = 'OK' } = {}) {
  const published = [], sql = [];
  const ds = { query: async (q) => {
    sql.push(q);
    if (q.includes("SET status = 'SEARCHING'")) return [[{ id: 't-due' }], 1];
    if (q.startsWith('SELECT')) return [{ id: 't-due' }, { id: 't-old' }];
    if (q.includes("TIMEOUT_NO_DRIVER")) return [[{ id: 't-late' }], 1];
    return [];
  } };
  const w = new ScheduledRideWorker(ds);
  const keys = new Set();
  w.redis = {
    set: async (k, v, ex, ttl, nx) => { if (k.startsWith('lock:')) return lock; if (nx === 'NX' && keys.has(k)) return null; keys.add(k); return 'OK'; },
    hset: async () => 1,
    publish: async (ch, msg) => published.push([ch, JSON.parse(msg)]),
    disconnect() {},
  };
  return { w, published, sql };
}

test('activates due bookings and dispatches them once', async () => {
  const { w, published } = setup();
  const r = await w.tick();
  assert.deepEqual(r, { activated: 1, redispatched: 1, expired: 1 });
  // t-due dispatched on activation; not re-dispatched in the same tick; t-old re-offered
  assert.deepEqual(published, [['ride:requested', 't-due'], ['ride:requested', 't-old']]);
});

test('does nothing when another instance holds the lock', async () => {
  const { w, sql } = setup({ lock: null });
  assert.deepEqual(await w.tick(), { activated: 0, redispatched: 0, expired: 0 });
  assert.equal(sql.length, 0);
});
