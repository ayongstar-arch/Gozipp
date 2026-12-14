// Disaster Response — admin surface: role gating, fail-closed safety gate,
// and evidence rules that must hold no matter who calls the service.
const test = require('node:test');
const assert = require('node:assert/strict');

const { DisasterAdminController } = require('../dist/disaster-response/disaster-admin.controller.js');
const { DisasterSafetyGateService } = require('../dist/disaster-response/disaster-safety-gate.service.js');
const { DisasterCapabilityService } = require('../dist/disaster-response/disaster-capability.service.js');
const { DisasterLocationService } = require('../dist/disaster-response/disaster-location.service.js');

const ADMIN_ROLES = [
  'SUPER_ADMIN', 'ADMIN', 'SECURITY', 'FINANCE', 'OPERATIONS',
  'MARKETING', 'SUPPORT', 'SAFETY', 'AUDITOR', 'REGIONAL_ADMIN', 'WIN_LEADER',
];

const rolesOf = (method) =>
  Reflect.getMetadata('roles', DisasterAdminController.prototype[method]) || [];

test('admin disaster routes live under admin/disaster and never accept driver/passenger roles', () => {
  assert.equal(Reflect.getMetadata('path', DisasterAdminController), 'admin/disaster');

  const mutating = [
    'verifyIncident', 'referIncident', 'closeIncident', 'assign',
    'createAlert', 'publishAlert', 'retractAlert',
    'createHazard', 'createShelter', 'updateShelterStatus',
    'upsertCapability', 'revokeCapability',
  ];
  for (const method of mutating) {
    assert.equal(typeof DisasterAdminController.prototype[method], 'function', `${method} must exist`);
    const roles = rolesOf(method);
    assert.ok(roles.length > 0, `${method} must declare roles`);
    for (const role of roles) {
      assert.ok(ADMIN_ROLES.includes(role), `${method} role ${role} must be an admin role`);
      assert.notEqual(role, 'DRIVER');
      assert.notEqual(role, 'PASSENGER');
    }
  }

  // Read-only routes additionally allow AUDITOR/SUPPORT but still no driver/passenger.
  for (const method of ['listIncidents', 'getIncident', 'proposals', 'listAlerts', 'listShelters', 'availableProviders']) {
    const roles = rolesOf(method);
    assert.ok(roles.length > 0, `${method} must declare roles`);
    assert.equal(roles.includes('DRIVER'), false);
    assert.equal(roles.includes('PASSENGER'), false);
  }
});

/**
 * Fake DataSource for the safety gate. Rules are matched in order and the most
 * specific patterns must come first: the area-risk query also contains
 * `FROM public_incident_details WHERE id`, so a naive first-match mock would
 * answer it with the incident row and hide the UNKNOWN case.
 */
function fakeDataSource(overrides = {}) {
  const rules = [
    ['WITH pt AS', [{ total: 1, blocking: 0 }]],
    ['WITH pos AS', [{ has_position: true, total: 1, blocked: 0 }]],
    ['LEFT JOIN public_organizations', [{ status: 'ACTIVE' }]],
    ['public_provider_capabilities', []],
    ['public_provider_availability', [{ status: 'AVAILABLE' }]],
    ['FROM public_providers WHERE id', [{ id: 'p1', status: 'ACTIVE', organization_id: 'o1' }]],
    ['FROM public_incident_details WHERE id', [{ category: 'FLOOD_INFORMATION', priority: 'P4' }]],
  ];
  const resolve = (pattern) => (pattern in overrides ? overrides[pattern] : undefined);
  return {
    async query(sql) {
      for (const [pattern, value] of rules) {
        if (!sql.includes(pattern)) continue;
        const override = resolve(pattern);
        return override !== undefined ? override : value;
      }
      return [];
    },
  };
}

test('safety gate: no evidence means UNKNOWN, and UNKNOWN blocks the assignment', async () => {
  const gate = new DisasterSafetyGateService(
    fakeDataSource({
      'public_provider_availability': [],
      'WITH pt AS': [{ total: 0, blocking: 0 }],
      'WITH pos AS': [],
    }),
  );
  const verdict = await gate.evaluate('i1', 'p1');

  assert.equal(verdict.confirmed, false, 'unknown evidence must not confirm safety');
  assert.ok(verdict.blocking.length > 0, 'blocking reasons must be reported');
  assert.ok(verdict.blocking.some((b) => b.includes('AVAILABILITY')));
  assert.ok(verdict.blocking.some((b) => b.includes('AREA_RISK')));
  assert.ok(verdict.blocking.some((b) => b.includes('ROUTE_ACCESS')));
});

test('safety gate: every check passing confirms the assignment', async () => {
  const gate = new DisasterSafetyGateService(fakeDataSource());
  const verdict = await gate.evaluate('i1', 'p1');
  assert.equal(verdict.confirmed, true);
  assert.deepEqual(verdict.blocking, []);
});

test('capability ACTIVE requires evidence (certificate ref or expiry)', async () => {
  const repo = { manager: { query() { throw new Error('must not reach the database'); } } };
  const providerRepo = { async findOne() { return { id: 'p1' }; } };
  const audit = { async record() {} };
  const service = new DisasterCapabilityService(repo, providerRepo, audit);

  await assert.rejects(
    () => service.upsert('p1', { capability: 'GROUND_TRANSPORT', status: 'ACTIVE' }, 'admin-1'),
    /needs a certificate reference or an expiry date/,
  );
});

test('capability names outside the enum are rejected before touching the database', async () => {
  const repo = { manager: { query() { throw new Error('must not reach the database'); } } };
  const providerRepo = { async findOne() { return { id: 'p1' }; } };
  const audit = { async record() {} };
  const service = new DisasterCapabilityService(repo, providerRepo, audit);

  await assert.rejects(
    () => service.upsert('p1', { capability: 'HELICOPTER' }, 'admin-1'),
    /Unknown capability/,
  );
});

test('shelter status rejects values outside the enum', async () => {
  const repo = { manager: { query() { throw new Error('must not reach the database'); } } };
  const audit = { async record() {} };
  const service = new DisasterLocationService(repo, audit);

  await assert.rejects(
    () => service.updateStatus('s1', 'BURNING', 10, 'admin-1'),
    /Unknown shelter status/,
  );
});
