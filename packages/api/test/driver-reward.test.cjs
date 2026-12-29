// Driver rewards. Runs only against an empty throwaway PostgreSQL given in REWARD_TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('reflect-metadata');
const { validateSync } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { AdminDriverRewardDto, DecideRewardClaimDto } = require('../dist/dtos.js');
const { DriverRewardService } = require('../dist/driver-reward.service.js');
const { DatabaseMigrationService } = require('../dist/database/database-migration.service.js');

const DB = process.env.REWARD_TEST_DATABASE_URL;
const db = (name, fn) => test(name, { skip: DB ? false : 'REWARD_TEST_DATABASE_URL not set' }, fn);
const quiet = { log() {}, warn() {}, error() {}, debug() {} };
let ds, rewards;

test.before(async () => {
  if (!DB) return;
  const { DataSource } = require('typeorm');
  ds = await new DataSource({ type: 'postgres', url: DB, extra: { max: 20 } }).initialize();
  await ds.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await ds.query(`CREATE TABLE drivers (id UUID PRIMARY KEY, name TEXT, phone TEXT, plate TEXT, approval_status TEXT, current_status TEXT,
    points_balance NUMERIC(10,2) DEFAULT 0, updated_at TIMESTAMPTZ)`);
  await Object.assign(Object.create(DatabaseMigrationService.prototype), { dataSource: ds, logger: quiet }).onModuleInit();
  rewards = new DriverRewardService(ds, { get: () => 'test-secret' });
});
test.after(async () => { await ds?.destroy(); });

const newDriver = async (points, approval = 'APPROVED', status = 'OFFLINE') => {
  const id = randomUUID();
  await ds.query(`INSERT INTO drivers (id, name, phone, plate, approval_status, current_status, points_balance) VALUES ($1, 'D', '0820000001', 'X', $2, $3, $4)`, [id, approval, status, points]);
  await ds.query(`INSERT INTO driver_wallet (driver_id, point_balance) VALUES ($1, $2)`, [id, points]);
  return id;
};
const card = (over = {}) => rewards.save(null, { name: 'บัตรของขวัญ 100 บาท', points: 1000, active: true, ...over }, 'admin').then((r) => r.id);
const redeem = (d, r, shownPoints = 1000, requestId = randomUUID()) => rewards.redeem(d, r, { shownPoints, requestId });
const refused = (re, code = 400) => (e) => e.getStatus() === code && re.test(e.message);
const balances = async (d) => {
  const [r] = await ds.query(`SELECT d.points_balance::float AS a, w.point_balance::float AS b,
    (SELECT COALESCE(SUM(point_change), 0)::float FROM driver_wallet_transactions WHERE driver_id = d.id) AS moved
    FROM drivers d JOIN driver_wallet w ON w.driver_id = d.id WHERE d.id = $1`, [d]);
  assert.equal(r.a, r.b);
  return [r.b, r.moved];
};

test('form limits', () => {
  const errors = (C, o) => validateSync(plainToInstance(C, o)).length;
  const ok = { name: 'a', points: 1000, active: true, quantity: null, perDriverLimit: null, endsOn: null };
  assert.equal(errors(AdminDriverRewardDto, ok), 0);
  for (const bad of [{ points: 0 }, { points: 1.5 }, { quantity: -1 }, { perDriverLimit: 0 }, { name: '' }, { endsOn: 'soon' }]) {
    assert.ok(errors(AdminDriverRewardDto, { ...ok, ...bad }), JSON.stringify(bad));
  }
  assert.ok(errors(DecideRewardClaimDto, { decision: 'yes' }));
});

db('points are taken once, also when the request is repeated', async () => {
  const d = await newDriver(2500), r = await card(), req = randomUUID();
  const all = await Promise.all([1, 2, 3].map(() => redeem(d, r, 1000, req)));
  assert.equal(new Set(all.map((x) => x.claimId)).size, 1);
  assert.deepEqual(await balances(d), [1500, -1000]);
  await assert.rejects(redeem(await newDriver(5000), r, 1000, req), refused(/ถูกใช้/, 409));
});

db('ten taps at once never overspend the balance', async () => {
  const d = await newDriver(2500), r = await card();
  const all = await Promise.allSettled(Array.from({ length: 10 }, () => redeem(d, r)));
  assert.equal(all.filter((x) => x.status === 'fulfilled').length, 2);
  assert.deepEqual(await balances(d), [500, -2000]);
});

db('the last item goes to one driver only; a refund frees it again', async () => {
  const r = await card({ quantity: 1 });
  const ds2 = await Promise.all([1, 2, 3, 4].map(() => newDriver(1000)));
  const all = await Promise.allSettled(ds2.map((d) => redeem(d, r)));
  assert.equal(all.filter((x) => x.status === 'fulfilled').length, 1);
  const i = all.findIndex((x) => x.status === 'fulfilled');
  await rewards.decide(all[i].value.claimId, { decision: 'REFUND', note: 'บัตรหมด' }, 'admin');
  assert.deepEqual(await balances(ds2[i]), [1000, 0]);
  await redeem(ds2[(i + 1) % 4], r);
});

db('limits, price changes, closed and ended rewards are refused', async () => {
  const d = await newDriver(9000);
  const r = await card({ perDriverLimit: 1 });
  await redeem(d, r);
  await assert.rejects(redeem(d, r), refused(/ครบจำนวน/));
  await assert.rejects(redeem(d, await card({ points: 1200 })), refused(/เปลี่ยน/));
  await assert.rejects(redeem(d, await card({ active: false })), refused(/ปิดแลก/));
  await assert.rejects(redeem(d, await card({ endsOn: '2020-01-01' })), refused(/ปิดแลก/));
  await assert.rejects(redeem(d, randomUUID()), refused(/ปิดแลก/));
  await assert.rejects(redeem(await newDriver(999), await card()), refused(/ไม่พอ/));
  await assert.rejects(redeem(await newDriver(5000, 'PENDING'), await card()), refused(/ยังแลก/, 403));
  await assert.rejects(redeem(await newDriver(5000, 'APPROVED', 'SUSPENDED'), await card()), refused(/ยังแลก/, 403));
  assert.deepEqual(await balances(d), [8000, -1000]);
});

db('a code is encrypted, readable by its driver only, and a decision is final', async () => {
  const d = await newDriver(1000), { claimId } = await redeem(d, await card());
  await assert.rejects(rewards.decide(claimId, { decision: 'DELIVER' }, 'a'), refused(/รหัสบัตร/));
  await assert.rejects(rewards.decide(claimId, { decision: 'REFUND' }, 'a'), refused(/เหตุผล/));
  await assert.rejects(rewards.codeFor(d, claimId), refused(/ไม่พบ/, 404));
  const both = await Promise.allSettled([
    rewards.decide(claimId, { decision: 'DELIVER', voucherCode: ' GIFT-777 ' }, 'a'),
    rewards.decide(claimId, { decision: 'DELIVER', voucherCode: 'GIFT-777' }, 'a')]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  await assert.rejects(rewards.decide(claimId, { decision: 'REFUND', note: 'x' }, 'a'), refused(/ไปแล้ว/));
  assert.deepEqual(await rewards.codeFor(d, claimId), { code: 'GIFT-777' });
  await assert.rejects(rewards.codeFor(await newDriver(0), claimId), refused(/ไม่พบ/, 404));
  const [row] = await ds.query(`SELECT code::text FROM driver_reward_claims WHERE id = $1`, [claimId]);
  assert.ok(!row.code.includes('GIFT'));
  assert.ok(!JSON.stringify([await rewards.claims(undefined, 1), await rewards.forDriver(d)]).includes('GIFT'));
  assert.deepEqual(await balances(d), [0, -1000]);
});

db('drivers see open rewards; admin edits keep earlier claims as they were', async () => {
  const d = await newDriver(1000), r = await card({ quantity: 5 });
  await redeem(d, r);
  await rewards.save(r, { name: 'บัตรใหม่', points: 2000, active: true, quantity: 5 }, 'admin');
  const mine = await rewards.forDriver(d);
  const shown = mine.rewards.find((x) => x.id === r);
  assert.deepEqual([shown.name, shown.points, shown.remaining], ['บัตรใหม่', 2000, 4]);
  assert.deepEqual([mine.claims[0].rewardName, mine.claims[0].points, mine.balance], ['บัตรของขวัญ 100 บาท', 1000, 0]);
  await assert.rejects(rewards.save(randomUUID(), { name: 'x', points: 1, active: true }, 'a'), refused(/ไม่พบ/, 404));
  await rewards.save(r, { name: 'บัตรใหม่', points: 2000, active: false }, 'admin');
  assert.ok(!(await rewards.forDriver(d)).rewards.some((x) => x.id === r));
});
