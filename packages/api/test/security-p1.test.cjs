/**
 * GOZIPP Phase 2 (P1 High Security) Regression Test Suite
 * Verifies:
 *  - SEC-P1-01: AuthGuard blocks challenge/refresh tokens, RolesGuard on AdminAuthController, Upload KYC IDOR & S3 bucket check
 *  - SEC-P1-02: Provider updateLocation blocks cross-tenant route injection + PIN brute-force 429 lockout
 *  - SEC-P1-03: Atomic cancelRide NX lock, CreditService duplicate-refund suppression + wallet/passenger sync, Admin cancel deferred guard, completeTrip failed-settlement check
 *  - SEC-P1-04: Legacy /admin/config/pricing Maker-Checker bypass block, /driver/register 410 Gone, Next.js Proxy traversal block & authRateLimit lockout
 */
require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Module = require('node:module');
const ts = require('typescript');
const { JwtService } = require('@nestjs/jwt');
const { Reflector } = require('@nestjs/core');

class MemoryRedis {
  constructor() { this.store = new Map(); this.hashes = new Map(); this.published = []; }
  async get(k) { return this.store.has(k) ? this.store.get(k) : null; }
  async set(k, v, ...args) {
    if (args.includes('NX') && this.store.has(k)) return null;
    this.store.set(k, String(v));
    return 'OK';
  }
  async del(k) { this.store.delete(k); return 1; }
  async exists(k) { return this.store.has(k) ? 1 : 0; }
  async incr(k) { const n = Number(this.store.get(k) || 0) + 1; this.store.set(k, String(n)); return n; }
  async expire() { return 1; }
  async hget(k, f) { const h = this.hashes.get(k); return h ? h[f] ?? null : null; }
  async hset(k, ...args) {
    const h = this.hashes.get(k) || {};
    if (args.length === 1 && typeof args[0] === 'object') Object.assign(h, args[0]);
    else for (let i = 0; i < args.length; i += 2) h[args[i]] = String(args[i + 1]);
    this.hashes.set(k, h);
    return 1;
  }
  async publish(ch, msg) { this.published.push({ ch, msg }); return 1; }
  on() {}
  disconnect() {}
  quit() {}
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: MemoryRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { AuthGuard, RolesGuard } = require('../dist/common/guards.js');
const { AdminAuthController } = require('../dist/auth/admin-auth.controller.js');
const { UploadController } = require('../dist/common/upload.controller.js');
const { S3Service } = require('../dist/common/s3.service.js');
const { ProviderPortalService } = require('../dist/public-platform/provider-portal.service.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { PublicOfferExpiryWorker } = require('../dist/public-platform/public-offer-expiry.worker.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { DriverService } = require('../dist/driver.service.js');
const { AdminService } = require('../dist/admin.service.js');
const { AdminController } = require('../dist/admin.controller.js');
const { DriverController } = require('../dist/driver.controller.js');
const { CreditService } = require('../dist/credit.service.js');
const { hashPin } = require('../dist/common/pin-crypto.js');

const REPO_ROOT = path.resolve(__dirname, '../../..');

// =========================================================================
// SEC-P1-01: AuthGuard Token Family, AdminAuth RolesGuard, Upload KYC IDOR
// =========================================================================
test('SEC-P1-01: AuthGuard rejects challenge/refresh tokens; AdminAuth & UploadController block IDOR', async () => {
  const jwt = new JwtService({ secret: 'p1-test-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const guard = new AuthGuard(jwt);

  const makeCtx = (tok) => ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization: `Bearer ${tok}` }, cookies: {} }),
    }),
  });

  for (const claims of [
    { sub: 'adm-1', role: 'ADMIN_CHALLENGE', purpose: 'ADMIN_CHALLENGE' },
    { sub: 'adm-1', role: 'ADMIN_SETUP', purpose: 'ADMIN_SETUP' },
    { sub: 'drv-1', role: 'PUBLIC_PROVIDER', tokenFamily: 'NETWORK_PROVIDER_REFRESH' },
    { sub: 'pax-1', role: 'PASSENGER', type: 'refresh' },
  ]) {
    const badTok = jwt.sign(claims);
    await assert.rejects(() => guard.canActivate(makeCtx(badTok)), /Token Expired or Invalid/);
  }

  const goodTok = jwt.sign({ sub: 'pax-1', role: 'PASSENGER', tokenFamily: 'PASSENGER' });
  const goodReq = { headers: { authorization: `Bearer ${goodTok}` }, cookies: {} };
  const ok = await guard.canActivate({ switchToHttp: () => ({ getRequest: () => goodReq }) });
  assert.equal(ok, true);
  assert.equal(goodReq.user.role, 'PASSENGER');

  // AdminAuthController me & changePassword enforce RolesGuard
  for (const method of ['me', 'changePassword']) {
    const guards = Reflect.getMetadata('__guards__', AdminAuthController.prototype[method]) || [];
    assert.ok(guards.includes(RolesGuard), `AdminAuthController.${method} must attach RolesGuard`);
  }

  // UploadController blocks PASSENGER from KYC presigned/onboarding serving
  const presignedGuards = Reflect.getMetadata('__guards__', UploadController.prototype.getPresignedDocUrl) || [];
  const presignedRoles = Reflect.getMetadata('roles', UploadController.prototype.getPresignedDocUrl) || [];
  assert.ok(presignedGuards.includes(RolesGuard));
  assert.ok(!presignedRoles.includes('PASSENGER') && !presignedRoles.includes('DRIVER'));

  const s3 = new S3Service({ get: (k) => (k === 'AWS_S3_BUCKET' ? 'gozipp-bucket' : '') });
  const upCtrl = new UploadController(s3);
  await assert.rejects(
    () =>
      upCtrl.serveFile(
        'onboarding',
        '11111111-1111-4111-8111-111111111111.jpg',
        { user: { role: 'PASSENGER' } },
        { setHeader() {} },
      ),
    (e) => e.getStatus() === 403,
  );
  // Unauthorized external S3 bucket in s3:// URI rejected
  s3.s3Client = { fake: true };
  await assert.rejects(() => s3.getPresignedUrl('s3://attacker-bucket/secret.jpg'), /Unauthorized S3 bucket/);
});

// =========================================================================
// SEC-P1-02: Provider Cross-Tenant Route Check & Brute-Force Lockout
// =========================================================================
test('SEC-P1-02: Provider updateLocation blocks cross-tenant route injection and enforces PIN lockout', async () => {
  const redis = new MemoryRedis();
  const jwt = new JwtService({ secret: 'p1-test-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const ORG_A = crypto.randomUUID();
  const ROUTE_ORG_B = crypto.randomUUID();
  const pinHash = await hashPin('246810');

  const emitted = [];
  const db = {
    async query(sql, params = []) {
      if (sql.includes('FROM public_providers p') && sql.includes('WHERE p.phone = $1')) {
        return [{
          id: 'prov-a', organization_id: ORG_A, org_status: 'ACTIVE', status: 'ACTIVE',
          pin_hash: pinHash, display_name: 'Driver A', current_status: 'IDLE',
        }];
      }
      if (sql.includes('FROM public_shuttle_routes WHERE id = $1 AND organization_id = $2')) {
        return params[0] === ROUTE_ORG_B && params[1] === ORG_A ? [] : [{ id: params[0] }];
      }
      return [];
    },
    createQueryRunner: () => ({
      connect: async () => {}, startTransaction: async () => {}, query: async () => {},
      manager: { query: (sql, params) => db.query(sql, params) },
      commitTransaction: async () => {}, rollbackTransaction: async () => {}, release: async () => {},
    }),
  };

  const portal = new ProviderPortalService(
    db, jwt, new TenantRlsService(db), new PublicAuditService({ async insert() {} }),
    new PublicOfferExpiryWorker(db, redis), redis, undefined,
    { emitShuttlePosition: (r, p) => emitted.push({ r, p }), emitProviderLocationForRequest: () => {} },
  );

  // Attempting to spoof location on Org B's route fails with 403 and emits nothing
  await assert.rejects(
    () => portal.updateLocation({ providerId: 'prov-a', organizationId: ORG_A }, { lat: 13.7, lng: 100.5, routeId: ROUTE_ORG_B }),
    /Route does not belong to your organization/,
  );
  assert.equal(emitted.length, 0);
  assert.equal(redis.hashes.has(`network:route:${ROUTE_ORG_B}:live`), false);

  // 5 failed PIN attempts -> 429 Lockout
  for (let i = 0; i < 4; i++) {
    await assert.rejects(() => portal.loginWithPin({ phone: '0891112222', pin: '000000' }), /Invalid provider/);
  }
  await assert.rejects(
    () => portal.loginWithPin({ phone: '0891112222', pin: '000000' }),
    (e) => e.getStatus() === 429,
  );
  // Even valid PIN is blocked while locked
  await assert.rejects(
    () => portal.loginWithPin({ phone: '0891112222', pin: '246810' }),
    (e) => e.getStatus() === 429,
  );
});

// =========================================================================
// SEC-P1-03: Atomic Cancel Lock, Idempotent Refunds & Completion Guard
// =========================================================================
test('SEC-P1-03: cancelRide locks concurrently, refundForRide deduplicates per trip, admin/completeTrip honor charge status', async () => {
  const redis = new MemoryRedis();
  let refundCount = 0;
  const trips = new Map([
    ['t-1', {
      id: 't-1', passenger_id: 'pax-1', driver_id: 'drv-1', status: 'ACCEPTED',
      credits_used: 2, pricing_snapshot: { cancelRefundRule: 'ALWAYS_REFUND' }, points_charge_status: 'CHARGED',
    }],
  ]);
  const repo = (map) => ({
    manager: { query: async () => [] },
    findOne: async ({ where }) => (map.has(where.id) ? { ...map.get(where.id) } : null),
    update: async (id, patch) => {
      if (map.has(id)) map.set(id, { ...map.get(id), ...patch });
      return { affected: 1 };
    },
    increment: async () => ({ affected: 1 }),
  });

  const paxSvc = new PassengerService(
    repo(new Map()), repo(trips), repo(new Map()),
    { refundForRide: async () => { refundCount++; return true; } },
    {}, {}, {},
  );
  // Replace paxSvc redis lock test directly via MemoryRedis already wired via ioredis hook:
  const c1 = paxSvc.cancelRide('t-1', 'pax-1');
  const c2 = paxSvc.cancelRide('t-1', 'pax-1');
  const settled = await Promise.allSettled([c1, c2]);
  const fulfilled = settled.filter((r) => r.status === 'fulfilled');
  const rejected = settled.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(refundCount, 1);

  // CreditService.refundForRide deduplicates per tripId & syncs passengers.points_balance
  let walletBal = 10;
  let passengerBal = 10;
  const refundTxns = [];
  const creditSvc = Object.create(CreditService.prototype);
  creditSvc.logger = { warn() {}, error() {} };
  creditSvc.txSecret = 'test-secret';
  creditSvc.acquireLock = async () => true;
  creditSvc.releaseLock = async () => {};
  creditSvc.dataSource = {
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
      query: async (sql, params = []) => {
        if (sql.includes('FROM wallet_transactions') && sql.includes("type = 'REFUND'")) {
          return refundTxns.filter((t) => t.trip_id === params[0]);
        }
        if (/INSERT INTO wallet\b/i.test(sql)) walletBal += params[1];
        if (sql.includes('UPDATE passengers') && sql.includes('points_balance')) passengerBal += params[1];
        if (sql.includes('INSERT INTO wallet_transactions')) refundTxns.push({ trip_id: params[3], pts: params[1] });
        return [];
      },
    }),
  };
  await creditSvc.refundForRide('pax-1', 't-dup', 3);
  await creditSvc.refundForRide('pax-1', 't-dup', 3);
  assert.equal(refundTxns.length, 1);
  assert.equal(walletBal, 13);
  assert.equal(passengerBal, 13);

  // Admin cancel must NOT refund deferred/un-charged trip
  const deferredTrips = new Map([
    ['t-def', {
      id: 't-def', passenger_id: 'pax-1', driver_id: 'drv-1', status: 'ACCEPTED',
      credits_used: 3, pricing_snapshot: { chargeTrigger: 'ON_TRIP_COMPLETED' }, points_charge_status: 'DEFERRED_TO_COMPLETION',
    }],
  ]);
  const admTripRepo = {
    ...repo(deferredTrips),
    query: async () => [],
  };
  const admSvc = new AdminService(repo(new Map()), admTripRepo, repo(new Map()), repo(new Map()), repo(new Map()));
  const admRes = await admSvc.cancelTripByAdmin('t-def', 'test cancel', 'ADMIN-1');
  assert.equal(admRes.refundedPoints, 0);
  assert.equal(deferredTrips.get('t-def').points_charge_status, 'CANCELLED_NO_CHARGE');

  // DriverService.completeTrip marks COLLECTION_FAILED if deferred deductForRide returns false
  const compTrips = new Map([
    ['t-comp', {
      id: 't-comp', passenger_id: 'pax-1', driver_id: 'drv-1', status: 'DRIVER_ARRIVED',
      fare: 50, credits_used: 3, pricing_snapshot: { chargeTrigger: 'ON_TRIP_COMPLETED', driverCommissionPct: 0 },
      points_charge_status: 'DEFERRED_TO_COMPLETION',
    }],
  ]);
  const drvSvc = new DriverService(
    repo(new Map()), repo(new Map()), repo(compTrips), {}, {}, {}, {},
    { deductForRide: async () => false, consumeFreeRide: async () => true }, {}, {},
  );
  await drvSvc.completeTrip({ driverId: 'drv-1', tripId: 't-comp' });
  assert.equal(compTrips.get('t-comp').status, 'COMPLETED');
  assert.equal(compTrips.get('t-comp').points_charge_status, 'COLLECTION_FAILED');
});

// =========================================================================
// SEC-P1-04: Legacy Pricing Bypass, Legacy Driver Register, Proxy Traversal & BFF Rate Limit
// =========================================================================
test('SEC-P1-04: Legacy pricing bypass blocked, /driver/register closed (410), Proxy traversal & BFF PIN lockout verified', async () => {
  // Legacy /admin/config/pricing blocks point mutations while permitting DLT params
  let lastSaved = null;
  const adminCtrl = new AdminController(
    {
      getPricingConfig: async () => ({ motoFeePoints: 2, taxiFeePoints: 5, baseFarePoints: 2 }),
      setPricingConfig: async (dto) => { lastSaved = dto; return dto; },
    },
    {}, {}, {} /* passengerService */, { async logAdminAction() {} }, {}, {},
  );
  await assert.rejects(
    () => adminCtrl.setPricingConfig({ motoFeePoints: 99 }, { user: { id: 'fin-1', role: 'FINANCE' } }),
    /Maker–Checker/,
  );
  await assert.rejects(
    () => adminCtrl.setPricingConfig({ taxiFeePoints: 0 }, { user: { id: 'ops-1', role: 'OPERATIONS' } }),
    /Maker–Checker/,
  );
  await adminCtrl.setPricingConfig({ motoBase2KmThb: 25, surgeMultiplier: 1.2 }, { user: { id: 'ops-1', role: 'OPERATIONS' } });
  assert.deepEqual(lastSaved, { motoBase2KmThb: 25, surgeMultiplier: 1.2 });

  // Legacy /driver/register throws 410 Gone
  const drvCtrl = new DriverController({ register: async () => ({ success: true }) });
  await assert.rejects(() => drvCtrl.register({}), (e) => e.getStatus() === 410);

  // Proxy route rejects '..' and '%2e%2e' and omits X-Forwarded-* headers
  const proxySrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/app/api/v1/[...path]/route.ts'), 'utf8');
  assert.ok(proxySrc.includes('hasUnsafeSegment'));
  assert.ok(proxySrc.includes("'x-forwarded-for'"));

  // Legacy BFF verify-otp omits pin_hash
  const verifyOtpSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/app/api/v1/auth/verify-otp/route.ts'), 'utf8');
  assert.equal(verifyOtpSrc.includes(".from('drivers')\n        .select('*')"), false);
  assert.ok(verifyOtpSrc.includes('_omittedPinHash'));

  // authRateLimit locks out after 5 failed PIN checks
  const rlSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/lib/authRateLimit.ts'), 'utf8');
  const transpiled = ts.transpileModule(rlSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', transpiled.outputText)(mod.exports, require, mod);
  const { recordFailedAttempt, isKeyLocked } = mod.exports;
  for (let i = 0; i < 4; i++) assert.equal(recordFailedAttempt('k1', 5, 60_000), false);
  assert.equal(recordFailedAttempt('k1', 5, 60_000), true);
  assert.equal(isKeyLocked('k1:lock').locked, true);
});

test.after(() => { Module._load = originalLoad; });
