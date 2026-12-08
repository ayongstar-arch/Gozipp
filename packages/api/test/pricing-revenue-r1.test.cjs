/**
 * GOZIPP Admin Module — Pricing & Revenue Management R1.0
 * Verifies: independent MOTO/TAXI policies, immutable PUBLIC pricing, phased roadmap,
 * future effective dates, version control, Maker-Checker approvals + audit diff,
 * Trip Price Snapshot immutability through PassengerService -> DriverService,
 * zone overrides and the additive P001 migration (up/down).
 */
require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const Module = require('node:module');

class MemoryRedis {
  constructor() { this.store = new Map(); this.hashes = new Map(); this.published = []; }
  async get(key) { const v = this.store.get(key); return v === undefined ? null : v; }
  async set(key, value, ...args) {
    if (args.includes('NX') && this.store.has(key)) return null;
    this.store.set(key, String(value));
    return 'OK';
  }
  async del(key) { this.store.delete(key); this.hashes.delete(key); return 1; }
  async hget(key, field) { const h = this.hashes.get(key); return h ? h[field] ?? null : null; }
  async hgetall(key) { return this.hashes.get(key) || {}; }
  async hset(key, ...args) {
    const h = this.hashes.get(key) || {};
    if (args.length === 1 && typeof args[0] === 'object') Object.assign(h, args[0]);
    else for (let i = 0; i < args.length; i += 2) h[args[i]] = String(args[i + 1]);
    this.hashes.set(key, h);
    return 1;
  }
  async hdel() { return 1; }
  async zrem() { return 1; }
  async expire() { return 1; }
  async publish(channel, message) { this.published.push({ channel, message }); return 1; }
  pipeline() { const self = this; const p = { hset: () => p, set: () => p, del: () => p, expire: () => p, exec: async () => [] }; return p; }
  disconnect() {}
  on() {}
  quit() {}
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: MemoryRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { ServicePricingService } = require('../dist/pricing/service-pricing.service.js');
const { ServicePricingController } = require('../dist/pricing/service-pricing.controller.js');
const { FareEstimationService } = require('../dist/fare-estimation.service.js');
const { OutboxService } = require('../dist/common/outbox.service.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { DriverService } = require('../dist/driver.service.js');
const { P001CreateServicePricingTables1764800001000 } = require(
  '../dist/database/migrations-pricing/1764800001000-P001CreateServicePricingTables.js',
);

const MAKER = { id: 'maker-marketing-1', role: 'MARKETING' };
const CHECKER = { id: 'checker-admin-1', role: 'ADMIN' };
const SUPER = { id: 'super-admin-1', role: 'SUPER_ADMIN' };

function createAudit() {
  const entries = [];
  return { entries, async logAdminAction(e) { entries.push(e); } };
}

function draftDto(overrides = {}) {
  return {
    feeCollectionEnabled: true,
    feePointsPerTrip: 2,
    chargeTrigger: 'ON_DRIVER_ACCEPT',
    cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
    ...overrides,
  };
}

async function approveDraft(svc, scope, dto, checker = CHECKER) {
  const draft = await svc.createDraft(scope, draftDto(dto), MAKER);
  const approval = await svc.submitDraft(draft.id, { requestReason: 'test change' }, MAKER);
  await svc.decideApproval(approval.id, { decision: 'APPROVED', reviewNote: 'approved by checker' }, checker);
  return { draft, approval };
}

function createMockRepository() {
  const store = new Map();
  const matches = (rec, where) => Object.entries(where || {}).every(([k, v]) => rec[k] === v);
  return {
    store,
    manager: { query: async () => [] },
    create: (e) => ({ ...e }),
    save: async (entity) => {
      if (!entity.id) entity.id = crypto.randomUUID();
      store.set(entity.id, { ...(store.get(entity.id) || {}), ...entity });
      return entity;
    },
    findOne: async ({ where }) => {
      for (const rec of store.values()) if (matches(rec, where)) return { ...rec };
      return null;
    },
    find: async (opts = {}) => Array.from(store.values()).filter((r) => matches(r, opts.where)).map((r) => ({ ...r })),
    update: async (criteria, updates) => {
      const id = typeof criteria === 'string' ? criteria : criteria.id;
      const rec = store.get(id);
      if (rec) store.set(id, { ...rec, ...updates });
      return { affected: rec ? 1 : 0 };
    },
    increment: async () => ({ affected: 1 }),
    delete: async () => ({ affected: 1 }),
    count: async () => 0,
    query: async () => [],
  };
}

// =========================================================================
// PR1-01: Independent pricing + PUBLIC immutable + RBAC
// =========================================================================
test('PR1-01: MOTO and TAXI are independent; PUBLIC_PRICING is read-only free; RBAC is enforced', async () => {
  const svc = new ServicePricingService(undefined, createAudit());

  const motoBefore = svc.resolveEffectiveSync('MOTO');
  assert.equal(motoBefore.effectiveFeePoints, 2);
  assert.equal(motoBefore.driverCommissionPct, 0);

  // Disable TAXI fee collection entirely -> MOTO must remain 2 Points.
  await approveDraft(svc, 'TAXI_PRICING', { feeCollectionEnabled: false, feePointsPerTrip: 0 });
  const taxi = svc.resolveEffectiveSync('TAXI');
  assert.equal(taxi.effectiveFeePoints, 0);
  assert.equal(taxi.appliedReason, 'FEE_COLLECTION_DISABLED');
  assert.equal(taxi.versionNo, 2);
  const motoAfter = svc.resolveEffectiveSync('MOTO');
  assert.equal(motoAfter.effectiveFeePoints, 2);
  assert.equal(motoAfter.versionNo, 1);
  assert.equal(motoAfter.policyId, motoBefore.policyId);

  // PUBLIC is always free and immutable.
  const pub = svc.resolveEffectiveSync('PUBLIC');
  assert.equal(pub.effectiveFeePoints, 0);
  assert.equal(pub.readOnly, true);
  assert.equal(pub.chargeTrigger, 'NEVER_CITIZEN_FREE');
  assert.equal(svc.buildTripPricingSnapshot('COMMUNITY_SHUTTLE').netFeePoints, 0);

  for (const scope of ['PUBLIC', 'PUBLIC_PRICING', 'COMMUNITY']) {
    await assert.rejects(svc.createDraft(scope, draftDto(), SUPER), (err) => {
      assert.equal(err.getStatus(), 403);
      assert.equal(err.getResponse().errorCode, 'PUBLIC_PRICING_IMMUTABLE');
      return true;
    });
  }
  await assert.rejects(
    svc.submitPhasedSchedule('PUBLIC_PRICING', { requestReason: 'x', phases: [{ phaseOrder: 1, phaseName: 'p', feePointsPerTrip: 3, startsAt: '2027-01-01T00:00:00Z' }] }, SUPER),
    (err) => err.getResponse().errorCode === 'PUBLIC_PRICING_IMMUTABLE',
  );
  assert.equal(svc.listVersions('PUBLIC').readOnly, true);

  const overview = svc.getOverview();
  assert.equal(overview.moto.effectiveFeePoints, 2);
  assert.equal(overview.taxi.effectiveFeePoints, 0);
  assert.equal(overview.public.effectiveFeePoints, 0);
  assert.equal(overview.public.fundingModel, 'ORGANIZATION_SPONSORED_ZERO_THB');

  // RBAC metadata on controller.
  const roles = (name) => Reflect.getMetadata('roles', ServicePricingController.prototype[name]);
  assert.deepEqual(roles('decideApproval'), ['ADMIN', 'SUPER_ADMIN']);
  assert.ok(roles('createDraft').includes('MARKETING'));
  assert.ok(!roles('decideApproval').includes('MARKETING'));
  assert.ok(Reflect.getMetadata('__guards__', ServicePricingController).length >= 2);

  // Only ADMIN / SUPER_ADMIN may decide at service level as well.
  const draft = await svc.createDraft('MOTO', draftDto({ feePointsPerTrip: 3 }), MAKER);
  const appr = await svc.submitDraft(draft.id, { requestReason: 'r' }, MAKER);
  await assert.rejects(svc.decideApproval(appr.id, { decision: 'APPROVED', reviewNote: 'ok ok' }, { id: 'fin', role: 'FINANCE' }), (e) => e.getStatus() === 403);
});

// =========================================================================
// PR1-02: Phased roadmap, promo window, future effective date
// =========================================================================
test('PR1-02: TAXI phased roadmap 0 -> 3 -> 5 Points, promo free window, future effectiveFrom', async () => {
  const svc = new ServicePricingService(undefined, createAudit());
  const { approval, phases } = await svc.submitPhasedSchedule(
    'TAXI',
    {
      requestReason: 'TAXI launch roadmap',
      phases: [
        { phaseOrder: 1, phaseName: 'Month 1-3 Free', feePointsPerTrip: 0, startsAt: '2027-01-01T00:00:00.000Z', endsAt: '2027-04-01T00:00:00.000Z' },
        { phaseOrder: 2, phaseName: 'Month 4-6', feePointsPerTrip: 3, startsAt: '2027-04-01T00:00:00.000Z', endsAt: '2027-07-01T00:00:00.000Z' },
        { phaseOrder: 3, phaseName: 'Month 7+', feePointsPerTrip: 5, startsAt: '2027-07-01T00:00:00.000Z' },
      ],
    },
    MAKER,
  );
  assert.equal(phases.length, 3);
  // Pending schedules are not applied.
  assert.equal(svc.resolveEffectiveSync('TAXI', { at: new Date('2027-02-01T00:00:00Z') }).appliedSchedulePhase, null);

  await svc.decideApproval(approval.id, { decision: 'APPROVED', reviewNote: 'roadmap ok' }, CHECKER);
  const at = (iso) => svc.resolveEffectiveSync('TAXI', { at: new Date(iso) });
  assert.equal(at('2027-02-15T00:00:00Z').effectiveFeePoints, 0);
  assert.equal(at('2027-02-15T00:00:00Z').appliedReason, 'PHASED_SCHEDULE');
  assert.equal(at('2027-05-15T00:00:00Z').effectiveFeePoints, 3);
  assert.equal(at('2027-09-01T00:00:00Z').effectiveFeePoints, 5);
  assert.equal(at('2027-09-01T00:00:00Z').appliedSchedulePhase, 'Month 7+');
  // MOTO unaffected by TAXI roadmap.
  assert.equal(svc.resolveEffectiveSync('MOTO', { at: new Date('2027-05-15T00:00:00Z') }).effectiveFeePoints, 2);

  // Overlapping / open-ended middle phases are rejected.
  await assert.rejects(
    svc.submitPhasedSchedule('TAXI', { requestReason: 'bad', phases: [
      { phaseOrder: 1, phaseName: 'A', feePointsPerTrip: 0, startsAt: '2027-01-01T00:00:00Z' },
      { phaseOrder: 2, phaseName: 'B', feePointsPerTrip: 3, startsAt: '2027-02-01T00:00:00Z' },
    ] }, MAKER),
    /open-ended/,
  );
  await assert.rejects(
    svc.submitPhasedSchedule('TAXI', { requestReason: 'bad', phases: [
      { phaseOrder: 1, phaseName: 'A', feePointsPerTrip: 0, startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-03-01T00:00:00Z' },
      { phaseOrder: 2, phaseName: 'B', feePointsPerTrip: 3, startsAt: '2027-02-01T00:00:00Z' },
    ] }, MAKER),
    /overlaps/,
  );

  // Promo free window on MOTO.
  const promoSvc = new ServicePricingService(undefined, createAudit());
  await approveDraft(promoSvc, 'MOTO', {
    feePointsPerTrip: 2,
    promoFreeEnabled: true,
    promoStartsAt: '2027-03-01T00:00:00.000Z',
    promoEndsAt: '2027-03-31T00:00:00.000Z',
    effectiveFrom: new Date(Date.now() - 1000).toISOString(),
  });
  const inPromo = promoSvc.resolveEffectiveSync('MOTO', { at: new Date('2027-03-10T00:00:00Z') });
  assert.equal(inPromo.effectiveFeePoints, 0);
  assert.equal(inPromo.promoFreeApplied, true);
  assert.equal(promoSvc.resolveEffectiveSync('MOTO', { at: new Date('2027-04-10T00:00:00Z') }).effectiveFeePoints, 2);
  await assert.rejects(
    promoSvc.createDraft('MOTO', draftDto({ promoFreeEnabled: true, promoStartsAt: '2027-03-31T00:00:00Z', promoEndsAt: '2027-03-01T00:00:00Z' }), MAKER),
    /โปรโมชั่น/,
  );

  // Future effectiveFrom: approved now, activates later without touching current trips.
  const futureSvc = new ServicePricingService(undefined, createAudit());
  const future = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const { draft } = await approveDraft(futureSvc, 'MOTO', { feePointsPerTrip: 4, effectiveFrom: future.toISOString() });
  assert.equal(futureSvc.listVersions('MOTO').policies.find((p) => p.id === draft.id).status, 'APPROVED');
  assert.equal(futureSvc.resolveEffectiveSync('MOTO').effectiveFeePoints, 2);
  assert.equal(futureSvc.resolveEffectiveSync('MOTO', { at: new Date(future.getTime() + 1000) }).effectiveFeePoints, 4);
  assert.equal(futureSvc.simulate({ serviceType: 'MOTO', at: new Date(future.getTime() + 1000).toISOString() }).netFeePoints, 4);
});

// =========================================================================
// PR1-03: Version control, audit diff, Maker-Checker
// =========================================================================
test('PR1-03: immutable versions v1 -> v2 -> v3, before/after audit diff, Maker-Checker enforcement', async () => {
  const audit = createAudit();
  const svc = new ServicePricingService(undefined, audit);

  const { draft: v2, approval: a2 } = await approveDraft(svc, 'TAXI', { feePointsPerTrip: 3 });
  const { draft: v3 } = await approveDraft(svc, 'TAXI', { feePointsPerTrip: 4 });
  const versions = svc.listVersions('TAXI').policies;
  assert.deepEqual(versions.map((p) => [p.version_no, p.status]), [[3, 'ACTIVE'], [2, 'SUPERSEDED'], [1, 'SUPERSEDED']]);
  assert.equal(v2.version_no, 2);
  assert.equal(v3.version_no, 3);
  assert.equal(svc.resolveEffectiveSync('TAXI').effectiveFeePoints, 4);
  // Superseded record keeps its original values (no in-place mutation of history).
  assert.equal(versions.find((p) => p.version_no === 2).fee_points_per_trip, 3);
  assert.ok(versions.find((p) => p.version_no === 2).effective_to);

  // Audit log carries before/after diff.
  const decided = audit.entries.find((e) => e.resourceType === 'SERVICE_PRICING_APPROVAL' && e.resourceId === a2.id);
  assert.ok(decided);
  assert.equal(decided.actorId, CHECKER.id);
  assert.equal(decided.metadata.beforeSnapshot.fee_points_per_trip, 5);
  assert.equal(decided.metadata.afterSnapshot.fee_points_per_trip, 3);
  assert.ok(audit.entries.some((e) => e.resourceType === 'SERVICE_PRICING_DRAFT'));

  // Self-approval by ADMIN is blocked.
  const selfDraft = await svc.createDraft('MOTO', draftDto({ feePointsPerTrip: 3 }), CHECKER);
  const selfAppr = await svc.submitDraft(selfDraft.id, { requestReason: 'self' }, CHECKER);
  await assert.rejects(svc.decideApproval(selfAppr.id, { decision: 'APPROVED', reviewNote: 'self ok' }, CHECKER), /Maker-Checker/);

  // Commission > 0 requires SUPER_ADMIN.
  const comDraft = await svc.createDraft('MOTO', draftDto({ driverCommissionPct: 5 }), MAKER);
  const comAppr = await svc.submitDraft(comDraft.id, { requestReason: 'commission' }, MAKER);
  await assert.rejects(svc.decideApproval(comAppr.id, { decision: 'APPROVED', reviewNote: 'ok ok' }, CHECKER), /SUPER_ADMIN/);
  await svc.decideApproval(comAppr.id, { decision: 'APPROVED', reviewNote: 'super approved' }, SUPER);
  assert.equal(svc.resolveEffectiveSync('MOTO').driverCommissionPct, 5);

  // Re-enabling billing (disabled -> enabled) requires SUPER_ADMIN.
  const svc2 = new ServicePricingService(undefined, createAudit());
  await approveDraft(svc2, 'TAXI', { feeCollectionEnabled: false, feePointsPerTrip: 0 });
  const enDraft = await svc2.createDraft('TAXI', draftDto({ feePointsPerTrip: 3 }), MAKER);
  const enAppr = await svc2.submitDraft(enDraft.id, { requestReason: 'go live' }, MAKER);
  await assert.rejects(svc2.decideApproval(enAppr.id, { decision: 'APPROVED', reviewNote: 'ok ok' }, CHECKER), /SUPER_ADMIN/);
  // Rejection is allowed for ADMIN and leaves the active version unchanged.
  await svc2.decideApproval(enAppr.id, { decision: 'REJECTED', reviewNote: 'not yet' }, CHECKER);
  assert.equal(svc2.resolveEffectiveSync('TAXI').effectiveFeePoints, 0);
  await assert.rejects(svc2.decideApproval(enAppr.id, { decision: 'APPROVED', reviewNote: 'again' }, SUPER), /already decided/);
  // Submitting a non-draft is rejected.
  await assert.rejects(svc2.submitDraft(enDraft.id, { requestReason: 'resubmit' }, MAKER), /Cannot submit/);
});

// =========================================================================
// PR1-04: Trip Price Snapshot immutability end-to-end
// =========================================================================
test('PR1-04: Trip Price Snapshot stays pinned through accept/complete/cancel even after a new version activates', async () => {
  const prevFlag = process.env.TAXI_PUBLIC_BOOKING_ENABLED;
  process.env.TAXI_PUBLIC_BOOKING_ENABLED = 'true';
  try {
    const pricing = new ServicePricingService(undefined, createAudit());
    // TAXI v2: 3 Points, charged on completion, no deduction on cancel.
    await approveDraft(pricing, 'TAXI', { feePointsPerTrip: 3, chargeTrigger: 'ON_TRIP_COMPLETED', cancelRefundRule: 'NO_DEDUCTION' });

    const tripRepo = createMockRepository();
    const passengerRepo = createMockRepository();
    const driverRepo = createMockRepository();
    const outboxRepo = createMockRepository();
    const redis = new MemoryRedis();
    const deductions = [];
    const refunds = [];
    const creditService = {
      getBalance: async () => 100,
      deductForRide: async (pid, tripId, pts, emergency) => { deductions.push({ tripId, pts }); return true; },
      refundForRide: async (pid, tripId, pts) => { refunds.push({ tripId, pts }); return true; },
      consumeFreeRide: async () => undefined,
      addBonusPoints: async () => undefined,
    };
    const mapService = {
      getRoutingInfo: async () => ({ distanceKm: 4, durationMins: 15 }),
      getRoute: async () => ({ distanceKm: 4, durationMins: 15 }),
    };
    const passengerService = new PassengerService(
      passengerRepo, tripRepo, driverRepo, creditService, mapService, {}, {},
      new OutboxService(outboxRepo, redis), new FareEstimationService(),
      undefined, undefined, undefined, pricing,
    );
    const driverService = new DriverService(
      driverRepo, passengerRepo, tripRepo, {}, {}, {}, {}, creditService, {}, {},
    );

    const passenger = await passengerRepo.save({ id: crypto.randomUUID(), phone: '0810000001', points_balance: 100, free_rides_remaining: 0, total_rides: 3 });
    await driverRepo.save({ id: 'driver-taxi-1', name: 'Taxi Driver', plate: 'กข 1234', phone: '0890000001', rating: 5 });
    await driverRepo.save({ id: 'driver-moto-1', name: 'Moto Driver', plate: 'มท 99', phone: '0890000002', rating: 5 });
    const ride = (serviceType) => passengerService.requestRide({
      passengerId: passenger.id,
      pickupLat: 13.7563, pickupLng: 100.5018, pickupAddress: 'Siam',
      destLat: 13.78, destLng: 100.54, destAddress: 'Chatuchak',
      serviceType,
    });

    const taxiTrip = await ride('TAXI');
    const cancelTrip = await ride('TAXI');
    const motoTrip = await ride('MOTO');
    const stored = (id) => tripRepo.store.get(id);

    assert.equal(stored(taxiTrip.tripId).pricing_snapshot.versionNo, 2);
    assert.equal(stored(taxiTrip.tripId).pricing_snapshot.netFeePoints, 3);
    assert.equal(stored(taxiTrip.tripId).pricing_policy_version, 2);
    assert.equal(stored(taxiTrip.tripId).credits_used, 3);
    assert.equal(stored(taxiTrip.tripId).points_charge_status, 'PENDING');
    assert.equal(stored(motoTrip.tripId).pricing_snapshot.policyScope, 'MOTO_PRICING');
    assert.equal(stored(motoTrip.tripId).credits_used, 2);

    // TAXI v3 (5 Points) becomes active mid-trip.
    await approveDraft(pricing, 'TAXI', { feePointsPerTrip: 5, chargeTrigger: 'ON_DRIVER_ACCEPT', cancelRefundRule: 'REFUND_BEFORE_ARRIVAL' });
    assert.equal(pricing.resolveEffectiveSync('TAXI').effectiveFeePoints, 5);

    // Accept defers the deduction (ON_TRIP_COMPLETED pinned in snapshot).
    await driverService.acceptTrip({ driverId: 'driver-taxi-1', tripId: taxiTrip.tripId });
    assert.equal(stored(taxiTrip.tripId).points_charge_status, 'DEFERRED_TO_COMPLETION');
    assert.equal(deductions.filter((d) => d.tripId === taxiTrip.tripId).length, 0);

    await driverService.markDriverArrived('driver-taxi-1', taxiTrip.tripId);
    await driverService.completeTrip({ driverId: 'driver-taxi-1', tripId: taxiTrip.tripId });
    assert.deepEqual(deductions.filter((d) => d.tripId === taxiTrip.tripId).map((d) => d.pts), [3]);
    assert.equal(stored(taxiTrip.tripId).points_charge_status, 'CHARGED');
    assert.equal(stored(taxiTrip.tripId).pricing_snapshot.netFeePoints, 3);

    // Cancel after DRIVER_ARRIVED under NO_DEDUCTION: zero points taken.
    await driverService.acceptTrip({ driverId: 'driver-taxi-1', tripId: cancelTrip.tripId });
    await driverService.markDriverArrived('driver-taxi-1', cancelTrip.tripId);
    const cancelRes = await passengerService.cancelRide(cancelTrip.tripId, passenger.id);
    assert.equal(cancelRes.pointsKept, 0);
    assert.equal(deductions.filter((d) => d.tripId === cancelTrip.tripId).length, 0);
    assert.equal(stored(cancelTrip.tripId).points_charge_status, 'CANCELLED_NO_CHARGE');

    // MOTO v1: 2 Points charged at accept (unchanged legacy behaviour).
    await driverService.acceptTrip({ driverId: 'driver-moto-1', tripId: motoTrip.tripId });
    assert.deepEqual(deductions.filter((d) => d.tripId === motoTrip.tripId).map((d) => d.pts), [2]);
    assert.equal(stored(motoTrip.tripId).points_charge_status, 'CHARGED');

    // New TAXI trip now snapshots v3.
    const lateTrip = await ride('TAXI');
    assert.equal(stored(lateTrip.tripId).pricing_snapshot.versionNo, 3);
    assert.equal(stored(lateTrip.tripId).credits_used, 5);
  } finally {
    process.env.TAXI_PUBLIC_BOOKING_ENABLED = prevFlag;
  }
});

// =========================================================================
// PR1-05: Zone override + additive migration
// =========================================================================
test('PR1-05: zone override applies only in its zone; P001 migration is additive and fully reversible', async () => {
  const svc = new ServicePricingService(undefined, createAudit());
  // First billable version in a brand-new zone counts as enabling billing -> SUPER_ADMIN only.
  await assert.rejects(approveDraft(svc, 'MOTO', { serviceZoneId: 'ZONE-SAMUTPRAKAN', feePointsPerTrip: 1 }), /SUPER_ADMIN/);
  await approveDraft(svc, 'MOTO', { serviceZoneId: 'ZONE-SAMUTPRAKAN', feePointsPerTrip: 1 }, SUPER);
  const zoned = svc.resolveEffectiveSync('MOTO', { zoneId: 'ZONE-SAMUTPRAKAN' });
  assert.equal(zoned.effectiveFeePoints, 1);
  assert.equal(zoned.serviceZoneId, 'ZONE-SAMUTPRAKAN');
  assert.equal(svc.resolveEffectiveSync('MOTO', { zoneId: 'ZONE-OTHER' }).effectiveFeePoints, 2);
  assert.equal(svc.resolveEffectiveSync('MOTO').effectiveFeePoints, 2);
  // Global v1 must still be ACTIVE (zone versions are numbered independently).
  const globals = svc.listVersions('MOTO', '').policies;
  assert.deepEqual(globals.map((p) => [p.version_no, p.status]), [[1, 'ACTIVE']]);

  const sql = [];
  const qr = { query: async (q) => { sql.push(q.replace(/\s+/g, ' ').trim()); return []; } };
  const migration = new P001CreateServicePricingTables1764800001000();
  await migration.up(qr);
  const upSql = sql.splice(0);
  for (const table of ['service_pricing_policies', 'service_pricing_schedules', 'service_pricing_approvals']) {
    assert.ok(upSql.some((q) => q.includes(`CREATE TABLE IF NOT EXISTS ${table}`)), table);
  }
  for (const col of ['pricing_policy_id', 'pricing_policy_version', 'pricing_snapshot', 'points_charge_status']) {
    assert.ok(upSql.some((q) => q.includes(`ADD COLUMN IF NOT EXISTS ${col}`)), col);
  }
  assert.ok(!upSql.some((q) => /DROP (TABLE|COLUMN)|ALTER COLUMN|RENAME/i.test(q)), 'up() must be additive only');

  await migration.down(qr);
  for (const table of ['service_pricing_policies', 'service_pricing_schedules', 'service_pricing_approvals']) {
    assert.ok(sql.some((q) => q.includes(`DROP TABLE IF EXISTS ${table}`)), table);
  }
  for (const col of ['pricing_policy_id', 'pricing_policy_version', 'pricing_snapshot', 'points_charge_status']) {
    assert.ok(sql.some((q) => q.includes(`DROP COLUMN IF EXISTS ${col}`)), col);
  }
  assert.ok(!sql.some((q) => /DROP TABLE IF EXISTS trips\b/.test(q)), 'down() must never drop trips');
});

// =========================================================================
// PR1-06: Passenger pricing-config, fare-estimate, and requestRide client fields
// =========================================================================
test('PR1-06: getPricingConfig, estimateFare, and requestRide expose per-service effective pricing & promo state', async () => {
  const prevFlag = process.env.TAXI_PUBLIC_BOOKING_ENABLED;
  process.env.TAXI_PUBLIC_BOOKING_ENABLED = 'true';
  try {
    const pricing = new ServicePricingService(undefined, createAudit());
    // Set TAXI promo free 0 Points + ON_TRIP_COMPLETED + NO_DEDUCTION, while MOTO stays 2 Points
    await approveDraft(pricing, 'TAXI', {
      feePointsPerTrip: 3,
      promoFreeEnabled: true,
      promoStartsAt: new Date(Date.now() - 3600_000).toISOString(),
      promoEndsAt: new Date(Date.now() + 3600_000).toISOString(),
      chargeTrigger: 'ON_TRIP_COMPLETED',
      cancelRefundRule: 'NO_DEDUCTION',
    });

    const tripRepo = createMockRepository();
    const passengerRepo = createMockRepository();
    const driverRepo = createMockRepository();
    const fareService = new FareEstimationService(undefined, pricing, undefined);
    const passengerService = new PassengerService(
      passengerRepo, tripRepo, driverRepo,
      { getBalance: async () => 50, deductForRide: async () => true, refundForRide: async () => true },
      { getRoutingInfo: async () => ({ distanceKm: 3.5, durationMins: 10 }), getRoute: async () => ({ distanceKm: 3.5, durationMins: 10 }) },
      {}, {}, new OutboxService(createMockRepository(), new MemoryRedis()),
      fareService, undefined, undefined, undefined, pricing,
    );

    const cfg = await passengerService.getPricingConfig();
    assert.equal(cfg.motoFeePoints, 2);
    assert.equal(cfg.taxiFeePoints, 0);
    assert.equal(cfg.services.MOTO.effectiveFeePoints, 2);
    assert.equal(cfg.services.TAXI.effectiveFeePoints, 0);
    assert.equal(cfg.services.TAXI.promoFreeApplied, true);
    assert.equal(cfg.services.TAXI.chargeTrigger, 'ON_TRIP_COMPLETED');
    assert.equal(cfg.services.TAXI.cancelRefundRule, 'NO_DEDUCTION');
    assert.equal(cfg.services.PUBLIC.effectiveFeePoints, 0);
    assert.equal(cfg.services.PUBLIC.readOnly, true);

    const estTaxi = fareService.estimateFare({ pickupLat: 13.75, pickupLng: 100.5, destLat: 13.78, destLng: 100.54, serviceType: 'TAXI', distanceKm: 3.5 });
    assert.equal(estTaxi.requiresPoints, 0);
    assert.equal(estTaxi.promoFreeApplied, true);
    assert.equal(estTaxi.chargeTrigger, 'ON_TRIP_COMPLETED');
    assert.equal(estTaxi.cancelRefundRule, 'NO_DEDUCTION');

    const estMoto = fareService.estimateFare({ pickupLat: 13.75, pickupLng: 100.5, destLat: 13.78, destLng: 100.54, serviceType: 'MOTO', distanceKm: 3.5 });
    assert.equal(estMoto.requiresPoints, 2);
    assert.equal(estMoto.promoFreeApplied, false);

    const pax = await passengerRepo.save({ id: crypto.randomUUID(), phone: '0819999999', points_balance: 0, free_rides_remaining: 0, total_rides: 2 });
    const reqRes = await passengerService.requestRide({
      passengerId: pax.id,
      pickupLat: 13.75, pickupLng: 100.5, pickupAddress: 'A',
      destLat: 13.78, destLng: 100.54, destAddress: 'B',
      serviceType: 'TAXI',
    });
    assert.equal(reqRes.creditsUsed, 0);
    assert.equal(reqRes.pointsChargeStatus, 'WAIVED');
    assert.equal(reqRes.pricingSnapshot.promoFreeApplied, true);
    assert.equal(reqRes.pricingSnapshot.chargeTrigger, 'ON_TRIP_COMPLETED');
  } finally {
    process.env.TAXI_PUBLIC_BOOKING_ENABLED = prevFlag;
  }
});

test.after(() => { Module._load = originalLoad; });
