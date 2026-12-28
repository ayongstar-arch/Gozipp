process.env.PASSENGER_PASS_ENABLED = 'false'; // covers points refunds, which exist only in the fallback mode
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class FakeRedis {
  constructor() {
    this.kv = new Map();
    this.lists = new Map();
    this.zsets = new Map();
    this.hashes = new Map();
    this.published = [];
  }
  on() {}
  async ping() { return 'PONG'; }
  async get(k) { return this.kv.has(k) ? this.kv.get(k) : null; }
  async set(k, v) { this.kv.set(k, String(v)); return 'OK'; }
  async del(k) { this.kv.delete(k); return 1; }
  async exists(k) { return this.kv.has(k) ? 1 : 0; }
  async incr(k) { const n = Number(this.kv.get(k) || 0) + 1; this.kv.set(k, String(n)); return n; }
  async expire() { return 1; }
  async lpush(k, v) { const a = this.lists.get(k) || []; a.unshift(String(v)); this.lists.set(k, a); return a.length; }
  async ltrim(k, s, e) { const a = this.lists.get(k) || []; this.lists.set(k, a.slice(s, e + 1)); return 'OK'; }
  async lrange(k, s, e) { const a = this.lists.get(k) || []; return a.slice(s, e + 1); }
  async hset(k, ...args) {
    const h = this.hashes.get(k) || {};
    if (typeof args[0] === 'object') Object.assign(h, args[0]);
    else for (let i = 0; i < args.length; i += 2) h[args[i]] = String(args[i + 1]);
    this.hashes.set(k, h);
    return 1;
  }
  async zadd(k, score, member) {
    const z = this.zsets.get(k) || new Map();
    z.set(String(member), Number(score));
    this.zsets.set(k, z);
    return 1;
  }
  async zrevrange(k, start, stop, withScores) {
    const z = this.zsets.get(k) || new Map();
    const sorted = Array.from(z.entries()).sort((a, b) => b[1] - a[1]);
    const sliced = stop < 0 ? sorted.slice(start) : sorted.slice(start, stop + 1);
    if (withScores === 'WITHSCORES') {
      const out = [];
      for (const [m, sc] of sliced) out.push(m, String(sc));
      return out;
    }
    return sliced.map(([m]) => m);
  }
  async zrem(k, member) {
    const z = this.zsets.get(k);
    if (!z || !z.has(member)) return 0;
    z.delete(member);
    return 1;
  }
  async publish(ch, msg) {
    this.published.push({ ch, msg });
    return 1;
  }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: FakeRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { StationService } = require('../dist/station.service.js');
const { FairQueueService } = require('../dist/fair-queue.service.js');
const { FareEstimationService } = require('../dist/fare-estimation.service.js');
const { ServiceZoneService } = require('../dist/service-zone.service.js');
const { CreditService } = require('../dist/credit.service.js');
const { PromotionService } = require('../dist/promotion.service.js');
const { BroadcastService } = require('../dist/broadcast.service.js');
const { SupportGovernanceService } = require('../dist/support-governance.service.js');
const { AdminAuthService } = require('../dist/auth/admin-auth.service.js');
const { hasPermission } = require('../dist/common/rbac.config.js');

test('Phase 1: Unified StationService, #1 Queue Override, and GP 0% Moto+Taxi Pricing Policy', async () => {
  const stationSvc = new StationService();
  await stationSvc.saveStation({
    id: 'win-paknam-99',
    name: 'วินบางพลีเมืองใหม่',
    province: 'สมุทรปราการ',
    lat: 13.6150,
    lng: 100.7150,
    radius_m: 140,
    isActive: true,
  });

  const matched = stationSvc.findNearestStationWithinGeofence(13.6152, 100.7150);
  assert.equal(matched.id, 'WIN-PAKNAM-99');

  const fq = new FairQueueService(stationSvc);
  await fq.redis.zadd('win:WIN-PAKNAM-99:queue', 50, 'DRV-A');
  await fq.redis.zadd('win:WIN-PAKNAM-99:queue', 20, 'DRV-B');

  // Override DRV-B to #1 (must NOT remove DRV-B; must place DRV-B ahead of DRV-A)
  await fq.prioritizeDriverInQueue('WIN-PAKNAM-99', 'DRV-B');
  const firstDriver = await fq.popBestDriver('WIN-PAKNAM-99');
  assert.equal(firstDriver, 'DRV-B');

  // GP 0% Policy for BOTH MOTO and TAXI
  const fareSvc = new FareEstimationService();
  await fareSvc.updatePolicy({ motoFeePoints: 3, taxiFeePoints: 6, motoBase2KmThb: 25 });

  const motoEst = fareSvc.estimateFare({
    pickupLat: 13.5991,
    pickupLng: 100.5968,
    destLat: 13.61,
    destLng: 100.6,
    serviceType: 'MOTO',
    distanceKm: 2.0,
  });
  assert.equal(motoEst.driverCommissionPct, 0);
  // GP 0%: driver receives 100% of the fare. `driverEarnings` was removed from
  // FareEstimateResult; the breakdown still states the split explicitly.
  assert.equal(motoEst.breakdown.driverReceivesPct, 100);
  assert.equal(motoEst.requiresPoints, 3);

  const taxiEst = fareSvc.estimateFare({
    pickupLat: 13.5991,
    pickupLng: 100.5968,
    destLat: 13.69,
    destLng: 100.75,
    serviceType: 'TAXI',
    distanceKm: 10.0,
    durationMins: 20,
  });
  assert.equal(taxiEst.driverCommissionPct, 0);
  assert.equal(taxiEst.breakdown.driverReceivesPct, 100);
  assert.equal(taxiEst.requiresPoints, 6);
});

test('Phase 2: Polygon Geo-Fencing and Operating Hours Window Enforcement', async () => {
  const zoneSvc = new ServiceZoneService();
  await zoneSvc.setRolloutMode('RESTRICTED_ZONES');
  // Turn off default preset to isolate polygon test
  await zoneSvc.toggleZone('ZONE-SAMUTPRAKAN', { isActive: false });

  await zoneSvc.upsertZone({
    id: 'ZONE-POLY-TEST',
    name: 'โซนหลายเหลี่ยมบางพลี',
    province: 'สมุทรปราการ',
    shapeType: 'POLYGON',
    polygonCoords: [
      [13.60, 100.70],
      [13.60, 100.80],
      [13.70, 100.80],
      [13.70, 100.70],
    ],
    openTime: '06:00',
    closeTime: '22:00',
    isActive: true,
    allowMoto: true,
    allowTaxi: true,
  });

  // Inside polygon during daytime (10:00 TH time = 03:00 UTC)
  const daytimeUtc = new Date('2026-11-29T03:00:00Z');
  const insideOpen = zoneSvc.checkAvailability(13.65, 100.75, 'MOTO', daytimeUtc);
  assert.equal(insideOpen.available, true);
  assert.equal(insideOpen.matchedZone.id, 'ZONE-POLY-TEST');

  // Inside polygon at 02:00 AM TH time (19:00 UTC prev day) -> OUTSIDE_OPERATING_HOURS
  const lateNightUtc = new Date('2026-11-28T19:00:00Z');
  const closedHours = zoneSvc.checkAvailability(13.65, 100.75, 'MOTO', lateNightUtc);
  assert.equal(closedHours.available, false);
  assert.equal(closedHours.reason, 'OUTSIDE_OPERATING_HOURS');

  // Outside polygon
  const outsidePoly = zoneSvc.checkAvailability(13.80, 100.90, 'MOTO', daytimeUtc);
  assert.equal(outsidePoly.available, false);
  assert.equal(outsidePoly.reason, 'OUT_OF_SERVICE_AREA');
});

test('Phase 3: Idempotent Audited Refund & Unified Wallet Parity', async () => {
  const seenRefs = new Set();
  let paxBal = 10;
  const fakeRunner = {
    async connect() {},
    async startTransaction() {},
    async commitTransaction() {},
    async rollbackTransaction() {},
    async release() {},
    async query(sql, params) {
      if (sql.includes('FROM wallet_transactions WHERE reference_id')) {
        return seenRefs.has(params[0]) ? [{ id: 'dup-1' }] : [];
      }
      if (sql.includes('SELECT id, points_balance FROM passengers')) {
        return [{ id: params[0], points_balance: paxBal }];
      }
      if (sql.includes('UPDATE passengers SET points_balance = COALESCE')) {
        paxBal += Number(params[0]);
        return [{ points_balance: paxBal }];
      }
      if (sql.includes('INSERT INTO wallet_transactions')) {
        seenRefs.add(params[2]);
        return [];
      }
      return [];
    },
  };
  const fakeDataSource = {
    createQueryRunner: () => fakeRunner,
  };
  const creditSvc = new CreditService(
    fakeDataSource,
    { evaluateTopup: () => ({ bonus: 0 }) },
    { get: () => 'TEST_SECRET' },
  );

  const r1 = await creditSvc.adminRefundPoints({
    passengerId: 'pax-1',
    tripId: 'trip-999',
    points: 5,
    reason: 'คนขับยกเลิกกะทันหัน',
    adminActor: 'finance_admin',
  });
  assert.equal(r1.success, true);
  assert.equal(r1.newBalance, 15);

  // Duplicate refund on same tripId MUST be blocked
  await assert.rejects(
    creditSvc.adminRefundPoints({
      passengerId: 'pax-1',
      tripId: 'trip-999',
      points: 5,
      reason: 'กดซ้ำ',
      adminActor: 'finance_admin',
    }),
    /ได้รับการคืนแต้ม \(Refund\) ไปเรียบร้อยแล้ว/,
  );
});

test('Phase 4: Campaign Promo Code Validation, Budget Cap Auto-Cutoff & Broadcast CMS', async () => {
  const promoSvc = new PromotionService();
  await promoSvc.createPromotion({
    code: 'BUDGET10',
    name: 'คูปองจำกัดงบ 10 แต้ม',
    type: 'PROMO_CODE',
    discountPoints: 5,
    maxUsagePerUser: 5,
    maxTotalUsage: 100,
    maxBudgetPoints: 10,
  });

  const use1 = await promoSvc.validateAndRedeemCode({
    code: 'BUDGET10',
    passengerId: 'pax-1',
    commitRedemption: true,
  });
  assert.equal(use1.valid, true);
  assert.equal(use1.discountPoints, 5);

  const use2 = await promoSvc.validateAndRedeemCode({
    code: 'BUDGET10',
    passengerId: 'pax-2',
    commitRedemption: true,
  });
  assert.equal(use2.valid, true);

  // Budget 10/10 is now exhausted -> 3rd attempt must be rejected automatically!
  await assert.rejects(
    promoSvc.validateAndRedeemCode({
      code: 'BUDGET10',
      passengerId: 'pax-3',
      commitRedemption: true,
    }),
    /ไม่ถูกต้อง หมดอายุ หรือครบสิทธิ์แล้ว|งบประมาณแคมเปญ/,
  );

  const broadcastSvc = new BroadcastService();
  const bc = await broadcastSvc.sendBroadcast({
    title: 'เปิดโซนสมุทรปราการ',
    body: 'พร้อมให้บริการทั้งวินและแท็กซี่ GP 0%',
    targetAudience: 'PROVINCE',
    targetProvince: 'สมุทรปราการ',
    isPinned: true,
    sentBy: 'mkt_admin',
  });
  assert.equal(bc.targetProvince, 'สมุทรปราการ');
});

test('Phase 5: CS Support Tickets, Auto-DLT Expiry Lock & GPS Spoofing Velocity Detection', async () => {
  let lockedProfiles = 0;
  const fakeDs = {
    async query(sql) {
      if (sql.includes('tax_expiry_date < CURRENT_DATE')) {
        return [{ id: 'veh-exp-1', driver_id: 'drv-1', plate: '1กก-1234', category: 'PUBLIC_TAXI' }];
      }
      if (sql.includes("SET eligibility_status = 'INELIGIBLE'")) {
        lockedProfiles++;
        return [];
      }
      if (sql.includes("INTERVAL '30 days'")) {
        return [{ id: 'veh-soon-1', plate: '2ขข-5678' }];
      }
      return [];
    },
  };

  const supportSvc = new SupportGovernanceService(fakeDs);
  const sweep = await supportSvc.runDltComplianceSweep();
  assert.equal(sweep.expiredVehiclesLocked, 1);
  assert.equal(lockedProfiles, 1);
  assert.equal(sweep.expiringSoonCount, 1);

  // GPS Spoofing / Impossible Teleport (> 165 km/h)
  const t0 = Date.now();
  supportSvc.recordDriverPingAndDetectTeleport('drv-spoof-1', 13.6000, 100.6000, t0);
  // Jump ~35 km in 10 seconds!
  const anom = supportSvc.recordDriverPingAndDetectTeleport('drv-spoof-1', 13.9000, 100.7000, t0 + 10000);
  assert.ok(anom);
  assert.ok(anom.speedKmh > 1000);
});

test('Phase 6: 11-Role RBAC Matrix & Regional/Station Jurisdiction Enforcement', async () => {
  assert.equal(hasPermission('SUPER_ADMIN', 'anything.at.all'), true);
  assert.equal(hasPermission('FINANCE', 'manage_finance'), true);
  assert.equal(hasPermission('SUPPORT', 'manage_support'), true);
  assert.equal(hasPermission('AUDITOR', 'view_audit'), true);
  assert.equal(hasPermission('AUDITOR', 'drivers.manage'), false);

  const fakeAdminRepo = {
    async query(sql, [actorId]) {
      if (actorId === 'reg-samutprakan') {
        return [{ assigned_provinces: ['สมุทรปราการ'] }];
      }
      if (actorId === 'leader-win-01') {
        return [{ assigned_station_ids: ['WIN-SAMUTPRAKAN-01'] }];
      }
      return [];
    },
  };

  const adminAuthSvc = new AdminAuthService(fakeAdminRepo, {}, {}, {});

  // Allowed within assigned province
  await adminAuthSvc.enforceJurisdiction('reg-samutprakan', 'REGIONAL_ADMIN', { province: 'สมุทรปราการ' });

  // Blocked outside assigned province
  await assert.rejects(
    adminAuthSvc.enforceJurisdiction('reg-samutprakan', 'REGIONAL_ADMIN', { province: 'เชียงใหม่' }),
    /จำกัดเฉพาะจังหวัด: สมุทรปราการ/,
  );

  // WIN_LEADER blocked from another station
  await assert.rejects(
    adminAuthSvc.enforceJurisdiction('leader-win-01', 'WIN_LEADER', { stationId: 'WIN-CENTRAL-01' }),
    /จำกัดเฉพาะสถานีวิน: WIN-SAMUTPRAKAN-01/,
  );
});

test.after(() => {
  Module._load = originalLoad;
});
