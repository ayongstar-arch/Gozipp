/**
 * GOZIPP Phase 4 (Enterprise Completion) Regression Test Suite
 * Verifies:
 *  - SEC-P3-01: CsrfOriginGuard blocks cross-origin & missing-origin cookie mutations in prod while allowing Bearer/Webhooks/GOZIPP origins
 *  - SEC-P3-02: NetworkProviderAuthController HttpOnly cookie + web token omission; NetworkJwtFamilyGuard reads network_provider_token
 *  - SEC-P3-03: AuditLogService HMAC-SHA256 SIEM webhook dispatch & redaction; AdminAuth DTO strict ValidationPipe bounds
 *  - SEC-P3-04: DriverApp direct Supabase fallback removed; web-admin driver-register retired (410); Next CSP omits unsafe-eval in prod
 */
require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ValidationPipe } = require('@nestjs/common');
const { JwtService } = require('@nestjs/jwt');
const { Reflector } = require('@nestjs/core');

const { CsrfOriginGuard } = require('../dist/common/csrf-origin.guard');
const { isAllowedOrigin } = require('../dist/common/cors.util');
const { AuditLogService, AdminAction } = require('../dist/common/audit-log.service');
const { NetworkJwtFamilyGuard } = require('../dist/public-platform/network-tenant.guards');
const { NetworkProviderAuthController } = require('../dist/public-platform/provider-auth.controller');
const { PublicNetworkGateway } = require('../dist/public-platform/public-network.gateway');
const { ServicePricingService } = require('../dist/pricing/service-pricing.service');
const { AdminLoginDto, AdminChangePasswordDto } = require('../dist/dtos');

const REPO_ROOT = path.resolve(__dirname, '../../..');

// =========================================================================
// SEC-P3-01: CSRF Origin/Referer Guard on Cookie-Authenticated Mutations
// =========================================================================
test('SEC-P3-01: CsrfOriginGuard rejects evil/missing origins on cookie mutations in prod, allows Bearer/GOZIPP/webhooks', () => {
  const guard = new CsrfOriginGuard();
  const mkCtx = (req) => ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  });

  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    // 1. Cross-origin cookie mutation -> blocked
    assert.throws(
      () => guard.canActivate(mkCtx({
        method: 'POST',
        url: '/api/v1/admin/drivers/approve',
        cookies: { access_token: 'cookie-jwt' },
        headers: { origin: 'https://evil.example' },
      })),
      /CSRF origin validation failed/,
    );

    // 2. Missing Origin & Referer in prod on cookie mutation -> blocked
    assert.throws(
      () => guard.canActivate(mkCtx({
        method: 'DELETE',
        url: '/api/v1/auth/sessions/1',
        cookies: { access_token: 'cookie-jwt' },
        headers: {},
      })),
      /CSRF origin validation failed/,
    );

    // 3. Valid GOZIPP origin on cookie mutation -> allowed
    assert.equal(
      guard.canActivate(mkCtx({
        method: 'POST',
        url: '/api/v1/ride/cancel',
        cookies: { access_token: 'cookie-jwt' },
        headers: { origin: 'https://admin.gozipp.app' },
      })),
      true,
    );

    // 4. Stateless Bearer mobile request without Origin (even if cookies present) -> allowed
    assert.equal(
      guard.canActivate(mkCtx({
        method: 'POST',
        url: '/api/v1/driver/complete-trip',
        cookies: { access_token: 'cookie-jwt' },
        headers: { authorization: 'Bearer mobile-jwt' },
      })),
      true,
    );

    // 5. GET requests & HMAC payment webhooks -> allowed
    assert.equal(
      guard.canActivate(mkCtx({ method: 'GET', url: '/api/v1/admin/queue', cookies: { access_token: 'c' }, headers: { origin: 'https://evil.example' } })),
      true,
    );
    assert.equal(
      guard.canActivate(mkCtx({ method: 'POST', url: '/api/v1/credit/webhook/omise', cookies: { access_token: 'c' }, headers: {} })),
      true,
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

// =========================================================================
// SEC-P3-02: Provider Cookie Session & Guard Cookie Extraction
// =========================================================================
test('SEC-P3-02: NetworkProviderAuthController sets HttpOnly cookie & omits JSON token for x-client-platform: web; guard reads cookie', async () => {
  const jwt = new JwtService({ secret: 'p3-secret-0123456789abcdef-0123456789abcdef-0123456789abcdef' });
  const providerToken = jwt.sign({ sub: 'prov-1', role: 'NETWORK_PROVIDER', tokenFamily: 'NETWORK_PROVIDER' });

  const ctrl = new NetworkProviderAuthController({
    loginWithPin: async () => ({ accessToken: providerToken, refreshToken: 'ref-1', provider: { id: 'prov-1' } }),
    refreshProviderSession: async ({ refreshToken }) => ({
      accessToken: `${providerToken}`,
      refreshToken: `rot:${refreshToken}`,
      provider: { id: 'prov-1' },
    }),
  });

  const setCookies = [];
  const clearedCookies = [];
  const res = {
    cookie(name, val, opts) { setCookies.push({ name, val, opts }); },
    clearCookie(name, opts) { clearedCookies.push({ name, opts }); },
  };
  const webBody = await ctrl.loginPin(
    { phoneNumber: '0811111111', pin: '123456' },
    { headers: { 'x-client-platform': 'web' } },
    res,
  );
  assert.equal(setCookies.length, 2);
  assert.equal(setCookies[0].name, 'network_provider_token');
  assert.equal(setCookies[0].opts.httpOnly, true);
  assert.equal(setCookies[0].opts.sameSite, 'lax');
  assert.equal(setCookies[1].name, 'network_provider_refresh');
  assert.equal(setCookies[1].opts.httpOnly, true);
  assert.equal(webBody.accessToken, undefined);
  assert.equal(webBody.refreshToken, undefined);
  assert.equal(webBody.provider.id, 'prov-1');

  // Refresh via HttpOnly cookie without body.refreshToken
  setCookies.length = 0;
  const refBody = await ctrl.refreshSession(
    {},
    { headers: { 'x-client-platform': 'web' }, cookies: { network_provider_refresh: 'ref-1' } },
    res,
  );
  assert.equal(refBody.accessToken, undefined);
  assert.equal(setCookies.find((c) => c.name === 'network_provider_refresh')?.val, 'rot:ref-1');

  ctrl.logout(res);
  assert.deepEqual(clearedCookies.map((c) => c.name), ['network_provider_token', 'network_provider_refresh']);

  const reflector = new Reflector();
  reflector.getAllAndOverride = () => ['NETWORK_PROVIDER'];
  const guard = new NetworkJwtFamilyGuard(reflector, jwt);
  const reqObj = { cookies: { network_provider_token: providerToken }, headers: {} };
  const ok = await guard.canActivate({
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => reqObj }),
  });
  assert.equal(ok, true);
  assert.equal(reqObj.user.id, 'prov-1');
  assert.equal(reqObj.user.tokenFamily, 'NETWORK_PROVIDER');
});

// =========================================================================
// SEC-P3-03: SIEM HMAC Webhook Dispatch, Redaction & AdminAuth DTOs
// =========================================================================
test('SEC-P3-03: AuditLogService signs & redacts SIEM alerts; AdminAuth DTOs enforce validation constraints', async () => {
  const calls = [];
  const origFetch = global.fetch;
  const prevUrl = process.env.SECURITY_ALERT_WEBHOOK_URL;
  const prevSecret = process.env.SECURITY_ALERT_HMAC_SECRET;
  process.env.SECURITY_ALERT_WEBHOOK_URL = 'https://siem.example.internal/ingest';
  process.env.SECURITY_ALERT_HMAC_SECRET = 'siem-hmac-secret-0123456789';
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 202 };
  };

  try {
    const audit = new AuditLogService({
      create: (d) => d,
      save: async (d) => d,
    });
    await audit.log({
      actorId: 'usr-9',
      actorRole: 'PASSENGER',
      action: 'TOKEN_REUSE_DETECTED',
      metadata: { password: 'secret', ticket: 'rec-1', detail: 'reuse' },
      ipAddress: '203.0.113.5',
    });
    // Wait a microtask tick for fire-and-forget dispatch
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(calls.length, 1);
    const sig = calls[0].init.headers['X-Gozipp-Signature'];
    const expectedSig = 'sha256=' + crypto.createHmac('sha256', 'siem-hmac-secret-0123456789').update(calls[0].init.body).digest('hex');
    assert.equal(sig, expectedSig);
    const parsed = JSON.parse(calls[0].init.body);
    assert.equal(parsed.action, AdminAction ? 'TOKEN_REUSE_DETECTED' : 'TOKEN_REUSE_DETECTED');
    assert.equal(parsed.metadata.password, '[REDACTED]');
    assert.equal(parsed.metadata.ticket, '[REDACTED]');
    assert.equal(parsed.metadata.detail, 'reuse');
  } finally {
    global.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SECURITY_ALERT_WEBHOOK_URL;
    else process.env.SECURITY_ALERT_WEBHOOK_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.SECURITY_ALERT_HMAC_SECRET;
    else process.env.SECURITY_ALERT_HMAC_SECRET = prevSecret;
  }

  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  await assert.rejects(
    () => pipe.transform({ username: 'ad', password: '123', extra: 'bad' }, { type: 'body', metatype: AdminLoginDto }),
  );
  await assert.rejects(
    () => pipe.transform({ currentPassword: 'old', newPassword: 'short' }, { type: 'body', metatype: AdminChangePasswordDto }),
  );
});

// =========================================================================
// SEC-P3-04: Mobile Supabase Fallback Removed, Legacy Stub 410, Production CSP
// =========================================================================
test('SEC-P3-04: DriverApp drops Supabase fallback, web-admin driver-register returns 410, CSP drops unsafe-eval in prod', () => {
  const driverApp = fs.readFileSync(path.join(REPO_ROOT, 'apps/mobile-driver/src/components/DriverApp.tsx'), 'utf8');
  assert.equal(driverApp.includes("from('drivers')"), false);
  assert.equal(driverApp.includes("supabaseClient"), false);

  const legacyReg = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/app/api/v1/auth/driver-register/route.ts'), 'utf8');
  assert.ok(legacyReg.includes('status: 410'));
  assert.equal(legacyReg.includes('supabaseAdmin'), false);

  const adminNext = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/next.config.js'), 'utf8');
  const passengerNext = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/next.config.js'), 'utf8');
  assert.ok(adminNext.includes("isProd ? '' : \" 'unsafe-eval'\""));
  assert.ok(passengerNext.includes("isProd ? '' : \" 'unsafe-eval'\""));
});

// =========================================================================
// SEC-P3-05: WebSocket Provider Cookie Handshake & Cookie-First Portals
// =========================================================================
test('SEC-P3-05: PublicNetworkGateway accepts network_provider_token cookie and portals do not persist JWTs in sessionStorage', async () => {
  const jwt = new JwtService({ secret: 'p3-ws-secret-0123456789abcdef-0123456789abcdef-0123456789' });
  const providerJwt = jwt.sign({ sub: 'prov-ws-1', role: 'NETWORK_PROVIDER', tokenFamily: 'NETWORK_PROVIDER', orgId: 'org-ws-1' });
  const gw = new PublicNetworkGateway(jwt);
  const emitted = [];
  const joined = [];
  const prevFlag = process.env.NETWORK_PUBLIC_ENABLED;
  process.env.NETWORK_PUBLIC_ENABLED = 'true';
  try {
    const authCtx = await gw.authenticateClient({
      handshake: { headers: { cookie: `network_provider_token=${providerJwt}` } },
      emit: (e, p) => emitted.push({ e, p }),
      join: async (room) => { joined.push(room); },
    });
    assert.equal(emitted.length, 0);
    assert.equal(authCtx.id, 'prov-ws-1');
    assert.equal(authCtx.family, 'NETWORK_PROVIDER');
    assert.equal(authCtx.orgId, 'org-ws-1');
    assert.deepEqual(joined, ['network:provider:prov-ws-1']);
  } finally {
    if (prevFlag === undefined) delete process.env.NETWORK_PUBLIC_ENABLED;
    else process.env.NETWORK_PUBLIC_ENABLED = prevFlag;
  }

  const orgConsole = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/src/components/org/OrgPortalConsole.tsx'), 'utf8');
  assert.equal(orgConsole.includes('ORG_TOKEN_KEY'), false);
  assert.ok(orgConsole.includes('withCredentials: true'));

  const providerView = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/features/network/PublicProviderView.tsx'), 'utf8');
  assert.equal(providerView.includes('PROVIDER_TOKEN_KEY'), false);
  assert.equal(providerView.includes('PROVIDER_REFRESH_KEY'), false);
  assert.ok(providerView.includes('withCredentials: true'));

  const citizenView = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/features/network/CitizenNetworkView.tsx'), 'utf8');
  assert.ok(citizenView.includes('withCredentials: true'));
});

// =========================================================================
// SEC-P3-06: Docker Secret Fail-Closed, Passenger Cookie-Only Auth, Admin /auth Rewrite
// =========================================================================
test('SEC-P3-06: Docker compose requires DB/Redis passwords, Dockerfiles copy .nxt, passenger drops localStorage JWTs, web-admin rewrites /auth/*', () => {
  const composeProd = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.prod.yml'), 'utf8');
  assert.equal(composeProd.includes('gozipp_secure_pass_2026'), false);
  assert.equal(composeProd.includes('gozipp_redis_secure_2026'), false);
  assert.ok(composeProd.includes('DB_PASSWORD:?'));
  assert.ok(composeProd.includes('REDIS_PASSWORD:?'));

  const dockerAdmin = fs.readFileSync(path.join(REPO_ROOT, 'Dockerfile.admin'), 'utf8');
  const dockerPax = fs.readFileSync(path.join(REPO_ROOT, 'Dockerfile.passenger'), 'utf8');
  assert.ok(dockerAdmin.includes('/app/apps/web-admin/.nxt'));
  assert.ok(dockerPax.includes('/app/apps/web-passenger/.nxt'));
  assert.ok(dockerAdmin.includes('USER node'));
  assert.ok(dockerPax.includes('USER node'));

  const paxApi = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/services/api.ts'), 'utf8');
  assert.equal(paxApi.includes('gozipp_access_token'), false);
  assert.ok(paxApi.includes("'x-client-platform': 'web'"));

  const paxUseAuth = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/hooks/useAuth.ts'), 'utf8');
  assert.equal(paxUseAuth.includes('gozipp_access_token'), false);

  const paxReg = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-passenger/src/features/auth/RegisterView.tsx'), 'utf8');
  assert.equal(paxReg.includes('gozipp_access_token'), false);
  assert.ok(paxReg.includes("'x-client-platform': 'web'"));

  const adminNext = fs.readFileSync(path.join(REPO_ROOT, 'apps/web-admin/next.config.js'), 'utf8');
  assert.ok(adminNext.includes("source: '/api/v1/auth/:path*'"));
});

// =========================================================================
// SEC-P3-07: Pricing Promo Window Validation & SIEM Alert Failure Warning
// =========================================================================
test('SEC-P3-07: ServicePricingService rejects expired promo window vs effectiveFrom; AuditLogService logs warn on SIEM failure', async () => {
  const pricingSvc = new ServicePricingService();
  await assert.rejects(
    () => pricingSvc.createDraft(
      'TAXI_PRICING',
      {
        feeCollectionEnabled: true,
        feePointsPerTrip: 3,
        promoFreeEnabled: true,
        promoStartsAt: '2026-12-01T00:00:00.000Z',
        promoEndsAt: '2026-12-05T00:00:00.000Z',
        effectiveFrom: '2026-12-10T00:00:00.000Z',
        chargeTrigger: 'ON_TRIP_COMPLETED',
        cancelRefundRule: 'NO_DEDUCTION',
      },
      { id: 'fin-1', role: 'FINANCE' },
    ),
    /วันสิ้นสุดโปรโมชั่นต้องอยู่หลังวันเริ่มมีผลบังคับใช้/,
  );

  const origFetch = global.fetch;
  const prevUrl = process.env.SECURITY_ALERT_WEBHOOK_URL;
  process.env.SECURITY_ALERT_WEBHOOK_URL = 'https://siem.example.internal/fail';
  global.fetch = async () => { throw new Error('ECONNREFUSED'); };
  const warnings = [];
  const audit = new AuditLogService({ create: (d) => d, save: async (d) => d });
  audit.logger = { warn: (msg) => warnings.push(msg), log() {}, error() {} };
  try {
    const ok = await audit.dispatchSecurityAlert({
      actorId: 'usr-1',
      actorRole: 'ADMIN',
      action: 'SECURITY_ALERT',
    });
    assert.equal(ok, false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /ECONNREFUSED/);
  } finally {
    global.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SECURITY_ALERT_WEBHOOK_URL;
    else process.env.SECURITY_ALERT_WEBHOOK_URL = prevUrl;
  }
});

// =========================================================================
// SEC-P3-08: Strict CSRF Query Bypass Defense, Case-Insensitive Null, Strict Subdomains
// =========================================================================
test('SEC-P3-08: CsrfOriginGuard blocks query-string webhook bypass & uppercase NULL; CORS blocks unclaimed gozipp subdomains', () => {
  const guard = new CsrfOriginGuard();
  const mkCtx = (req) => ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  });

  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    // 1. Query parameter ?next=/credit/webhook must NOT bypass CSRF guard
    assert.throws(
      () => guard.canActivate(mkCtx({
        method: 'POST',
        originalUrl: '/api/v1/admin/drivers/approve?next=/credit/webhook',
        cookies: { access_token: 'cookie-jwt' },
        headers: { origin: 'https://evil.example' },
      })),
      /CSRF origin validation failed/,
    );

    // 2. Uppercase Origin: NULL must be rejected identically to lowercase 'null'
    assert.throws(
      () => guard.canActivate(mkCtx({
        method: 'POST',
        originalUrl: '/api/v1/admin/drivers/approve',
        cookies: { access_token: 'cookie-jwt' },
        headers: { origin: 'NULL' },
      })),
      /CSRF origin validation failed/,
    );

    // 3. Explicit approved GOZIPP subdomains pass, unclaimed wildcard subdomains fail
    assert.equal(isAllowedOrigin('https://admin.gozipp.app'), true);
    assert.equal(isAllowedOrigin('https://org.gozipp.app'), true);
    assert.equal(isAllowedOrigin('https://unclaimed-bucket.gozipp.app'), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});
