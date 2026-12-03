// GOZIPP Public — TRANSIT Phase 1 (Stage 1 blueprint, section 7): read-only route/stop
// information. No new request flow, no new entity, no new route — TRANSIT is already a
// valid SERVICE_DOMAINS value, so this confirms the existing Service Catalog and Service
// Area Foundation services (built in Stage 2) fully support it end to end, unmodified.
const test = require('node:test');
const assert = require('node:assert/strict');

const { ServiceCatalogService } = require('../dist/public-platform/service-catalog.service.js');
const { ServiceAreaService } = require('../dist/public-platform/service-area.service.js');
const { PublicAuditService } = require('../dist/public-platform/public-audit.service.js');
const { NetworkServiceCatalogController } = require('../dist/public-platform/service-catalog.controller.js');
const { NetworkServiceAreaController } = require('../dist/public-platform/service-area.controller.js');
const { DispatchService } = require('../dist/public-platform/dispatch.service.js');
const { AuthGuard, RolesGuard } = require('../dist/common/guards.js');

require('reflect-metadata');

let seq = 0;
const uuid = () => `id-${++seq}`;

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
    async findOne({ where }) {
      return rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null;
    },
    async find(opts = {}) {
      let out = rows;
      if (opts.where) out = out.filter((r) => Object.entries(opts.where).every(([k, v]) => r[k] === v));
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

test('ServiceCatalogService already accepts domain=TRANSIT with no code change (fixed-route entries)', async () => {
  const repo = fakeRepo();
  const audit = new PublicAuditService(fakeRepo());
  const catalog = new ServiceCatalogService(repo, audit);

  const route = await catalog.create(
    { domain: 'TRANSIT', code: 'TRANSIT-ROUTE-1', nameTh: 'สาย 1 สถานีกลาง-ตลาด', nameEn: 'Route 1: Central Station - Market' },
    'admin-1',
  );
  assert.equal(route.domain, 'TRANSIT');
  assert.equal(route.is_active, true);

  const listed = await catalog.list({ domain: 'TRANSIT' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].code, 'TRANSIT-ROUTE-1');
});

test('ServiceAreaService already covers a transit stop/zone with no code change', async () => {
  const areaRepo = fakeRepo();
  const orgRepo = fakeRepo();
  const audit = new PublicAuditService(fakeRepo());
  const areas = new ServiceAreaService(areaRepo, orgRepo, audit);

  const stop = await areas.create({ name: 'Central Station stop', centerLat: 13.7469, centerLng: 100.5349, radiusM: 300 }, 'admin-1');
  assert.equal(stop.is_active, true);

  const hits = await areas.findContaining(13.7469, 100.5349);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Central Station stop');
});

test('TRANSIT has no entry point into DispatchService — createRequest still rejects it (Phase 1 stays read-only)', async () => {
  const dispatch = new DispatchService(fakeRepo(), fakeRepo(), fakeRepo(), fakeRepo(), { isActiveMember: async () => false }, new PublicAuditService(fakeRepo()));
  await assert.rejects(() => dispatch.createRequest({ domain: 'TRANSIT', requesterPhone: '0811111111' }, 'admin-1'), /not a supported dispatch domain/);
});

test('Service Catalog and Service Area controllers managing TRANSIT data stay admin-only — no public/unauthenticated route exists for this phase', () => {
  for (const Controller of [NetworkServiceCatalogController, NetworkServiceAreaController]) {
    const guards = Reflect.getMetadata('__guards__', Controller) || [];
    assert.ok(guards.includes(AuthGuard) && guards.includes(RolesGuard), `${Controller.name} must stay behind AuthGuard+RolesGuard`);
    const path = Reflect.getMetadata('path', Controller);
    assert.ok(!path.startsWith('public/'), `${Controller.name} must not collide with /api/v1/public/*`);
  }
});
