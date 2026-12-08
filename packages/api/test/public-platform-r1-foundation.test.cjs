require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { JwtService } = require('@nestjs/jwt');

const {
  default: publicMigrationDataSource,
  PUBLIC_MIGRATIONS,
} = require('../dist/database/public-migration.datasource.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  TenantGuard,
  OrgRolesGuard,
  NETWORK_PUBLIC_CONFIG_KEY,
} = require('../dist/public-platform/network-tenant.guards.js');
const { NetworkEmergencyController } = require('../dist/public-platform/emergency-handoff.controller.js');
const { NetworkOrgController } = require('../dist/public-platform/org-portal.controller.js');
const { EmergencyHandoffService } = require('../dist/public-platform/emergency-handoff.service.js');
const { OrgPortalService } = require('../dist/public-platform/org-portal.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { Reflector } = require('@nestjs/core');
const { totpNow } = require('../dist/common/totp.js');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const PASSENGER_1 = '33333333-3333-4333-8333-333333333333';

function makeExecutionContext(handler, cls, req = {}) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  };
}

function makeRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async set(k, v) {
      store.set(k, String(v));
      return 'OK';
    },
  };
}

test('R1.0 Migrations M001-M007 are additive-only with full reverse down() and isolated datasource', async () => {
  assert.equal(publicMigrationDataSource.options.migrationsTableName, 'typeorm_public_migrations');
  assert.equal(publicMigrationDataSource.options.synchronize, false);
  assert.equal(PUBLIC_MIGRATIONS.length, 8);

  const upSql = [];
  const downSql = [];
  const upRunner = { query: async (sql) => { upSql.push(sql); return []; } };
  const downRunner = { query: async (sql) => { downSql.push(sql); return []; } };

  for (const MigrationCls of PUBLIC_MIGRATIONS) {
    const m = new MigrationCls();
    await m.up(upRunner);
  }
  for (const MigrationCls of [...PUBLIC_MIGRATIONS].reverse()) {
    const m = new MigrationCls();
    await m.down(downRunner);
  }

  const allUp = upSql.join('\n');
  const allDown = downSql.join('\n');

  assert.match(allUp, /ALTER TABLE public_organizations ADD COLUMN IF NOT EXISTS slug/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_shuttle_routes/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_shuttle_stops/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_provider_active_assignments/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_emergency_handoff_logs/);
  assert.match(allUp, /ENABLE ROW LEVEL SECURITY/);
  assert.match(allUp, /FORCE ROW LEVEL SECURITY/);
  assert.match(allUp, /CREATE POLICY tenant_isolation_public_service_requests/);
  // M006: a non-bypass role so the policies hold even when the app DB user is a superuser
  assert.match(allUp, /CREATE ROLE gozipp_public_rls NOLOGIN NOSUPERUSER NOBYPASSRLS/);
  assert.doesNotMatch(allUp, /ALTER DEFAULT PRIVILEGES/);

  // Never alters core commercial tables
  assert.equal(/\b(drivers|trips|wallet|passengers|stations)\b/i.test(allUp), false);

  // Reverse teardown reverses RLS, new tables, and added columns
  assert.match(allDown, /DISABLE ROW LEVEL SECURITY/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_emergency_handoff_logs/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_shuttle_routes/);
  assert.match(allDown, /ALTER TABLE public_organizations DROP COLUMN IF EXISTS slug/);
  assert.match(allDown, /DROP ROLE gozipp_public_rls/);
});

test('R1.0 Kill Switch Guard blocks with 503 until SUPER_ADMIN or env enables NETWORK_PUBLIC_ENABLED', async () => {
  const prevEnv = process.env.NETWORK_PUBLIC_ENABLED;
  delete process.env.NETWORK_PUBLIC_ENABLED;

  try {
    const reflector = new Reflector();
    const redis = makeRedis();
    const guard = new NetworkEnabledGuard(reflector, redis);
    const ctx = makeExecutionContext(
      NetworkEmergencyController.prototype.handoff1669,
      NetworkEmergencyController,
      {},
    );

    await assert.rejects(() => guard.canActivate(ctx), (err) => err.getStatus?.() === 503);

    const portal = new OrgPortalService(
      { query: async () => [] },
      new JwtService({ secret: 'test-secret-key' }),
      null,
      new PublicAuditService({ async insert() {} }),
      redis,
    );
    const toggled = await portal.setKillSwitch(true, 'super-1');
    assert.equal(toggled.networkPublicEnabled, true);
    assert.equal(redis.store.get(NETWORK_PUBLIC_CONFIG_KEY), 'true');
    assert.equal(await guard.canActivate(ctx), true);
  } finally {
    if (prevEnv === undefined) delete process.env.NETWORK_PUBLIC_ENABLED;
    else process.env.NETWORK_PUBLIC_ENABLED = prevEnv;
  }
});

test('R1.0 JWT Family Guard rejects commercial DRIVER tokens, unverified MFA org staff, and revoked JTIs', async () => {
  const jwtService = new JwtService({ secret: 'r1-foundation-jwt-secret' });
  const redis = makeRedis({ 'revoked:jti:dead-jti-1': '1' });
  const reflector = new Reflector();
  const guard = new NetworkJwtFamilyGuard(reflector, jwtService, redis);

  const driverToken = jwtService.sign({ sub: 'drv-1', role: 'DRIVER' });
  const passengerToken = jwtService.sign({ sub: PASSENGER_1, role: 'PASSENGER' });
  const noMfaOrgToken = jwtService.sign({
    sub: 'mem-1',
    role: 'ORG_ADMIN',
    orgId: ORG_A,
    tokenFamily: 'NETWORK_ORG_STAFF',
    mfa: false,
  });
  const revokedOrgToken = jwtService.sign({
    sub: 'mem-1',
    role: 'ORG_ADMIN',
    orgId: ORG_A,
    tokenFamily: 'NETWORK_ORG_STAFF',
    mfa: true,
    jti: 'dead-jti-1',
  });
  const validOrgToken = jwtService.sign({
    sub: 'mem-1',
    role: 'ORG_ADMIN',
    orgId: ORG_A,
    tokenFamily: 'NETWORK_ORG_STAFF',
    mfa: true,
    jti: 'live-jti-1',
  });

  // Commercial DRIVER token is always rejected on Emergency 1669 route
  await assert.rejects(
    () =>
      guard.canActivate(
        makeExecutionContext(
          NetworkEmergencyController.prototype.handoff1669,
          NetworkEmergencyController,
          { headers: { authorization: `Bearer ${driverToken}` } },
        ),
      ),
    (err) => err.getStatus?.() === 403 && err.getResponse?.()?.errorCode === 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
  );

  // PASSENGER token is allowed on Emergency 1669 route, denied on Org route
  const reqCitizen = { headers: { authorization: `Bearer ${passengerToken}` } };
  assert.equal(
    await guard.canActivate(
      makeExecutionContext(
        NetworkEmergencyController.prototype.handoff1669,
        NetworkEmergencyController,
        reqCitizen,
      ),
    ),
    true,
  );
  assert.equal(reqCitizen.user.tokenFamily, 'PASSENGER');

  await assert.rejects(
    () =>
      guard.canActivate(
        makeExecutionContext(
          NetworkOrgController.prototype.listRoutes,
          NetworkOrgController,
          { headers: { authorization: `Bearer ${passengerToken}` } },
        ),
      ),
    (err) => err.getStatus?.() === 403,
  );

  // Org staff without mfa: true or revoked jti are rejected
  await assert.rejects(
    () =>
      guard.canActivate(
        makeExecutionContext(
          NetworkOrgController.prototype.listRoutes,
          NetworkOrgController,
          { headers: { authorization: `Bearer ${noMfaOrgToken}` } },
        ),
      ),
    (err) => err.getStatus?.() === 403 && err.getResponse?.()?.errorCode === 'NETWORK_MFA_REQUIRED',
  );

  await assert.rejects(
    () =>
      guard.canActivate(
        makeExecutionContext(
          NetworkOrgController.prototype.listRoutes,
          NetworkOrgController,
          { headers: { authorization: `Bearer ${revokedOrgToken}` } },
        ),
      ),
    (err) => err.getStatus?.() === 401,
  );

  const reqOrg = { headers: { authorization: `Bearer ${validOrgToken}` } };
  assert.equal(
    await guard.canActivate(
      makeExecutionContext(NetworkOrgController.prototype.listRoutes, NetworkOrgController, reqOrg),
    ),
    true,
  );
  assert.equal(reqOrg.user.orgId, ORG_A);
});

test('R1.0 TenantGuard + TenantRlsService + OrgRolesGuard enforce multi-tenant isolation & role hierarchy', async () => {
  const reflector = new Reflector();
  const orgRolesGuard = new OrgRolesGuard(reflector);
  const tenantGuard = new TenantGuard({
    async query(sql, params) {
      if (params[0] === ORG_A) return [{ id: ORG_A, status: 'ACTIVE' }];
      if (params[0] === ORG_B) return [{ id: ORG_B, status: 'SUSPENDED' }];
      return [];
    },
  });

  // Active org allowed & req.tenant frozen
  const req = { user: { id: 'mem-1', role: 'ORG_VIEWER', orgId: ORG_A }, params: {} };
  assert.equal(await tenantGuard.canActivate(makeExecutionContext(null, null, req)), true);
  assert.equal(req.tenant.organizationId, ORG_A);
  assert.equal(Object.isFrozen(req.tenant), true);

  // Param spoofing blocked
  const spoofReq = { user: { id: 'mem-1', role: 'ORG_ADMIN', orgId: ORG_A }, params: { orgId: ORG_B } };
  await assert.rejects(() => tenantGuard.canActivate(makeExecutionContext(null, null, spoofReq)), /ข้ามองค์กร/);

  // Suspended org blocked
  const suspReq = { user: { id: 'mem-2', role: 'ORG_ADMIN', orgId: ORG_B }, params: {} };
  await assert.rejects(
    () => tenantGuard.canActivate(makeExecutionContext(null, null, suspReq)),
    (err) => err.getStatus?.() === 403 && err.getResponse?.()?.errorCode === 'TENANT_SUSPENDED',
  );

  // OrgRolesGuard hierarchy
  assert.equal(
    orgRolesGuard.canActivate(
      makeExecutionContext(NetworkOrgController.prototype.listRoutes, NetworkOrgController, req),
    ),
    true,
  );
  assert.equal(
    orgRolesGuard.canActivate(
      makeExecutionContext(NetworkOrgController.prototype.createRoute, NetworkOrgController, req),
    ),
    false,
  );

  // TenantRlsService sets app.current_org_id transaction-locally and commits/releases
  const txCalls = [];
  const fakeDataSource = {
    createQueryRunner: () => ({
      connect: async () => txCalls.push('connect'),
      startTransaction: async () => txCalls.push('begin'),
      query: async (sql, params) => txCalls.push({ sql, params }),
      manager: { query: async (sql) => { txCalls.push({ managerSql: sql }); return [{ ok: true }]; } },
      commitTransaction: async () => txCalls.push('commit'),
      rollbackTransaction: async () => txCalls.push('rollback'),
      release: async () => txCalls.push('release'),
    }),
  };
  const rls = new TenantRlsService(fakeDataSource);
  const out = await rls.runInTenantTx(ORG_A, (mgr) => mgr.query('SELECT * FROM public_shuttle_routes'));
  assert.deepEqual(out, [{ ok: true }]);
  assert.equal(txCalls[0], 'connect');
  assert.equal(txCalls[1], 'begin');
  assert.match(txCalls[2].sql, /set_config\('app\.current_org_id'/);
  assert.deepEqual(txCalls[2].params, [ORG_A]);
  assert.equal(txCalls[4], 'commit');
  assert.equal(txCalls[5], 'release');
});

test('R1.0 OrgPortalService end-to-end onboarding + mandatory TOTP MFA + route/stop creation inside RLS tx', async () => {
  const jwtService = new JwtService({ secret: 'r1-org-portal-secret' });
  const orgs = new Map([[ORG_A, { id: ORG_A, name: 'นิติคอนโดพาร์ควิว', slug: 'parkview', status: 'ACTIVE' }]]);
  const members = new Map();
  const routes = [];
  const stops = [];
  const auditRows = [];
  const rlsSetOrgs = [];

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_organizations WHERE id = $1')) {
        const o = orgs.get(params[0]);
        return o ? [o] : [];
      }
      if (sql.includes('FROM public_organization_members WHERE username = $1') && !sql.includes('JOIN')) {
        for (const m of members.values()) if (m.username === params[0]) return [m];
        return [];
      }
      if (sql.includes('INSERT INTO public_organization_members')) {
        const rec = {
          id: 'mem-org-a-1',
          organization_id: params[0],
          display_name: params[1],
          phone: params[2],
          org_role: params[3],
          username: params[4],
          password_hash: params[5],
          totp_secret_enc: params[6],
          mfa_enabled: false,
          status: 'ACTIVE',
          failed_attempts: 0,
          locked_until: null,
          created_at: new Date(),
        };
        members.set(rec.id, rec);
        return [rec];
      }
      if (sql.includes('JOIN public_organizations o ON o.id = m.organization_id') && sql.includes('WHERE m.username = $1')) {
        for (const m of members.values()) {
          if (m.username === params[0]) {
            const o = orgs.get(m.organization_id);
            return [{ ...m, org_name: o.name, org_slug: o.slug, org_status: o.status }];
          }
        }
        return [];
      }
      if (sql.includes('JOIN public_organizations o ON o.id = m.organization_id') && sql.includes('WHERE m.id = $1')) {
        const m = members.get(params[0]);
        if (!m || m.organization_id !== params[1]) return [];
        const o = orgs.get(m.organization_id);
        return [{ ...m, org_status: o.status }];
      }
      if (sql.includes('UPDATE public_organization_members') && sql.includes('mfa_enabled = TRUE')) {
        const m = members.get(params[0]);
        m.mfa_enabled = true;
        m.failed_attempts = 0;
        m.locked_until = null;
        return [];
      }
      if (sql.includes('SELECT id FROM public_service_areas WHERE id = $1')) {
        return [{ id: params[0] }];
      }
      if (sql.includes('INSERT INTO public_shuttle_routes')) {
        const r = { id: 'route-1', organization_id: params[0], service_area_id: params[1], code: params[2], name_th: params[3] };
        routes.push(r);
        return [r];
      }
      if (sql.includes('SELECT id FROM public_shuttle_routes WHERE id = $1')) {
        return routes.filter((r) => r.id === params[0]);
      }
      if (sql.includes('INSERT INTO public_shuttle_stops')) {
        const s = { id: 'stop-1', organization_id: params[0], route_id: params[1], stop_sequence: params[2], name_th: params[3] };
        stops.push(s);
        return [s];
      }
      return [];
    },
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async (sql, params) => {
        if (sql.includes('app.current_org_id')) rlsSetOrgs.push(params[0]);
      },
      manager: { query: (sql, params) => mockDb.query(sql, params) },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const portal = new OrgPortalService(
    mockDb,
    jwtService,
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert(row) { auditRows.push(row); } }),
  );

  const provisioned = await portal.provisionOrgAdmin(
    ORG_A,
    { username: 'parkview.admin', password: 'StrongPassword#2026', displayName: 'ผู้จัดการนิติ', phone: '0811112222' },
    'super-admin-1',
  );
  assert.equal(provisioned.mfaSetupRequired, true);
  assert.match(provisioned.otpauthUrl, /^otpauth:\/\/totp\//);

  const loginRes = await portal.login('parkview.admin', 'StrongPassword#2026');
  assert.equal(loginRes.mfaSetupRequired, true);

  const secret = members.get('mem-org-a-1').totp_secret_enc;
  await assert.rejects(() => portal.verifyOrActivateMfa(loginRes.setupToken, '000000', 'ORG_MFA_SETUP'), /Invalid TOTP/);

  const session = await portal.verifyOrActivateMfa(loginRes.setupToken, totpNow(secret), 'ORG_MFA_SETUP');
  const claims = jwtService.verify(session.accessToken);
  assert.equal(claims.tokenFamily, 'NETWORK_ORG_STAFF');
  assert.equal(claims.orgId, ORG_A);
  assert.equal(claims.mfa, true);
  assert.equal(claims.role, 'ORG_ADMIN');

  const route = await portal.createRoute(
    { organizationId: ORG_A, actorId: claims.sub, actorRole: claims.role },
    { serviceAreaId: '44444444-4444-4444-8444-444444444444', code: 'loop-a', nameTh: 'สายวน A อาคาร-BTS' },
  );
  assert.equal(route.code, 'LOOP-A');
  const stop = await portal.addStop(
    { organizationId: ORG_A, actorId: claims.sub, actorRole: claims.role },
    route.id,
    { stopSequence: 1, nameTh: 'หน้า Lobby อาคาร A', lat: 13.615, lng: 100.715 },
  );
  assert.equal(stop.stop_sequence, 1);
  assert.deepEqual(rlsSetOrgs, [ORG_A, ORG_A]);
  assert.ok(auditRows.some((r) => r.action === 'ORG_MFA_ACTIVATED'));
  assert.ok(auditRows.some((r) => r.action === 'NETWORK_SHUTTLE_ROUTE_CREATED'));
});

test('R1.0 Emergency 1669 Handoff logs coordinate assistance without ambulance dispatch (ADR-003)', async () => {
  const insertedLogs = [];
  const auditRows = [];
  const mockDb = {
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: {
        async query() {
          return [{ organization_id: ORG_A, name: 'นิติคอนโดพาร์ควิว' }];
        },
      },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
    async query(sql, params) {
      if (sql.includes('INSERT INTO public_emergency_handoff_logs')) {
        insertedLogs.push({ organizationId: params[0], passengerId: params[1], orgAlerted: params[6] });
        return [{ id: 'emg-log-1', created_at: new Date('2026-12-03T15:00:00Z') }];
      }
      return [];
    },
  };

  const svc = new EmergencyHandoffService(
    mockDb,
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert(row) { auditRows.push(row); } }),
  );

  const res = await svc.create1669Handoff(PASSENGER_1, {
    lat: 13.615241,
    lng: 100.715032,
    accuracyMeters: 12,
    resolvedAddress: 'หน้าอาคาร B',
  });

  assert.equal(res.handoffId, 'emg-log-1');
  assert.equal(res.dialNumber, '1669');
  assert.equal(res.telUri, 'tel:1669');
  assert.equal(res.orgDeskNotified, true);
  assert.equal(res.nearestOrganization, 'นิติคอนโดพาร์ควิว');
  assert.match(res.disclaimerTh, /ไม่ได้จัดส่งรถพยาบาล/);
  assert.match(res.disclaimerEn, /No ambulance has been dispatched/);
  assert.equal(insertedLogs.length, 1);
  assert.equal(auditRows[0].action, 'NETWORK_EMERGENCY_1669_HANDOFF');
});
