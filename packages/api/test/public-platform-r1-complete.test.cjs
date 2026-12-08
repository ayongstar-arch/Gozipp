require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { JwtService } = require('@nestjs/jwt');

const { PUBLIC_MIGRATIONS } = require('../dist/database/public-migration.datasource.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { NETWORK_PUBLIC_CONFIG_KEY } = require('../dist/public-platform/network-tenant.guards.js');
const {
  PublicShuttleDispatchEngine,
  NETWORK_EXPIRING_OFFERS_ZSET,
} = require('../dist/public-platform/public-shuttle-dispatch.service.js');
const { PublicOfferExpiryWorker } = require('../dist/public-platform/public-offer-expiry.worker.js');
const {
  PublicScheduledAndRetentionWorker,
} = require('../dist/public-platform/public-scheduled-and-retention.worker.js');
const { ProviderPortalService } = require('../dist/public-platform/provider-portal.service.js');
const { OrgPortalService } = require('../dist/public-platform/org-portal.service.js');
const { EmergencyHandoffService } = require('../dist/public-platform/emergency-handoff.service.js');
const { PublicNetworkGateway } = require('../dist/public-platform/public-network.gateway.js');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ROUTE_1 = '33333333-3333-4333-8333-333333333333';
const STOP_1 = '44444444-4444-4444-8444-444444444444';
const REQ_1 = '55555555-5555-4555-8555-555555555555';
const PROV_EXPIRED_INS = '66666666-6666-4666-8666-666666666661';
const PROV_R1 = '66666666-6666-4666-8666-666666666662';
const PROV_R2 = '66666666-6666-4666-8666-666666666663';
const PROV_R3 = '66666666-6666-4666-8666-666666666664';
const VEH_1 = '77777777-7777-4777-8777-777777777771';
const PASSENGER_1 = '88888888-8888-4888-8888-888888888881';

function makeRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
  const zsets = new Map();
  const sets = new Map();
  return {
    store,
    zsets,
    sets,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async set(k, v) {
      store.set(k, String(v));
      return 'OK';
    },
    async del(k) {
      store.delete(k);
      return 1;
    },
    async incr(k) {
      const next = Number(store.get(k) || 0) + 1;
      store.set(k, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    async sadd(k, member) {
      if (!sets.has(k)) sets.set(k, new Set());
      sets.get(k).add(member);
      return 1;
    },
    async zadd(k, score, member) {
      if (!zsets.has(k)) zsets.set(k, new Map());
      zsets.get(k).set(member, Number(score));
      return 1;
    },
    async zrem(k, ...members) {
      const z = zsets.get(k);
      if (!z) return 0;
      let removed = 0;
      for (const m of members) {
        if (z.delete(m)) removed++;
      }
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

test('M007 Migration creates public_vehicles & public_vehicle_documents with gozipp_public_rls grant and full rollback', async () => {
  assert.equal(PUBLIC_MIGRATIONS.length, 8);
  const M007 = PUBLIC_MIGRATIONS[6];
  const m = new M007();
  const upSql = [];
  const downSql = [];
  await m.up({ query: async (sql) => { upSql.push(sql); return []; } });
  await m.down({ query: async (sql) => { downSql.push(sql); return []; } });

  const allUp = upSql.join('\n');
  const allDown = downSql.join('\n');
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_vehicles/);
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_vehicle_documents/);
  assert.match(allUp, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.public_vehicles, public\.public_vehicle_documents TO gozipp_public_rls/);
  assert.match(allUp, /ALTER TABLE public_service_requests ALTER COLUMN status TYPE VARCHAR\(40\)/);
  assert.equal(/\b(drivers|trips|wallet|passengers|stations)\b/i.test(allUp), false);
  assert.match(allDown, /DROP TABLE IF EXISTS public_vehicle_documents/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_vehicles/);
});

test('Progressive 3-round dispatch cascade: vehicle fitness -> Round 1 reject -> Round 2 expiry -> Round 3 expiry -> NO_PROVIDER_AVAILABLE', async () => {
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });
  const requests = [
    {
      id: REQ_1,
      organization_id: ORG_A,
      status: 'DISPATCHING',
      booking_mode: 'ON_DEMAND',
      pickup_lat: 13.6152,
      pickup_lng: 100.715,
      passenger_count: 1,
      mobility_aid_needed: false,
    },
  ];
  const candidates = [
    // Close (~100m) but insurance expired -> excluded
    {
      id: PROV_EXPIRED_INS,
      last_lat: 13.616,
      last_lng: 100.715,
      shift_started_at: new Date(Date.now() - 3600_000),
      vehicle_id: 'veh-exp',
      seat_capacity: 4,
      wheelchair_slots: 0,
      vehicle_verification_status: 'VERIFIED',
      insurance_expiry_date: '2020-01-01',
      vehicle_is_active: true,
    },
    // ~500m -> Round 1 (<=1500m)
    {
      id: PROV_R1,
      last_lat: 13.6197,
      last_lng: 100.715,
      shift_started_at: new Date(Date.now() - 1800_000),
      vehicle_id: 'veh-r1',
      seat_capacity: 4,
      wheelchair_slots: 0,
      vehicle_verification_status: 'VERIFIED',
      insurance_expiry_date: '2099-01-01',
      vehicle_is_active: true,
    },
    // ~2200m -> Round 2 (<=3000m)
    {
      id: PROV_R2,
      last_lat: 13.635,
      last_lng: 100.715,
      shift_started_at: new Date(Date.now() - 1800_000),
      vehicle_id: 'veh-r2',
      seat_capacity: 6,
      wheelchair_slots: 1,
      vehicle_verification_status: 'VERIFIED',
      insurance_expiry_date: '2099-01-01',
      vehicle_is_active: true,
    },
    // ~8000m -> Round 3 (<=50000m)
    {
      id: PROV_R3,
      last_lat: 13.687,
      last_lng: 100.715,
      shift_started_at: new Date(Date.now() - 1800_000),
      vehicle_id: 'veh-r3',
      seat_capacity: 6,
      wheelchair_slots: 1,
      vehicle_verification_status: 'VERIFIED',
      insurance_expiry_date: '2099-01-01',
      vehicle_is_active: true,
    },
  ];
  const offers = [];
  const emittedAlerts = [];
  const emittedOffers = [];

  const mockGateway = {
    async emitNewOffer(providerId, orgId, payload) {
      emittedOffers.push({ providerId, orgId, ...payload });
    },
    emitOfferExpired() {},
    emitDispatchAlert(orgId, payload) {
      emittedAlerts.push({ orgId, ...payload });
    },
    emitRequestStatus() {},
  };

  let offerSeq = 1;
  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_service_requests') && sql.includes('WHERE id = $1')) {
        return requests.filter((r) => r.id === params[0]);
      }
      if (sql.includes('FROM public_dispatch_offers') && sql.includes('WHERE request_id = $1')) {
        return offers.filter((o) => o.request_id === params[0]);
      }
      if (sql.includes('FROM public_providers p') && sql.includes('JOIN public_provider_shifts s')) {
        return candidates;
      }
      if (sql.includes('INSERT INTO public_dispatch_offers')) {
        const off = {
          id: `00000000-0000-4000-8000-00000000000${offerSeq++}`,
          organization_id: params[0],
          request_id: params[1],
          provider_id: params[2],
          round_no: params[3],
          distance_m: params[4],
          score: params[5],
          state: 'OFFERED',
          expires_at: params[6],
        };
        offers.push(off);
        return [off];
      }
      if (sql.includes("SET state = 'REJECTED'")) {
        const o = offers.find((x) => x.id === params[0] && x.provider_id === params[1] && x.state === 'OFFERED');
        if (!o) return [];
        o.state = 'REJECTED';
        return [o];
      }
      if (sql.includes('UPDATE public_dispatch_offers') && sql.includes('WHERE id = ANY($1::uuid[])')) {
        const out = [];
        for (const id of params[0]) {
          const o = offers.find((x) => x.id === id && x.state === 'OFFERED');
          if (o) {
            o.state = 'EXPIRED';
            out.push({ id: o.id, request_id: o.request_id, organization_id: o.organization_id, provider_id: o.provider_id });
          }
        }
        return out;
      }
      if (sql.includes("SET status = 'NO_PROVIDER_AVAILABLE'")) {
        requests[0].status = 'NO_PROVIDER_AVAILABLE';
        return [requests[0]];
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

  const rls = new TenantRlsService(mockDb);
  const audit = new PublicAuditService({ async insert() {} });
  const engine = new PublicShuttleDispatchEngine(rls, audit, mockGateway, redis);
  const expiryWorker = new PublicOfferExpiryWorker(mockDb, redis, engine, mockGateway);
  const portal = new ProviderPortalService(
    mockDb,
    new JwtService({ secret: 'sec' }),
    rls,
    audit,
    expiryWorker,
    redis,
    engine,
    mockGateway,
  );

  // Round 1 -> chooses PROV_R1 (expired insurance PROV_EXPIRED_INS excluded)
  const r1 = await engine.dispatchNextCandidate(REQ_1, ORG_A);
  assert.equal(r1.action, 'OFFERED');
  assert.equal(r1.roundNo, 1);
  assert.equal(r1.offer.provider_id, PROV_R1);
  assert.equal(redis.zsets.get(NETWORK_EXPIRING_OFFERS_ZSET).has(r1.offer.id), true);

  // Provider 1 rejects -> cascades automatically to Round 2 (PROV_R2 at ~2200m)
  const rej = await portal.rejectOffer({ providerId: PROV_R1, organizationId: ORG_A }, r1.offer.id);
  assert.equal(rej.nextDispatch.action, 'OFFERED');
  assert.equal(rej.nextDispatch.roundNo, 2);
  assert.equal(rej.nextDispatch.offer.provider_id, PROV_R2);

  // Force Round 2 offer overdue in ZSET & tick -> cascades to Round 3 (PROV_R3)
  await redis.zadd(NETWORK_EXPIRING_OFFERS_ZSET, Date.now() - 1000, rej.nextDispatch.offer.id);
  await expiryWorker.tick();
  assert.equal(offers.length, 3);
  assert.equal(offers[2].round_no, 3);
  assert.equal(offers[2].provider_id, PROV_R3);

  // Force Round 3 offer overdue & tick -> exhausts all 3 rounds -> NO_PROVIDER_AVAILABLE + Org Alert
  await redis.zadd(NETWORK_EXPIRING_OFFERS_ZSET, Date.now() - 1000, offers[2].id);
  await expiryWorker.tick();
  assert.equal(requests[0].status, 'NO_PROVIDER_AVAILABLE');
  assert.equal(emittedAlerts.length, 1);
  assert.equal(emittedAlerts[0].status, 'NO_PROVIDER_AVAILABLE');
  assert.equal(emittedOffers.length, 3);
});

test('Vehicles quota, STOP_PICKUP auto-completion, NO_SHOW 5m grace, and Org manual dispatch + audit logs', async () => {
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });
  const vehicles = [
    {
      id: VEH_1,
      organization_id: ORG_A,
      plate: 'EV-001',
      vehicle_type: 'EV_GOLF_SHUTTLE',
      seat_capacity: 6,
      wheelchair_slots: 1,
      verification_status: 'VERIFIED',
      insurance_expiry_date: '2020-01-01', // expired insurance
      is_active: true,
    },
  ];
  const assignments = new Map();
  const auditLogs = [];
  const activeReq = {
    id: REQ_1,
    organization_id: ORG_A,
    status: 'ARRIVED_PICKUP',
    pickup_lat: 13.615,
    pickup_lng: 100.715,
    arrived_at: new Date(Date.now() - 60_000), // only 1 min ago (< 5 min grace)
  };
  const stopPickupReqs = [
    { id: 'sp-1', pickup_stop_id: STOP_1, booking_mode: 'STOP_PICKUP', status: 'DISPATCHING' },
  ];

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_vehicles') && sql.includes('WHERE id = $1')) {
        return vehicles.filter((v) => v.id === params[0]);
      }
      if (sql.includes('FROM public_shuttle_stops')) {
        return [{ id: STOP_1, route_id: ROUTE_1, geofence_radius_m: 60, lat: 13.615, lng: 100.715 }];
      }
      if (sql.includes('SET stops_visited_count = stops_visited_count + 1')) {
        return [{ id: 'shift-1', route_id: ROUTE_1, stops_visited_count: 1 }];
      }
      if (sql.includes("booking_mode = 'STOP_PICKUP'")) {
        const matched = stopPickupReqs.filter((x) => x.pickup_stop_id === params[0] && x.status === 'DISPATCHING');
        for (const m of matched) m.status = 'COMPLETED';
        return matched;
      }
      if (sql.includes('JOIN public_service_requests r ON r.id = a.request_id')) {
        return [{ ...activeReq }];
      }
      if (sql.includes("SET status = 'NO_SHOW'")) {
        activeReq.status = 'NO_SHOW';
        return [{ ...activeReq }];
      }
      if (sql.includes('DELETE FROM public_provider_active_assignments')) {
        for (const [k, v] of assignments.entries()) {
          if (k === params[0] || v === params[0]) assignments.delete(k);
        }
        return [{ provider_id: PROV_R1 }];
      }
      if (sql.includes('FROM public_service_requests WHERE id = $1 AND organization_id = $2')) {
        return [{ id: REQ_1, organization_id: ORG_A, status: 'NO_PROVIDER_AVAILABLE' }];
      }
      if (sql.includes('FROM public_providers') && sql.includes('WHERE id = $1 AND organization_id = $2')) {
        return [{ id: PROV_R1, status: 'ACTIVE', current_status: 'IDLE' }];
      }
      if (sql.includes('INSERT INTO public_provider_active_assignments')) {
        assignments.set(params[1], params[2]);
        return [];
      }
      if (sql.includes("SET status = 'ASSIGNED'")) {
        activeReq.status = 'ASSIGNED';
        return [{ ...activeReq }];
      }
      if (sql.includes("SET status = 'CANCELLED_BY_ORG'")) {
        activeReq.status = 'CANCELLED_BY_ORG';
        return [{ ...activeReq }];
      }
      if (sql.includes('FROM public_audit_logs')) {
        return [
          { id: 'log-1', action: 'NETWORK_ORG_MANUAL_ASSIGN', entity_type: 'public_service_request', created_at: new Date().toISOString() },
          { id: 'log-2', action: 'NETWORK_ORG_REQUEST_CANCELLED', entity_type: 'public_service_request', created_at: new Date().toISOString() },
        ];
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

  const rls = new TenantRlsService(mockDb);
  const audit = new PublicAuditService({ async insert(row) { auditLogs.push(row); } });
  const portal = new ProviderPortalService(
    mockDb,
    new JwtService({ secret: 'sec' }),
    rls,
    audit,
    new PublicOfferExpiryWorker(mockDb, redis),
    redis,
  );
  const orgPortal = new OrgPortalService(mockDb, new JwtService({ secret: 'sec' }), rls, audit, redis);

  // Shift start rejects expired insurance vehicle
  await assert.rejects(
    () => portal.startShift({ providerId: PROV_R1, organizationId: ORG_A }, { shiftMode: 'ON_DEMAND_POOL', vehicleId: VEH_1 }),
    /insurance has expired/,
  );

  // arriveAtStop auto-completes waiting STOP_PICKUP request
  const arrivedStop = await portal.arriveAtStop(
    { providerId: PROV_R1, organizationId: ORG_A },
    'shift-1',
    STOP_1,
    13.6151,
    100.7151,
  );
  assert.equal(arrivedStop.completedStopPickups, 1);
  assert.equal(stopPickupReqs[0].status, 'COMPLETED');

  // NO_SHOW blocked before 5 minutes, allowed after >= 5 minutes & frees lock
  assignments.set(PROV_R1, REQ_1);
  await assert.rejects(
    () => portal.markNoShow({ providerId: PROV_R1, organizationId: ORG_A }, REQ_1),
    /5 นาที/,
  );
  activeReq.arrived_at = new Date(Date.now() - 6 * 60_000);
  const noShowRes = await portal.markNoShow({ providerId: PROV_R1, organizationId: ORG_A }, REQ_1);
  assert.equal(noShowRes.status, 'NO_SHOW');
  assert.equal(assignments.has(PROV_R1), false);

  // Org manual assign -> Org cancel -> Audit logs query
  const actor = { organizationId: ORG_A, actorId: 'disp-1', actorRole: 'ORG_DISPATCHER' };
  const manuallyAssigned = await orgPortal.manualAssignRequest(actor, REQ_1, { providerId: PROV_R1 });
  assert.equal(manuallyAssigned.status, 'ASSIGNED');
  const orgCancelled = await orgPortal.cancelRequestByOrg(actor, REQ_1, { reason: 'Driver breakdown' });
  assert.equal(orgCancelled.status, 'CANCELLED_BY_ORG');
  assert.equal(assignments.has(PROV_R1), false);

  const logsPage = await orgPortal.listAuditLogs(ORG_A, undefined, 1);
  assert.equal(logsPage.items.length, 1);
  assert.ok(logsPage.nextCursor);
});

test('Provider OTP -> refresh rotation -> JTI revocation, and PublicNetworkGateway isolation + 1669 desk alerts', async () => {
  const jwtService = new JwtService({ secret: 'gateway-otp-secret' });
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });

  const providerRow = {
    id: PROV_R1,
    organization_id: ORG_A,
    org_status: 'ACTIVE',
    display_name: 'สมชาย รถโครงการ',
    phone: '0893334444',
    status: 'ACTIVE',
    current_status: 'IDLE',
  };

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_providers p') && sql.includes('WHERE p.phone = $1')) {
        return params[0] === providerRow.phone ? [{ ...providerRow }] : [];
      }
      if (sql.includes('FROM public_providers p') && sql.includes('WHERE p.id = $1')) {
        return params[0] === providerRow.id ? [{ ...providerRow }] : [];
      }
      if (sql.includes('FROM public_shuttle_routes r')) {
        return [{ id: ROUTE_1, organization_id: ORG_A, is_active: true, access_mode: 'MEMBERS_ONLY', org_status: 'ACTIVE' }];
      }
      if (sql.includes('FROM public_citizen_memberships')) {
        return []; // passenger not approved for ORG_A
      }
      if (sql.includes('FROM public_service_areas sa')) {
        return [{ organization_id: ORG_A, name: 'หมู่บ้านทดสอบ' }];
      }
      if (sql.includes('INSERT INTO public_emergency_handoff_logs')) {
        return [{ id: 'emg-99', created_at: new Date().toISOString() }];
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

  const rls = new TenantRlsService(mockDb);
  const audit = new PublicAuditService({ async insert() {} });
  const portal = new ProviderPortalService(
    mockDb,
    jwtService,
    rls,
    audit,
    new PublicOfferExpiryWorker(mockDb, redis),
    redis,
  );

  // OTP request -> reject wrong OTP -> accept valid OTP -> rotate refresh token -> reject replay
  const otpRes = await portal.requestProviderOtp({ phone: '0893334444' });
  assert.equal(otpRes.sent, true);
  assert.match(otpRes.devOtp, /^\d{6}$/);

  await assert.rejects(
    () => portal.verifyProviderOtp({ phone: '0893334444', otp: '000000' }),
    /Invalid or expired OTP/,
  );

  const session1 = await portal.verifyProviderOtp({ phone: '0893334444', otp: otpRes.devOtp });
  assert.ok(session1.accessToken);
  assert.ok(session1.refreshToken);

  const session2 = await portal.refreshProviderSession({ refreshToken: session1.refreshToken });
  assert.ok(session2.accessToken);
  assert.notEqual(session2.refreshToken, session1.refreshToken);
  await assert.rejects(
    () => portal.refreshProviderSession({ refreshToken: session1.refreshToken }),
    /revoked or superseded/,
  );

  // PublicNetworkGateway checks: blocks commercial DRIVER token, enforces cross-org room denial, emits 1669 desk alert
  const deskEmits = [];
  const gateway = new PublicNetworkGateway(jwtService, mockDb, rls, undefined, undefined, redis);
  gateway.server = {
    to(room) {
      return {
        emit(event, payload) {
          deskEmits.push({ room, event, payload });
        },
      };
    },
  };

  const makeSocket = (tok) => {
    const joined = [];
    const emitted = [];
    return {
      joined,
      emitted,
      handshake: { auth: { token: tok }, headers: {} },
      data: {},
      async join(room) { joined.push(room); },
      emit(evt, payload) { emitted.push({ evt, payload }); },
      disconnect() {},
    };
  };

  const commercialDriverTok = jwtService.sign({ sub: 'drv-1', role: 'DRIVER' });
  const drvSock = makeSocket(commercialDriverTok);
  assert.equal(await gateway.authenticateClient(drvSock), null);
  assert.equal(drvSock.emitted[0].payload.errorCode, 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN');

  const paxTok = jwtService.sign({ sub: PASSENGER_1, role: 'PASSENGER', tokenFamily: 'PASSENGER' });
  const paxSock = makeSocket(paxTok);
  assert.ok(await gateway.authenticateClient(paxSock));
  const joinDenied = await gateway.handleJoinRoute(paxSock, { routeId: ROUTE_1 });
  assert.equal(joinDenied.joined, false);
  assert.equal(joinDenied.errorCode, 'NETWORK_TENANT_ACCESS_DENIED');

  const orgStaffTok = jwtService.sign({
    sub: 'staff-1',
    role: 'ORG_DISPATCHER',
    orgId: ORG_A,
    tokenFamily: 'NETWORK_ORG_STAFF',
    mfa: true,
  });
  const orgSock = makeSocket(orgStaffTok);
  assert.ok(await gateway.authenticateClient(orgSock));
  assert.ok(orgSock.joined.includes(`network:org:${ORG_A}`));
  const joinOk = await gateway.handleJoinRoute(orgSock, { routeId: ROUTE_1 });
  assert.equal(joinOk.joined, true);

  // Cross-org staff denied joining ORG_A route
  const orgBTok = jwtService.sign({
    sub: 'staff-b',
    role: 'ORG_DISPATCHER',
    orgId: ORG_B,
    tokenFamily: 'NETWORK_ORG_STAFF',
    mfa: true,
  });
  const orgBSock = makeSocket(orgBTok);
  assert.ok(await gateway.authenticateClient(orgBSock));
  const crossDenied = await gateway.handleJoinRoute(orgBSock, { routeId: ROUTE_1 });
  assert.equal(crossDenied.joined, false);
  assert.equal(crossDenied.errorCode, 'NETWORK_TENANT_ACCESS_DENIED');

  // 1669 Emergency handoff emits live alert to matched organization desk room
  const emgSvc = new EmergencyHandoffService(mockDb, rls, audit, gateway);
  const emgRes = await emgSvc.create1669Handoff(PASSENGER_1, { lat: 13.6152, lng: 100.715 });
  assert.equal(emgRes.orgDeskNotified, true);
  assert.equal(deskEmits[0].room, `network:org:${ORG_A}`);
  assert.equal(deskEmits[0].event, 'NETWORK_EMERGENCY_DESK_ALERT');

  // Scheduled promotion auto-dispatches via dispatchEngine cleanly
  const engineCalls = [];
  const schedWorker = new PublicScheduledAndRetentionWorker(rls, redis, {
    async dispatchNextCandidate(reqId, orgId) {
      engineCalls.push({ reqId, orgId });
      return { action: 'OFFERED' };
    },
  });
  const schedMockDb = {
    async query() {
      return [{ id: REQ_1, organization_id: ORG_A }];
    },
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: { query: () => schedMockDb.query() },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };
  const schedWorkerWithDb = new PublicScheduledAndRetentionWorker(new TenantRlsService(schedMockDb), redis, {
    async dispatchNextCandidate(reqId, orgId) {
      engineCalls.push({ reqId, orgId });
      return { action: 'OFFERED' };
    },
  });
  const promoRes = await schedWorkerWithDb.promoteDueScheduledRequests();
  assert.deepEqual(promoRes.promotedIds, [REQ_1]);
  assert.deepEqual(engineCalls, [{ reqId: REQ_1, orgId: ORG_A }]);
  void schedWorker;
});
