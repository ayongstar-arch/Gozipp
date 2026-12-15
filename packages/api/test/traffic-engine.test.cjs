const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const lockLog = [];

class FakeRedis {
  constructor() { this.store = new Map(); }
  async set(key, value, ...rest) { this.store.set(key, value); return 'OK'; }
  async get(key) { return this.store.get(key) ?? null; }
  async del(key) { lockLog.push(key); this.store.delete(key); return 1; }
  disconnect() {}
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: FakeRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { TrafficAggregationWorker } = require('../dist/traffic/traffic-aggregation.worker.js');
const { TrafficService } = require('../dist/traffic/traffic.service.js');
const { TrafficEtaService } = require('../dist/traffic/traffic-eta.service.js');

const worker = () => new TrafficAggregationWorker({});
const point = (i, speedKph) => ({ id: `p${i}`, driverId: 'd1', lat: 13.75, lng: 100.5, observedAt: i * 1000, speedKph });

test('same-edge sample uses distance/time when GPS speed is missing', () => {
  const edges = [{ way_id: 100, length: 1, speed: 40, speed_limit: 50 }];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.2 },
    { edge_index: 0, distance_along_edge: 0.6 },
  ];
  const pts = [{ ...point(0), observedAt: 0 }, { ...point(1), observedAt: 20000 }];
  const samples = worker().computeEdgeSamples(pts, edges, matched);

  assert.equal(samples.length, 1);
  assert.equal(samples[0].segmentId, '100');
  assert.ok(Math.abs(samples[0].observedSpeedKph - 72) < 0.01, `expected 72, got ${samples[0].observedSpeedKph}`);
  assert.equal(samples[0].referenceSpeedKph, 50);
  assert.ok(Math.abs(samples[0].weightKm - 0.4) < 0.001);
});

test('GPS-reported speed wins over distance/time', () => {
  const edges = [{ way_id: 100, length: 1, speed: 40, speed_limit: 50 }];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.2 },
    { edge_index: 0, distance_along_edge: 0.6 },
  ];
  const pts = [{ ...point(0, 40), observedAt: 0 }, { ...point(1, 44), observedAt: 20000 }];
  const samples = worker().computeEdgeSamples(pts, edges, matched);

  assert.equal(samples.length, 1);
  assert.equal(samples[0].observedSpeedKph, 42);
});

test('a window spanning several edges yields one sample per traversed way', () => {
  const edges = [
    { way_id: 11, length: 0.25, speed_limit: 50 },
    { way_id: 12, length: 0.25, speed_limit: 40 },
    { way_id: 13, length: 0.25, speed_limit: 60 },
  ];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.5 },
    { edge_index: 2, distance_along_edge: 0.5 },
  ];
  const pts = [{ ...point(0), observedAt: 0 }, { ...point(1), observedAt: 60000 }];
  const samples = worker().computeEdgeSamples(pts, edges, matched);

  assert.deepEqual(samples.map((s) => s.segmentId).sort(), ['11', '12', '13']);
  for (const s of samples) assert.ok(Math.abs(s.observedSpeedKph - 30) < 0.01, `speed=${s.observedSpeedKph}`);
});

test('implausible intervals and speeds are dropped', () => {
  const edges = [{ way_id: 100, length: 1, speed_limit: 50 }];
  const matched = [{ edge_index: 0, distance_along_edge: 0.1 }, { edge_index: 0, distance_along_edge: 0.6 }];

  const tooShort = [{ ...point(0), observedAt: 0 }, { ...point(1), observedAt: 1000 }];
  assert.equal(worker().computeEdgeSamples(tooShort, edges, matched).length, 0);

  const teleport = [{ ...point(0, 250), observedAt: 0 }, { ...point(1, 250), observedAt: 20000 }];
  assert.equal(worker().computeEdgeSamples(teleport, edges, matched).length, 0);
});

test('ingest rejects bad points and keeps the valid ones', async () => {
  const calls = [];
  const ds = { query: async (sql, params) => { calls.push({ sql, params }); return [{}]; } };
  const service = new TrafficService(ds);
  const now = Date.now();

  const result = await service.ingestBatch('driver-1', {
    batchId: 'b1',
    points: [
      { lat: 13.75, lng: 100.5, accuracy: 10, speed: 10, timestamp: new Date(now - 60000).toISOString(), seq: 0 },
      { lat: 13.75, lng: 100.5, accuracy: 10, timestamp: new Date(now + 10 * 60000).toISOString(), seq: 1 },
      { lat: 13.75, lng: 100.5, accuracy: 10, timestamp: new Date(now - 30 * 3600 * 1000).toISOString(), seq: 2 },
      { lat: 13.75, lng: 100.5, accuracy: 500, timestamp: new Date(now - 60000).toISOString(), seq: 3 },
    ],
  });

  assert.equal(result.received, 4);
  assert.equal(result.rejected, 3);
  assert.deepEqual(
    result.rejectedDetails.map((r) => r.reason).sort(),
    ['future_timestamp', 'low_accuracy', 'stale_timestamp'],
  );
  assert.equal(result.duplicates, 0);
  // speed (m/s) must be stored as kph.
  assert.equal(result.batchId, 'b1');
  assert.ok(calls[0].sql.includes('ON CONFLICT (batch_id, seq) DO NOTHING'));
  assert.ok(calls[0].params.includes(36), `expected 36 kph in params, got ${JSON.stringify(calls[0].params)}`);
});

test('replaying a batch inserts nothing and reports duplicates', async () => {
  let inserted = [{}];
  const ds = { query: async () => inserted };
  const service = new TrafficService(ds);
  const dto = {
    batchId: 'b2',
    points: [{ lat: 13.75, lng: 100.5, accuracy: 10, timestamp: new Date(Date.now() - 60000).toISOString(), seq: 0 }],
  };

  const first = await service.ingestBatch('driver-1', dto);
  inserted = [];
  const replay = await service.ingestBatch('driver-1', dto);

  assert.equal(first.accepted, 1);
  assert.equal(replay.accepted, 0);
  assert.equal(replay.duplicates, 1);
});

test('aggregation pass releases its Redis lock', async () => {
  lockLog.length = 0;
  const ds = { query: async () => [] };
  const summary = await worker().runOnce();
  assert.equal(summary.skipped, false);
  assert.ok(lockLog.includes('lock:traffic-aggregation'), `del calls: ${JSON.stringify(lockLog)}`);
});

// ---------------------------------------------------------------------------
// Traffic-aware ETA (display only, flag gated, never feeds fare)
// ---------------------------------------------------------------------------

const etaService = () => new TrafficEtaService({ query: async () => [] });
const trip = { originLat: 13.75, originLng: 100.5, destLat: 13.8, destLng: 100.55, freeFlowMins: 20 };

test('eta corridor samples start at origin and end at destination', () => {
  const points = etaService().corridorPoints(13.75, 100.5, 13.8, 100.55, 5);
  assert.equal(points.length, 5);
  assert.deepEqual(points[0], { lat: 13.75, lng: 100.5 });
  assert.deepEqual(points[4], { lat: 13.8, lng: 100.55 });
  assert.ok(Math.abs(points[2].lat - 13.775) < 1e-9);
});

test('eta without traffic data falls back to free flow', () => {
  const result = etaService().computeEta({ ...trip, enabled: true }, []);
  assert.equal(result.source, 'FREE_FLOW');
  assert.equal(result.factor, 1);
  assert.equal(result.trafficMins, 20);
  assert.equal(result.delayMins, 0);
  assert.equal(result.confidence, 'NONE');
  assert.equal(result.appliesToFare, false);
});

test('eta weights segments by confidence and reports the worst confidence', () => {
  const result = etaService().computeEta({ ...trip, enabled: true }, [
    { index_value: 1.3, confidence: 'HIGH' },
    { index_value: 0.9, confidence: 'HIGH' },
    { index_value: 1.5, confidence: 'LOW' },
  ]);
  // (1.3*3 + 0.9*3 + 1.5*1) / 7 = 1.157 -> 20 * 1.157 = 23.1 -> 23
  assert.ok(Math.abs(result.factor - 1.157) < 0.002, `factor=${result.factor}`);
  assert.equal(result.trafficMins, 23);
  assert.equal(result.delayMins, 3);
  assert.equal(result.confidence, 'HIGH');
  assert.equal(result.coveredSegments, 3);
  assert.equal(result.source, 'TRAFFIC');
  assert.equal(result.appliesToFare, false);
});

test('eta clamps implausible factors and ignores NONE confidence', () => {
  const slow = etaService().computeEta({ ...trip, enabled: true }, [{ index_value: 5, confidence: 'MEDIUM' }]);
  const fast = etaService().computeEta({ ...trip, enabled: true }, [{ index_value: 0.1, confidence: 'MEDIUM' }]);
  const none = etaService().computeEta({ ...trip, enabled: true }, [{ index_value: 2, confidence: 'NONE' }]);
  assert.equal(slow.factor, 1.6);
  assert.equal(fast.factor, 0.7);
  assert.equal(none.factor, 1);
  assert.equal(none.source, 'FREE_FLOW');
});

test('eta is flag gated: disabled ignores traffic rows', () => {
  const result = etaService().computeEta({ ...trip, enabled: false }, [{ index_value: 1.4, confidence: 'HIGH' }]);
  assert.equal(result.enabled, false);
  assert.equal(result.factor, 1);
  assert.equal(result.coveredSegments, 0);
  assert.equal(result.source, 'FREE_FLOW');
  assert.equal(result.appliesToFare, false);
});

test('eta derives free-flow minutes from distance when the caller has none', () => {
  const svc = etaService();
  const result = svc.computeEta({ originLat: 13.75, originLng: 100.5, destLat: 13.8, destLng: 100.55, enabled: true }, []);
  const km = svc.distanceKm(13.75, 100.5, 13.8, 100.55);
  assert.ok(Math.abs(result.distanceKm - km) < 0.02, `distance=${result.distanceKm} vs ${km}`);
  // 25 kph free flow
  assert.equal(result.freeFlowMins, Math.max(1, Math.round((km / 25) * 60)));
});

test('eta estimate() never throws when the traffic query fails', async () => {
  const svc = new TrafficEtaService({ query: async () => { throw new Error('relation missing'); } });
  process.env.TRAFFIC_INTELLIGENCE_ENABLED = '1';
  try {
    const result = await svc.estimate(trip);
    assert.equal(result.enabled, true);
    assert.equal(result.source, 'FREE_FLOW');
    assert.equal(result.factor, 1);
    assert.equal(result.appliesToFare, false);
  } finally {
    delete process.env.TRAFFIC_INTELLIGENCE_ENABLED;
  }
});

// ---------------------------------------------------------------------------
// traffic_segment_ref geometry (per-way reference row for map overlays)
// ---------------------------------------------------------------------------

const tracePoint = (i, lat, lng) => ({ id: `p${i}`, driverId: 'd1', lat, lng, observedAt: i * 1000, speedKph: 30 });

test('segment refs build one LineString per matched way', () => {
  const edges = [
    { way_id: 11, speed: 40, speed_limit: 50 },
    { way_id: 22, speed: 30, speed_limit: 0 },
  ];
  const points = [
    tracePoint(0, 13.75, 100.5),
    tracePoint(1, 13.7505, 100.5),
    tracePoint(2, 13.751, 100.5),
    tracePoint(3, 13.752, 100.51),
  ];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.1 },
    { edge_index: 0, distance_along_edge: 0.5 },
    { edge_index: 1, distance_along_edge: 0.2 },
    { edge_index: 1, distance_along_edge: 0.6 },
  ];

  const refs = worker().computeSegmentRefs(points, edges, matched);
  const byId = new Map(refs.map((r) => [r.segmentId, r]));

  assert.equal(refs.length, 2);
  assert.equal(byId.get('11').geometry.type, 'LineString');
  assert.deepEqual(byId.get('11').geometry.coordinates, [
    [100.5, 13.75],
    [100.5, 13.7505],
  ]);
  assert.equal(byId.get('11').referenceSpeedKph, 50); // speed_limit wins
  assert.equal(byId.get('22').referenceSpeedKph, 30); // falls back to edge.speed
  assert.deepEqual(byId.get('22').geometry.coordinates, [
    [100.5, 13.751],
    [100.51, 13.752],
  ]);
});

test('segment refs collapse GPS jitter and drop unmatched points', () => {
  const edges = [{ way_id: 11, speed: 40, speed_limit: 50 }];
  const points = [
    tracePoint(0, 13.75, 100.5),
    tracePoint(1, 13.750001, 100.5), // ~0.1 m apart -> collapsed
    tracePoint(2, 13.751, 100.5),
  ];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.1 },
    { edge_index: 0, distance_along_edge: 0.2 },
    { edge_index: 0, distance_along_edge: 0.9, type: 'unmatched' },
  ];

  const refs = worker().computeSegmentRefs(points, edges, matched);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].pointCount, 1);
  assert.equal(refs[0].geometry.type, 'Point');
});

test('segment refs accept Valhalla matched lat/lon when present', () => {
  const edges = [{ way_id: 11, speed: 40, speed_limit: 50 }];
  const points = [tracePoint(0, 13.75, 100.5), tracePoint(1, 13.76, 100.51)];
  const matched = [
    { edge_index: 0, distance_along_edge: 0.1, lat: 13.7502, lon: 100.5002 },
    { edge_index: 0, distance_along_edge: 0.5, lat: 13.7508, lon: 100.5008 },
  ];

  const refs = worker().computeSegmentRefs(points, edges, matched);
  assert.deepEqual(refs[0].geometry.coordinates, [
    [100.5002, 13.7502],
    [100.5008, 13.7508],
  ]);
  assert.ok(Math.abs(refs[0].centerLat - 13.7505) < 1e-9);
});

test.after(() => { Module._load = originalLoad; });
