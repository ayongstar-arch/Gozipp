// The control centre moves a trip to another driver: the first driver stops hearing it, and nobody gets two jobs.
// Database cases run with REASSIGN_TEST_DATABASE_URL (a throwaway database with the API schema).
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('reflect-metadata');
const { AppGateway } = require('../dist/app.gateway.js');
const { AdminService } = require('../dist/admin.service.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const TRIP = randomUUID();

async function relay(evt, activeTrip) {
  const calls = [];
  let onMessage;
  const g = Object.assign(Object.create(AppGateway.prototype), {
    logger: quiet,
    subscriber: { subscribe: async () => {}, on: (_e, fn) => (onMessage = fn) },
    server: {
      in: (room) => ({ socketsLeave: (r) => calls.push(['leave', room, r]), socketsJoin: (r) => calls.push(['join', room, r]) }),
      to: (room) => ({ emit: (event, data) => calls.push(['emit', room, event, data]) }),
    },
    driverService: { getActiveTripForDriver: async () => activeTrip },
  });
  await g.onModuleInit();
  onMessage('admin:trip:intervention', JSON.stringify(evt));
  await new Promise((r) => setImmediate(r));
  return calls;
}

test('the previous driver leaves the trip room before anything is sent to it', async () => {
  const calls = await relay(
    { type: 'TRIP_REASSIGNED', tripId: TRIP, status: 'ACCEPTED', passengerId: 'p', driverId: 'B', previousDriverId: 'A' },
    { id: TRIP, pickup: { lat: 1, lng: 2 } },
  );
  const left = calls.findIndex((c) => c[0] === 'leave' && c[1] === 'user:A' && c[2] === `trip:${TRIP}`);
  const firstToRoom = calls.findIndex((c) => c[0] === 'emit' && c[1] === `trip:${TRIP}`);
  assert.ok(left >= 0 && left < firstToRoom, JSON.stringify(calls.map((c) => c.slice(0, 3))));
  assert.ok(calls.some((c) => c[0] === 'join' && c[1] === 'user:B'));
  assert.ok(calls.some((c) => c[1] === 'user:A' && c[2] === 'TRIP_CANCELLED'));
  const job = calls.find((c) => c[1] === 'user:B' && c[2] === 'STATE_RESTORED');
  assert.equal(job[3].trip.pickup.lat, 1);
});

test('a trip that moved on again is not sent to the driver, and other events leave rooms alone', async () => {
  const moved = await relay({ type: 'TRIP_REASSIGNED', tripId: TRIP, driverId: 'B', previousDriverId: null }, null);
  assert.ok(!moved.some((c) => c[2] === 'STATE_RESTORED' || c[0] === 'leave'));
  const other = await relay({ type: 'TRIP_NOTE_ADDED', tripId: TRIP, driverId: 'B' }, null);
  assert.ok(!other.some((c) => c[0] === 'leave' || c[0] === 'join'));
});

test('a short Redis failure does not lose the message', async () => {
  let calls = 0;
  const service = Object.assign(Object.create(AdminService.prototype), {
    redis: { publish: async () => { if (++calls < 3) throw new Error('connecting'); return 1; } },
  });
  assert.equal(await service.publishReliably('c', 'm'), 1);
  assert.equal(calls, 3);
  calls = -99;
  await assert.rejects(service.publishReliably('c', 'm', 2), /connecting/);
});

const url = process.env.REASSIGN_TEST_DATABASE_URL;
test('one owner and one job lock, whatever happens at the same time', { skip: !url }, async () => {
  const { DataSource } = require('typeorm');
  const ds = await new DataSource({ type: 'postgres', url }).initialize();
  const ids = { pax: randomUUID(), A: randomUUID(), B: randomUUID(), C: randomUUID(), t1: randomUUID(), t2: randomUUID() };
  const service = Object.assign(Object.create(AdminService.prototype), { logger: quiet, tripRepo: { manager: ds.manager } });
  const owner = async (t) => (await ds.query('SELECT driver_id FROM trips WHERE id = $1', [t]))[0].driver_id;
  const locks = async (t) => (await ds.query('SELECT driver_id FROM driver_active_assignments WHERE trip_id = $1', [t])).map((r) => r.driver_id);
  const phone = () => '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  try {
    await ds.query('INSERT INTO passengers(id, phone, name) VALUES ($1, $2, $3)', [ids.pax, phone(), 'P']);
    for (const d of [ids.A, ids.B, ids.C]) {
      await ds.query(`INSERT INTO drivers(id, phone, name, approval_status, current_status) VALUES ($1, $2, 'D', 'APPROVED', 'IDLE')`, [d, phone()]);
    }
    for (const [t, d, s] of [[ids.t1, ids.A, 'ACCEPTED'], [ids.t2, null, 'SEARCHING']]) {
      await ds.query(
        `INSERT INTO trips(id, passenger_id, driver_id, pickup_lat, pickup_lng, pickup_address, dest_lat, dest_lng, dest_address, status)
         VALUES ($1, $2, $3, 13.7, 100.5, 'a', 13.8, 100.5, 'b', $4)`, [t, ids.pax, d, s]);
    }
    await ds.query(`INSERT INTO driver_active_assignments(driver_id, trip_id, service_type, vehicle_id) VALUES ($1, $2, 'MOTO', $1)`, [ids.A, ids.t1]);

    assert.equal(await service.moveTripToDriver(ids.t1, ids.B, null), ids.A);
    assert.deepEqual([await owner(ids.t1), await locks(ids.t1)], [ids.B, [ids.B]]);
    await assert.rejects(service.moveTripToDriver(ids.t1, ids.B, null), { status: 400 });

    // B is busy: refused, and the second trip is untouched
    await assert.rejects(service.moveTripToDriver(ids.t2, ids.B, null), { status: 409 });
    assert.deepEqual([await owner(ids.t2), await locks(ids.t2)], [null, []]);

    // C has just accepted t2 (lock row first, trip row next): the control centre must not take it over half-way
    await ds.query(`INSERT INTO driver_active_assignments(driver_id, trip_id, service_type, vehicle_id) VALUES ($1, $2, 'MOTO', $1)`, [ids.C, ids.t2]);
    await assert.rejects(service.moveTripToDriver(ids.t2, ids.A, null), { status: 409 });
    assert.deepEqual(await locks(ids.t2), [ids.C]);
    await ds.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [ids.t2]);

    // The same free driver for two trips at once: only one wins
    await ds.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [ids.t1]);
    await ds.query(`UPDATE trips SET driver_id = NULL, status = 'SEARCHING' WHERE id = $1`, [ids.t1]);
    const both = await Promise.allSettled([ids.t1, ids.t2].map((t) => service.moveTripToDriver(t, ids.A, null)));
    assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(both.find((r) => r.status === 'rejected').reason.status, 409);
  } finally {
    await ds.query('DELETE FROM trips WHERE passenger_id = $1', [ids.pax]);
    await ds.query('DELETE FROM drivers WHERE id = ANY($1)', [[ids.A, ids.B, ids.C]]);
    await ds.query('DELETE FROM passengers WHERE id = $1', [ids.pax]);
    await ds.destroy();
  }
});
