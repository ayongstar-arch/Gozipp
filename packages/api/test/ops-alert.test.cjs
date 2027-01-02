// Chat alerts for staff: right format per chat, no flooding, no private data.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { alertRequest, alertSecurityEvent, noteServerError, sendOpsAlert } = require('../dist/common/ops-alert.js');
const { AuditLogService } = require('../dist/common/audit-log.service.js');

const calls = [];
global.fetch = async (url, init) => { calls.push({ url, text: JSON.parse(init.body).text }); return { ok: true, status: 200 }; };
test.beforeEach(() => { calls.length = 0; process.env.ALERT_WEBHOOK_URL = 'https://hooks.example/x'; });

test('each chat gets the shape it accepts', () => {
  const tg = alertRequest('https://api.telegram.org/botT:K/sendMessage?chat_id=-100', 'hi "x"\n2');
  assert.deepEqual([tg.url, JSON.parse(tg.body)], ['https://api.telegram.org/botT:K/sendMessage', { chat_id: '-100', text: 'hi "x"\n2' }]);
  assert.deepEqual(JSON.parse(alertRequest('https://discord.com/api/webhooks/1/a', 'hi').body), { content: 'hi' });
  assert.deepEqual(JSON.parse(alertRequest('https://notdiscord.com/a', 'hi').body), { text: 'hi' });
});

test('one alert per cooldown, silent without an address, and a broken address never throws', async () => {
  assert.equal(await sendOpsAlert('a', 'x', 0), true);
  assert.equal(await sendOpsAlert('a', 'x', 599_999), false);
  assert.equal(await sendOpsAlert('a', 'x', 600_000), true);
  process.env.ALERT_WEBHOOK_URL = 'not a url';
  assert.equal(await sendOpsAlert('b', 'x', 0), false);
  delete process.env.ALERT_WEBHOOK_URL;
  assert.equal(await sendOpsAlert('c', 'x', 0), false);
  assert.equal(calls.length, 2);
});

test('ten server errors in five minutes alert; scattered ones and 503 do not', () => {
  for (let i = 0; i < 30; i++) noteServerError(500, i * 60_000);
  for (let i = 0; i < 30; i++) noteServerError(503, 9e6);
  assert.equal(calls.length, 0);
  for (let i = 0; i < 12; i++) noteServerError(500, 1e7 + i);
  assert.equal(calls.length, 1);
});

test('the audit trail raises the alert, without personal details', async () => {
  const audit = new AuditLogService({ create: (d) => d, save: async (d) => d });
  const who = { actorId: 'staff-77', metadata: { phone: '0812345678' }, ipAddress: '203.0.113.5' };
  await audit.log({ ...who, action: 'ADMIN_LOGIN_LOCKED' });
  await audit.log({ ...who, action: 'CONFIG_CHANGED', resourceType: 'BANK_RECEIVING_ACCOUNT' });
  await audit.log({ ...who, action: 'CONFIG_CHANGED', resourceType: 'PASS_PACKAGE' });
  await audit.log({ ...who, action: 'WALLET_ADJUSTMENT' });
  await audit.logAdminAction({ ...who, actorRole: 'SUPER_ADMIN', action: 'ROLE_CHANGED', resourceType: 'ADMIN', resourceId: '1' });
  assert.equal(calls.length, 3);
  for (const c of calls) assert.doesNotMatch(c.text, /staff-77|0812345678|203\.0/);
});
