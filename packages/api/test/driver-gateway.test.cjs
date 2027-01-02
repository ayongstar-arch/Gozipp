// The driver app's live connection: going on and off shift, one offer per trip, giving up a job.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { AppGateway, tripIdFromMessage } = require('../dist/app.gateway.js');
const { DriverService } = require('../dist/driver.service.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { assertDriverMayWork } = require('../dist/common/driver-eligibility.js');

const quiet = { log() {}, warn() {}, error() {} };
const TRIP = '328e21ef-0f82-4bc6-bb3d-8580aa207926';
const HERE = { lat: 13.7463, lng: 100.5348 };

function gateway({ activeTrip = null, profile = { approvalStatus: 'APPROVED' }, hash = {}, dispatchError } = {}) {
  const calls = [];
  const sent = [];
  const client = { id: 'c1', join() {}, leave: (r) => calls.push(['leave', r]), emit: (e, d) => sent.push([e, d]) };
  const room = { emit: (e, d) => calls.push(['room', e, d]), to: () => room };
  const g = Object.assign(Object.create(AppGateway.prototype), {
    logger: quiet, server: { to: () => room },
    connectedUsers: new Map([['c1', { userId: 'd1', role: 'DRIVER' }]]),
    redis: {
      set: async () => 'OK', del: async () => 1, publish: async () => 1,
      hmget: async (_k, ...f) => f.map((x) => hash[x] ?? null),
      hgetall: async () => ({}),
      hset: async (_k, ...a) => { for (let i = 0; i < a.length; i += 2) hash[a[i]] = a[i + 1]; },
    },
    driverService: {
      getActiveTripForDriver: async () => activeTrip, getProfile: async () => profile,
      goOnline: async (d) => { calls.push(['online', d.driverId]); return { message: 'ok', status: 'QUEUED' }; },
      goOffline: async (id) => calls.push(['offline', id]),
      updateLiveLocation: async () => calls.push(['location']),
      recordRideProgress: async () => calls.push(['proof']),
    },
    passengerService: {
      getSearchingTripIds: async () => [],
      cancelRideByDriver: async (t, d) => calls.push(['driver-cancel', t, d]),
      getTripForDispatch: async () => {
        if (dispatchError) throw dispatchError;
        return { id: TRIP, status: 'SEARCHING', passengerId: 'p1', pickup: HERE };
      },
    },
    fairQueueService: { rankStationsByDistance: () => ['W1'], popBestDriver: async () => { calls.push(['pop']); return 'd1'; } },
    routeDeviationService: { evaluate: async () => null },
  });
  return { g, client, calls, sent, hash };
}
const names = (calls) => calls.map((c) => c[0]);

test('the trip id is understood in every format that is published', () => {
  assert.equal(tripIdFromMessage(TRIP), TRIP);
  assert.equal(tripIdFromMessage(JSON.stringify(TRIP)), TRIP);
  assert.equal(tripIdFromMessage(JSON.stringify({ tripId: TRIP })), TRIP);
  for (const bad of ['', 'null', '{}', 'undefined', '"x"', '12']) assert.equal(tripIdFromMessage(bad), null);
});

test('approved driver goes online; offline leaves the queue', async () => {
  const { g, client, calls } = gateway();
  await g.handleDriverStatus({ status: 'IDLE', location: HERE }, client);
  await g.handleDriverStatus({ status: 'OFFLINE' }, client);
  assert.deepEqual(names(calls), ['online', 'offline']);
});

test('unapproved or suspended drivers cannot go online', async () => {
  for (const profile of [{ approvalStatus: 'PENDING' }, { approvalStatus: 'APPROVED', currentStatus: 'SUSPENDED' }]) {
    const { g, client, calls, sent } = gateway({ profile });
    await g.handleDriverStatus({ status: 'IDLE', location: HERE }, client);
    assert.deepEqual(calls, []);
    assert.equal(sent[0][0], 'DRIVER_ONLINE_DENIED');
    await assert.rejects(assertDriverMayWork({ getProfile: async () => profile }, 'd1'));
  }
});

test('an IDLE position during a job is treated as a job position', async () => {
  const { g, client, calls } = gateway({ activeTrip: { id: TRIP, status: 'IN_PROGRESS' } });
  await g.handleDriverStatus({ status: 'IDLE', location: HERE }, client);
  assert.ok(!names(calls).includes('online'));
  assert.ok(names(calls).includes('proof'));
});

test('a trip on offer is not offered again until the offer ends, and errors never escape', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { g, calls, hash } = gateway();
  await g.offerTripToNextDriver(TRIP);
  await g.offerTripToNextDriver(TRIP);
  assert.equal(names(calls).filter((n) => n === 'pop').length, 1);
  hash.offerExpiresAt = String(Date.now() - 1);
  await g.offerTripToNextDriver(TRIP);
  assert.equal(names(calls).filter((n) => n === 'pop').length, 2);
  await gateway({ dispatchError: new Error('db down') }).g.offerTripToNextDriver(TRIP);
});

test('a declined job goes to the next driver, and a missed one comes back only after everyone else', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { g, client, hash } = gateway();
  const passed = {}; const offered = [];
  hash.status = 'SEARCHING';
  const isPassed = (k) => k.endsWith(':passed');
  const drop = (o, f) => f.forEach((x) => delete o[x]);
  Object.assign(g.redis, {
    hgetall: async () => ({ ...passed }), expire: async () => 1,
    hdel: async (k, ...f) => drop(isPassed(k) ? passed : hash, f),
    hset: async (k, ...a) => { for (let i = 0; i < a.length; i += 2) (isPassed(k) ? passed : hash)[a[i]] = a[i + 1]; },
  });
  // The one who passes goes straight back to the top, which is what the real score did.
  g.fairQueueService = {
    rankStationsByDistance: () => ['W1'], handleTimeout: async () => {},
    popBestDriver: async (_w, skip) => ['d1', 'd2', 'd3'].find((d) => !skip.has(d)) ?? null,
  };
  const room = { emit: (e) => { if (e === 'RIDE_OFFER') offered.push(hash.offeredDriverId); }, to: () => room };
  g.server = { to: () => room };
  await g.offerTripToNextDriver(TRIP);
  await g.handleTripReject({ tripId: TRIP }, client); // d1 declines
  assert.deepEqual(offered, ['d1', 'd2']);
  await g.expireDriverOffer(TRIP, 'd2', 'W1');
  await g.expireDriverOffer(TRIP, 'd3', 'W1');
  await g.expireDriverOffer(TRIP, 'd2', 'W1');
  assert.deepEqual(offered, ['d1', 'd2', 'd3', 'd2', 'd3'], 'd1 is never asked again, the others take turns');
});

test('popBestDriver passes over skipped drivers and leaves them in the queue', async () => {
  const { FairQueueService } = require('../dist/fair-queue.service.js');
  const queue = ['d1', 'd2', 'd3'];
  const fq = Object.assign(Object.create(FairQueueService.prototype), { logger: quiet, redis: {
    zrevrange: async (_k, a, b) => queue.slice(a, b === -1 ? undefined : b + 1),
    zrem: async (_k, d) => queue.splice(queue.indexOf(d), 1).length,
  } });
  assert.equal(await fq.popBestDriver('W1', new Set(['d1'])), 'd2');
  assert.deepEqual(queue, ['d1', 'd3']);
  assert.equal(await fq.popBestDriver('W1'), 'd1');
  assert.equal(await fq.popBestDriver('W1', new Set(['d3'])), null);
});

test('closing the chat keeps the trip room; giving up a job reaches the service', async () => {
  const { g, client, calls } = gateway();
  await g.handleChatLeaveRoom({ tripId: TRIP }, client);
  assert.deepEqual(calls, []);
  await g.handleTripDriverCancel({ tripId: TRIP }, client);
  assert.deepEqual(calls, [['driver-cancel', TRIP, 'd1']]);
});

test('driver cancel: own trip only, before the ride starts, and the passenger is always refunded', async () => {
  const make = (status) => {
    const refunds = []; const events = [];
    const trip = { id: TRIP, driver_id: 'd1', passenger_id: 'p1', status, credits_used: 5, points_charge_status: 'CHARGED',
      pricing_snapshot: { cancelRefundRule: 'REFUND_BEFORE_ARRIVAL' } };
    const svc = Object.assign(Object.create(PassengerService.prototype), {
      logger: quiet,
      tripRepo: {
        findOne: async ({ where }) => (Object.entries(where).every(([k, v]) => trip[k] === v) ? { ...trip } : null),
        update: async (_id, v) => { Object.assign(trip, v); }, manager: { query: async () => {} },
      },
      driverRepo: { update: async () => {} },
      redis: { set: async () => 'OK', del: async () => 1, get: async () => null, hset: async () => 1, publish: async (_c, d) => { events.push(JSON.parse(d)); return 1; } },
      creditService: { refundForRide: async (...a) => { refunds.push(a[2]); return true; } },
    });
    return { svc, trip, refunds, events };
  };
  const a = make('DRIVER_ARRIVED');
  await a.svc.cancelRideByDriver(TRIP, 'd1');
  assert.equal(a.trip.status, 'CANCELLED');
  assert.equal(a.trip.cancel_reason, 'DRIVER_CANCELLED');
  assert.deepEqual(a.refunds, [5]);
  assert.equal(a.events[0].cancelledBy, 'DRIVER');
  await assert.rejects(make('ACCEPTED').svc.cancelRideByDriver(TRIP, 'other'));
  await assert.rejects(make('IN_PROGRESS').svc.cancelRideByDriver(TRIP, 'd1'));
  const p = make('DRIVER_ARRIVED');
  await p.svc.cancelRide(TRIP, 'p1');
  assert.deepEqual(p.refunds, [], 'passenger rule unchanged: no refund after arrival');
});

test('offline keeps a driver who has a job on that job', async () => {
  const calls = [];
  const svc = (active) => Object.assign(Object.create(DriverService.prototype), {
    logger: quiet, getActiveTripForDriver: async () => active,
    redis: { hget: async () => 'W1', zrem: async (...a) => calls.push(a), hdel: async () => 1, hset: async () => 1, del: async () => 1 },
    driverRepo: { update: async () => {} },
  });
  assert.equal((await svc({ id: TRIP }).goOffline('d1')).status, 'BUSY');
  assert.deepEqual(calls, []);
  assert.equal((await svc(null).goOffline('d1')).status, 'OFFLINE');
  assert.deepEqual(calls[0], ['win:W1:queue', 'd1']);
});

test('the ride endpoints the passenger app calls are registered', () => {
  const { AppModule } = require('../dist/app.module.js');
  const { RideController } = require('../dist/passenger.controller.js');
  assert.ok(Reflect.getMetadata('controllers', AppModule).includes(RideController));
});
