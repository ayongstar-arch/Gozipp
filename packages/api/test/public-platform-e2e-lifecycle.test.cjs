require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');

const { PUBLIC_MIGRATIONS } = require('../dist/database/public-migration.datasource.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { PublicOfferExpiryWorker } = require('../dist/public-platform/public-offer-expiry.worker.js');
const { PublicScheduledAndRetentionWorker, NETWORK_SCHEDULED_LOCK_KEY } = require('../dist/public-platform/public-scheduled-and-retention.worker.js');
const { CitizenShuttleService } = require('../dist/public-platform/citizen-shuttle.service.js');
const { ProviderPortalService } = require('../dist/public-platform/provider-portal.service.js');
const { OrgPortalService } = require('../dist/public-platform/org-portal.service.js');
const { NETWORK_PUBLIC_CONFIG_KEY } = require('../dist/public-platform/network-tenant.guards.js');
const { JwtService } = require('@nestjs/jwt');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const PASSENGER_1 = '33333333-3333-4333-8333-333333333333';
const PROVIDER_1 = '55555555-5555-4555-8555-555555555555';
const REQ_1 = '88888888-8888-4888-8888-888888888888';

function makeRedis(initial = {}) {
  const kv = new Map(Object.entries(initial));
  return {
    kv,
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async set(k, v, ...args) {
      if (args.includes('NX') && kv.has(k)) return null;
      kv.set(k, String(v));
      return 'OK';
    },
    async zrem() { return 1; },
  };
}

test('M005 Migration creates public_citizen_memberships with RLS and lifecycle timestamps cleanly up & down', async () => {
  assert.equal(PUBLIC_MIGRATIONS.length, 8);
  const M005 = PUBLIC_MIGRATIONS[4];
  const m = new M005();
  const upSql = [];
  const downSql = [];
  await m.up({ query: async (sql) => { upSql.push(sql); return []; } });
  await m.down({ query: async (sql) => { downSql.push(sql); return []; } });

  const allUp = upSql.join('\n');
  const allDown = downSql.join('\n');
  assert.match(allUp, /CREATE TABLE IF NOT EXISTS public_citizen_memberships/);
  assert.match(allUp, /ENABLE ROW LEVEL SECURITY/);
  assert.match(allUp, /ADD COLUMN IF NOT EXISTS arrival_verified/);
  assert.match(allDown, /DROP TABLE IF EXISTS public_citizen_memberships/);
  assert.match(allDown, /DROP COLUMN IF EXISTS arrival_verified/);
});

test('Citizen joinMembership records PDPA consent -> Org review APPROVED unlocks MEMBERS_ONLY shuttle access', async () => {
  const org = { id: ORG_A, name: 'คอนโดพาร์ควิว', status: 'ACTIVE', access_mode: 'MEMBERS_ONLY', max_daily_requests: 50 };
  const memberships = new Map();
  const consents = [];
  const auditRows = [];

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('FROM public_organizations') && sql.includes('WHERE id = $1')) {
        return params[0] === ORG_A ? [org] : [];
      }
      if (sql.includes('SELECT phone FROM passengers')) {
        return [{ phone: '0812345678' }];
      }
      if (sql.includes('CREATE TABLE IF NOT EXISTS user_consents') || sql.includes('CREATE INDEX IF NOT EXISTS idx_user_consents_phone')) {
        return [];
      }
      if (sql.includes('INSERT INTO user_consents')) {
        consents.push({ phone: params[0], consentType: params[1] });
        return [];
      }
      if (sql.includes('INSERT INTO public_citizen_memberships')) {
        const rec = {
          id: 'cm-1',
          organization_id: params[0],
          passenger_id: params[1],
          unit_or_household: params[2],
          member_code: params[3],
          verification_status: 'PENDING',
        };
        memberships.set(rec.id, rec);
        return [rec];
      }
      if (sql.includes('FROM public_citizen_memberships') && sql.includes('verification_status = \'APPROVED\'')) {
        return Array.from(memberships.values()).filter(
          (m) => m.passenger_id === params[0] && m.verification_status === 'APPROVED',
        );
      }
      if (sql.includes('FROM public_organization_members m')) {
        return [];
      }
      if (sql.includes('UPDATE public_citizen_memberships')) {
        const m = memberships.get(params[0]);
        if (!m) return [];
        m.verification_status = params[1];
        m.approved_by = params[2];
        return [m];
      }
      if (sql.includes('FROM public_shuttle_routes')) return [];
      if (sql.includes('FROM public_shuttle_stops')) return [];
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
  const audit = new PublicAuditService({ async insert(row) { auditRows.push(row); } });
  const citizen = new CitizenShuttleService(mockDb, rls, audit, new PublicOfferExpiryWorker(mockDb));
  const orgPortal = new OrgPortalService(mockDb, new JwtService({ secret: 'sec' }), rls, audit);

  await assert.rejects(
    () => citizen.joinMembership(PASSENGER_1, { organizationId: ORG_A, unitOrHousehold: 'B-1204', acceptMembershipConsent: false }),
    /ยินยอม/,
  );

  const pending = await citizen.joinMembership(PASSENGER_1, {
    organizationId: ORG_A,
    unitOrHousehold: 'B-1204',
    memberCode: 'CARD-99',
    acceptMembershipConsent: true,
  });
  assert.equal(pending.verification_status, 'PENDING');
  assert.equal(consents.length, 1);
  assert.equal(consents[0].consentType, 'NETWORK_ORG_MEMBERSHIP_SHARE');

  // Blocked while still PENDING
  await assert.rejects(() => citizen.listOrgRoutes(ORG_A, PASSENGER_1), (e) => e.getStatus?.() === 403);

  // Approved by Org Dispatcher -> Citizen access unlocked
  const reviewed = await orgPortal.reviewMembership(
    { organizationId: ORG_A, actorId: 'disp-1', actorRole: 'ORG_DISPATCHER' },
    pending.id,
    { decision: 'APPROVED' },
  );
  assert.equal(reviewed.verification_status, 'APPROVED');

  const routes = await citizen.listOrgRoutes(ORG_A, PASSENGER_1);
  assert.deepEqual(routes, []);
});

test('Provider on-demand full lifecycle: acceptOffer -> arriveAtPickup (<=100m) -> board -> completeRequest releases lock', async () => {
  const assignments = new Map();
  const provider = { id: PROVIDER_1, current_status: 'IDLE' };
  const request = {
    id: REQ_1,
    organization_id: ORG_A,
    pickup_lat: 13.615,
    pickup_lng: 100.715,
    status: 'DISPATCHING',
    arrival_verified: false,
  };
  const offers = new Map([
    ['off-1', { id: 'off-1', organization_id: ORG_A, request_id: REQ_1, provider_id: PROVIDER_1, state: 'OFFERED', expires_at: new Date(Date.now() + 30_000) }],
  ]);

  const mockDb = {
    async query(sql, params) {
      if (sql.includes('SELECT * FROM public_dispatch_offers WHERE id = $1')) {
        const o = offers.get(params[0]);
        return o ? [o] : [];
      }
      if (sql.includes('INSERT INTO public_provider_active_assignments')) {
        assignments.set(params[1], { provider_id: params[1], request_id: params[2] });
        return [];
      }
      if (sql.includes("UPDATE public_dispatch_offers SET state = 'ACCEPTED'")) {
        offers.get(params[0]).state = 'ACCEPTED';
        return [];
      }
      if (sql.includes("SET status = 'ASSIGNED'")) {
        request.status = 'ASSIGNED';
        return [request];
      }
      if (sql.includes('UPDATE public_providers SET current_status = \'BUSY\'')) {
        provider.current_status = 'BUSY';
        return [];
      }
      if (sql.includes('FROM public_provider_active_assignments a') && sql.includes('JOIN public_service_requests r')) {
        return assignments.has(params[0]) ? [request] : [];
      }
      if (sql.includes("SET status = 'ARRIVED_PICKUP'")) {
        request.status = 'ARRIVED_PICKUP';
        request.arrival_verified = true;
        request.arrival_distance_m = params[1];
        return [request];
      }
      if (sql.includes("SET status = 'ON_BOARD'")) {
        request.status = 'ON_BOARD';
        return [request];
      }
      if (sql.includes("SET status = 'COMPLETED'")) {
        request.status = 'COMPLETED';
        return [request];
      }
      if (sql.includes('DELETE FROM public_provider_active_assignments')) {
        assignments.delete(params[0]);
        return [];
      }
      if (sql.includes("UPDATE public_providers SET current_status = 'IDLE'")) {
        provider.current_status = 'IDLE';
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

  const portal = new ProviderPortalService(
    mockDb,
    new JwtService({ secret: 'sec' }),
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert() {} }),
    new PublicOfferExpiryWorker(mockDb),
  );
  const ctx = { providerId: PROVIDER_1, organizationId: ORG_A };

  await portal.acceptOffer(ctx, 'off-1');
  assert.equal(request.status, 'ASSIGNED');
  assert.equal(provider.current_status, 'BUSY');
  assert.equal(assignments.has(PROVIDER_1), true);

  await assert.rejects(() => portal.arriveAtPickup(ctx, REQ_1, 13.625, 100.725), /geofence check failed/);
  const arrived = await portal.arriveAtPickup(ctx, REQ_1, 13.6152, 100.7152);
  assert.equal(arrived.status, 'ARRIVED_PICKUP');
  assert.equal(arrived.arrival_verified, true);

  const boarded = await portal.boardPassenger(ctx, REQ_1);
  assert.equal(boarded.status, 'ON_BOARD');

  const done = await portal.completeRequest(ctx, REQ_1);
  assert.equal(done.status, 'COMPLETED');
  assert.equal(assignments.has(PROVIDER_1), false);
  assert.equal(provider.current_status, 'IDLE');
});

test('PublicScheduledAndRetentionWorker promotes SCHEDULED under Redis NX lock and runs PDPA retention sweep', async () => {
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });
  const sqlLog = [];
  const mockDb = {
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: {
        async query(sql) {
          sqlLog.push(sql);
          if (sql.includes("SET status = 'DISPATCHING'")) return [{ id: 'sched-1', organization_id: ORG_A }];
          if (sql.includes("INTERVAL '180 days'")) return [{ id: 'old-req-1' }];
          if (sql.includes("INTERVAL '365 days'")) return [{ id: 'old-emg-1' }, { id: 'old-emg-2' }];
          return [];
        },
      },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const worker = new PublicScheduledAndRetentionWorker(new TenantRlsService(mockDb), redis);

  const promoted = await worker.promoteDueScheduledRequests();
  assert.deepEqual(promoted.promotedIds, ['sched-1']);

  // Second peer sees existing Redis NX lock
  const peer = await worker.promoteDueScheduledRequests();
  assert.equal(peer.lockedByPeer, true);
  assert.deepEqual(peer.promotedIds, []);

  // Retention sweep anonymizes 180d requests & deletes 365d emergency logs
  redis.kv.delete(NETWORK_SCHEDULED_LOCK_KEY);
  const sweep = await worker.runRetentionSweep();
  assert.equal(sweep.anonymizedRequests, 1);
  assert.equal(sweep.purgedHandoffs, 2);
});

test('OrgPortalService masks citizen phones for ORG_VIEWER and exports valid funding CSV/JSON', async () => {
  const mockDb = {
    createQueryRunner: () => ({
      connect: async () => {},
      startTransaction: async () => {},
      query: async () => {},
      manager: {
        async query(sql) {
          if (sql.includes('FROM public_provider_shifts s')) return [{ id: 'sh-1', display_name: 'สมชาย', boardings_count: 12 }];
          if (sql.includes('FROM public_service_requests') && sql.includes('requester_phone')) {
            return [{ id: 'r-1', booking_mode: 'ON_DEMAND', requester_phone: '0812345678', status: 'DISPATCHING' }];
          }
          if (sql.includes('FROM public_emergency_handoff_logs')) return [{ id: 'e-1', handoff_target: 'EMS_1669' }];
          if (sql.includes('completed_requests')) {
            return [{ completed_requests: 42, cancelled_or_unfulfilled_requests: 3, avg_wait_seconds: 95.4 }];
          }
          if (sql.includes('total_shift_boardings')) {
            return [{ total_shifts: 8, total_shift_boardings: 120, total_stops_visited: 64 }];
          }
          return [];
        },
      },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      release: async () => {},
    }),
  };

  const orgPortal = new OrgPortalService(
    mockDb,
    new JwtService({ secret: 'sec' }),
    new TenantRlsService(mockDb),
    new PublicAuditService({ async insert() {} }),
  );

  const viewerLive = await orgPortal.getLiveDispatch(ORG_A, 'ORG_VIEWER');
  assert.equal(viewerLive.openRequests[0].requester_phone, '081-XXX-5678');

  const dispLive = await orgPortal.getLiveDispatch(ORG_A, 'ORG_DISPATCHER');
  assert.equal(dispLive.openRequests[0].requester_phone, '0812345678');

  const report = await orgPortal.getFundingUtilizationReport(ORG_A);
  assert.equal(report.completedRequests, 42);
  assert.equal(report.totalShiftBoardings, 120);
  assert.equal(report.citizenFeeModel, 'ZERO_THB_SPONSORED');

  const csv = orgPortal.formatFundingReportCsv(report);
  assert.match(csv, /^organization_id,from,to,completed_requests,/);
  assert.match(csv, /42,3,95,8,120,64,ZERO_THB_SPONSORED/);
});
