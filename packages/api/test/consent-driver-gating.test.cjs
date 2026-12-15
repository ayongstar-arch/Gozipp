// Phase 2: PDPA consent before OTP sign-up, and only approved drivers may work.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertConsent, recordConsent } = require('../dist/common/consent.js');
const { DriverController, TripController } = require('../dist/driver.controller.js');

const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);

test('registration without accepted terms is refused', () => {
  assert.throws(() => assertConsent({}), (e) => status(e) === 400);
  assert.doesNotThrow(() => assertConsent({ acceptTerms: true }));
});

test('consent rows record terms, privacy, marketing choice, driver documents and traffic analysis', async () => {
  const inserts = [];
  const q = async (sql, params) => { if (sql.startsWith('INSERT')) inserts.push(params); return []; };
  await recordConsent(q, '0812345678', { acceptTerms: true, marketingOptIn: false, trafficAnalysisOptIn: true, role: 'DRIVER', ip: '1.1.1.1' });
  assert.deepEqual(inserts.map((p) => [p[2], p[4]]), [
    ['TERMS', true],
    ['PRIVACY', true],
    ['MARKETING', false],
    ['DRIVER_DOCUMENTS', true],
    ['TRAFFIC_ANALYSIS', true],
  ]);
});

test('passengers have no traffic-analysis row; drivers without consent record a deny', async () => {
  const driverRows = [];
  const qDriver = async (sql, params) => { if (sql.startsWith('INSERT')) driverRows.push([params[2], params[4]]); return []; };
  await recordConsent(qDriver, '0812345678', { acceptTerms: true, role: 'DRIVER' });
  assert.deepEqual(driverRows.find((r) => r[0] === 'TRAFFIC_ANALYSIS'), ['TRAFFIC_ANALYSIS', false]);

  const passengerRows = [];
  const qPassenger = async (sql, params) => { if (sql.startsWith('INSERT')) passengerRows.push([params[2], params[4]]); return []; };
  await recordConsent(qPassenger, '0899999999', { acceptTerms: true, role: 'PASSENGER', trafficAnalysisOptIn: true });
  assert.equal(passengerRows.some((r) => r[0] === 'TRAFFIC_ANALYSIS'), false);
});

test('consent write failure blocks sign-up (503)', async () => {
  await assert.rejects(recordConsent(async () => { throw new Error('db down'); }, '0812345678', { acceptTerms: true }), (e) => status(e) === 503);
});

function stub(approvalStatus) {
  const calls = [];
  return {
    calls,
    getProfile: async () => ({ approvalStatus }),
    goOnline: async (dto) => { calls.push(['online', dto.driverId]); return { ok: true }; },
    acceptTrip: async (dto) => { calls.push(['accept', dto.driverId]); return { ok: true }; },
    completeTrip: async (dto) => { calls.push(['complete', dto.driverId]); return { ok: true }; },
  };
}
const req = { user: { sub: 'driver-me' } };

test('pending driver cannot go online or accept trips (403)', async () => {
  const svc = stub('PENDING_REVIEW');
  await assert.rejects(new DriverController(svc).goOnline(req, { driverId: 'driver-me', lat: 1, lng: 1 }), (e) => status(e) === 403);
  await assert.rejects(new TripController(svc).acceptTrip(req, { driverId: 'driver-me', tripId: 't1' }), (e) => status(e) === 403);
});

test('driverId in the body is ignored; the token driver is used', async () => {
  const svc = stub('APPROVED');
  await new DriverController(svc).goOnline(req, { driverId: 'someone-else', lat: 1, lng: 1 });
  await new TripController(svc).acceptTrip(req, { driverId: 'someone-else', tripId: 't1' });
  await new TripController(svc).completeTrip(req, { driverId: 'someone-else', tripId: 't1' });
  assert.deepEqual(svc.calls, [['online', 'driver-me'], ['accept', 'driver-me'], ['complete', 'driver-me']]);
});

test('MOTO/TAXI toggle: only approved drivers go online; invalid service type refused', async () => {
  const calls = [];
  const svc = (approvalStatus) => ({ getProfile: async () => ({ approvalStatus }), toggleServiceAvailability: async (id, t, b) => { calls.push([id, t, b.is_online]); return {}; } });
  await assert.rejects(new DriverController(svc('PENDING')).toggleService(req, 'TAXI', { is_online: true }), (e) => status(e) === 403);
  await assert.rejects(new DriverController(svc('APPROVED')).toggleService(req, 'BUS', { is_online: true }), (e) => status(e) === 403);
  await new DriverController(svc('PENDING')).toggleService(req, 'TAXI', { is_online: false }); // going offline is always allowed
  await new DriverController(svc('APPROVED')).toggleService(req, 'TAXI', { is_online: true });
  assert.deepEqual(calls, [['driver-me', 'TAXI', false], ['driver-me', 'TAXI', true]]);
});
