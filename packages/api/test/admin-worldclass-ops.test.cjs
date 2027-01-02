const test = require('node:test');
const assert = require('node:assert/strict');

const { AdminService } = require('../dist/admin.service.js');
const { RolesGuard } = require('../dist/common/guards.js');
const { TaxiMatchingService } = require('../dist/taxi-matching.service.js');
const { FareEstimationService } = require('../dist/fare-estimation.service.js');

function createMockRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get: async (k) => (store.has(k) ? store.get(k) : null),
    set: async (k, v) => {
      store.set(k, String(v));
      return 'OK';
    },
    geopos: async () => [[null]],
    on: () => {},
  };
}

test('ADMIN-01: RolesGuard grants SUPER_ADMIN full access alongside SUPER and SUPERADMIN', () => {
  const reflector = {
    getAllAndOverride: () => ['ADMIN'],
  };
  const guard = new RolesGuard(reflector);
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user: { id: 'adm-1', roles: ['SUPER_ADMIN'] } }),
    }),
  };
  assert.equal(guard.canActivate(ctx), true);
});

test('ADMIN-02: Taxi Config feature flags, validation bounds & live Telemetry summary', async () => {
  const mockRedis = createMockRedis();
  const taxiSvc = new TaxiMatchingService({}, {}, {}, {}, {}, mockRedis);
  const adminSvc = new AdminService({}, {}, {}, {}, null, null, null, taxiSvc, new FareEstimationService(), null);
  adminSvc.redis = mockRedis;

  const updated = await adminSvc.updateTaxiConfig({
    matchingEnabled: true,
    dispatchEnabled: true,
    publicBookingEnabled: false,
    averageSpeedKmh: 28,
    rounds: [
      { round: 1, radiusKm: 2, timeoutSeconds: 15 },
      { round: 2, radiusKm: 5, timeoutSeconds: 20 },
    ],
  });

  assert.equal(updated.matchingEnabled, true);
  assert.equal(updated.dispatchEnabled, true);
  assert.equal(updated.publicBookingEnabled, false);
  assert.equal(updated.rounds.length, 2);
  assert.equal(updated.rounds[1].radiusKm, 5);

  await assert.rejects(
    () => adminSvc.updateTaxiConfig({ rounds: [{ round: 1, radiusKm: 50, timeoutSeconds: 15 }] }),
    /รัศมีรอบที่ 1/,
  );

  // Inject mock telemetry sample and verify summary
  taxiSvc.telemetryLogs.push(
    { tripId: 't1', serviceType: 'TAXI', startTime: 1, durationMs: 120, searchRoundsCount: 1, candidatesConsidered: 3, eligibleCandidatesCount: 2, offersSentCount: 1, rejectionsCount: 0, timeoutsCount: 0, lockConflictsCount: 1, finalState: 'OFFER_SENT' },
    { tripId: 't2', serviceType: 'TAXI', startTime: 2, durationMs: 80, searchRoundsCount: 4, candidatesConsidered: 0, eligibleCandidatesCount: 0, offersSentCount: 0, rejectionsCount: 0, timeoutsCount: 0, lockConflictsCount: 0, finalState: 'NO_DRIVER_FOUND' },
  );

  const telemetry = await adminSvc.getTaxiTelemetry();
  assert.equal(telemetry.summary.totalDispatches, 2);
  assert.equal(telemetry.summary.offersSent, 1);
  assert.equal(telemetry.summary.noDriverFound, 1);
  assert.equal(telemetry.summary.offerRatePct, 50);
  assert.equal(telemetry.summary.avgDurationMs, 100);
  assert.equal(telemetry.summary.totalLockConflicts, 1);
});

test('ADMIN-03: Multi-Vehicle DLT KYC verify & reject automatically synchronizes TAXI DriverServiceProfile', async () => {
  const vehicles = [
    { id: 'veh-taxi-1', driver_id: 'drv-1', category: 'PUBLIC_TAXI', plate: 'ทษ 9999', verification_status: 'PENDING' },
  ];
  const profiles = [];
  const docUpdates = [];

  const vehicleRepo = {
    findOne: async ({ where }) => vehicles.find((v) => v.id === where.id) || null,
    save: async (v) => v,
    count: async ({ where }) =>
      vehicles.filter((v) => v.driver_id === where.driver_id && v.verification_status === 'VERIFIED').length,
  };
  const vehicleDocRepo = {
    update: async (criteria, partial) => {
      docUpdates.push({ criteria, partial });
    },
  };
  const profileRepo = {
    findOne: async ({ where }) =>
      profiles.find((p) => p.driver_id === where.driver_id && p.service_type === where.service_type) || null,
    create: (data) => ({ ...data }),
    save: async (p) => {
      const idx = profiles.findIndex((x) => x.driver_id === p.driver_id && x.service_type === p.service_type);
      if (idx >= 0) profiles[idx] = p;
      else profiles.push(p);
      return p;
    },
    update: async (criteria, partial) => {
      for (const p of profiles) {
        if (p.driver_id === criteria.driver_id && p.service_type === criteria.service_type) {
          Object.assign(p, partial);
        }
      }
    },
  };

  const adminSvc = new AdminService({}, {}, {}, {}, vehicleRepo, vehicleDocRepo, profileRepo, null, null, null);

  const verified = await adminSvc.verifyVehicle('veh-taxi-1', 'admin-01');
  assert.equal(verified.success, true);
  assert.equal(verified.serviceType, 'TAXI');
  assert.equal(vehicles[0].verification_status, 'VERIFIED');
  assert.equal(docUpdates.length, 1);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].service_type, 'TAXI');
  assert.equal(profiles[0].eligibility_status, 'ELIGIBLE');
  assert.equal(profiles[0].is_enabled, true);

  const rejected = await adminSvc.rejectVehicle('veh-taxi-1', 'พ.ร.บ. หมดอายุ', 'admin-01');
  assert.equal(rejected.verificationStatus, 'REJECTED');
  assert.equal(profiles[0].eligibility_status, 'INELIGIBLE');
  assert.equal(profiles[0].is_enabled, false);
});

test('ADMIN-03b: staff cannot approve or dispatch a private car while the category is closed', async () => {
  const before = process.env.PRIVATE_CAR_ENABLED;
  delete process.env.PRIVATE_CAR_ENABLED;
  try {
    const car = { id: 'veh-car-1', driver_id: 'drv-1', category: 'PRIVATE_CAR_FOR_HIRE', plate: '1กก 1', verification_status: 'PENDING' };
    let saves = 0;
    const vehicleRepo = { findOne: async () => car, save: async (v) => { saves += 1; return v; } };
    const profileRepo = { findOne: async () => ({ active_vehicle_id: car.id }) };
    const svc = new AdminService({}, {}, {}, {}, vehicleRepo, {}, profileRepo, null, null, null);
    const closed = /ยังไม่เปิดรับรถยนต์ส่วนบุคคล/;

    await assert.rejects(svc.verifyVehicle(car.id, 'admin-01'), closed);
    assert.equal(car.verification_status, 'PENDING');
    assert.equal(saves, 0);

    let moved = false;
    svc.tripRepo = { findOne: async () => ({ id: 'trip-1', status: 'SEARCHING', service_type: 'TAXI' }) };
    svc.driverRepo = { findOne: async () => ({ id: 'drv-1', approval_status: 'APPROVED', current_status: 'IDLE' }) };
    svc.moveTripToDriver = async () => { moved = true; return null; };
    await assert.rejects(svc.assignTripByAdmin('trip-1', 'drv-1'), closed);
    assert.equal(moved, false);
  } finally {
    if (before !== undefined) process.env.PRIVATE_CAR_ENABLED = before;
  }
});

test('ADMIN-04: Official DLT 6-Tier Taxi Meter Audit returns legal table and real engine simulation', async () => {
  const adminSvc = new AdminService({}, {}, {}, {}, null, null, null, null, new FareEstimationService(), null);

  const std = await adminSvc.getDltMeterAudit(10, 25, false);
  assert.equal(std.standardBaseFareThb, 35);
  assert.equal(std.trafficDelayRateThbPerMin, 3);
  assert.equal(std.tiers.length, 7);
  assert.ok(std.simulationResult.estimatedFare >= 93, '10km taxi meter should be >= 93 THB');
  assert.equal(Number.isInteger(std.simulationResult.estimatedFare), true, 'DLT statutory rounding produces integer THB');

  const large = await adminSvc.getDltMeterAudit(10, 25, true);
  assert.equal(large.simulationResult.breakdown.baseFare, 40);
  assert.ok(large.simulationResult.estimatedFare > std.simulationResult.estimatedFare);
});

test('ADMIN-05: Live Fleet exposes MOTO vs TAXI drivers, OPEN_METER destination mode, and shareToken', async () => {
  const mockRedis = createMockRedis({
    'trip-share-by-trip:trip-open-1': 'tok-live-abc123',
  });
  const driverRepo = {
    find: async () => [
      { id: 'drv-t1', name: 'สมชาย แท็กซี่', phone: '0811112222', plate: 'ทษ 1234', current_status: 'IDLE', approval_status: 'APPROVED', rating: 4.9, total_trips: 50 },
    ],
  };
  const tripRepo = {
    find: async () => [
      {
        id: 'trip-open-1',
        passenger_id: 'pas-1',
        driver_id: 'drv-t1',
        service_type: 'TAXI',
        pickup_address: 'สยามพารากอน',
        dest_address: 'ระบุปลายทางกับคนขับ (มิเตอร์)',
        pickup_lat: 13.7466,
        pickup_lng: 100.5347,
        dest_lat: 13.7466,
        dest_lng: 100.5347,
        fare: 35,
        status: 'IN_PROGRESS',
        requested_at: new Date(),
      },
    ],
  };
  const profileRepo = {
    find: async () => [
      { driver_id: 'drv-t1', service_type: 'TAXI', eligibility_status: 'ELIGIBLE', is_enabled: true, active_vehicle: { category: 'PUBLIC_TAXI' } },
    ],
  };

  const adminSvc = new AdminService(driverRepo, tripRepo, {}, {}, null, null, profileRepo, null, null, null);
  adminSvc.redis = mockRedis;

  const fleet = await adminSvc.getLiveFleet();
  assert.equal(fleet.drivers[0].primaryService, 'TAXI');
  assert.equal(fleet.drivers[0].vehicleCategory, 'PUBLIC_TAXI');
  assert.equal(fleet.activeTrips[0].serviceType, 'TAXI');
  assert.equal(fleet.activeTrips[0].destinationMode, 'OPEN_METER');
  assert.equal(fleet.activeTrips[0].shareToken, 'tok-live-abc123');
});
