/**
 * GOZIPP Phase 3 (P2 Enterprise Hardening) Regression Test Suite
 * Verifies:
 *  - SEC-P2-01: M008 RLS migration, PublicAuditService organization_id, TenantRlsService prod strict default
 *  - SEC-P2-02: Fail-closed JTI in prod, TenantGuard active provider/staff check, share-link revocation on cancel/complete, nearby-drivers PII anonymization
 *  - SEC-P2-03: Auditor read-only reconcile, RegionalAdmin trip jurisdiction, DTO class-validator bounds
 *  - SEC-P2-04: Android allowBackup="false", web-admin authStore/adminStore hardening, CSV formula neutralization, LoggingInterceptor redaction
 */
require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Module = require('node:module');
const { ValidationPipe } = require('@nestjs/common');
const { JwtService } = require('@nestjs/jwt');
const { Reflector } = require('@nestjs/core');

class MemoryRedis {
  constructor() { this.store = new Map(); this.hashes = new Map(); }
  async get(k) { return this.store.has(k) ? this.store.get(k) : null; }
  async set(k, v, ...args) {
    if (args.includes('NX') && this.store.has(k)) return null;
    this.store.set(k, String(v));
    return 'OK';
  }
  async del(k) { this.store.delete(k); return 1; }
  async ttl() { return 3600; }
  async hget(k, f) { const h = this.hashes.get(k); return h ? h[f] ?? null : null; }
  async hgetall(k) { return this.hashes.get(k) || {}; }
  async hset(k, ...args) {
    const h = this.hashes.get(k) || {};
    if (args.length === 1 && typeof args[0] === 'object') Object.assign(h, args[0]);
    else for (let i = 0; i < args.length; i += 2) h[args[i]] = String(args[i + 1]);
    this.hashes.set(k, h);
    return 1;
  }
  async hdel() { return 1; }
  async zrem() { return 1; }
  async publish() { return 1; }
  on() {}
  disconnect() {}
  quit() {}
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: MemoryRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { PUBLIC_MIGRATIONS } = require('../dist/database/public-migration.datasource.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { NetworkJwtFamilyGuard, TenantGuard } = require('../dist/public-platform/network-tenant.guards.js');
const { PassengerService } = require('../dist/passenger.service.js');
const { DriverService } = require('../dist/driver.service.js');
const { AdminController } = require('../dist/admin.controller.js');
const { AdminAdjustPointsDto } = require('../dist/dtos.js');

const REPO_ROOT = path.resolve(__dirname, '../../..');

// =========================================================================
// SEC-P2-01: M008 RLS Migration, PublicAudit organization_id, Strict Prod RLS
// =========================================================================
test('SEC-P2-01: M008 covers remaining Public tables; PublicAudit persists organization_id; TenantRls strict in prod', async () => {
  assert.equal(PUBLIC_MIGRATIONS.length, 8);
  const M008 = PUBLIC_MIGRATIONS[7];
  const queries = [];
  const qr = { query: async (q) => { queries.push(q.replace(/\s+/g, ' ').trim()); return []; } };
  const mig = new M008();

  await mig.up(qr);
  const upSql = queries.splice(0);
  for (const tbl of ['public_providers', 'public_emergency_handoff_logs', 'public_audit_logs']) {
    assert.ok(upSql.some((s) => s.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`)), tbl);
    assert.ok(upSql.some((s) => s.includes(`CREATE POLICY tenant_isolation_${tbl} ON ${tbl}`)), tbl);
    assert.ok(upSql.some((s) => s.includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tbl} TO gozipp_public_rls`)), tbl);
  }

  await mig.down(qr);
  for (const tbl of ['public_providers', 'public_emergency_handoff_logs', 'public_audit_logs']) {
    assert.ok(queries.some((s) => s.includes(`DROP POLICY IF EXISTS tenant_isolation_${tbl} ON ${tbl}`)), tbl);
  }

  // PublicAuditService writes organization_id & actor_role directly
  const inserted = [];
  const auditSvc = new PublicAuditService({ async insert(row) { inserted.push(row); } });
  const orgId = crypto.randomUUID();
  await auditSvc.record('ORG_MEMBER', 'mem-1', 'ORG_ACTION', 'shuttle_route', 'rt-1', { organizationId: orgId, actorRole: 'ORG_ADMIN' });
  assert.equal(inserted[0].organization_id, orgId);
  assert.equal(inserted[0].actor_role, 'ORG_ADMIN');

  // TenantRlsService defaults to strict=true in production
  const prevEnv = process.env.NODE_ENV;
  const prevEnf = process.env.NETWORK_RLS_ENFORCE;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.NETWORK_RLS_ENFORCE;
    const mockQr = {
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => [],
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    };
    const rlsStrict = new TenantRlsService({
      query: async () => [{ ok: false }],
      createQueryRunner: () => mockQr,
    });
    await assert.rejects(
      () => rlsStrict.runInTenantTx(orgId, async () => true),
      /NETWORK_RLS_ENFORCE=strict/,
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevEnf === undefined) delete process.env.NETWORK_RLS_ENFORCE;
    else process.env.NETWORK_RLS_ENFORCE = prevEnf;
  }
});

// =========================================================================
// SEC-P2-02: Fail-Closed JTI, Immediate Suspension Check, Share Link Revoke, Anon Radar
// =========================================================================
test('SEC-P2-02: JTI fails closed in prod, TenantGuard blocks suspended provider/staff, share links revoke on trip end, radar strips PII', async () => {
  const jwt = new JwtService({ secret: 'p2-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const reflector = new Reflector();
  const tok = jwt.sign({ sub: 'pax-1', role: 'PASSENGER', tokenFamily: 'PASSENGER', jti: 'jti-1' });

  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const failingRedis = { async get() { throw new Error('ECONNREFUSED'); } };
    const familyGuard = new NetworkJwtFamilyGuard(reflector, jwt, failingRedis);
    reflector.getAllAndOverride = () => ['PASSENGER'];
    await assert.rejects(
      () => familyGuard.canActivate({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${tok}` }, cookies: {} }) }),
      }),
      /Session revocation verification failed/,
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // TenantGuard denies suspended provider & suspended staff immediately
  const ORG = crypto.randomUUID();
  const tGuard = new TenantGuard({
    async query(sql, params) {
      if (sql.includes('FROM public_organizations')) return [{ id: ORG, status: 'ACTIVE' }];
      if (sql.includes('FROM public_providers')) return [{ id: params[0], status: params[0] === 'prov-susp' ? 'SUSPENDED' : 'ACTIVE' }];
      if (sql.includes('FROM public_organization_members')) return [{ id: params[0], status: params[0] === 'mem-susp' ? 'SUSPENDED' : 'ACTIVE' }];
      return [];
    },
  });
  await assert.rejects(
    () => tGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { id: 'prov-susp', tokenFamily: 'NETWORK_PROVIDER', orgId: ORG }, params: {} }) }) }),
    /PROVIDER_SUSPENDED|ระงับ/,
  );
  await assert.rejects(
    () => tGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { id: 'mem-susp', tokenFamily: 'NETWORK_ORG_STAFF', orgId: ORG }, params: {} }) }) }),
    /ORG_MEMBER_SUSPENDED|ระงับ/,
  );

  // Share link revoked immediately on cancelRide AND completeTrip; nearby drivers strips name/plate
  const trips = new Map([
    ['trip-share-1', { id: 'trip-share-1', passenger_id: 'pax-1', driver_id: 'drv-1', status: 'ACCEPTED', credits_used: 0 }],
    ['trip-share-2', { id: 'trip-share-2', passenger_id: 'pax-1', driver_id: 'drv-1', status: 'DRIVER_ARRIVED', fare: 40, credits_used: 0 }],
  ]);
  const tripRepo = {
    manager: { query: async () => [] },
    findOne: async ({ where }) => (trips.has(where.id) ? { ...trips.get(where.id) } : null),
    update: async (id, p) => { if (trips.has(id)) trips.set(id, { ...trips.get(id), ...p }); return { affected: 1 }; },
    increment: async () => ({ affected: 1 }),
  };
  const drvRepo = {
    findOne: async () => ({ id: 'drv-1', name: 'Secret Name', plate: 'กข 9999', rating: 4.9 }),
    find: async () => [{ id: 'drv-1', name: 'Secret Name', plate: 'กข 9999', rating: 4.9, current_status: 'IDLE', approval_status: 'APPROVED', location: { coordinates: [100.5018, 13.7563] } }],
    update: async () => ({ affected: 1 }),
    increment: async () => ({ affected: 1 }),
  };
  const paxRepo = {
    findOne: async () => ({ id: 'pax-1', total_rides: 1 }),
    update: async () => ({ affected: 1 }),
    increment: async () => ({ affected: 1 }),
  };

  const paxSvc = new PassengerService(paxRepo, tripRepo, drvRepo, { refundForRide: async () => true }, {}, {}, {});
  const drvSvc = new DriverService(
    drvRepo,
    paxRepo,
    tripRepo,
    {},
    {},
    {},
    {},
    { consumeFreeRide: async () => true, deductForRide: async () => true },
    {},
    {},
  );
  // Swap both services onto a shared deterministic in-memory Redis mock so tests work without Redis daemon
  try { paxSvc.redis?.disconnect?.(); } catch {}
  try { drvSvc.redis?.disconnect?.(); } catch {}
  const kv = new Map();
  const hashes = new Map();
  const sharedRedis = {
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async set(k, v) { kv.set(k, String(v)); return 'OK'; },
    async del(k) { const ex = kv.delete(k) || hashes.delete(k); return ex ? 1 : 0; },
    async ttl(k) { return kv.has(k) ? 3600 : -2; },
    async hset(k, f, v) {
      const h = hashes.get(k) || new Map();
      if (typeof f === 'object' && f !== null) {
        for (const [kf, kv2] of Object.entries(f)) h.set(kf, String(kv2));
      } else {
        h.set(f, String(v));
      }
      hashes.set(k, h);
      return 1;
    },
    async hget(k, f) { return hashes.get(k)?.get(f) ?? null; },
    async hgetall(k) { return Object.fromEntries((hashes.get(k) || new Map()).entries()); },
    async publish() { return 0; },
  };
  paxSvc.redis = sharedRedis;
  drvSvc.redis = sharedRedis;

  const share1 = await paxSvc.createTripShareLink('trip-share-1', 'pax-1');
  assert.ok(share1.token);
  await paxSvc.cancelRide('trip-share-1', 'pax-1');
  await assert.rejects(() => paxSvc.getSharedTrip(share1.token), /หมดอายุ|ไม่ถูกต้อง/);

  const share2 = await paxSvc.createTripShareLink('trip-share-2', 'pax-1');
  assert.ok(share2.token);
  await drvSvc.completeTrip({ driverId: 'drv-1', tripId: 'trip-share-2' });
  await assert.rejects(() => paxSvc.getSharedTrip(share2.token), /หมดอายุ|ไม่ถูกต้อง/);

  const nearby = await paxSvc.getNearbyDrivers(13.7563, 100.5018, 5, 'MOTO');
  assert.equal(nearby.length, 1);
  assert.equal(nearby[0].name, undefined);
  assert.equal(nearby[0].plate, undefined);
  assert.notEqual(nearby[0].id, 'drv-1');
});

// =========================================================================
// SEC-P2-03: Auditor Read-Only Reconcile, Trip Jurisdiction, DTO Bounds
// =========================================================================
test('SEC-P2-03: AUDITOR blocked from autoHeal; REGIONAL_ADMIN trip intervention checks jurisdiction; DTOs validate bounds', async () => {
  const enforced = [];
  const adminCtrl = new AdminController(
    {
      getTripJurisdiction: async () => ({ province: 'เชียงใหม่', stationId: 'ST-CNX' }),
      cancelTripByAdmin: async () => ({ refundedPoints: 0 }),
    },
    {},
    {},
    {}, // passengerService
    { async logAdminAction() {} },
    {},
    {},
    undefined,
    { reconcileAllWallets: async (heal) => ({ autoHeal: heal }) },
    undefined,
    undefined,
    {
      enforceJurisdiction: async (_id, _role, target) => {
        enforced.push(target);
        throw new Error('จำกัดเฉพาะจังหวัด: กรุงเทพมหานคร');
      },
    },
    undefined,
  );

  await assert.rejects(
    () => adminCtrl.reconcileWallets('true', { user: { id: 'aud-1', role: 'AUDITOR' } }),
    /AUDITOR/,
  );
  const okReadOnly = await adminCtrl.reconcileWallets('false', { user: { id: 'aud-1', role: 'AUDITOR' } });
  assert.equal(okReadOnly.autoHeal, false);

  await assert.rejects(
    () => adminCtrl.cancelTripByAdmin('trip-1', { reason: 'test' }, { user: { id: 'reg-1', role: 'REGIONAL_ADMIN' }, ip: '1.1.1.1' }),
    /จำกัดเฉพาะจังหวัด/,
  );
  assert.equal(enforced[0].province, 'เชียงใหม่');

  // DTO bounds enforced cleanly by Nest ValidationPipe
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  await assert.rejects(
    () => pipe.transform({ passengerId: 'pax-1', pointsDelta: 50000, reason: 'overflow', extra: 1 }, { type: 'body', metatype: AdminAdjustPointsDto }),
  );
});

// =========================================================================
// SEC-P2-04: Android Backup False, AuthStore Hardening, CSV & Log Redaction
// =========================================================================
test('SEC-P2-04: Android allowBackup=false, adminStore removes manage_finance from AUDITOR, CSV & log redaction active', () => {
  const manifest = fs.readFileSync(path.join(REPO_ROOT, 'apps/mobile-driver/android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.ok(manifest.includes('android:allowBackup="false"'));
  assert.ok(manifest.includes('android:fullBackupContent="false"'));

  const webAdminAuthStore = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/stores/authStore.ts'), 'utf8');
  assert.equal(webAdminAuthStore.includes('refreshToken: state.refreshToken'), false);

  const webAdminRoleStore = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/stores/adminStore.ts'), 'utf8');
  assert.ok(!/AUDITOR:\s*\[\s*'view_dashboard',\s*'view_audit',\s*'manage_finance'/.test(webAdminRoleStore));

  const financePanel = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/components/admin/FinancePromotionsPanel.tsx'), 'utf8');
  assert.ok(financePanel.includes('csvSafeCell'));

  const interceptor = fs.readFileSync(path.join(REPO_ROOT, 'packages/api/common/interceptors.ts'), 'utf8');
  for (const key of ['currentpassword', 'newpassword', 'currentpin', 'challengetoken', 'setuptoken', 'ticket']) {
    assert.ok(interceptor.includes(`'${key}'`), `Missing log redaction for ${key}`);
  }
});

test.after(() => { Module._load = originalLoad; });
