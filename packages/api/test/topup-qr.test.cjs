// Top-up QR safety: money may only ever be directed to the configured GOZIPP account.
process.env.PASSENGER_PASS_ENABLED = 'false'; // points top-ups exist only in the fallback mode
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { validateSync } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { CreateTopupIntentDto } = require('../dist/dtos.js');
const { CreditService } = require('../dist/credit.service.js');
const { crc16, normalizePromptPayId, promptPayPayload } = require('../dist/payments/promptpay.js');

function service(env) {
  const s = Object.create(CreditService.prototype);
  const queries = [];
  Object.assign(s, {
    queries,
    logger: { log() {}, warn() {}, error() {} },
    configService: { get: (k) => env[k] },
    promotionService: { evaluateTopup: () => ({ bonus: 0 }) },
    dataSource: { query: async (sql) => { queries.push(sql); return []; } },
    txSecret: 'test-secret',
    paymentProvider: 'PROMPTPAY',
  });
  return s;
}

function withEnv(vars, fn) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
}

test('CRC matches the CRC-16/CCITT-FALSE check value and payload fields are correct', () => {
  assert.equal(crc16('123456789'), '29B1');
  const body = '00020101021229370016A000000677010111011300668999999995802TH5303764540550.006304';
  assert.equal(promptPayPayload('0899999999', 50), body + crc16(body));
});

test('PROMPTPAY_ID accepts real formats and rejects empty, malformed and sample values', () => {
  assert.equal(normalizePromptPayId('089-999-9999'), '0899999999');
  assert.equal(normalizePromptPayId('0105500000000'), '0105500000000');
  assert.equal(normalizePromptPayId('004999000288505'), '004999000288505');
  for (const bad of [undefined, '', 'abc', '08999', '0812345678', '081-234-5678']) assert.equal(normalizePromptPayId(bad), null);
});

for (const id of [undefined, '0812345678', 'oops']) {
  test(`top-up is refused and nothing is recorded when PROMPTPAY_ID is ${id}`, () =>
    withEnv({ PAYMENT_PROVIDER: 'NONE' }, async () => {
      const s = service({ PROMPTPAY_ID: id });
      await assert.rejects(s.requestTopup('p1', { packageId: 'P100' }), (e) => e.getStatus() === 503);
      assert.deepEqual(s.queries.filter((q) => !/^\s*SELECT/i.test(q)), []); // it may look up the receiving account, never write
    }));
}

test('direct PromptPay returns a locally generated QR', () =>
  withEnv({ PAYMENT_PROVIDER: 'NONE' }, async () => {
    const res = await service({ PROMPTPAY_ID: '0899999999' }).requestTopup('p1', { packageId: 'P100' });
    assert.match(res.qrImageUrl, /^data:image\/png;base64,/);
    assert.equal(res.status, 'PENDING');
  }));

test('Omise: returns the charge QR, and fails the top-up when the charge has none', () =>
  withEnv({ PAYMENT_PROVIDER: 'OMISE', OMISE_SECRET_KEY: 'skey_test_x' }, async () => {
    const realFetch = global.fetch;
    const charge = (uri) => async () => ({ ok: true, json: async () => ({ id: 'chrg_1', object: 'charge', source: { scannable_code: { image: { download_uri: uri } } } }) });
    try {
      global.fetch = charge('https://api.omise.co/qr.svg');
      assert.equal((await service({}).requestTopup('p1', { packageId: 'P100' })).qrImageUrl, 'https://api.omise.co/qr.svg');
      global.fetch = charge(undefined);
      const s = service({ PROMPTPAY_ID: '0899999999' });
      await assert.rejects(s.requestTopup('p1', { packageId: 'P100' }), (e) => e.getStatus() === 503);
      assert.ok(s.queries.some((q) => q.includes("'FAILED'")));
    } finally { global.fetch = realFetch; }
  }));

test('the client picks a package; it cannot set the amount or an unknown package', async () => {
  const errs = (o) => validateSync(plainToInstance(CreateTopupIntentDto, o), { whitelist: true, forbidNonWhitelisted: true }).length;
  assert.equal(errs({ packageId: 'P300', paymentMethod: 'PROMPTPAY' }), 0);
  assert.ok(errs({ packageId: 'P300', amount: 1 }));
  assert.ok(errs({ packageId: 'P1' }));
  assert.ok(errs({}));
  await assert.rejects(service({ PROMPTPAY_ID: '0899999999' }).requestTopup('p1', { packageId: 'P1' }), (e) => e.getStatus() === 400);
});

test('reconcile credits a paid charge whose webhook was lost, fails an expired one, and survives errors', () =>
  withEnv({ PAYMENT_PROVIDER: 'OMISE', OMISE_SECRET_KEY: 'skey_test_x' }, async () => {
    const realFetch = global.fetch;
    const s = service({});
    const failed = [];
    const credited = [];
    const pushed = [];
    const rows = ['bad', 'paid', 'expired', 'open'].map((k) => ({ payment_ref: `TP-${k}`, provider_payload: { chargeId: `chrg_${k}` } }));
    s.dataSource.query = async (sql, params) => {
      if (sql.startsWith('SELECT payment_ref, provider_payload')) return rows;
      if (sql.includes("'FAILED'")) failed.push(params[0]);
      return [];
    };
    s.dataSource.createQueryRunner = () => ({
      connect: async () => {}, startTransaction: async () => {}, commitTransaction: async () => {}, rollbackTransaction: async () => {}, release: async () => {},
      query: async (_sql, params) => [{ status: 'PENDING', amount_baht: '100.00', bonus_points: '10', passenger_id: 'p1', provider_payload: { chargeId: params[0].replace('TP-', 'chrg_') } }],
    });
    s.creditWalletFromPayment = async (_q, passengerId, amount, bonus, ref) => { credited.push([passengerId, ref]); return amount + bonus; };
    s.passengerPush = { notifyTopupConfirmed: async (...a) => { pushed.push(a); throw new Error('push down'); } };
    global.fetch = async (url) => {
      const k = String(url).split('chrg_')[1];
      if (k === 'bad') throw new Error('network');
      return { ok: true, json: async () => ({ id: `chrg_${k}`, object: 'charge', amount: 10000, currency: 'thb', status: { paid: 'successful', expired: 'expired', open: 'pending' }[k], paid: k === 'paid', metadata: { payment_ref: `TP-${k}` } }) };
    };
    try {
      assert.deepEqual(await s.reconcilePendingPayments(), { checked: 4, settled: 1 });
      assert.deepEqual(credited, [['p1', 'TP-paid']]);
      assert.deepEqual(failed, ['TP-expired']);
      assert.deepEqual(pushed, [['p1', 'TP-paid', 110]]);
    } finally { global.fetch = realFetch; }
  }));
