const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class FakeRedis {
  constructor() { this.hashes = new Map(); }
  async hset() { return 1; }
  async set() { return 'OK'; }
  async get() { return null; }
  async del() { return 1; }
  async zrem() { return 1; }
  async hget() { return null; }
  async hdel() { return 1; }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: FakeRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { DriverService } = require('../dist/driver.service.js');

function buildService(trip) {
  const tripRepo = {
    async findOne({ where }) {
      const matchesTrip = where.id === trip.id;
      const matchesDriver = !where.driver_id || where.driver_id === trip.driver_id;
      return matchesTrip && matchesDriver ? trip : null;
    },
    async update(id, values) {
      assert.equal(id, trip.id);
      Object.assign(trip, values);
      return { affected: 1 };
    },
  };
  return new DriverService({}, {}, tripRepo, {}, {}, {}, {}, {}, {}, {});
}

test('driver can rate a passenger once after completion', async () => {
  const trip = { id: 'trip-1', driver_id: 'driver-1', passenger_id: 'passenger-1', status: 'COMPLETED', driver_rating: null };
  const service = buildService(trip);

  const result = await service.ratePassenger('trip-1', 'driver-1', 5, '  สุภาพ  ');
  assert.equal(result.success, true);
  assert.equal(trip.driver_rating, 5);
  assert.equal(trip.driver_note, 'สุภาพ');

  await assert.rejects(
    service.ratePassenger('trip-1', 'driver-1', 4),
    /ให้คะแนนผู้โดยสารเที่ยวนี้แล้ว/,
  );
});

test('driver rating rejects invalid stars, wrong driver and unfinished trips', async () => {
  const completed = { id: 'trip-1', driver_id: 'driver-1', status: 'COMPLETED', driver_rating: null };
  const service = buildService(completed);

  await assert.rejects(service.ratePassenger('trip-1', 'driver-1', 0), /1-5 ดาว/);
  await assert.rejects(service.ratePassenger('trip-1', 'driver-1', 6), /1-5 ดาว/);
  await assert.rejects(service.ratePassenger('trip-1', 'other-driver', 5), /ไม่พบเที่ยวนี้/);

  const active = { id: 'trip-2', driver_id: 'driver-1', status: 'IN_PROGRESS', driver_rating: null };
  await assert.rejects(buildService(active).ratePassenger('trip-2', 'driver-1', 5), /หลังจบเที่ยว/);
});

test.after(() => { Module._load = originalLoad; });
