// GOZIPP Public — Foundation controllers: every network/* route must sit behind
// AuthGuard + RolesGuard, and every route must declare at least one allowed role
// (deny-by-default). Mirrors the metadata-reflection pattern in p0-fixes.test.cjs.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');

const { NetworkOrganizationController } = require('../dist/public-platform/organization.controller.js');
const { NetworkProviderController } = require('../dist/public-platform/provider.controller.js');
const { NetworkServiceCatalogController } = require('../dist/public-platform/service-catalog.controller.js');
const { NetworkServiceAreaController } = require('../dist/public-platform/service-area.controller.js');
const { NetworkAuditController } = require('../dist/public-platform/audit.controller.js');
const { AuthGuard, RolesGuard } = require('../dist/common/guards.js');

const CONTROLLER_ROUTE_PREFIX = {
  [NetworkOrganizationController.name]: 'network/organizations',
  [NetworkProviderController.name]: 'network/providers',
  [NetworkServiceCatalogController.name]: 'network/service-types',
  [NetworkServiceAreaController.name]: 'network/service-areas',
  [NetworkAuditController.name]: 'network/audit',
};

const controllers = [
  NetworkOrganizationController,
  NetworkProviderController,
  NetworkServiceCatalogController,
  NetworkServiceAreaController,
  NetworkAuditController,
];

test('every network/* controller declares the /api/v1/network namespace (no collision with /api/v1/public/track)', () => {
  for (const Controller of controllers) {
    const path = Reflect.getMetadata('path', Controller);
    assert.equal(path, CONTROLLER_ROUTE_PREFIX[Controller.name]);
    assert.ok(!path.startsWith('public/'), `${Controller.name} must not collide with the existing /api/v1/public/* namespace`);
  }
});

test('every network/* controller is class-level guarded by AuthGuard and RolesGuard', () => {
  for (const Controller of controllers) {
    const guards = Reflect.getMetadata('__guards__', Controller) || [];
    assert.ok(guards.includes(AuthGuard), `${Controller.name} must use AuthGuard`);
    assert.ok(guards.includes(RolesGuard), `${Controller.name} must use RolesGuard (deny-by-default)`);
  }
});

test('every route method on every network/* controller declares at least one allowed role', () => {
  const ROLES_KEY = 'roles'; // matches common/decorators.ts SetMetadata key
  for (const Controller of controllers) {
    const proto = Controller.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor' && typeof proto[name] === 'function',
    );
    assert.ok(methodNames.length > 0, `${Controller.name} should expose at least one route method`);
    for (const name of methodNames) {
      const roles = Reflect.getMetadata(ROLES_KEY, proto[name]);
      assert.ok(
        Array.isArray(roles) && roles.length > 0,
        `${Controller.name}.${name} must declare @Roles(...) — deny-by-default means no roles = nobody passes, but an unguarded route is worse than useless`,
      );
    }
  }
});

test('write/approval routes (create, status change, verification review/activate) never allow unprivileged roles', () => {
  const proto = NetworkProviderController.prototype;
  const dangerousMethods = ['register', 'submitVerification', 'reviewVerification', 'activate', 'setStatus'];
  for (const name of dangerousMethods) {
    const roles = Reflect.getMetadata('roles', proto[name]) || [];
    assert.ok(!roles.includes('PASSENGER'), `${name} must not be reachable by PASSENGER`);
    assert.ok(!roles.includes('DRIVER'), `${name} must not be reachable by DRIVER`);
  }
});
