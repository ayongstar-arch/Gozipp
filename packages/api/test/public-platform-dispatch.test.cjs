// GOZIPP Public — Stage 3a Dispatch (RESIDENCE / HOSPITAL / COMMUNITY).
// Same in-memory-fake-repo conventions as public-platform.test.cjs.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');

const { OrganizationRegistryService } = require('../dist/public-platform/organization-registry.service.js');
const { ProviderRegistryService } = require('../dist/public-platform/provider-registry.service.js');
const { ProviderVerificationService } = require('../dist/public-platform/provider-verification.service.js');
const { ServiceCatalogService } = require('../dist/public-platform/service-catalog.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { DispatchService } = require('../dist/public-platform/dispatch.service.js');
const { NetworkDispatchController } = require('../dist/public-platform/dispatch.controller.js');
const { AuthGuard, RolesGuard } = require('../dist/common/guards.js');

let seq = 0;
const uuid = () => `id-${++seq}`;

function fakeRepo(initial = []) {
  const rows = [...initial];
  function matches(actual, expected) {
    if (expected && typeof expected === 'object' && 'type' in expected && 'value' in expected) {
      if (expected.type === 'in') return Array.isArray(expected.value) && expected.value.includes(actual);
      if (expected.type === 'not') return actual !== expected.value;
    }
    return actual === expected;
  }
  return {
    rows,
    create(partial) { return { ...partial }; },
    async save(entity) {
      if (!entity.id) entity.id = uuid();
      if (!entity.created_at) entity.created_at = new Date();
      const i = rows.findIndex((r) => r.id === entity.id);
      if (i >= 0) rows[i] = entity; else rows.push(entity);
      return entity;
    },
    async insert(partial) {
      const entity = { id: uuid(), created_at: new Date(), ...partial };
      rows.push(entity);
      return entity;
    },
    async findOne({ where }) {
      return rows.find((r) => Object.entries(where).every(([k, v]) => matches(r[k], v))) || null;
    },
    async find(opts = {}) {
      let out = rows;
      if (opts.where) out = out.filter((r) => Object.entries(opts.where).every(([k, v]) => matches(r[k], v)));
      if (opts.order?.created_at === 'DESC') out = [...out].sort((a, b) => b.created_at - a.created_at);
      return out;
    },
    createQueryBuilder() {
      let filtered = [...rows];
      const qb = {
        andWhere(sql, params) {
          const key = Object.keys(params || {})[0];
          if (key && params[key] !== undefined) {
            const col = sql.match(/\.(\w+)\s*=/)?.[1];
            if (col) filtered = filtered.filter((r) => r[col] === params[key]);
          }
          return qb;
        },
        orderBy() { return qb; },
        async getMany() { return filtered; },
      };
      return qb;
    },
  };
}

function makeHarness() {
  const orgRepo = fakeRepo();
  const memberRepo = fakeRepo();
  const providerRepo = fakeRepo();
  const verificationRepo = fakeRepo();
  const serviceTypeRepo = fakeRepo();
  const requestRepo = fakeRepo();
  const assignmentRepo = fakeRepo();
  const auditRepo = fakeRepo();

  const audit = new PublicAuditService(auditRepo);
  const orgs = new OrganizationRegistryService(orgRepo, memberRepo, audit);
  const registry = new ProviderRegistryService(providerRepo, orgRepo, audit);
  const verification = new ProviderVerificationService(providerRepo, verificationRepo, serviceTypeRepo, audit);
  const catalog = new ServiceCatalogService(serviceTypeRepo, audit);
  const dispatch = new DispatchService(requestRepo, assignmentRepo, providerRepo, orgRepo, orgs, audit);

  return { orgs, registry, verification, catalog, dispatch, auditRepo };
}

async function verifiedActiveProvider(h, domain) {
  const provider = await h.registry.register({ category: 'INDIVIDUAL', displayName: 'P', phone: `08${Math.floor(Math.random() * 1e8)}` }, 'admin-1');
  const identity = await h.verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await h.verification.review(identity.id, 'APPROVED', undefined, 'admin-1');
  return h.verification.activate(provider.id, [domain], 'admin-1');
}

// --- Domain gating ---

test('EMERGENCY is rejected: dispatch does not implement that domain yet (D1/D3 open)', async () => {
  const { dispatch } = makeHarness();
  await assert.rejects(
    () => dispatch.createRequest({ domain: 'EMERGENCY', requesterPhone: '0811111111' }, 'admin-1'),
    /not a supported dispatch domain|D1\/D3/,
  );
});

test('TRANSIT is rejected: Phase 1 is read-only, no request flow', async () => {
  const { dispatch } = makeHarness();
  await assert.rejects(() => dispatch.createRequest({ domain: 'TRANSIT', requesterPhone: '0811111111' }, 'admin-1'), /not a supported dispatch domain/);
});

// --- RESIDENCE membership allowlist ---

test('RESIDENCE requires organizationId and active membership', async () => {
  const { orgs, dispatch } = makeHarness();
  const org = await orgs.create({ name: 'Green Valley Condo' }, 'admin-1');
  await orgs.setStatus(org.id, 'ACTIVE', 'admin-1');

  await assert.rejects(
    () => dispatch.createRequest({ domain: 'RESIDENCE', requesterPhone: '0822222222' }, 'admin-1'),
    /organizationId is required/,
  );

  await assert.rejects(
    () => dispatch.createRequest({ domain: 'RESIDENCE', organizationId: org.id, requesterPhone: '0822222222' }, 'admin-1'),
    /not an active member/,
  );

  await orgs.addMember(org.id, { displayName: 'Resident A', phone: '0822222222' }, 'admin-1');
  const request = await dispatch.createRequest({ domain: 'RESIDENCE', organizationId: org.id, requesterPhone: '0822222222' }, 'admin-1');
  assert.equal(request.status, 'REQUESTED');
});

test('HOSPITAL and COMMUNITY do not require membership (no allowlist)', async () => {
  const { dispatch } = makeHarness();
  const hospitalReq = await dispatch.createRequest({ domain: 'HOSPITAL', requesterPhone: '0833333333', needDescription: 'wheelchair transport' }, 'admin-1');
  assert.equal(hospitalReq.status, 'REQUESTED');
  const communityReq = await dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0844444444', needDescription: 'check on elderly neighbor' }, 'admin-1');
  assert.equal(communityReq.status, 'REQUESTED');
});

// --- Assignment eligibility gate ---

test('assign() only accepts a provider ACTIVE and eligible for the request\'s domain', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0855555555' }, 'admin-1');

  const unverified = await h.registry.register({ category: 'INDIVIDUAL', displayName: 'Unverified', phone: '0866666666' }, 'admin-1');
  await assert.rejects(() => h.dispatch.assign(request.id, unverified.id, 'admin-1'), /must be ACTIVE/);

  const wrongDomainProvider = await verifiedActiveProvider(h, 'HOSPITAL');
  await assert.rejects(() => h.dispatch.assign(request.id, wrongDomainProvider.id, 'admin-1'), /not eligible for the COMMUNITY domain/);

  const rightDomainProvider = await verifiedActiveProvider(h, 'COMMUNITY');
  const assignment = await h.dispatch.assign(request.id, rightDomainProvider.id, 'admin-1');
  assert.equal(assignment.status, 'ASSIGNED');
  assert.equal((await h.dispatch.findOne(request.id)).status, 'ASSIGNED');
});

// --- Full happy-path state machine ---

test('full lifecycle: REQUESTED -> ASSIGNED -> ACCEPTED -> EN_ROUTE -> IN_PROGRESS -> COMPLETED', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'HOSPITAL', requesterPhone: '0877777777', needDescription: 'ward transfer' }, 'admin-1');
  const provider = await verifiedActiveProvider(h, 'HOSPITAL');

  const assignment = await h.dispatch.assign(request.id, provider.id, 'admin-1');
  assert.equal((await h.dispatch.findOne(request.id)).status, 'ASSIGNED');

  const accepted = await h.dispatch.respond(assignment.id, 'ACCEPT', provider.id);
  assert.equal(accepted.status, 'ACCEPTED');
  assert.ok(accepted.accepted_at, 'ACCEPTED assignment must carry an accepted_at timestamp (the "help is coming" confirmation moment)');
  assert.equal((await h.dispatch.findOne(request.id)).status, 'ACCEPTED');

  await h.dispatch.updateProgress(assignment.id, 'EN_ROUTE', provider.id);
  assert.equal((await h.dispatch.findOne(request.id)).status, 'EN_ROUTE');

  await h.dispatch.updateProgress(assignment.id, 'IN_PROGRESS', provider.id);
  const completed = await h.dispatch.updateProgress(assignment.id, 'COMPLETED', provider.id);
  assert.equal(completed.status, 'COMPLETED');
  assert.ok(completed.resolved_at);
  assert.equal((await h.dispatch.findOne(request.id)).status, 'COMPLETED');

  await assert.rejects(() => h.dispatch.cancel(request.id, 'too late', 'admin-1'), /Cannot cancel/);
});

test('a DECLINEd assignment returns the request to MATCHING so it can be reassigned', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0888888888' }, 'admin-1');
  const providerA = await verifiedActiveProvider(h, 'COMMUNITY');
  const providerB = await verifiedActiveProvider(h, 'COMMUNITY');

  const assignmentA = await h.dispatch.assign(request.id, providerA.id, 'admin-1');
  const declined = await h.dispatch.respond(assignmentA.id, 'DECLINE', providerA.id);
  assert.equal(declined.status, 'DECLINED');
  assert.equal((await h.dispatch.findOne(request.id)).status, 'MATCHING');

  const assignmentB = await h.dispatch.assign(request.id, providerB.id, 'admin-1');
  assert.equal(assignmentB.status, 'ASSIGNED');

  await assert.rejects(() => h.dispatch.respond(assignmentA.id, 'ACCEPT', providerA.id), /Cannot respond to an assignment with status DECLINED/);
});

test('progress cannot skip ahead of ACCEPTED, and cannot move backwards', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'RESIDENCE', requesterPhone: '0899999999', organizationId: (await (async () => {
    const org = await h.orgs.create({ name: 'Village A' }, 'admin-1');
    await h.orgs.setStatus(org.id, 'ACTIVE', 'admin-1');
    await h.orgs.addMember(org.id, { displayName: 'Resident B', phone: '0899999999' }, 'admin-1');
    return org.id;
  })()) }, 'admin-1');
  const provider = await verifiedActiveProvider(h, 'RESIDENCE');
  const assignment = await h.dispatch.assign(request.id, provider.id, 'admin-1');

  await assert.rejects(() => h.dispatch.updateProgress(assignment.id, 'EN_ROUTE', provider.id), /Cannot move an assignment from ASSIGNED to EN_ROUTE/);

  await h.dispatch.respond(assignment.id, 'ACCEPT', provider.id);
  await h.dispatch.updateProgress(assignment.id, 'COMPLETED', provider.id);
  await assert.rejects(() => h.dispatch.updateProgress(assignment.id, 'EN_ROUTE', provider.id), /Cannot move an assignment from COMPLETED to EN_ROUTE/);
});

test('markUnfulfilled is reachable only from REQUESTED/MATCHING, and blocks a later cancel', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0810101010' }, 'admin-1');
  const unfulfilled = await h.dispatch.markUnfulfilled(request.id, 'no provider available', 'admin-1');
  assert.equal(unfulfilled.status, 'UNFULFILLED');
  await assert.rejects(() => h.dispatch.cancel(request.id, 'x', 'admin-1'), /Cannot cancel/);
});

test('cancel is blocked once a request is COMPLETED/CANCELLED/UNFULFILLED, allowed before that', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0820202020' }, 'admin-1');
  const cancelled = await h.dispatch.cancel(request.id, 'changed my mind', 'admin-1');
  assert.equal(cancelled.status, 'CANCELLED');
  await assert.rejects(() => h.dispatch.cancel(request.id, 'again', 'admin-1'), /Cannot cancel/);
});

// --- Audit coverage ---

test('every dispatch transition is recorded in the audit log', async () => {
  const h = makeHarness();
  const request = await h.dispatch.createRequest({ domain: 'COMMUNITY', requesterPhone: '0830303030' }, 'admin-1');
  const provider = await verifiedActiveProvider(h, 'COMMUNITY');
  const assignment = await h.dispatch.assign(request.id, provider.id, 'admin-1');
  await h.dispatch.respond(assignment.id, 'ACCEPT', provider.id);
  await h.dispatch.updateProgress(assignment.id, 'COMPLETED', provider.id);

  const actions = h.auditRepo.rows.map((r) => r.action);
  for (const expected of ['SERVICE_REQUEST_CREATED', 'REQUEST_ASSIGNED', 'ASSIGNMENT_ACCEPTED', 'ASSIGNMENT_COMPLETED']) {
    assert.ok(actions.includes(expected), `expected ${expected} in audit log, got ${actions.join(', ')}`);
  }
});

// --- Controller guard wiring ---

test('NetworkDispatchController is namespaced under network/requests, AuthGuard+RolesGuard, every route has @Roles', () => {
  const path = Reflect.getMetadata('path', NetworkDispatchController);
  assert.equal(path, 'network/requests');
  assert.ok(!path.startsWith('public/'));

  const guards = Reflect.getMetadata('__guards__', NetworkDispatchController) || [];
  assert.ok(guards.includes(AuthGuard));
  assert.ok(guards.includes(RolesGuard));

  const proto = NetworkDispatchController.prototype;
  const methodNames = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor' && typeof proto[n] === 'function');
  assert.ok(methodNames.length >= 7);
  for (const name of methodNames) {
    const roles = Reflect.getMetadata('roles', proto[name]);
    assert.ok(Array.isArray(roles) && roles.length > 0, `${name} must declare @Roles(...)`);
    assert.ok(!roles.includes('PASSENGER') && !roles.includes('DRIVER'), `${name} must not be reachable by PASSENGER/DRIVER`);
  }
});
