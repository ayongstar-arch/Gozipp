// Invite rewards: the production sign-up path (Firebase) must link the inviter, who is paid once, after the first ride.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { AuthController } = require('../dist/auth/auth.controller.js');
const { AuthService } = require('../dist/auth/auth.service.js');
const { DriverService } = require('../dist/driver.service.js');
const { PassengerService } = require('../dist/passenger.service.js');

const { stepRideProof } = require('../dist/common/ride-proof.js');

const quiet = { log() {}, warn() {}, error() {} };
const INVITER = { id: 'inviter-1', phone: '0811111111', referral_code: 'P-ABC123' };

function setup({ days = '7', bonus = '0', failReward = false } = {}) {
  process.env.PASSENGER_PASS_ENABLED = 'true';
  const rows = [{ ...INVITER }];
  const repo = {
    // A copy, like TypeORM: a later increment() does not change an entity already read.
    findOne: async ({ where }) => {
      const row = rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
      return row ? { ...row } : null;
    },
    create: (o) => ({ ...o }),
    save: async (o) => { if (!o.id) { o.id = `new-${rows.length}`; o.total_rides = 0; rows.push(o); } return o; },
    update: async (where, patch) => {
      const row = rows.find((r) => r.id === where.id && (!('referral_code' in where) || !r.referral_code)
        && (!('referral_rewarded_at' in where) || !r.referral_rewarded_at));
      if (row) Object.assign(row, patch);
      return { affected: row ? 1 : 0 };
    },
  };
  repo.increment = async ({ id }, key, n) => { const r = rows.find((x) => x.id === id); r[key] = (r[key] ?? 0) + n; };
  const fail = { on: failReward };
  const rewards = [];
  const points = [];
  const passengers = Object.assign(Object.create(PassengerService.prototype), {
    logger: quiet, passengerRepo: repo, redis: { get: async (k) => (k === 'config:referral_days' ? days : bonus) },
    creditService: { addBonusPoints: async (...a) => { points.push(a); } },
    passService: { reward: async (...a) => { if (fail.on) throw new Error('db down'); rewards.push(a); return true; } },
  });
  const auth = Object.assign(Object.create(AuthService.prototype), {
    logger: quiet, passengerRepo: repo, auditLog: { log: async () => {} },
    firebaseService: { verifyIdToken: async (t) => ({ uid: `u-${t}`, phone_number: `+66${t.slice(1)}` }), toLocalPhone: (p) => p },
    checkUserStatus: async (phone) => ({ exists: rows.some((r) => r.phone === phone), hasPin: false }),
    issueTokens: async () => ({ accessToken: 'a', refreshToken: 'r' }),
  });
  const controller = new AuthController(auth, {}, {});
  const ride = (passengerId, status = 'IN_PROGRESS', driven = true) => Object.assign(Object.create(DriverService.prototype), {
    logger: quiet, passengerRepo: repo, creditService: {}, moduleRef: { get: () => passengers },
    redis: { hset: async () => 1, del: async () => 1,
      get: async (k) => (k === 'trip:ride-proof:t1' && driven ? '{"pickupAt":1,"verified":true}' : null) },
    driverRepo: { update: async () => {}, increment: async () => {} },
    tripRepo: { findOne: async () => ({ id: 't1', passenger_id: passengerId, status, fare: 40 }), update: async () => {} },
  }).completeTrip({ driverId: 'd1', tripId: 't1' });
  const signUp = (phone, referralCode) => controller.firebaseVerify(
    { idToken: phone, phoneNumber: phone, name: 'Friend', acceptTerms: true, referralCode },
    { headers: { 'x-client-platform': 'web' } }, { cookie() {} });
  return { rows, fail, rewards, points, ride, passengers, signUp };
}

test('sign-up alone pays nothing; the first completed ride rewards the inviter in days, once', async () => {
  const { rows, rewards, signUp, ride } = setup();
  const res = await signUp('0822222222', ' p-abc123 ');
  assert.equal(res.isNew, true);
  assert.equal(rows[1].referred_by_id, INVITER.id);
  assert.match(rows[1].referral_code, /^P-[0-9A-F]{6}$/);
  assert.equal(rewards.length, 0);
  await ride(rows[1].id);
  assert.equal(rewards.length, 1);
  assert.deepEqual(rewards[0].slice(0, 4), [INVITER.id, 7, 'REFERRAL', `REF-${rows[1].id}`]);
  await ride(rows[1].id); // second ride
  await signUp('0822222222', 'P-ABC123'); // same phone again: not a new account
  assert.equal(rewards.length, 1);
});

test('a ride that is not completed gives no reward', async () => {
  const { rows, rewards, signUp, ride } = setup();
  await signUp('0822222222', 'P-ABC123');
  await assert.rejects(ride(rows[1].id, 'CANCELLED'));
  assert.equal(rewards.length, 0);
  await ride(rows[1].id);
  assert.equal(rewards.length, 1);
});

test('the reward also works in points', async () => {
  const { rows, rewards, points, signUp, ride } = setup({ days: '0', bonus: '5' });
  await signUp('0822222222', 'P-ABC123');
  assert.equal(points.length, 0);
  await ride(rows[1].id);
  assert.equal(rewards.length, 0);
  assert.deepEqual([points[0][0], points[0][1], points[0][3]], [INVITER.id, 5, `REFP-${rows[1].id}`]);
});

test('unknown code, no code, or 0 days give no reward', async () => {
  const a = setup();
  await a.signUp('0822222222', 'P-NOPE00');
  await a.signUp('0833333333');
  await a.ride(a.rows[1].id);
  await a.ride(a.rows[2].id);
  assert.equal(a.rewards.length, 0);
  const b = setup({ days: '0' });
  await b.signUp('0822222222', 'P-ABC123');
  await b.ride(b.rows[1].id);
  assert.equal(b.rewards.length, 0);
});

test('a failed reward does not break the ride, and the next ride pays it', async () => {
  const { rows, rewards, fail, signUp, ride } = setup({ failReward: true });
  await signUp('0822222222', 'P-ABC123');
  assert.equal((await ride(rows[1].id)).success, true);
  fail.on = false;
  await ride(rows[1].id);
  await ride(rows[1].id);
  assert.equal(rewards.length, 1);
});

test('profile returns the real code and creates a missing one once', async () => {
  const { rows, passengers } = setup();
  passengers.getWelcomePromotionPoints = () => 0;
  assert.equal((await passengers.getProfile(INVITER.id)).referralCode, 'P-ABC123');
  rows.push({ id: 'social-1', referral_code: null });
  const first = (await passengers.getProfile('social-1')).referralCode;
  assert.match(first, /^P-[0-9A-F]{6}$/);
  assert.equal((await passengers.getProfile('social-1')).referralCode, first);
});

test('a completed ride without GPS proof pays nothing; the next proven ride pays once', async () => {
  const { rows, rewards, signUp, ride } = setup();
  await signUp('0822222222', 'P-ABC123');
  assert.equal((await ride(rows[1].id, 'ACCEPTED', false)).success, true);
  assert.equal(rewards.length, 0);
  await ride(rows[1].id);
  await ride(rows[1].id);
  assert.equal(rewards.length, 1);
});

// 0.01 degree of latitude is about 1.11 km.
const at = (km) => ({ lat: 13.75 + km / 111.2, lng: 100.5 });
const drive = (pings, destKm = 3) => pings.reduce(
  (p, [km, sec, status = 'IN_PROGRESS']) => stepRideProof(p, { status, pickup: at(0), destination: at(destKm) }, at(km), 1e12 + sec * 1000),
  { pickupAt: 0, verified: false }).verified;

test('GPS proof needs the pickup, real distance and a possible speed', () => {
  assert.equal(drive([[0, 0], [1, 180], [2, 360]]), true);
  assert.equal(drive([[0.1, 0], [3, 600]]), true, 'screen off: two pings are enough');
  assert.equal(drive([[0, 0], [0.1, 60]]), false, 'never left the pickup');
  assert.equal(drive([[0, 0], [1, 180]]), false, 'less than half way');
  assert.equal(drive([[2, 0], [3, 180]]), false, 'never at the pickup');
  assert.equal(drive([[0, 0], [3, 5]]), false, 'jumped 3 km in 5 seconds');
  assert.equal(drive([[0, 0, 'ACCEPTED'], [3, 600, 'ACCEPTED']]), false, 'arrival was never reported');
  assert.equal(drive([[0, 0], [0.4, 120]], 0.4), false, 'under 500 m');
  assert.equal(drive([[0, 0], [0.7, 120]], 0.7), true);
  assert.equal(drive([[0, 0], [3, 600], [0, 1200]]), true, 'proof is kept');
  assert.equal(drive([[0, 0], [NaN, 600]]), false);
});

test('live GPS points are stored per trip and read back when the trip is completed', async () => {
  const kv = new Map();
  const svc = Object.assign(Object.create(DriverService.prototype), {
    logger: quiet, redis: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); } },
  });
  const trip = { id: 't9', status: 'IN_PROGRESS', pickup: at(0), destination: at(3) };
  const realNow = Date.now;
  try {
    Date.now = () => 1e12; await svc.recordRideProgress(trip, at(0).lat, at(0).lng);
    assert.equal(await svc.isRideProven('t9'), false);
    Date.now = () => 1e12 + 600_000; await svc.recordRideProgress(trip, at(2.8).lat, at(2.8).lng);
  } finally { Date.now = realNow; }
  assert.equal(await svc.isRideProven('t9'), true);
  svc.redis.get = async () => { throw new Error('redis down'); };
  await svc.recordRideProgress(trip, 13, 100); // must not throw
  assert.equal(await svc.isRideProven('t9'), false);
});

test('a code already taken is replaced during sign-up, and a code typed without P- still links the inviter', async () => {
  const { rows, passengers, signUp } = setup();
  const save = passengers.passengerRepo.save;
  const tried = [];
  passengers.passengerRepo.save = async (o) => {
    tried.push(o.referral_code);
    if (tried.length === 1) throw Object.assign(new Error('dup'), { code: '23505', constraint: 'uq_passengers_referral_code' });
    return save(o);
  };
  await signUp('0833333333', 'abc123');
  assert.equal(tried.length, 2);
  assert.notEqual(tried[0], tried[1]);
  assert.equal(rows[1].referral_code, tried[1]);
  assert.equal(rows[1].referred_by_id, INVITER.id);
});

test('driver invites: another driver\'s ride pays, the inviter\'s own ride waits for an admin, decided once', async () => {
  const { IsNull } = require('typeorm');
  const DRIVER = { id: 'drv-1', phone: '0899999999', referral_code: 'D-7B2E4A' };
  const fits = (row, where) => Object.entries(where).every(([k, v]) => {
    if (v?.type === 'not') return row[k] != null;
    if (v?.type === IsNull().type) return row[k] == null;
    return row[k] === v;
  });
  const make = async (referredCode = 'd7b2e4a', phone = '0844444444') => {
    const t = setup();
    const awards = [];
    const repo = t.passengers.passengerRepo;
    repo.findOne = async ({ where }) => { const r = t.rows.find((x) => fits(x, where)); return r ? { ...r } : null; };
    repo.update = async (where, patch) => { const r = t.rows.find((x) => fits(x, where)); if (r) Object.assign(r, patch); return { affected: r ? 1 : 0 }; };
    const { findInviter } = require('../dist/common/referral-code.js');
    const inviter = await findInviter(referredCode, phone, repo, { findOne: async ({ where }) => (where.referral_code === DRIVER.referral_code ? DRIVER : null) });
    const friend = { id: 'friend', phone, ...inviter };
    t.rows.push(friend);
    t.passengers.redis = { get: async (k) => (k === 'config:driver_referral_points' ? '7' : null) };
    t.passengers.creditService = { addDriverBonusPoints: async (...a) => { awards.push(a); } };
    return { svc: t.passengers, friend, awards, passengerRewards: t.rewards };
  };

  const other = await make();
  assert.equal(other.friend.referred_by_driver_id, DRIVER.id);
  await other.svc.rewardInviterOf('friend', 'someone-else');
  await other.svc.rewardInviterOf('friend', 'someone-else');
  assert.equal(other.awards.length, 1);
  assert.deepEqual([other.awards[0][0], other.awards[0][1], other.awards[0][3], other.awards[0][4]], [DRIVER.id, 7, 'REFD-friend', 'REFERRAL']);
  assert.equal(other.passengerRewards.length, 0);

  const own = await make();
  await assert.rejects(own.svc.decideReferral('friend', true), 'nothing to decide yet');
  await own.svc.rewardInviterOf('friend', DRIVER.id);
  assert.equal(own.awards.length, 0);
  assert.ok(own.friend.referral_review_at && !own.friend.referral_rewarded_at);
  await own.svc.decideReferral('friend', true);
  assert.equal(own.awards.length, 1);
  await assert.rejects(own.svc.decideReferral('friend', true));
  await assert.rejects(own.svc.decideReferral('friend', false));

  const refused = await make();
  await refused.svc.rewardInviterOf('friend', DRIVER.id);
  await refused.svc.decideReferral('friend', false);
  await refused.svc.rewardInviterOf('friend', 'someone-else');
  await assert.rejects(refused.svc.decideReferral('friend', true));
  assert.equal(refused.awards.length, 0, 'a refused invite never pays');

  const failing = await make();
  await failing.svc.rewardInviterOf('friend', DRIVER.id);
  failing.svc.creditService.addDriverBonusPoints = async () => { throw new Error('busy'); };
  await assert.rejects(failing.svc.decideReferral('friend', true), 'the admin is told when paying failed');
  assert.equal(failing.friend.referral_rewarded_at, null);

  assert.equal((await make('D-7B2E4A', DRIVER.phone)).friend.referred_by_driver_id, undefined, 'own phone does not count');
});
