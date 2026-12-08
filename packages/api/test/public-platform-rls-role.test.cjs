// TenantRlsService must switch to the non-bypass RLS role inside each tenant transaction,
// because Postgres skips RLS for superusers (the app DB user in docker-compose).
const test = require('node:test');
const assert = require('node:assert/strict');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');

const ORG = '11111111-2222-3333-4444-555555555555';

function fakeDataSource(roleOk) {
  const log = [];
  return {
    log,
    async query(sql) { log.push(sql); if (/pg_roles/.test(sql)) return [{ ok: roleOk }]; return []; },
    createQueryRunner() {
      return {
        manager: { tag: 'mgr' },
        async connect() {}, async startTransaction() { log.push('BEGIN'); },
        async query(sql) { log.push(sql); return []; },
        async commitTransaction() { log.push('COMMIT'); }, async rollbackTransaction() { log.push('ROLLBACK'); },
        async release() {},
      };
    },
  };
}

test('switches to the RLS role inside the tenant transaction when available', async () => {
  delete process.env.NETWORK_RLS_ENFORCE;
  const ds = fakeDataSource(true);
  const svc = new TenantRlsService(ds);
  const out = await svc.runInTenantTx(ORG, async (mgr) => mgr.tag);
  assert.equal(out, 'mgr');
  const i = ds.log.indexOf('SET LOCAL ROLE gozipp_public_rls');
  assert.ok(i > ds.log.indexOf('BEGIN') && i < ds.log.indexOf('COMMIT'), ds.log.join(' | '));
  // role check is cached: a second transaction does not re-query pg_roles
  await svc.runInTenantTx(ORG, async () => null);
  assert.equal(ds.log.filter((l) => /pg_roles/.test(l)).length, 1);
});

test('falls back to explicit filters (no SET ROLE) when the role is unavailable', async () => {
  delete process.env.NETWORK_RLS_ENFORCE;
  const ds = fakeDataSource(false);
  await new TenantRlsService(ds).runInTenantTx(ORG, async () => null);
  assert.ok(!ds.log.some((l) => /SET LOCAL ROLE/.test(l)));
});

test('NETWORK_RLS_ENFORCE=strict refuses tenant queries when the role is unavailable', async () => {
  process.env.NETWORK_RLS_ENFORCE = 'strict';
  try {
    const ds = fakeDataSource(false);
    let ran = false;
    await assert.rejects(() => new TenantRlsService(ds).runInTenantTx(ORG, async () => { ran = true; }), /strict/);
    assert.equal(ran, false);
    assert.ok(ds.log.includes('ROLLBACK'));
  } finally {
    delete process.env.NETWORK_RLS_ENFORCE;
  }
});
