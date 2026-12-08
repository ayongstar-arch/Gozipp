require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { JwtService } = require('@nestjs/jwt');
const { Reflector } = require('@nestjs/core');

const { PUBLIC_MIGRATIONS } = require('../dist/database/public-migration.datasource.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { PublicOfferExpiryWorker, NETWORK_EXPIRING_OFFERS_ZSET } = require('../dist/public-platform/public-offer-expiry.worker.js');
const { CitizenShuttleService } = require('../dist/public-platform/citizen-shuttle.service.js');
const { ProviderPortalService } = require('../dist/public-platform/provider-portal.service.js');
const { NetworkJwtFamilyGuard, NETWORK_PUBLIC_CONFIG_KEY } = require('../dist/public-platform/network-tenant.guards.js');
const { NetworkCitizenShuttleController } = require('../dist/public-platform/citizen-shuttle.controller.js');
const { NetworkProviderPortalController } = require('../dist/public-platform/provider-portal.controller.js');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const PASSENGER_1 = '33333333-3333-4333-8333-333333333333';
const PROVIDER_1 = '55555555-5555-4555-8555-555555555555';
const ROUTE_1 = '66666666-6666-4666-8666-666666666666';
const STOP_1 = '77777777-7777-4777-8777-777777777777';

function makeRedis(initial = {}) {
  const kv = new Map(Object.entries(initial));
  const hashes = new Map();
  const zsets = new Map();
  return {
    kv,
    hashes,
    zsets,
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async set(k, v) { kv.set(k, String(v)); return 'OK'; },
    async del(k) { return kv.delete(k) ? 1 : 0; },
    async exists(k) { return kv.has(k) ? 1 : 0; },
    async incr(k) { const n = Number(kv.get(k) || 0) + 1; kv.set(k, String(n)); return n; },
    async ttl() { return 60; },
    async hset(k, f, v) {
      const h = hashes.get(k) || {};
      h[f] = String(v);
      hashes.set(k, h);
      return 1;
    },
    async hgetall(k) { return hashes.get(k) || {}; },
    async expire() { return 1; },
    async zadd(k, score, member) {
      const z = zsets.get(k) || new Map();
      z.set(String(member), Number(score));
      zsets.set(k, z);
      return 1;
    },
    async zrem(k, ...members) {
      const z = zsets.get(k);
      if (!z) return 0;
      let removed = 0;
      for (const m of members) if (z.delete(m)) removed++;
      return removed;
    },
    async zrangebyscore(k, _min, max, _limitKw, _offset, count) {
      const z = zsets.get(k) || new Map();
      const ceiling = Number(max);
      return Array.from(z.entries())
        .filter(([, sc]) => sc <= ceiling)
        .sort((a, b) => a[1] - b[1])
        .slice(0, count || 25)
        .map(([m]) => m);
    },
  };
}

test('M004 Migration runs cleanly up & down with RLS on shifts & offers', async () => {
  assert.equal(PUBLIC_MIGRATIONS.length, 8);
  const M004 = PUBLIC_MIGRATIONS[3];
  const instance = new M004();
  const upSql = [];
  const downSql = [];
  await instance.up({ query: async (sql) => { upSql.push(sql); return []; } });
  await instance.down({ query: async (sql) => { downSql.push(sql); return []; } });

  const allUp = upSql.join('\n');
  const allDown = downSql.join('\n');
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_provider_shifts/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_dispatch_offers/);
  assert.match(allUp, /ENABLE ROW LEVEL SECURITY/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_dispatch_offers/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_provider_shifts/);
});

test('Citizen & Provider routes enforce strict JWT family separation (blocking commercial DRIVER tokens)', async () => {
  const jwtService = new JwtService({ secret: 'shuttle-jwt-secret' });
  const guard = new NetworkJwtFamilyGuard(new Reflector(), jwtService);

  const passengerJwt = jwtService.sign({ sub: PASSENGER_1, role: 'PASSENGER' });
  const providerJwt = jwtService.sign({
    sub: PROVIDER_1,
    role: 'PUBLIC_PROVIDER',
    orgId: ORG_A,
    tokenFamily: 'NETWORK_PROVIDER',
  });
  const driverJwt = jwtService.sign({ sub: 'drv-1', role: 'DRIVER' });

  const makeCtx = (h, c, token) => ({
    getHandler: () => h,
    getClass: () => c,
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }) }),
  });

  // Passenger allowed on citizen routes, rejected on provider routes
  assert.equal(
    await guard.canActivate(makeCtx(NetworkCitizenShuttleController.prototype.discoverNearby, NetworkCitizenShuttleController, passengerJwt)),
    true,
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx(NetworkProviderPortalController.prototype.startShift, NetworkProviderPortalController, passengerJwt)),
    (e) => e.getStatus?.() === 403,
  );

  // NETWORK_PROVIDER allowed on provider routes, rejected on citizen routes
  assert.equal(
    await guard.canActivate(makeCtx(NetworkProviderPortalController.prototype.startShift, NetworkProviderPortalController, providerJwt)),
    true,
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx(NetworkCitizenShuttleController.prototype.createRequest, NetworkCitizenShuttleController, providerJwt)),
    (e) => e.getStatus?.() === 403,
  );

  // Commercial DRIVER token blocked from BOTH citizen and provider routes
  await assert.rejects(
    () => guard.canActivate(makeCtx(NetworkCitizenShuttleController.prototype.discoverNearby, NetworkCitizenShuttleController, driverJwt)),
    (e) => e.getStatus?.() === 403 && e.getResponse?.()?.errorCode === 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx(NetworkProviderPortalController.prototype.acceptOffer, NetworkProviderPortalController, driverJwt)),
    (e) => e.getStatus?.() === 403 && e.getResponse?.()?.errorCode === 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
  );
});

test('CitizenShuttleService: nearby discovery, 0 THB/0 pts request, idempotency replay, offer dispatch & cancel lock release', async () => {
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });
  const org = { id: ORG_A, name: 'คอนโดพาร์ควิว', slug: 'parkview', status: 'ACTIVE', access_mode: 'MEMBERS_ONLY', max_daily_requests: 50 };
  const activeMembers = new Set([PASSENGER_1]);
  const requests = [];
  const offers = [];
  const assignments = [];
  const auditRows = [];

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_service_areas sa') && sql.includes('ST_Covers')) {
        return [{ id: ORG_A, name: org.name, slug: org.slug, primary_domain: 'RESIDENCE', access_mode: org.access_mode, service_area_id: 'area-1', service_area_name: 'Parkview Zone' }];
      }
      if (sql.includes('FROM public_organizations') && sql.includes('WHERE id = $1')) {
        return params[0] === ORG_A ? [org] : [];
      }
      if (sql.includes('FROM public_organization_members m')) {
        return activeMembers.has(params[0]) ? [{ id: 'mem-1' }] : [];
      }
      if (sql.includes('FROM public_service_requests') && sql.includes('idempotency_key = $2')) {
        return requests.filter((r) => r.passenger_id === params[0] && r.idempotency_key === params[1]);
      }
      if (sql.includes('COUNT(*)::int AS cnt') && sql.includes('FROM public_service_requests')) {
        return [{ cnt: requests.length }];
      }
      if (sql.includes('SELECT id FROM public_service_areas') && sql.includes('ST_Covers')) {
        return [{ id: 'area-1' }];
      }
      if (sql.includes('SELECT phone FROM passengers')) {
        return [{ phone: '0812345678' }];
      }
      if (sql.includes('INSERT INTO public_service_requests')) {
        const row = {
          id: `req-${requests.length + 1}`,
          domain: 'COMMUNITY',
          organization_id: params[0],
          passenger_id: params[1],
          booking_mode: params[3],
          status: params[14],
          idempotency_key: params[15],
        };
        requests.push(row);
        return [row];
      }
      if (sql.includes('FROM public_providers p') && sql.includes('JOIN public_provider_shifts s')) {
        return [{ id: PROVIDER_1, last_lat: 13.6151, last_lng: 100.7151 }];
      }
      if (sql.includes('INSERT INTO public_dispatch_offers')) {
        const off = { id: '11111111-aaaa-4111-8111-111111111111', request_id: params[1], provider_id: params[2], state: 'OFFERED', expires_at: params[4] };
        offers.push(off);
        return [off];
      }
      if (sql.includes('FROM public_service_requests r') && sql.includes('WHERE r.id = $1 AND r.passenger_id = $2')) {
        return requests.filter((r) => r.id === params[0] && r.passenger_id === params[1]);
      }
      if (sql.includes('UPDATE public_service_requests') && sql.includes("status = 'CANCELLED'")) {
        const r = requests.find((x) => x.id === params[0] && x.passenger_id === params[2]);
        if (r) r.status = 'CANCELLED';
        return r ? [r] : [];
      }
      if (sql.includes('UPDATE public_dispatch_offers') && sql.includes("state = 'SUPERSEDED'")) {
        for (const o of offers) if (o.request_id === params[0] && o.state === 'OFFERED') o.state = 'SUPERSEDED';
        return [];
      }
      if (sql.includes('DELETE FROM public_provider_active_assignments')) {
        const idx = assignments.findIndex((a) => a.request_id === params[0]);
        if (idx >= 0) return [assignments.splice(idx, 1)[0]];
        return [];
      }
      return [];
    },
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: { query: (sql, params) => mockDb.query(sql, params) },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const expiryWorker = new PublicOfferExpiryWorker(mockDb, redis);
  const service = new CitizenShuttleService(
    mockDb,
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert(row) { auditRows.push(row); } }),
    expiryWorker,
    redis,
  );

  const nearby = await service.discoverNearbyOrganizations(13.615, 100.715);
  assert.equal(nearby.length, 1);
  assert.equal(nearby[0].access_mode, 'MEMBERS_ONLY');

  // Non-member blocked when org access_mode is MEMBERS_ONLY
  await assert.rejects(
    () => service.createShuttleRequest('99999999-9999-4999-8999-999999999999', 'idemp-1', {
      organizationId: ORG_A,
      bookingMode: 'ON_DEMAND',
      pickupLat: 13.615,
      pickupLng: 100.715,
    }),
    (e) => e.getStatus?.() === 403 && e.getResponse?.()?.errorCode === 'NETWORK_TENANT_ACCESS_DENIED',
  );

  const created = await service.createShuttleRequest(PASSENGER_1, 'idemp-key-1234', {
    organizationId: ORG_A,
    bookingMode: 'ON_DEMAND',
    pickupLat: 13.615,
    pickupLng: 100.715,
  });
  assert.equal(created.funding.citizenFeeThb, 0);
  assert.equal(created.funding.citizenPointsCharged, 0);
  assert.equal(created.request.status, 'DISPATCHING');
  assert.equal(created.offerIssued.provider_id, PROVIDER_1);
  assert.equal(redis.zsets.get(NETWORK_EXPIRING_OFFERS_ZSET).has(created.offerIssued.id), true);

  // Idempotent retry returns exact existing request without creating duplicate
  const replay = await service.createShuttleRequest(PASSENGER_1, 'idemp-key-1234', {
    organizationId: ORG_A,
    bookingMode: 'ON_DEMAND',
    pickupLat: 13.615,
    pickupLng: 100.715,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(requests.length, 1);

  // Cancel frees assignment & supersedes pending offer
  assignments.push({ provider_id: PROVIDER_1, request_id: created.request.id });
  const cancelled = await service.cancelCitizenRequest(PASSENGER_1, created.request.id, 'เปลี่ยนแผน');
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(assignments.length, 0);
  assert.equal(offers[0].state, 'SUPERSEDED');
});

test('ProviderPortalService + PublicOfferExpiryWorker: PIN auth, loop stop geofence, atomic accept lock, and durable ZSET expiry (R5)', async () => {
  const jwtService = new JwtService({ secret: 'provider-portal-secret' });
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });

  const provider = {
    id: PROVIDER_1,
    organization_id: ORG_A,
    org_status: 'ACTIVE',
    display_name: 'ลุงสมหมาย รถกอล์ฟ',
    phone: '0891112222',
    status: 'ACTIVE',
    pin_hash: null,
    current_status: 'OFFLINE',
  };
  const shifts = [];
  const assignments = new Map();
  const offers = new Map([
    [
      'offer-live-1',
      {
        id: 'offer-live-1',
        organization_id: ORG_A,
        request_id: 'req-live-1',
        provider_id: PROVIDER_1,
        state: 'OFFERED',
        expires_at: new Date(Date.now() + 20_000),
      },
    ],
    [
      'offer-overdue-2',
      {
        id: 'offer-overdue-2',
        organization_id: ORG_A,
        request_id: 'req-overdue-2',
        provider_id: PROVIDER_1,
        state: 'OFFERED',
        expires_at: new Date(Date.now() - 5_000),
      },
    ],
  ]);

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_providers p') && sql.includes('WHERE p.phone = $1')) {
        return params[0] === provider.phone ? [{ ...provider }] : [];
      }
      if (sql.includes('UPDATE public_providers SET pin_hash = $2')) {
        provider.pin_hash = params[1];
        return [];
      }
      if (sql.includes('FROM public_provider_shifts WHERE provider_id = $1 AND ended_at IS NULL')) {
        return shifts.filter((s) => s.provider_id === params[0] && !s.ended_at);
      }
      if (sql.includes('FROM public_shuttle_routes WHERE id = $1')) {
        return params[0] === ROUTE_1 ? [{ id: ROUTE_1 }] : [];
      }
      if (sql.includes('INSERT INTO public_provider_shifts')) {
        const s = { id: 'shift-1', organization_id: params[0], provider_id: params[1], route_id: params[2], shift_mode: params[3], ended_at: null, stops_visited_count: 0, boardings_count: 0 };
        shifts.push(s);
        return [s];
      }
      if (sql.includes('UPDATE public_providers SET current_status = $2')) {
        provider.current_status = params[1];
        return [];
      }
      if (sql.includes('UPDATE public_providers') && sql.includes('SET last_lat = $2')) {
        return [];
      }
      if (sql.includes('FROM public_shuttle_stops')) {
        return params[0] === STOP_1 ? [{ id: STOP_1, geofence_radius_m: 60, lat: 13.615, lng: 100.715 }] : [];
      }
      if (sql.includes('SET stops_visited_count = stops_visited_count + 1')) {
        const s = shifts.find((x) => x.id === params[0]);
        s.stops_visited_count += 1;
        return [s];
      }
      if (sql.includes('SET boardings_count = boardings_count + $3')) {
        const s = shifts.find((x) => x.id === params[0]);
        s.boardings_count += params[2];
        return [s];
      }
      if (sql.includes('SELECT * FROM public_dispatch_offers WHERE id = $1')) {
        const o = offers.get(params[0]);
        return o ? [o] : [];
      }
      if (sql.includes('INSERT INTO public_provider_active_assignments')) {
        if (assignments.has(params[1])) throw new Error('duplicate key value violates unique constraint');
        assignments.set(params[1], { provider_id: params[1], request_id: params[2] });
        return [];
      }
      if (sql.includes("UPDATE public_dispatch_offers SET state = 'ACCEPTED'")) {
        offers.get(params[0]).state = 'ACCEPTED';
        return [];
      }
      if (sql.includes('UPDATE public_dispatch_offers') && sql.includes("WHERE id = ANY($1::uuid[])")) {
        const expired = [];
        for (const id of params[0]) {
          const o = offers.get(id);
          if (o && o.state === 'OFFERED' && new Date(o.expires_at).getTime() <= Date.now()) {
            o.state = 'EXPIRED';
            expired.push({ id: o.id, request_id: o.request_id, organization_id: o.organization_id });
          }
        }
        return expired;
      }
      if (sql.includes('FROM public_provider_active_assignments WHERE provider_id = $1')) {
        return assignments.has(params[0]) ? [assignments.get(params[0])] : [];
      }
      return [];
    },
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: { query: (sql, params) => mockDb.query(sql, params) },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const expiryWorker = new PublicOfferExpiryWorker(mockDb, redis);
  const portal = new ProviderPortalService(
    mockDb,
    jwtService,
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert() {} }),
    expiryWorker,
    redis,
  );

  // PIN onboarding requires verified OTP or setupToken -> blocks unauthenticated hijacking
  await assert.rejects(() => portal.setInitialPin({ phone: '0891112222', pin: '246810' }), /OTP|Setup Token/);
  const otpReq = await portal.requestProviderOtp({ phone: '0891112222' });
  const onboarded = await portal.setInitialPin({ phone: '0891112222', pin: '246810', otp: otpReq.devOtp });
  const claims = jwtService.verify(onboarded.accessToken);
  assert.equal(claims.tokenFamily, 'NETWORK_PROVIDER');
  assert.equal(claims.orgId, ORG_A);
  await assert.rejects(() => portal.setInitialPin({ phone: '0891112222', pin: '111111', otp: '123456' }), /already configured/);
  await assert.rejects(() => portal.loginWithPin({ phone: '0891112222', pin: '000000' }), /Invalid provider/);
  const loggedIn = await portal.loginWithPin({ phone: '0891112222', pin: '246810' });
  assert.ok(loggedIn.accessToken);

  // Fixed-route shift + stop geofence check + live location + boardings
  const ctx = { providerId: PROVIDER_1, organizationId: ORG_A };
  const shift = await portal.startShift(ctx, { shiftMode: 'FIXED_ROUTE_RUN', routeId: ROUTE_1 });
  assert.equal(shift.shift_mode, 'FIXED_ROUTE_RUN');
  await portal.updateLocation(ctx, { lat: 13.615, lng: 100.715, heading: 90, routeId: ROUTE_1 });
  assert.ok(redis.hashes.get(`network:route:${ROUTE_1}:live`)[PROVIDER_1]);

  await assert.rejects(() => portal.arriveAtStop(ctx, shift.id, STOP_1, 13.625, 100.725), /geofence check failed/);
  const stopOk = await portal.arriveAtStop(ctx, shift.id, STOP_1, 13.6151, 100.7151);
  assert.equal(stopOk.verified, true);
  const boarded = await portal.recordBoardings(ctx, shift.id, 4);
  assert.equal(boarded.boardings_count, 4);

  // Durable R5 ZSET Expiry sweeps overdue offer cleanly across replicas
  await expiryWorker.trackOffer('offer-overdue-2', offers.get('offer-overdue-2').expires_at);
  await expiryWorker.trackOffer('offer-live-1', offers.get('offer-live-1').expires_at);
  const sweep = await expiryWorker.tick();
  assert.deepEqual(sweep.expiredIds, ['offer-overdue-2']);
  assert.equal(offers.get('offer-overdue-2').state, 'EXPIRED');

  // Accepting live offer acquires atomic lock; cannot end shift while BUSY
  const acc = await portal.acceptOffer(ctx, 'offer-live-1');
  assert.equal(acc.accepted, true);
  assert.equal(assignments.has(PROVIDER_1), true);
  await assert.rejects(() => portal.endShift(ctx), /active request/);
});
