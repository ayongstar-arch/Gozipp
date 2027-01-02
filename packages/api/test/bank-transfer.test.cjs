// GOZIPP Pass paid into our own bank account with a slip. The database tests run only against a throwaway, empty
// PostgreSQL given in BANK_TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('reflect-metadata');
const { validateSync } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const dtos = require('../dist/dtos.js');
const { CreditService } = require('../dist/credit.service.js');
const { PassengerPassService } = require('../dist/passenger-pass.service.js');
const { BankTransferService } = require('../dist/bank-transfer.service.js');
const { AdminBankTransferController, PassengerBankTransferController } = require('../dist/bank-transfer.controller.js');
const { UploadController } = require('../dist/common/upload.controller.js');
const { DatabaseMigrationService } = require('../dist/database/database-migration.service.js');
const { normalizeBankRef } = require('../dist/payments/bank-account.js');
const { promptPayPayload } = require('../dist/payments/promptpay.js');
const { readSlipQr, pixelCount } = require('../dist/payments/slip-qr.js');
const { slipVerify, trueMoneySlipVerify } = require('promptparse/generate');
const QRCode = require('qrcode');
const { checkTransferTime } = require('../dist/payments/slip-time.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const DB = process.env.BANK_TEST_DATABASE_URL;
const db = (name, fn) => test(name, { skip: DB ? false : 'BANK_TEST_DATABASE_URL not set' }, fn);
for (const k of ['PAYMENT_PROVIDER', 'STRIPE_SECRET_KEY', 'OMISE_SECRET_KEY', 'PROMPTPAY_ID']) delete process.env[k];
process.env.PASSENGER_PASS_ENABLED = 'true';
const status = (code, re = /./) => (e) => e.getStatus?.() === code && re.test(e.message);

const qrPng = (text) => QRCode.toBuffer(text, { width: 400 });
const slipQr = (transRef, sendingBank = '004') => qrPng(slipVerify({ sendingBank, transRef }));

// --- no database ---
test('a slip QR gives the bank and the reference, without using the network', async () => {
  const realFetch = global.fetch;
  global.fetch = () => { throw new Error('network'); };
  try {
    assert.deepEqual(await readSlipQr(await slipQr('016275104552BTF04123')), { kind: 'SLIP', sendingBank: '004', transRef: '016275104552BTF04123' });
  } finally { global.fetch = realFetch; }
  const tm = trueMoneySlipVerify({ eventType: 'P2P', transactionId: '50001234567890', date: '02012027' });
  assert.deepEqual(await readSlipQr(await qrPng(tm)), { kind: 'SLIP', sendingBank: 'TMN', transRef: '50001234567890' });
  const good = slipVerify({ sendingBank: '004', transRef: '016275104552BTF04123' });
  const broken = good.replace('BTF04123', 'BTF04124'); // checksum no longer fits
  assert.equal((await readSlipQr(await qrPng(broken))).kind, 'OTHER');
  assert.equal((await readSlipQr(await qrPng(promptPayPayload('0898765432', 99)))).kind, 'PAYMENT');
  assert.equal((await readSlipQr(await qrPng('https://example.com'))).kind, 'OTHER');
});

test('the time inside a reference number is compared with the purchase; unknown banks are not judged', () => {
  const at = (s) => new Date(`${s}+07:00`);
  const check = (bank, ref, bought, attached = bought) => checkTransferTime(bank, ref, at(bought), at(attached));
  // one layout per bank, as printed on slips, for a transfer on 29 December 2026 at 21:06
  const refs = { '002': '2026122921060000000000000', '004': '016363210600000000', '022': '26122921060000000000', '069': '0692026122921060000' };
  for (const [bank, ref] of Object.entries(refs)) {
    const good = check(bank, ref, '2026-12-29T21:04:00', '2026-12-29T21:08:00');
    assert.deepEqual([good.time.from.toISOString(), good.warning], ['2026-12-29T14:06:00.000Z', null], bank);
    assert.equal(check(bank, ref, '2026-12-29T21:10:00').warning, null, bank); // within the slack
    assert.equal(check(bank, ref, '2026-12-29T21:30:00').warning, 'BEFORE_PURCHASE', bank);
    assert.equal(check(bank, ref, '2026-12-29T20:00:00', '2026-12-29T20:30:00').warning, 'FUTURE', bank);
    assert.equal(check(bank, 'ABCDEFGHIJKLMNOP', '2026-12-29T21:04:00').warning, 'FORMAT', bank);
  }
  // only a date: any time that day fits, the day before does not
  assert.equal(check('014', '20261229abcDEF', '2026-12-29T23:50:00').warning, null);
  assert.equal(check('014', '20261228abcDEF', '2026-12-29T00:10:00').warning, 'BEFORE_PURCHASE');
  // around new year the single year digit still finds the right year
  assert.equal(check('004', '016365235900000000', '2026-12-31T23:58:00', '2027-01-01T00:02:00').warning, null);
  assert.equal(check('004', '017001000100000000', '2026-12-31T23:59:00', '2027-01-01T00:02:00').warning, null);
  for (const [bank, ref] of [['002', '2026023010000000'], ['002', '2026122925000000'], ['004', '016366100000000000'], ['022', '2613011000000000']]) {
    assert.equal(check(bank, ref, '2026-12-29T21:04:00').warning, 'FORMAT', ref);
  }
  assert.deepEqual(check('006', 'ANYTHING12345', '2026-12-29T21:04:00'), { time: null, warning: null });
  assert.deepEqual(check(null, null, '2026-12-29T21:04:00'), { time: null, warning: null });
});

test('odd pictures are left to staff, and a picture claiming a huge size is never opened', async () => {
  const png = await slipQr('016275104552BTF04123');
  assert.equal(pixelCount(png), 400 * 400);
  const bomb = Buffer.from(png);
  bomb.writeUInt32BE(60000, 16); bomb.writeUInt32BE(60000, 20);
  for (const b of [bomb, png.subarray(0, 200), Buffer.alloc(0), Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]), Buffer.from('RIFF0000WEBPVP8 ')]) {
    assert.deepEqual(await readSlipQr(b), { kind: 'NONE' });
  }
});
test('bank references are compared in one spelling', () => {
  assert.equal(normalizeBankRef(' 0151-2345 abc '), '01512345ABC');
  for (const bad of ['', null, undefined, '12345', '123456', 'สลิป123456', "1' OR 1=1", 'A'.repeat(41)]) assert.equal(normalizeBankRef(bad), null);
});

test('admin forms refuse missing or extra values', () => {
  const ok = (D, o) => validateSync(plainToInstance(dtos[D], o), { whitelist: true, forbidNonWhitelisted: true }).length === 0;
  assert.ok(ok('AdminBankApproveDto', { bankRef: '0151234567', moneyReceived: true }));
  assert.ok(!ok('AdminBankApproveDto', { bankRef: '0151234567', moneyReceived: false }));
  assert.ok(!ok('AdminBankApproveDto', { bankRef: '0151234567' }));
  assert.ok(ok('AdminBankRejectDto', { reason: 'ยอดไม่ตรง', final: false }));
  assert.ok(!ok('AdminBankRejectDto', { reason: '   ', final: true }));
  const account = { promptpayId: '0898765432', bankName: 'TEST', accountName: 'Test', salesOpen: false };
  assert.ok(ok('AdminBankAccountDto', account));
  assert.ok(!ok('AdminBankAccountDto', { ...account, salesOpen: 'yes' }));
  assert.ok(!ok('AdminBankAccountDto', { ...account, createdBy: 'x' }));
});

test('only the owner changes the account; only finance and the owner see slips', async () => {
  const P = AdminBankTransferController.prototype;
  assert.deepEqual(Reflect.getMetadata('roles', AdminBankTransferController), ['FINANCE', 'SUPER_ADMIN']);
  assert.deepEqual(Reflect.getMetadata('roles', P.saveAccount), ['SUPER_ADMIN']);
  for (const m of ['approve', 'reject', 'refund', 'slip', 'payments', 'account']) assert.equal(Reflect.getMetadata('roles', P[m]), undefined);
  assert.deepEqual(Reflect.getMetadata('roles', PassengerBankTransferController), ['PASSENGER']);
  // The KYC document routes must not be a side door to slips.
  const up = new UploadController({ getPresignedUrl: async () => 'leak', resolveLocalPath: () => null });
  await assert.rejects(up.getPresignedDocUrl('s3://b/private/slips/x.jpg'), status(403));
  await assert.rejects(up.serveFile('slips', 'x.jpg', { user: { role: 'ADMIN' } }, {}), status(403));
});

test('nothing changes when the audit entry cannot be written', async () => {
  const calls = [];
  const transfers = new Proxy({ checkAccount: (b) => b }, { get: (t, k) => t[k] ?? (() => calls.push(k)) });
  const c = new AdminBankTransferController(transfers, { log: async () => { throw new Error('audit down'); } });
  const req = { user: { id: 'a' } };
  for (const run of [() => c.saveAccount({}, req), () => c.approve('r', {}, req), () => c.reject('r', {}, req), () => c.refund('r', {}, req)]) {
    await assert.rejects(run(), /audit down/);
  }
  assert.deepEqual(calls, []);
});

// --- database ---
let ds, passes, credits, bank, files, pushes;
test.before(async () => {
  if (!DB) return;
  const { DataSource } = require('typeorm');
  ds = await new DataSource({ type: 'postgres', url: DB }).initialize();
  await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await ds.query(`
    CREATE TYPE trip_status AS ENUM ('SEARCHING','ACCEPTED','DRIVER_ARRIVED','IN_PROGRESS','COMPLETED','CANCELLED','TIMEOUT_NO_DRIVER','SCHEDULED');
    CREATE TABLE passengers (id UUID PRIMARY KEY, name TEXT, phone TEXT, points_balance NUMERIC(10,2) NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE trips (id UUID PRIMARY KEY, passenger_id UUID, status trip_status NOT NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), scheduled_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, cancel_reason TEXT);
    CREATE TABLE wallet (passenger_id UUID PRIMARY KEY, point_balance NUMERIC(10,2) NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT NOW());`);
  await Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: quiet }).onModuleInit();
  passes = new PassengerPassService(ds);
  passes.logger = quiet;
  credits = Object.assign(Object.create(CreditService.prototype), {
    dataSource: ds, logger: quiet, txSecret: 't', paymentProvider: 'PROMPTPAY', paymentWebhookSecret: 'w',
    configService: { get: () => undefined }, promotionService: { evaluateTopup: () => ({ bonus: 0 }) },
  });
  files = new Map();
  pushes = [];
  const storage = {
    uploadFile: async (f, folder, mime, ext, isPrivate) => {
      assert.deepEqual([folder, isPrivate], ['slips', true]);
      const key = `s3://t/private/slips/${randomUUID()}.${ext}`;
      files.set(key, f.buffer);
      return key;
    },
    readFile: async (k) => files.get(k),
  };
  bank = new BankTransferService(ds, credits, storage, { notifySlipRejected: async (...a) => { pushes.push(a); } });
});
test.after(async () => { await ds?.destroy(); });

const account = { promptpayId: '089-876-5432', bankName: 'TEST BANK', accountName: 'Test Receiver', accountNo: '123-4-56789-0', salesOpen: true };
const save = (over = {}) => bank.saveAccount(bank.checkAccount({ ...account, ...over }), 'owner');
const newPassenger = async () => {
  const id = randomUUID();
  await ds.query(`INSERT INTO passengers (id, created_at) VALUES ($1, NOW() - INTERVAL '40 days')`, [id]); // trial is over
  return id;
};
const days = async (p) => (await passes.getStatus(p)).daysLeft;
const row = async (ref) => (await ds.query(`SELECT * FROM payment_transactions WHERE payment_ref = $1`, [ref]))[0];
const slip = (seed = randomUUID()) => ({ buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(seed)]) });
const ref = () => `T${randomUUID().replace(/-/g, '').slice(0, 18)}`;
const bought = async () => {
  const p = await newPassenger();
  return { p, ...(await credits.requestPassPurchase(p, 'S')) };
};
const approve = (paymentRef, bankRef = ref()) => bank.approve({ paymentRef, bankRef, actor: 'fin' });

db('nothing is sold until the owner sets an account and opens sales', async () => {
  const p = await newPassenger();
  await assert.rejects(credits.requestPassPurchase(p, 'S'), status(503));
  await save({ salesOpen: false });
  await assert.rejects(credits.requestPassPurchase(p, 'S'), status(503));
  assert.equal((await ds.query(`SELECT COUNT(*)::int n FROM payment_transactions`))[0].n, 0);
  for (const promptpayId of ['', '12345', '0812345678', '1234567890']) await assert.rejects(async () => save({ promptpayId }), status(400));
  await assert.rejects(async () => save({ accountNo: '12' }), status(400));
});

db('a purchase hands out a QR for the exact price, and a later account change leaves it alone', async () => {
  await save();
  const b = await bought();
  const saved = await row(b.paymentRef);
  assert.equal(b.providerName, 'BANK');
  assert.deepEqual(b.bank, { bankName: 'TEST BANK', accountName: 'Test Receiver', accountNo: '1234567890' });
  assert.equal(saved.provider_payload.qrData, promptPayPayload('0898765432', Number(saved.amount_baht)));
  assert.match(b.qrImageUrl, /^data:image\/png/);

  await save({ promptpayId: '0611111111', accountName: 'Other' });
  const again = await bank.passengerPayment(b.p, b.paymentRef);
  assert.equal(again.payment.bank.accountName, 'Test Receiver');
  assert.equal(again.payment.qrImageUrl, b.qrImageUrl);
  const info = await bank.account();
  assert.equal(info.account.accountName, 'Other');
  assert.equal(info.history[0].accountName, 'Test Receiver');
  await save();
});

db('a slip never adds days; approval adds them once', async () => {
  const b = await bought();
  const sent = await bank.submitSlip(b.p, b.paymentRef, slip());
  assert.equal(sent.payment.slip.status, 'SUBMITTED');
  assert.equal(await days(b.p), 0);
  assert.equal((await credits.confirmTopup(b.p, b.paymentRef)).status, 'PENDING'); // "I have paid" proves nothing
  assert.equal(await days(b.p), 0);

  await Promise.allSettled([approve(b.paymentRef), approve(b.paymentRef), approve(b.paymentRef)]);
  const n = b.passDays;
  assert.equal(await days(b.p), n);
  const saved = await row(b.paymentRef);
  assert.equal(saved.status, 'CONFIRMED');
  assert.ok(saved.bank_ref && saved.provider_payload.qrData && saved.provider_payload.approval.by === 'fin');
  assert.equal((await bank.passengerPayment(b.p)).payment, null); // nothing left to come back to
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, slip()), status(400));
});

db('one transfer pays for one purchase only', async () => {
  const [a, b] = [await bought(), await bought()];
  await approve(a.paymentRef, '0151-abc-999');
  await assert.rejects(approve(b.paymentRef, '0151ABC999'), status(400, /ใช้อนุมัติ/));
  assert.equal(await days(b.p), 0);
  assert.equal((await row(b.paymentRef)).status, 'PENDING');
  await assert.rejects(async () => approve(b.paymentRef, '12'), status(400));
});

db('slips: real images only, own payment only, one at a time, never the same picture twice', async () => {
  const [a, b] = [await bought(), await bought()];
  for (const f of [undefined, { buffer: Buffer.alloc(0) }, { buffer: Buffer.from('<svg/>') }, { buffer: Buffer.from('%PDF-1.4') }]) {
    await assert.rejects(bank.submitSlip(a.p, a.paymentRef, f), status(400));
  }
  await assert.rejects(bank.submitSlip(b.p, a.paymentRef, slip()), status(404));
  await assert.rejects(bank.passengerPayment(b.p, a.paymentRef), status(404));
  const before = files.size;
  await bank.submitSlip(a.p, a.paymentRef, slip('same'));
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, slip('same')), status(400, /เคยแนบ/));
  await assert.rejects(bank.submitSlip(a.p, a.paymentRef, slip()), status(400, /รอเจ้าหน้าที่/));
  assert.equal(files.size, before + 1); // refused files are not stored
  const race = await Promise.allSettled([1, 2, 3].map(() => bank.submitSlip(b.p, b.paymentRef, slip())));
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
});

db('the same transfer is refused even in another picture, in any letter case, or after it was approved', async () => {
  const [a, b, c] = [await bought(), await bought(), await bought()];
  const pic = async (ref, width) => ({ buffer: await QRCode.toBuffer(slipVerify({ sendingBank: '014', transRef: ref }), { width }) });
  await bank.submitSlip(a.p, a.paymentRef, await pic('2027010212AbCdEf', 400));
  const item = (await bank.list('review')).payments.find((p) => p.paymentRef === a.paymentRef);
  const { kind, bank: from, transRef } = item.slipQr;
  assert.deepEqual([kind, from, transRef, item.seenBefore, item.rejectedSlips], ['SLIP', '014', '2027010212ABCDEF', false, 0]);
  const before = files.size;
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, await pic('2027010212AbCdEf', 500)), status(400, /เคยแนบ/));
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, { buffer: await qrPng(promptPayPayload('0898765432', 50)) }), status(400, /ไม่ใช่สลิป/));
  assert.equal(files.size, before);
  // staff approved c by a reference typed from the bank, with no slip at all
  await approve(c.paymentRef, '2027010212-XYZXYZ');
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, await pic('2027010212xyzxyz', 400)), status(400, /เคยแนบ/));
  const two = await Promise.allSettled([[b, 400], [await bought(), 450]].map(async ([x, w]) => bank.submitSlip(x.p, x.paymentRef, await pic('2027010212RACE01', w))));
  assert.equal(two.filter((r) => r.status === 'fulfilled').length, 1);
  // a clearer picture of the same transfer is welcome on the same purchase
  await bank.reject({ paymentRef: a.paymentRef, reason: 'ภาพไม่ชัด', final: false, actor: 'fin' });
  await bank.submitSlip(a.p, a.paymentRef, await pic('2027010212AbCdEf', 600));
  const again = (await bank.list('review')).payments.find((p) => p.paymentRef === a.paymentRef);
  assert.deepEqual([again.rejectedSlips, again.seenBefore], [1, false]);
});

db('staff are warned about an old transfer, but the slip is still taken', async () => {
  const b = await bought();
  const old = { buffer: await qrPng(slipVerify({ sendingBank: '002', transRef: '2020010110000000000000001' })) };
  assert.equal((await bank.submitSlip(b.p, b.paymentRef, old)).payment.slip.status, 'SUBMITTED');
  const { slipQr } = (await bank.list('review')).payments.find((p) => p.paymentRef === b.paymentRef);
  assert.deepEqual([slipQr.timeWarning, slipQr.dateOnly, slipQr.transferredAt.toISOString()], ['BEFORE_PURCHASE', false, '2020-01-01T03:00:00.000Z']);
});

db('asking for a new slip keeps the payment open; a final rejection closes it with its reason', async () => {
  const b = await bought();
  const reject = (final, reason = 'ภาพไม่ชัด') => bank.reject({ paymentRef: b.paymentRef, reason, final, actor: 'fin' });
  await assert.rejects(reject(false), status(400)); // no slip to refuse yet
  await bank.submitSlip(b.p, b.paymentRef, slip('blurred'));
  await reject(false);
  let seen = (await bank.passengerPayment(b.p)).payment;
  assert.deepEqual([seen.status, seen.slip.status, seen.slip.reason], ['PENDING', 'REJECTED', 'ภาพไม่ชัด']);
  await assert.rejects(bank.submitSlip(b.p, b.paymentRef, slip('blurred')), status(400));
  await bank.submitSlip(b.p, b.paymentRef, slip());
  await reject(true, 'ไม่พบเงินเข้า');
  seen = (await bank.passengerPayment(b.p)).payment;
  assert.deepEqual([seen.status, seen.rejectReason, seen.qrImageUrl], ['FAILED', 'ไม่พบเงินเข้า', null]);
  assert.deepEqual(pushes.slice(-2).map((p) => p[2]), [false, true]);
  assert.equal(await days(b.p), 0);
  await approve(b.paymentRef); // the money turned up after all
  assert.equal(await days(b.p), b.passDays);
  await assert.rejects(reject(true), status(400));
});

db('a slip used on a rejected purchase can be attached elsewhere, but staff are warned', async () => {
  const [a, b] = [await bought(), await bought()];
  await bank.submitSlip(a.p, a.paymentRef, slip('moved'));
  await bank.reject({ paymentRef: a.paymentRef, reason: 'ผิดรายการ', final: true, actor: 'fin' });
  await bank.submitSlip(b.p, b.paymentRef, slip('moved'));
  const item = (await bank.list('review')).payments.find((p) => p.paymentRef === b.paymentRef);
  assert.equal(item.seenBefore, true);
  assert.match((await bank.slipImage(b.paymentRef)).dataUrl, /^data:image\/jpeg;base64,/);
});

db('a recorded refund takes the days back once and cannot be approved again', async () => {
  const b = await bought();
  const refund = (bankRef) => bank.refund({ paymentRef: b.paymentRef, bankRef, reason: 'ลูกค้าขอคืน', actor: 'fin' });
  await assert.rejects(refund(ref()), status(400)); // not approved yet
  await approve(b.paymentRef, 'INCOMING01');
  await assert.rejects(refund('incoming01'), status(400, /เลขโอนเข้า/));
  const both = await Promise.allSettled([refund('OUTGOING01'), refund('OUTGOING01')]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await days(b.p), 0);
  assert.equal((await row(b.paymentRef)).status, 'REFUNDED');
  await assert.rejects(approve(b.paymentRef), status(400, /คืนเงินไปแล้ว/));
  const item = (await bank.list('done')).payments.find((p) => p.paymentRef === b.paymentRef);
  assert.deepEqual([item.bankRef, item.refundRef], ['INCOMING01', 'OUTGOING01']);
});

db('the older approve and reject buttons cannot bypass the slip review', async () => {
  const b = await bought();
  await assert.rejects(credits.adminVerifyTopup(b.paymentRef, 'ops'), status(400));
  await assert.rejects(credits.adminRejectTopup(b.paymentRef, 'ops', 'x'), status(400));
  await assert.rejects(credits.adminRefundPayment({ paymentRef: b.paymentRef, email: 'a@example.com', reason: 'x', adminActor: 'ops' }), status(400));
  assert.equal((await row(b.paymentRef)).status, 'PENDING');
});

db('a payment gateway, once chosen, is never replaced by the bank account', async () => {
  const p = await newPassenger();
  process.env.PAYMENT_PROVIDER = 'STRIPE';
  try { await assert.rejects(credits.requestPassPurchase(p, 'S'), status(503)); } finally { delete process.env.PAYMENT_PROVIDER; }
});

db('the summary counts waiting slips and what was approved today', async () => {
  const before = await bank.summary();
  const b = await bought();
  await bank.submitSlip(b.p, b.paymentRef, slip());
  const waiting = await bank.summary();
  assert.equal(waiting.waiting, before.waiting + 1);
  assert.ok(waiting.oldestAt && waiting.salesOpen);
  await approve(b.paymentRef);
  const after = await bank.summary();
  assert.deepEqual([after.waiting, after.approvedToday, after.bahtToday], [before.waiting, before.approvedToday + 1, before.bahtToday + b.amount]);
});
