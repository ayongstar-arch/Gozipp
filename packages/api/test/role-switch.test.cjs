// Moving between the passenger and the driver account of one person.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { RoleSwitchService } = require('../dist/role-switch.service.js');
const { assertDriverMayWork } = require('../dist/common/driver-eligibility.js');

const PHONE = '0812345678';
const refused = (code) => (e) => e.getStatus() === code;

function setup({ driver, passenger, busy = false, riding = false } = {}) {
  const rows = {
    DRIVER: driver === null ? [] : [{ id: 'd1', phone: PHONE, name: 'สมชาย', pin_hash: 'x', linked: null, ...driver }],
    PASSENGER: passenger ? [{ id: 'p1', phone: PHONE, name: 'สมชาย', pin_hash: 'x', ...passenger }] : [],
  };
  const store = new Map();
  const consents = [];
  const redis = {
    set: async (k, v) => { store.set(k, v); }, get: async (k) => store.get(k) ?? null, expire: async () => 1,
    multi: () => { const out = []; const m = { get: (k) => { out.push([null, store.get(k) ?? null]); return m; }, del: (k) => { store.delete(k); return m; }, exec: async () => out }; return m; },
  };
  const service = Object.assign(Object.create(RoleSwitchService.prototype), {
    redis,
    dataSource: { query: async (sql, p) => {
      if (sql.startsWith('SELECT 1 FROM drivers')) return rows.DRIVER.filter((d) => d.id === p[0] && d.linked === p[1]);
      if (sql.startsWith('UPDATE drivers')) rows.DRIVER.find((d) => d.id === p[0]).linked = p[1];
      if (sql.startsWith('INSERT INTO user_consents')) consents.push(p);
      return [];
    } },
    auth: {
      findUserById: async (id, role) => rows[role].find((r) => r.id === id) ?? null,
      findUserByPhone: async (phone, role) => rows[role].find((r) => r.phone === phone) ?? null,
      createPassenger: async (phone, name) => { const p = { id: 'new', phone, name, pin_hash: null }; rows.PASSENGER.push(p); return p; },
      openSession: async (u, role) => ({ accessToken: `${role}:${u.id}`, user: { id: u.id, phone: u.phone } }),
    },
    drivers: { goOffline: async () => ({ status: busy ? 'BUSY' : 'OFFLINE' }), hasOpenRideAsPassenger: async () => riding },
    audit: { log: async () => {} },
  });
  return { service, rows, store, consents };
}

test('first visit: same name and number, terms are required, and the code works once', async () => {
  const { service, rows, consents } = setup();
  const { code } = await service.start('d1', 'DRIVER');
  assert.deepEqual(await service.preview(code), { state: 'NEW', role: 'PASSENGER', phone: PHONE, name: 'สมชาย' });
  await assert.rejects(service.complete(code, {}, {}), refused(400));
  assert.equal(rows.PASSENGER.length, 0);
  const done = await service.complete(code, { acceptTerms: true }, {});
  assert.deepEqual([done.accessToken, done.hasPin], ['PASSENGER:new', false]);
  assert.ok(consents.length >= 2);
  await assert.rejects(service.complete(code, { acceptTerms: true }, {}), refused(400));
  const back = await service.start('new', 'PASSENGER'); // the pair is linked: no PIN on the way back
  assert.equal((await service.complete(back.code, {}, {})).accessToken, 'DRIVER:d1');
});

test('an account with a PIN never opens by phone number alone', async () => {
  const { service } = setup({ passenger: {} });
  const { code } = await service.start('d1', 'DRIVER');
  assert.equal((await service.preview(code)).state, 'PIN');
  await assert.rejects(service.complete(code, { acceptTerms: true }, {}), refused(401));
  await assert.rejects(service.confirmLink(code, 'd1', 'DRIVER', {}), refused(400)); // proves nothing new
  await service.confirmLink(code, 'p1', 'PASSENGER', {});
  await assert.rejects(service.confirmLink(code, 'p1', 'PASSENGER', {}), refused(400));
  const next = await service.start('d1', 'DRIVER');
  assert.equal((await service.complete(next.code, {}, {})).accessToken, 'PASSENGER:p1');
});

test('a changed phone number breaks the pair', async () => {
  const { service, rows } = setup({ passenger: {}, driver: { linked: 'p1' } });
  const { code } = await service.start('p1', 'PASSENGER');
  rows.PASSENGER[0].phone = '0899999999';
  await assert.rejects(service.complete(code, {}, {}), refused(400));
  rows.PASSENGER.push({ id: 'p2', phone: PHONE, name: 'คนอื่น', pin_hash: 'y' }); // the number's next owner
  const again = await service.start('d1', 'DRIVER');
  assert.equal((await service.preview(again.code)).state, 'PIN');
});

test('no switching during a job or a ride; a passenger who is no driver has to apply', async () => {
  await assert.rejects(setup({ busy: true }).service.start('d1', 'DRIVER'), refused(409));
  await assert.rejects(setup({ passenger: {}, riding: true }).service.start('p1', 'PASSENGER'), refused(409));
  const { service, store } = setup({ driver: null, passenger: {} });
  assert.deepEqual(await service.start('p1', 'PASSENGER'), { exists: false });
  assert.equal(store.size, 0);
});

test('codes are not stored readable and made-up codes are refused', async () => {
  const { service, store } = setup();
  const { code } = await service.start('d1', 'DRIVER');
  assert.ok(![...store.keys()].some((k) => k.includes(code)));
  await assert.rejects(service.preview('0'.repeat(64)), refused(400));
});

test('an approved driver who is riding as a passenger may not work', async () => {
  const getProfile = async () => ({ approvalStatus: 'APPROVED' });
  await assertDriverMayWork({ getProfile, assertNotRiding: async () => {} }, 'd1');
  await assert.rejects(assertDriverMayWork({ getProfile, assertNotRiding: async () => { throw new Error('riding'); } }, 'd1'), /riding/);
});
