const test = require('node:test');
const assert = require('node:assert/strict');
const { PassengerService } = require('../dist/passenger.service.js');

const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;

function make(drivers, rides, live = {}) {
  const seen = {};
  const qb = { getRawMany: async () => rides };
  for (const m of ['select', 'addSelect', 'groupBy']) qb[m] = () => qb;
  for (const m of ['where', 'andWhere']) qb[m] = (_sql, params) => (Object.assign(seen, params), qb);
  const service = Object.create(PassengerService.prototype);
  service.driverRepo = { find: async (o) => ((seen.find = o.where), drivers) };
  service.tripRepo = { createQueryBuilder: () => qb };
  service.redis = { hget: async (key) => live[key.split(':')[1]] ?? null };
  return { service, seen };
}

test('saved driver status: fresh, stale and busy drivers', async () => {
  const now = new Date();
  const old = new Date(Date.now() - 3600000);
  const base = { rating: '4.80', total_trips: 9, phone: '0811111111' };
  const { service, seen } = make(
    [
      { ...base, id: id(1), current_status: 'IDLE', last_seen_at: now },
      { ...base, id: id(2), current_status: 'IDLE', last_seen_at: old },
      { ...base, id: id(3), current_status: 'BUSY', last_seen_at: old },
      { ...base, id: id(4), current_status: 'IDLE', last_seen_at: null },
    ],
    [{ driverId: id(2), lastRideAt: old }],
    { [id(3)]: String(Date.now()) },
  );
  const out = await service.getSavedDriverStatus('p1', [id(1), id(2), id(3), id(4)]);
  assert.deepEqual(out.map((d) => d.status), ['AVAILABLE', 'OFFLINE', 'BUSY', 'OFFLINE']);
  assert.equal(out[1].lastRideAt, old);
  assert.equal(out[0].lastRideAt, null);
  assert.equal(seen.passengerId, 'p1');
  assert.equal(seen.find.approval_status, 'APPROVED');
  assert.ok(!JSON.stringify(out).includes('0811111111'));
});

test('saved driver status: ignores bad ids and caps the list', async () => {
  const { service, seen } = make([], []);
  assert.deepEqual(await service.getSavedDriverStatus('p1', ['', "x' OR 1=1"]), []);
  assert.equal(seen.find, undefined);
  const many = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-0000000000${10 + i}`);
  await service.getSavedDriverStatus('p1', many);
  assert.equal(seen.ids.length, 20);
});

test('vest number: validation and search', async () => {
  const { parseVestNumber } = require('../dist/common/vest-number.js');
  assert.equal(parseVestNumber(' a-07 '), 'A-07');
  assert.equal(parseVestNumber('  '), null);
  assert.equal(parseVestNumber(undefined), null);
  for (const bad of ['<b>1</b>', '12345678901', '-1', '1 2']) assert.throws(() => parseVestNumber(bad));

  for (const typed of ['12', 'เบอร์ 12', 'วินเบอร์ 12', 'เบอร์เสื้อ 12']) {
    const params = {};
    const qb = { getMany: async () => [{ id: id(1), name: 'สมชาย', plate: '1กข 1', vest_number: '12' }] };
    for (const m of ['where', 'andWhere']) qb[m] = (_s, p) => (Object.assign(params, p), qb);
    for (const m of ['addSelect', 'orderBy', 'limit']) qb[m] = () => qb;
    const service = Object.create(PassengerService.prototype);
    service.driverRepo = { createQueryBuilder: () => qb };
    const [found] = await service.lookupDrivers(typed);
    assert.equal(params.vest, '12', typed);
    assert.equal(found.vestNumber, '12');
  }
});

test('vest number: a driver changes only their own, and registration keeps nickname and vest', async () => {
  const { DriverController } = require('../dist/driver.controller.js');
  const { AuthService } = require('../dist/auth/auth.service.js');
  let args;
  const c = new DriverController({ updateVestNumber: async (...a) => (args = a) });
  await c.updateVestNumber({ vestNumber: '9', driverId: id(2) }, { user: { sub: id(1) } });
  assert.deepEqual(args, [id(1), '9']);

  const auth = Object.create(AuthService.prototype);
  const existing = { name: 'ก', nickname: 'พี่เอก', vest_number: '07' };
  auth.driverRepo = { findOne: async () => existing, save: async (d) => d };
  await auth.registerDriver({ phoneNumber: '0811111111', fullName: 'ข' });
  assert.equal(existing.vest_number, '07'); // omitted fields are not wiped
  await auth.registerDriver({ phoneNumber: '0811111111', fullName: 'ข', nickname: ' พี่ข ', vestNumber: '8' });
  assert.deepEqual([existing.nickname, existing.vest_number], ['พี่ข', '8']);
});
