/**
 * GOZIPP Phase 1 (P0 Immediate) Cybersecurity Regression Test Suite
 * Verifies:
 *  - SEC-P0-01: Removal of AdminAuth seed default & password-overwrite backdoor
 *  - SEC-P0-02: Provider set-pin requires verified OTP or one-time Org setupToken
 *  - SEC-P0-03: Strict CORS origin enforcement across HTTP, RedisIoAdapter, AppGateway, PublicNetworkGateway
 *  - SEC-P0-04: Zero external 2FA secret leak, local ISO-18004 QR generation, Leaflet XSS escapeHtml, Security Headers / CSP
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

class MemoryRedis {
  constructor() {
    this.store = new Map();
    this.hashes = new Map();
    this.zsets = new Map();
  }
  async get(k) { return this.store.has(k) ? this.store.get(k) : null; }
  async set(k, v) { this.store.set(k, String(v)); return 'OK'; }
  async del(k) { this.store.delete(k); return 1; }
  async exists(k) { return this.store.has(k) ? 1 : 0; }
  async incr(k) {
    const next = Number(this.store.get(k) || 0) + 1;
    this.store.set(k, String(next));
    return next;
  }
  async expire() { return 1; }
  async hget() { return null; }
  async hset() { return 1; }
  async zrangebyscore() { return []; }
  async zrem() { return 0; }
  pipeline() {
    const p = { set: () => p, hset: () => p, del: () => p, zadd: () => p, expire: () => p, exec: async () => [] };
    return p;
  }
  on() {}
  disconnect() {}
  quit() {}
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: MemoryRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { AdminAuthService } = require('../dist/auth/admin-auth.service.js');
const { ProviderPortalService } = require('../dist/public-platform/provider-portal.service.js');
const { OrgPortalService } = require('../dist/public-platform/org-portal.service.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { PublicOfferExpiryWorker } = require('../dist/public-platform/public-offer-expiry.worker.js');
const { RedisIoAdapter } = require('../dist/redis-io.adapter.js');
const { AppGateway } = require('../dist/app.gateway.js');
const { PublicNetworkGateway } = require('../dist/public-platform/public-network.gateway.js');
const { isAllowedOrigin, corsOriginValidator } = require('../dist/common/cors.util.js');

const REPO_ROOT = path.resolve(__dirname, '../../..');

// =========================================================================
// SEC-P0-01: AdminAuth Seed Fallback & Password-Reset Backdoor Removal
// =========================================================================
test('SEC-P0-01: AdminAuth never uses GozippAdmin2026! fallback or overwrites rotated passwords on login', async () => {
  const prevUser = process.env.ADMIN_SEED_USERNAME;
  const prevPass = process.env.ADMIN_SEED_PASSWORD;

  const admins = new Map();
  const fakeAdminRepo = {
    query: async () => [],
    findOne: async ({ where }) => {
      for (const a of admins.values()) {
        if ((where.username && a.username === where.username) || (where.id && a.id === where.id)) {
          return { ...a };
        }
      }
      return null;
    },
    save: async (rec) => {
      const id = rec.id || crypto.randomUUID();
      const row = { ...rec, id };
      admins.set(id, row);
      return { ...row };
    },
    update: async (id, patch) => {
      const cur = admins.get(id);
      if (cur) admins.set(id, { ...cur, ...patch });
      return { affected: 1 };
    },
  };
  const jwt = new JwtService({ secret: 'test-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const svc = new AdminAuthService(
    fakeAdminRepo,
    jwt,
    { async issueSessionCookies() {} },
    { async log() {} },
  );

  try {
    // 1. Unconfigured env -> must NOT seed 'admin' / 'GozippAdmin2026!'
    delete process.env.ADMIN_SEED_USERNAME;
    delete process.env.ADMIN_SEED_PASSWORD;
    await svc.onModuleInit();
    assert.equal(admins.size, 0);
    await assert.rejects(() => svc.login('admin', 'GozippAdmin2026!'), /ไม่ถูกต้อง/);
    assert.equal(admins.size, 0, 'Must never auto-provision default admin on demand during login');

    // 2. Weak/placeholder seed password -> skipped
    process.env.ADMIN_SEED_USERNAME = 'secadmin';
    process.env.ADMIN_SEED_PASSWORD = 'GozippAdmin2026!';
    await svc.onModuleInit();
    assert.equal(admins.size, 0);

    // 3. Explicit strong seed password -> seeds initial account once, never overrides rotated password
    const strongInitial = 'StrongInitialAdmin#2026!';
    const rotatedPass = 'RotatedAdminSecret#2027!';
    process.env.ADMIN_SEED_PASSWORD = strongInitial;
    await svc.onModuleInit();
    assert.equal(admins.size, 1);

    const firstLogin = await svc.login('secadmin', strongInitial);
    assert.equal(firstLogin.mfaSetupRequired, true);
    const adminId = Array.from(admins.keys())[0];

    await svc.changePassword(adminId, strongInitial, rotatedPass);

    // Replaying old seed password must FAIL and must NOT overwrite passwordHash back to seed!
    await assert.rejects(() => svc.login('secadmin', strongInitial), /ไม่ถูกต้อง/);
    const afterAttack = await svc.login('secadmin', rotatedPass);
    assert.equal(afterAttack.mfaSetupRequired, true);
  } finally {
    if (prevUser === undefined) delete process.env.ADMIN_SEED_USERNAME;
    else process.env.ADMIN_SEED_USERNAME = prevUser;
    if (prevPass === undefined) delete process.env.ADMIN_SEED_PASSWORD;
    else process.env.ADMIN_SEED_PASSWORD = prevPass;
  }
});

// =========================================================================
// SEC-P0-02: Provider set-pin requires OTP or Org-issued setupToken
// =========================================================================
test('SEC-P0-02: Public Provider set-pin blocks unauthenticated takeover and consumes OTP / setupToken once', async () => {
  const redis = new MemoryRedis();
  const jwt = new JwtService({ secret: 'test-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const orgId = crypto.randomUUID();
  const providers = new Map();

  const db = {
    async query(sql, params = []) {
      if (sql.includes('SELECT id FROM public_providers WHERE phone = $1')) {
        for (const p of providers.values()) if (p.phone === params[0]) return [{ id: p.id }];
        return [];
      }
      if (sql.includes('INSERT INTO public_providers')) {
        const id = crypto.randomUUID();
        const row = {
          id,
          category: params[0],
          organization_id: params[1],
          display_name: params[2],
          phone: params[3],
          status: 'ACTIVE',
          org_status: 'ACTIVE',
          pin_hash: null,
          current_status: 'OFFLINE',
          eligible_domains: ['COMMUNITY', 'RESIDENCE'],
        };
        providers.set(row.phone, row);
        return [{ ...row }];
      }
      if (sql.includes('FROM public_providers p') && sql.includes('WHERE p.phone = $1')) {
        const p = providers.get(params[0]);
        return p ? [{ ...p }] : [];
      }
      if (sql.includes('UPDATE public_providers SET pin_hash = $2')) {
        for (const p of providers.values()) if (p.id === params[0]) p.pin_hash = params[1];
        return [];
      }
      return [];
    },
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: { query: (sql, params) => db.query(sql, params) },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const orgPortal = new OrgPortalService(
    db, jwt, new TenantRlsService(db), new PublicAuditService({ async insert() {} }), redis,
  );
  const providerPortal = new ProviderPortalService(
    db, jwt, new TenantRlsService(db), new PublicAuditService({ async insert() {} }),
    new PublicOfferExpiryWorker(db, redis), redis,
  );

  const created = await orgPortal.createProvider(
    { organizationId: orgId, actorId: 'org-admin-1', actorRole: 'ORG_ADMIN' },
    { displayName: 'Shuttle Driver 1', phone: '0897778888' },
  );
  assert.ok(created.initialSetupToken && created.initialSetupToken.length >= 16);

  // Attack 1: Unauthenticated takeover with phone only (no otp/setupToken) -> blocked!
  await assert.rejects(
    () => providerPortal.setInitialPin({ phone: '0897778888', pin: '135790' }),
    /OTP|Setup Token/,
  );

  // Attack 2: Invalid setupToken or wrong OTP -> blocked!
  await assert.rejects(
    () => providerPortal.setInitialPin({ phone: '0897778888', pin: '135790', setupToken: 'deadbeefdeadbeefdeadbeef' }),
    /Invalid or expired setup token/,
  );

  // Valid org-issued setupToken works ONCE and issues provider session
  const session = await providerPortal.setInitialPin({
    phone: '0897778888',
    pin: '246810',
    setupToken: created.initialSetupToken,
  });
  assert.equal(jwt.verify(session.accessToken).tokenFamily, 'NETWORK_PROVIDER');
  assert.equal(await redis.get('network:provider:setup:0897778888'), null, 'setupToken must be deleted once consumed');

  // Replaying setupToken or calling setInitialPin again is rejected
  await assert.rejects(
    () => providerPortal.setInitialPin({ phone: '0897778888', pin: '999999', setupToken: created.initialSetupToken }),
    /already configured/,
  );
});

// =========================================================================
// SEC-P0-03: Strict CORS Enforcement Across API, RedisIoAdapter & Gateways
// =========================================================================
test('SEC-P0-03: CORS rejects evil & wildcard *.vercel.app origins in production across HTTP & WebSockets', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevOrigins = process.env.ALLOWED_ORIGINS;
  try {
    process.env.NODE_ENV = 'production';
    process.env.ALLOWED_ORIGINS = 'https://staging.example.com';

    assert.equal(isAllowedOrigin('https://gozipp.app'), true);
    assert.equal(isAllowedOrigin('https://admin.gozipp.app'), true);
    assert.equal(isAllowedOrigin('https://staging.example.com'), true);

    assert.equal(isAllowedOrigin('https://evil.com'), false);
    assert.equal(isAllowedOrigin('https://gozipp-evil.vercel.app'), false, 'Wildcard vercel preview must be blocked');
    assert.equal(isAllowedOrigin('http://localhost:3000'), false, 'Localhost must be blocked in production');

    // Gateway metadata must use corsOriginValidator, NEVER origin: true
    const appGwMeta = Reflect.getMetadata('websockets:gateway_options', AppGateway);
    const netGwMeta = Reflect.getMetadata('websockets:gateway_options', PublicNetworkGateway);
    assert.equal(appGwMeta?.cors?.origin, corsOriginValidator);
    assert.equal(netGwMeta?.cors?.origin, corsOriginValidator);
    assert.notEqual(netGwMeta?.cors?.origin, true);

    // RedisIoAdapter must pass corsOriginValidator to Socket.IO Server
    let capturedOpts = null;
    const fakeIoServer = { adapter() {} };
    const adapter = new RedisIoAdapter();
    adapter.adapterConstructor = () => {};
    const { IoAdapter } = require('@nestjs/platform-socket.io');
    const origCreate = IoAdapter.prototype.createIOServer;
    IoAdapter.prototype.createIOServer = function (_port, opts) {
      capturedOpts = opts;
      return fakeIoServer;
    };
    try {
      adapter.createIOServer(0);
      assert.equal(capturedOpts?.cors?.origin, corsOriginValidator);
      assert.equal(capturedOpts?.cors?.credentials, true);
    } finally {
      IoAdapter.prototype.createIOServer = origCreate;
    }
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prevOrigins;
  }
});

// =========================================================================
// SEC-P0-04: Local 2FA QR, Leaflet XSS Escaping, Security Headers & CSP
// =========================================================================
test('SEC-P0-04: Zero external TOTP QR leak, valid local QR matrix, HTML-escaped popups, and CSP headers', async () => {
  // 1. LoginView must NOT send otpauthUrl to api.qrserver.com
  const loginViewSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/web-admin/src/features/auth/LoginView.tsx'),
    'utf8',
  );
  assert.equal(loginViewSrc.includes('api.qrserver.com'), false);
  assert.ok(loginViewSrc.includes('LocalQrCode'));

  // 2. Transpile & test local ISO-18004 QR encoder and escapeHtml helpers directly
  const loadTsModule = (relPath) => {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    const mod = { exports: {} };
    new Function('exports', 'require', 'module', out.outputText)(mod.exports, require, mod);
    return mod.exports;
  };

  const { generateQrMatrix } = loadTsModule('apps/web-admin/src/lib/qrEncoder.ts');
  const qr = generateQrMatrix('otpauth://totp/GOZIPP:secadmin?secret=JBSWY3DPEHPK3PXP&issuer=GOZIPP');
  assert.ok(qr.size >= 21 && (qr.size - 17) % 4 === 0, `Invalid QR dimension: ${qr.size}`);
  // Verify top-left 7x7 finder outer border is dark and separator col/row 7 is white
  for (let i = 0; i < 7; i++) {
    assert.equal(qr.modules[0][i], true);
    assert.equal(qr.modules[6][i], true);
    assert.equal(qr.modules[i][0], true);
    assert.equal(qr.modules[i][6], true);
    assert.equal(qr.modules[7][i], false);
    assert.equal(qr.modules[i][7], false);
  }
  // Verify dark module at (size - 8, 8)
  assert.equal(qr.modules[qr.size - 8][8], true);

  const adminSan = loadTsModule('apps/web-admin/src/lib/sanitizeHtml.ts');
  const paxSan = loadTsModule('apps/web-passenger/src/lib/sanitizeHtml.ts');
  const xssPayload = '<img src=x onerror="alert(1)">\'&test';
  for (const esc of [adminSan.escapeHtml, paxSan.escapeHtml]) {
    const out = esc(xssPayload);
    assert.equal(out.includes('<'), false);
    assert.equal(out.includes('>'), false);
    assert.equal(out.includes('"'), false);
    assert.equal(out.includes("'"), false);
    assert.ok(out.includes('&lt;img') && out.includes('&amp;test'));
  }

  // Verify Leaflet popup components actually import and invoke escapeHtml
  for (const rel of [
    'apps/web-admin/src/components/admin/LiveWarRoom.tsx',
    'apps/web-admin/src/components/admin/ServiceZonesManager.tsx',
    'apps/web-passenger/src/components/PassengerHomeMap.tsx',
  ]) {
    const code = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(code.includes('escapeHtml('), `${rel} must call escapeHtml()`);
  }

  // 3. Verify Security Headers & CSP on web-admin and web-passenger next.config.js
  process.env.NEST_API_URL = process.env.NEST_API_URL || 'http://127.0.0.1:3000';
  const adminCfg = require(path.join(REPO_ROOT, 'apps/web-admin/next.config.js'));
  const paxCfg = require(path.join(REPO_ROOT, 'apps/web-passenger/next.config.js'));

  for (const [name, cfg] of [['web-admin', adminCfg], ['web-passenger', paxCfg]]) {
    const rules = await cfg.headers();
    assert.ok(Array.isArray(rules) && rules.length >= 1, `${name} must export headers()`);
    const map = Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
    assert.equal(map['X-Frame-Options'], 'DENY');
    assert.equal(map['X-Content-Type-Options'], 'nosniff');
    assert.ok(map['Strict-Transport-Security']?.includes('max-age='));
    assert.ok(map['Content-Security-Policy']?.includes("frame-ancestors 'none'"));
    assert.ok(map['Content-Security-Policy']?.includes("object-src 'none'"));
    assert.ok(map['Content-Security-Policy']?.includes('https://tile.openstreetmap.org'), `${name} CSP must allow bare tile.openstreetmap.org`);
    assert.equal(map['Content-Security-Policy'].includes('basemaps.cartocdn.com'), false, `${name} CSP must not rely on CARTO tiles`);
    if (name === 'web-admin') {
      assert.equal(map['Content-Security-Policy'].includes('api.qrserver.com'), false);
    }
  }
});

test.after(() => { Module._load = originalLoad; });
