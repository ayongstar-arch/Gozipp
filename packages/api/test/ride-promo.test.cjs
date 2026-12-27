process.env.PASSENGER_PASS_ENABLED = 'false'; // coupons discount points, which only the fallback mode charges
// Coupon on ride request: validated server-side, discount applied by the server, redeemed once per trip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { RideController } = require('../dist/passenger.controller.js');

test('valid coupon lowers the fee via a server-set field and is committed with the trip id', async () => {
  const calls = [];
  let seen;
  const promo = { validateAndRedeemCode: async (p) => { calls.push(p.commitRedemption ? ['commit', p.tripId] : ['check', p.code]); return { discountPoints: 2 }; } };
  const svc = { requestRide: async (dto) => { seen = dto.promoDiscountPoints; return { tripId: 't1', status: 'SEARCHING' }; } };
  const c = new RideController(svc, promo);
  const res = await c.requestRide({ promoCode: 'save2', pickupLat: 1, pickupLng: 1, destLat: 1, destLng: 1 }, { user: { sub: 'p1' }, headers: {} });
  assert.equal(seen, 2);
  assert.deepEqual(calls, [['check', 'save2'], ['commit', 't1']]);
  assert.equal(res.promoCodeApplied, 'SAVE2');
});

test('invalid coupon stops the request before a trip is created', async () => {
  let created = false;
  const promo = { validateAndRedeemCode: async () => { const { BadRequestException } = require('@nestjs/common'); throw new BadRequestException('โค้ดหมดอายุ'); } };
  const c = new RideController({ requestRide: async () => { created = true; } }, promo);
  await assert.rejects(c.requestRide({ promoCode: 'OLD' }, { user: { sub: 'p1' }, headers: {} }));
  assert.equal(created, false);
});
