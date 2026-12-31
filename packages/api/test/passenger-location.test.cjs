// GPLS: moving the pickup after acceptance, and live sharing while waiting (docs/gpls/GPLS_TECHNICAL_BLUEPRINT.md).
// Redis cases run with GPLS_TEST_REDIS_URL (a throwaway Redis).
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('reflect-metadata');
if (process.env.GPLS_TEST_REDIS_URL) process.env.REDIS_URL = process.env.GPLS_TEST_REDIS_URL;
const { PassengerLocationService } = require('../dist/passenger-location.service.js');
const { AppGateway } = require('../dist/app.gateway.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const M = 1 / 111195; // one metre of latitude
const TRIP = randomUUID();
const row = (over = {}) => ({
  id: TRIP, passenger_id: 'p', driver_id: 'd', status: 'ACCEPTED', service_type: 'MOTO', fare: 50,
  pickup_lat: 13.7, pickup_lng: 100.5, pickup_revision: 0, pickup_original: null, ...over,
});

function pickupService(trip, { zones, updated = true } = {}) {
  const writes = [];
  const service = Object.assign(Object.create(PassengerLocationService.prototype), {
    logger: quiet, zones,
    redis: { hset: async () => 1, publish: async (...a) => writes.push(a) },
    query: async (sql, params) => {
      if (sql.startsWith('SELECT')) return trip ? [trip] : [];
      if (sql.startsWith('UPDATE')) {
        writes.push([sql, params]);
        return [updated ? [{ driver_id: 'd', pickup_revision: trip.pickup_revision + 1, pickup_lat: params[2], pickup_lng: params[3], pickup_address: params[4] }] : [], 0];
      }
      return [];
    },
  });
  return { service, writes };
}
const move = (metres, revision = 0) => ({ lat: 13.7 + metres * M, lng: 100.5, revision });

test('the pickup moves up to 200 m and never touches fare or driver', async () => {
  const { service, writes } = pickupService(row());
  assert.equal((await service.changePickup(TRIP, 'p', move(199))).revision, 1);
  assert.doesNotMatch(writes[0][0].split('WHERE')[0], /fare|driver_id|status|distance_km|credits/);
  assert.equal(JSON.parse(writes.at(-1)[1]).driverId, 'd');
  await assert.rejects(pickupService(row()).service.changePickup(TRIP, 'p', move(201)), { status: 400 });
});

test('small moves cannot add up: the limit counts from the first pickup', async () => {
  const trip = row({ pickup_revision: 1, pickup_lat: 13.7 + 150 * M, pickup_original: { lat: 13.7, lng: 100.5 } });
  await assert.rejects(pickupService(trip).service.changePickup(TRIP, 'p', move(260, 1)), { status: 400 });
});

test('refused: fourth change, old revision, arrived driver, other zone, lost race, not own trip', async () => {
  const go = (trip, dto, opt) => pickupService(trip, opt).service.changePickup(TRIP, 'p', dto);
  await assert.rejects(go(row({ pickup_revision: 3 }), move(1, 3)), { status: 400 });
  await assert.rejects(go(row({ pickup_revision: 1 }), move(1, 0)), { status: 409 });
  await assert.rejects(go(row({ status: 'DRIVER_ARRIVED' }), move(1)), { status: 409 });
  const zones = { checkAvailability: (lat) => ({ matchedZone: { id: lat > 13.7005 ? 'B' : 'A' } }) };
  await assert.rejects(go(row(), move(150), { zones }), { status: 400 });
  await assert.rejects(go(row(), move(1), { updated: false }), { status: 409 });
  await assert.rejects(go(null, move(1)), { status: 404 });
});

test('live sharing is off unless switched on', async () => {
  delete process.env.PASSENGER_LIVE_LOCATION_ENABLED;
  const service = Object.assign(Object.create(PassengerLocationService.prototype), { logger: quiet });
  assert.deepEqual(await service.liveOptions('p'), { enabled: false, consented: false });
  assert.equal((await service.start(TRIP, 'p', true)).code, 'DISABLED');
  assert.equal((await service.update({}, 'p')).code, 'DISABLED');
});

test('the gateway sends the distance to the assigned driver only, and tells the passenger just ok', async () => {
  const sent = [];
  const view = { tripId: TRIP, state: 'ACTIVE', fromPickupM: 40, accuracyM: 10 };
  const g = Object.assign(Object.create(AppGateway.prototype), {
    logger: quiet,
    connectedUsers: new Map([['s', { userId: 'p', role: 'PASSENGER' }], ['x', { userId: 'd', role: 'DRIVER' }]]),
    server: { to: (room) => ({ emit: (event, data) => sent.push([room, event, data]) }) },
    passengerLocation: { update: async () => ({ ok: true, driverId: 'd', view }) },
  });
  assert.deepEqual(await g.handleLiveUpdate({}, { id: 's' }), { ok: true });
  assert.deepEqual(sent, [['user:d', 'PASSENGER_LIVE', view]]);
  assert.equal((await g.handleLiveUpdate({}, { id: 'x' })).code, 'NOT_ALLOWED');
  assert.equal(sent.length, 1);
});

test('a session belongs to one driver, keeps order, and is forgotten when it ends', { skip: !process.env.GPLS_TEST_REDIS_URL }, async () => {
  process.env.PASSENGER_LIVE_LOCATION_ENABLED = 'true';
  let trip = row({ id: randomUUID() });
  const events = [];
  const service = new PassengerLocationService({
    query: async (sql, params) => {
      if (sql.includes('FROM trips')) return [trip];
      if (sql.includes('FROM passengers')) return [{ phone: '0' }];
      if (sql.includes('INTO trip_location_events')) events.push(params);
      return [];
    },
  });
  try {
    const at = Date.now();
    const point = (over) => ({ tripId: trip.id, lat: 13.7 + 40 * M, lng: 100.5, accuracyM: 10, capturedAt: at, ...over });
    assert.equal((await service.start(trip.id, 'p')).code, 'CONSENT_REQUIRED');
    assert.ok((await service.start(trip.id, 'p', true)).ok);
    const first = await service.update(point(), 'p');
    assert.deepEqual(first.view, { tripId: trip.id, state: 'ACTIVE', fromPickupM: 40, accuracyM: 10 });
    assert.equal((await service.update(point({ capturedAt: at - 1 }), 'p')).code, 'STALE');
    assert.equal((await service.update(point({ capturedAt: at + 1 }), 'p')).code, 'TOO_FAST');
    trip = { ...trip, driver_id: 'e' };
    const moved = await service.update(point({ capturedAt: at + 2 }), 'p');
    assert.equal(moved.ended.reason, 'REASSIGNED');
    assert.equal(moved.ended.driverId, 'd');
    assert.equal(await service.end(trip.id, 'STOPPED'), null);
    assert.ok(!JSON.stringify(events).includes('13.7'));
  } finally {
    delete process.env.PASSENGER_LIVE_LOCATION_ENABLED;
    service.onModuleDestroy();
  }
});
