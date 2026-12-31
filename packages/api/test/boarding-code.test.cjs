// The passenger says a 4-digit code, the driver compares it and starts the trip with one press.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { DriverService } = require('../dist/driver.service.js');

const setup = (trip) => {
  const service = Object.assign(Object.create(DriverService.prototype), {
    logger: { warn() {}, log() {}, error() {} },
    redis: { hset: async () => 1 },
    tripRepo: { findOne: async () => ({ ...trip }), update: async (_id, change) => Object.assign(trip, change) },
  });
  return service;
};

test('arriving gives a fresh 4-digit code, leading zeros kept', async () => {
  const codes = new Set();
  for (let i = 0; i < 50; i++) {
    const trip = { id: 't', driver_id: 'd', status: 'ACCEPTED' };
    const result = await setup(trip).markDriverArrived('d', 't');
    assert.match(result.boardingCode, /^\d{4}$/);
    assert.equal(trip.boarding_code, result.boardingCode);
    codes.add(result.boardingCode);
  }
  assert.ok(codes.size > 40);
});

test('only a pressed confirmation is recorded; an older app can still start', async () => {
  for (const [confirmed, recorded] of [[true, true], [false, false], [undefined, false]]) {
    const trip = { id: 't', driver_id: 'd', status: 'DRIVER_ARRIVED', boarding_code: '0427' };
    await setup(trip).startTrip('d', 't', confirmed);
    assert.equal(trip.status, 'IN_PROGRESS');
    assert.equal(Boolean(trip.boarding_confirmed_at), recorded);
  }
});

test('the code cannot skip arriving', async () => {
  await assert.rejects(setup({ id: 't', driver_id: 'd', status: 'ACCEPTED' }).startTrip('d', 't', true), { status: 400 });
});
