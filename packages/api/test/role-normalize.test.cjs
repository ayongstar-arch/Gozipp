// Role names: legacy SUPER / SUPERADMIN behave as SUPER_ADMIN; other roles unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRole } = require('../dist/common/role-normalize.js');
const { AuthGuard, RolesGuard } = require('../dist/common/guards.js');

test('normalizeRole maps only the legacy aliases', () => {
  assert.equal(normalizeRole('SUPERADMIN'), 'SUPER_ADMIN');
  assert.equal(normalizeRole('SUPER'), 'SUPER_ADMIN');
  assert.equal(normalizeRole('FINANCE'), 'FINANCE');
  assert.equal(normalizeRole('mfa_pending'), 'mfa_pending');
});

test('old SUPERADMIN token is treated as SUPER_ADMIN by the guards', async () => {
  const req = { cookies: {}, headers: { authorization: 'Bearer x' } };
  const ctx = { switchToHttp: () => ({ getRequest: () => req }), getHandler() {}, getClass() {} };
  await new AuthGuard({ verifyAsync: async () => ({ sub: 'a1', role: 'SUPERADMIN' }) }).canActivate(ctx);
  assert.equal(req.user.role, 'SUPER_ADMIN');
  assert.equal(new RolesGuard({ getAllAndOverride: () => ['FINANCE'] }).canActivate(ctx), true);
});
