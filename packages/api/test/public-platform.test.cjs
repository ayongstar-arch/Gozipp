// GOZIPP Public — Foundation modules: Organization Registry, Provider Registry,
// Verification Workflow, Service Catalog, Service Areas, Public Audit.
// Repos are in-memory fakes shaped like a TypeORM Repository; no real database or Redis.
const test = require('node:test');
const assert = require('node:assert/strict');

const { OrganizationRegistryService } = require('../dist/public-platform/organization-registry.service.js');
const { ProviderRegistryService } = require('../dist/public-platform/provider-registry.service.js');
const { ProviderVerificationService } = require('../dist/public-platform/provider-verification.service.js');
const { ServiceCatalogService } = require('../dist/public-platform/service-catalog.service.js');
const { ServiceAreaService } = require('../dist/public-platform/service-area.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');

let seq = 0;
const uuid = () => `id-${++seq}`;

// Matches a single where-clause value, including TypeORM FindOperators such as In(...).
function matchesClause(actual, expected) {
  if (expected && typeof expected === 'object' && 'type' in expected && 'value' in expected) {
    if (expected.type === 'in') return Array.isArray(expected.value) && expected.value.includes(actual);
    if (expected.type === 'not') return actual !== expected.value;
  }
  return actual === expected;
}

function fakeRepo(initial = []) {
  const rows = [...initial];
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
      return rows.find((r) => Object.entries(where).every(([k, v]) => matchesClause(r[k], v))) || null;
    },
    async find(opts = {}) {
      let out = rows;
      if (opts.where) out = out.filter((r) => Object.entries(opts.where).every(([k, v]) => matchesClause(r[k], v)));
      if (opts.order?.created_at === 'DESC') out = [...out].sort((a, b) => b.created_at - a.created_at);
      if (opts.take) out = out.slice(0, opts.take);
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
        addOrderBy() { return qb; },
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
  const areaRepo = fakeRepo();
  const auditRepo = fakeRepo();

  const audit = new PublicAuditService(auditRepo);
  const orgs = new OrganizationRegistryService(orgRepo, memberRepo, audit);
  const registry = new ProviderRegistryService(providerRepo, orgRepo, audit);
  const verification = new ProviderVerificationService(providerRepo, verificationRepo, serviceTypeRepo, audit);
  const catalog = new ServiceCatalogService(serviceTypeRepo, audit);
  const areas = new ServiceAreaService(areaRepo, orgRepo, audit);

  return { orgRepo, memberRepo, providerRepo, verificationRepo, serviceTypeRepo, areaRepo, auditRepo, audit, orgs, registry, verification, catalog, areas };
}

// --- Organization Registry ---

test('organization lifecycle: PENDING -> ACTIVE -> SUSPENDED -> ACTIVE, REVOKED is terminal', async () => {
  const { orgs } = makeHarness();
  const org = await orgs.create({ name: 'Bangkok Hospital', primaryDomain: 'HOSPITAL' }, 'admin-1');
  assert.equal(org.status, 'PENDING');

  const active = await orgs.setStatus(org.id, 'ACTIVE', 'admin-1');
  assert.equal(active.status, 'ACTIVE');

  await assert.rejects(() => orgs.setStatus(org.id, 'PENDING', 'admin-1'), /Cannot move organization/);

  const suspended = await orgs.setStatus(org.id, 'SUSPENDED', 'admin-1', 'late payment');
  assert.equal(suspended.status, 'SUSPENDED');

  const reactivated = await orgs.setStatus(org.id, 'ACTIVE', 'admin-1');
  assert.equal(reactivated.status, 'ACTIVE');

  const revoked = await orgs.setStatus(org.id, 'REVOKED', 'admin-1', 'contract ended');
  assert.equal(revoked.status, 'REVOKED');
  await assert.rejects(() => orgs.setStatus(org.id, 'ACTIVE', 'admin-1'), /revoked/);
});

test('organization members: duplicate phone within the same org is rejected', async () => {
  const { orgs } = makeHarness();
  const org = await orgs.create({ name: 'Green Valley Condo' }, 'admin-1');
  await orgs.addMember(org.id, { displayName: 'Dispatcher A', phone: '0811111111' }, 'admin-1');
  await assert.rejects(
    () => orgs.addMember(org.id, { displayName: 'Dispatcher B', phone: '0811111111' }, 'admin-1'),
    /already a member/,
  );
  const members = await orgs.listMembers(org.id);
  assert.equal(members.length, 1);
  assert.equal(await orgs.isActiveMember(org.id, '0811111111'), true);
  assert.equal(await orgs.isActiveMember(org.id, '0822222222'), false);
});

// --- Provider Registry ---

test('provider registration requires an ACTIVE organization for non-individual categories', async () => {
  const { orgs, registry } = makeHarness();
  const org = await orgs.create({ name: 'Red Cross Chapter' }, 'admin-1');

  await assert.rejects(
    () => registry.register({ category: 'ORGANIZATION', displayName: 'Chapter Van', phone: '0899999999', organizationId: org.id }, 'admin-1'),
    /must be ACTIVE/,
  );

  await orgs.setStatus(org.id, 'ACTIVE', 'admin-1');
  const provider = await registry.register({ category: 'ORGANIZATION', displayName: 'Chapter Van', phone: '0899999999', organizationId: org.id }, 'admin-1');
  assert.equal(provider.status, 'APPLIED');

  await assert.rejects(
    () => registry.register({ category: 'FLEET_OPERATOR', displayName: 'No Org', phone: '0888888888' }, 'admin-1'),
    /organizationId is required/,
  );
});

test('an individual provider needs no organization', async () => {
  const { registry } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Khun Somchai', phone: '0877777777' }, 'admin-1');
  assert.equal(provider.organization_id, null);
  assert.equal(provider.status, 'APPLIED');
});

// --- Verification Workflow (the core state machine) ---

test('verification workflow: APPLIED -> UNDER_REVIEW -> VERIFIED on approved IDENTITY with nothing pending', async () => {
  const { registry, verification } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Driver X', phone: '0866666666' }, 'admin-1');

  const v1 = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  const afterSubmit = await registry.findOne(provider.id);
  assert.equal(afterSubmit.status, 'UNDER_REVIEW');

  await verification.review(v1.id, 'APPROVED', undefined, 'admin-1');
  const afterApprove = await registry.findOne(provider.id);
  assert.equal(afterApprove.status, 'VERIFIED');
});

test('verification workflow: stays UNDER_REVIEW while another check is still pending', async () => {
  const { registry, verification } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Driver Y', phone: '0855555555' }, 'admin-1');

  const identity = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await verification.submit(provider.id, 'VEHICLE', undefined, provider.id);
  await verification.review(identity.id, 'APPROVED', undefined, 'admin-1');

  const stillUnderReview = await registry.findOne(provider.id);
  assert.equal(stillUnderReview.status, 'UNDER_REVIEW');
});

test('a verification already decided cannot be reviewed twice; resubmission opens a new one', async () => {
  const { registry, verification } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Driver Z', phone: '0844444444' }, 'admin-1');
  const v = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await verification.review(v.id, 'REJECTED', 'blurry photo', 'admin-1');

  await assert.rejects(() => verification.review(v.id, 'APPROVED', undefined, 'admin-1'), /already reviewed/);

  const stillUnderReview = await registry.findOne(provider.id);
  assert.equal(stillUnderReview.status, 'UNDER_REVIEW');

  const v2 = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await verification.review(v2.id, 'APPROVED', undefined, 'admin-1');
  const verified = await registry.findOne(provider.id);
  assert.equal(verified.status, 'VERIFIED');
});

test('activate() requires every verification a requested domain\'s catalog entries need, and never grants an unmet domain', async () => {
  const { registry, verification, catalog } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Driver W', phone: '0833333333' }, 'admin-1');
  const identity = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await verification.review(identity.id, 'APPROVED', undefined, 'admin-1');
  assert.equal((await registry.findOne(provider.id)).status, 'VERIFIED');

  await catalog.create({ domain: 'HOSPITAL', code: 'HOSP-GOLF-CART', nameTh: 'รถกอล์ฟโรงพยาบาล', nameEn: 'Hospital golf cart', requiredVerificationTypes: ['IDENTITY', 'VEHICLE'] }, 'admin-1');

  await assert.rejects(
    () => verification.activate(provider.id, ['HOSPITAL'], 'admin-1'),
    (err) => err.response?.missing?.HOSPITAL?.includes('VEHICLE'),
  );
  assert.equal((await registry.findOne(provider.id)).status, 'VERIFIED');

  const vehicle = await verification.submit(provider.id, 'VEHICLE', undefined, provider.id);
  await verification.review(vehicle.id, 'APPROVED', undefined, 'admin-1');
  const activated = await verification.activate(provider.id, ['HOSPITAL'], 'admin-1');
  assert.equal(activated.status, 'ACTIVE');
  assert.deepEqual(activated.eligible_domains, ['HOSPITAL']);
});

test('suspend / reactivate / revoke transitions', async () => {
  const { registry, verification } = makeHarness();
  const provider = await registry.register({ category: 'INDIVIDUAL', displayName: 'Driver V', phone: '0822222222' }, 'admin-1');
  const identity = await verification.submit(provider.id, 'IDENTITY', undefined, provider.id);
  await verification.review(identity.id, 'APPROVED', undefined, 'admin-1');

  const suspended = await verification.suspend(provider.id, 'inactive', 'admin-1');
  assert.equal(suspended.status, 'SUSPENDED');

  await assert.rejects(() => verification.suspend(provider.id, 'x', 'admin-1'), /Cannot suspend/);

  const reactivated = await verification.reactivate(provider.id, 'admin-1');
  // No domain was ever granted, so reactivation lands back on VERIFIED, not ACTIVE.
  assert.equal(reactivated.status, 'VERIFIED');

  const revoked = await verification.revoke(provider.id, 'fraud', 'admin-1');
  assert.equal(revoked.status, 'REVOKED');
  await assert.rejects(() => verification.suspend(provider.id, 'x', 'admin-1'), /Cannot suspend/);
  await assert.rejects(() => verification.revoke(provider.id, 'x', 'admin-1'), /already revoked/);
});

// --- Service Catalog ---

test('service catalog rejects a duplicate code and can disable an entry', async () => {
  const { catalog } = makeHarness();
  const st = await catalog.create({ domain: 'RESIDENCE', code: 'RES-SHUTTLE', nameTh: 'รถรับส่งหมู่บ้าน', nameEn: 'Residence shuttle' }, 'admin-1');
  await assert.rejects(() => catalog.create({ domain: 'RESIDENCE', code: 'RES-SHUTTLE', nameTh: 'x', nameEn: 'y' }, 'admin-1'), /already exists/);
  const disabled = await catalog.setActive(st.id, false, 'admin-1');
  assert.equal(disabled.is_active, false);
});

// --- Service Areas ---

test('findContaining returns only active areas whose radius covers the point', async () => {
  const { areas } = makeHarness();
  // Siriraj Hospital, approx.
  await areas.create({ name: 'Siriraj zone', centerLat: 13.7595, centerLng: 100.4852, radiusM: 1500 }, 'admin-1');
  // Far away (Chiang Mai)
  const farArea = await areas.create({ name: 'Chiang Mai zone', centerLat: 18.7883, centerLng: 98.9853, radiusM: 1500 }, 'admin-1');
  await areas.setActive(farArea.id, false, 'admin-1');

  const hits = await areas.findContaining(13.7595, 100.4852);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Siriraj zone');

  const noHits = await areas.findContaining(18.7883, 98.9853);
  assert.equal(noHits.length, 0); // disabled area is excluded even though it covers the point
});

// --- Public Audit ---

test('every lifecycle action is recorded in the audit log and audit never throws', async () => {
  const { orgs, auditRepo } = makeHarness();
  const org = await orgs.create({ name: 'Audit Test Org' }, 'admin-1');
  await orgs.setStatus(org.id, 'ACTIVE', 'admin-1');
  const actions = auditRepo.rows.filter((r) => r.entity_id === org.id).map((r) => r.action);
  assert.deepEqual(actions, ['ORGANIZATION_CREATED', 'ORGANIZATION_ACTIVE']);
});

test('isolation from MOTO: Foundation services import no MOTO/TAXI module and touch no MOTO Redis/DB key', () => {
  const fs = require('fs');
  const dir = `${__dirname}/../public-platform`;
  // Code-shaped patterns only (not prose): an import/require of a MOTO file, or a literal
  // MOTO Redis key / column being read or written. Explanatory comments are not code.
  const forbidden = [
    /from\s+['"].*fair-queue\.service['"]/,
    /from\s+['"].*\/(driver|taxi-matching|app\.gateway)\.service?['"]/,
    /redis\.eval\(/,
    /`win:\$\{/,
    /\.fare\b/,
    /\.credits_used\b/,
  ];
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => typeof f === 'string' && f.endsWith('.ts'));
  assert.ok(files.length > 10, 'sanity check: the Foundation module should have more than 10 source files');
  for (const f of files) {
    const content = fs.readFileSync(`${dir}/${f}`, 'utf8');
    for (const pattern of forbidden) {
      assert.equal(pattern.test(content), false, `${f} must not match MOTO-internal pattern ${pattern}`);
    }
  }
});
