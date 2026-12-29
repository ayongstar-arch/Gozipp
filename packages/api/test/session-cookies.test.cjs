// Staff and passengers signed in side by side in one browser: both cookies reach every GOZIPP site.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { sessionCookie, sessionKind, setAuthCookies, clearAuthCookies } = require('../dist/common/cookie.util.js');
const { AuthGuard } = require('../dist/common/guards.js');
const { CsrfOriginGuard } = require('../dist/common/csrf-origin.guard.js');

const cookies = { access_token: 'pax', refresh_token: 'pax-r', admin_access_token: 'staff', admin_refresh_token: 'staff-r' };
const ADMIN = 'https://admin.gozipp.app';
const WEB = 'https://gozipp.app';

test('each site gets its own session', () => {
  assert.equal(sessionCookie({ cookies, headers: { origin: ADMIN }, url: '/api/v1/auth/refresh' }, 'refresh'), 'staff-r');
  assert.equal(sessionCookie({ cookies, headers: { referer: `${ADMIN}/admin` }, url: '/api/v1/upload/file/a/b' }), 'staff');
  assert.equal(sessionCookie({ cookies, headers: {}, originalUrl: '/api/v1/admin/queue?x=1' }), 'staff');
  assert.equal(sessionCookie({ cookies, headers: { origin: WEB }, url: '/api/v1/auth/refresh' }, 'refresh'), 'pax-r');
  assert.equal(sessionCookie({ cookies, headers: {}, url: '/api/v1/passenger/me' }), 'pax');
  assert.equal(sessionKind({ headers: { origin: 'https://admin.gozipp.app.evil.example' }, url: '/x' }), 'app');
  assert.equal(sessionKind({ headers: {}, url: '/api/v1/administer' }), 'app');
});

test('one session never stands in for the other', () => {
  assert.equal(sessionCookie({ cookies: { access_token: 'pax' }, headers: { origin: ADMIN }, url: '/api/v1/admin/queue' }), undefined);
  assert.equal(sessionCookie({ cookies: { admin_access_token: 'staff' }, headers: { origin: WEB }, url: '/api/v1/passenger/me' }), undefined);
});

test('signing in or out of one leaves the other alone', () => {
  const touched = [];
  const res = { cookie: (n) => touched.push(n), clearCookie: (n) => touched.push(n) };
  setAuthCookies(res, 'a', 'r', 'admin'); clearAuthCookies(res, 'admin');
  assert.ok(touched.length === 4 && touched.every((n) => n.startsWith('admin_')));
  touched.length = 0;
  setAuthCookies(res, 'a', 'r'); clearAuthCookies(res);
  assert.deepEqual([...new Set(touched)], ['access_token', 'refresh_token']);
});

test('the API guard verifies the right token, and staff cookies are covered by the CSRF check', async () => {
  const seen = [];
  const guard = new AuthGuard({ verifyAsync: async (t) => { seen.push(t); return { sub: '1', role: 'PASSENGER' }; } });
  const ctx = (req) => ({ getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }) });
  await guard.canActivate(ctx({ cookies, headers: { origin: ADMIN }, url: '/api/v1/admin/queue' }));
  await guard.canActivate(ctx({ cookies, headers: { origin: WEB }, url: '/api/v1/passenger/me' }));
  assert.deepEqual(seen, ['staff', 'pax']);
  assert.throws(() => new CsrfOriginGuard().canActivate(ctx({ method: 'POST', url: '/api/v1/admin/x', cookies: { admin_access_token: 's' }, headers: { origin: 'https://evil.example' } })));
});
