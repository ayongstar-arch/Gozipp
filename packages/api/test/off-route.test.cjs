const test = require('node:test');
const assert = require('node:assert/strict');

const {
  haversineMeters,
  projectOnSegment,
  computeDeviation,
  stepDeviation,
  resolveConfig,
  EMPTY_DEVIATION_STATE,
} = require('../dist/route-deviation.service.js');

const PICKUP = { lat: 13.7563, lng: 100.5018 };
const DEST = { lat: 13.7463, lng: 100.5318 };
const CONFIG = resolveConfig({});

test('haversine and segment projection are metre-accurate enough for a corridor', () => {
  const oneKmNorth = haversineMeters(PICKUP, { lat: PICKUP.lat + 0.009, lng: PICKUP.lng });
  assert.ok(oneKmNorth > 990 && oneKmNorth < 1010, `expected ~1000m, got ${oneKmNorth}`);

  const midpoint = { lat: (PICKUP.lat + DEST.lat) / 2, lng: (PICKUP.lng + DEST.lng) / 2 };
  const onLine = projectOnSegment(midpoint, PICKUP, DEST);
  assert.ok(onLine.distanceM < 1, `midpoint should be on the line, got ${onLine.distanceM}`);
  assert.ok(Math.abs(onLine.progress - 0.5) < 0.01);
});

test('short trips use the base corridor and flag real deviation', () => {
  const midpoint = { lat: (PICKUP.lat + DEST.lat) / 2, lng: (PICKUP.lng + DEST.lng) / 2 };
  const onRoute = computeDeviation(midpoint, PICKUP, DEST, CONFIG);
  assert.equal(onRoute.eligible, true);
  assert.equal(onRoute.deviating, false);
  assert.equal(onRoute.thresholdM, CONFIG.baseMeters);

  const farAway = { lat: midpoint.lat + 0.009, lng: midpoint.lng }; // ~1 km off
  const offRoute = computeDeviation(farAway, PICKUP, DEST, CONFIG);
  assert.equal(offRoute.deviating, true);
  assert.ok(offRoute.distanceM > CONFIG.baseMeters);
});

test('long trips widen the corridor up to the cap', () => {
  const longPickup = { lat: 13.7, lng: 100.5 };
  const longDest = { lat: 13.9, lng: 100.7 };
  const sample = computeDeviation(
    { lat: 13.8, lng: 100.6 },
    longPickup,
    longDest,
    CONFIG,
  );
  assert.ok(sample.thresholdM > CONFIG.baseMeters);
  assert.ok(sample.thresholdM <= CONFIG.maxMeters);
});

test('pickup/arrival zones and very short trips are ignored', () => {
  const atStart = computeDeviation(PICKUP, PICKUP, DEST, CONFIG);
  assert.equal(atStart.eligible, false);

  const atEnd = computeDeviation(DEST, PICKUP, DEST, CONFIG);
  assert.equal(atEnd.eligible, false);

  const tiny = computeDeviation(
    { lat: 13.7564, lng: 100.5019 },
    PICKUP,
    { lat: 13.7565, lng: 100.502 },
    CONFIG,
  );
  assert.equal(tiny.eligible, false);
});

test('sustained deviation triggers once, respects cooldown, and recovers', () => {
  const off = computeDeviation(
    { lat: (PICKUP.lat + DEST.lat) / 2 + 0.009, lng: (PICKUP.lng + DEST.lng) / 2 },
    PICKUP,
    DEST,
    CONFIG,
  );
  const on = computeDeviation(
    { lat: (PICKUP.lat + DEST.lat) / 2, lng: (PICKUP.lng + DEST.lng) / 2 },
    PICKUP,
    DEST,
    CONFIG,
  );

  let now = 1_000_000;
  let state = { ...EMPTY_DEVIATION_STATE };

  // First two pings: below the consecutive threshold.
  for (let i = 0; i < CONFIG.minConsecutive - 1; i += 1) {
    const step = stepDeviation(state, off, now, CONFIG);
    state = step.state;
    assert.equal(step.event, null);
    now += 5000;
  }

  // Third ping but not enough elapsed time yet: still silent.
  let step = stepDeviation(state, off, now, CONFIG);
  state = step.state;
  assert.equal(step.event, null);

  // Enough time has passed: alert.
  now += CONFIG.minSeconds * 1000;
  step = stepDeviation(state, off, now, CONFIG);
  state = step.state;
  assert.equal(step.event, 'OFF_ROUTE');
  assert.equal(state.alerted, true);

  // Immediately after alerting, cooldown suppresses repeats.
  now += 5000;
  step = stepDeviation(state, off, now, CONFIG);
  state = step.state;
  assert.equal(step.event, null);

  // Back on route: one recovery event.
  step = stepDeviation(state, on, now + 5000, CONFIG);
  state = step.state;
  assert.equal(step.event, 'BACK_ON_ROUTE');
  assert.equal(state.alerted, false);

  // Staying on route stays quiet.
  step = stepDeviation(state, on, now + 10_000, CONFIG);
  assert.equal(step.event, null);
});

test('config is env-driven and clamped', () => {
  const cfg = resolveConfig({
    OFF_ROUTE_BASE_METERS: '900',
    OFF_ROUTE_MAX_METERS: '100',
    OFF_ROUTE_MIN_PINGS: '5',
    OFF_ROUTE_MIN_SECONDS: '20',
    OFF_ROUTE_COOLDOWN_SEC: '60',
  });
  assert.equal(cfg.baseMeters, 900);
  assert.ok(cfg.maxMeters >= cfg.baseMeters);
  assert.equal(cfg.minConsecutive, 5);
  assert.equal(cfg.minSeconds, 20);
  assert.equal(cfg.cooldownSec, 60);
});
