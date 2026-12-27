const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const axios = require('axios');
const { MapService } = require('../dist/map.service.js');

function makeRedis() {
  const store = new Map();
  const sets = [];
  return {
    store,
    sets,
    get: async (k) => (store.has(k) ? store.get(k) : null),
    set: async (k, v, mode, ttl) => {
      store.set(k, v);
      sets.push({ k, v, mode, ttl });
      return 'OK';
    },
  };
}

test('MapService keeps 0-arg constructor and getRoutingInfo compatibility', async () => {
  const svc = new MapService();
  const route = await svc.getRoutingInfo(13.7466, 100.5348, 13.7371, 100.5604);
  assert.ok(route.distanceKm > 0);
  assert.ok(route.durationMins >= 1);
});

test('MapService reverseGeocode validates coordinate bounds', async () => {
  const svc = new MapService();
  await assert.rejects(() => svc.reverseGeocode(95, 100), /Invalid coordinates/);
  await assert.rejects(() => svc.reverseGeocode(13.7, 200), /Invalid coordinates/);
});

test('MapService searchPlaces matches local Win stations and landmarks without calling Nominatim', async () => {
  let called = 0;
  const origGet = axios.get;
  axios.get = async () => {
    called += 1;
    return { data: [] };
  };
  try {
    const stationSvc = {
      getStations: async () => [
        { id: 'WIN-TEST', name: 'วินตลาดสยาม', area: 'ปทุมวัน', district: 'ปทุมวัน', lat: 13.745, lng: 100.534, isActive: true },
      ],
    };
    const svc = new MapService(makeRedis(), stationSvc);
    const res = await svc.searchPlaces('สยาม', 2);
    assert.equal(res.length, 2);
    assert.equal(res[0].source, 'STATION');
    assert.equal(res[1].source, 'POPULAR');
    assert.equal(called, 0, 'must not call upstream when local matches satisfy limit');
  } finally {
    axios.get = origGet;
  }
});

test('MapService caches reverseGeocode by ~11m grid for 30 days and falls back gracefully on upstream error', async () => {
  const redis = makeRedis();
  let calls = 0;
  const origGet = axios.get;
  axios.get = async () => {
    calls += 1;
    return {
      data: {
        display_name: 'ถนนพระราม 1, ปทุมวัน, กรุงเทพมหานคร',
        address: { road: 'ถนนพระราม 1', suburb: 'ปทุมวัน' },
      },
    };
  };
  try {
    const svc = new MapService(redis);
    const first = await svc.reverseGeocode(13.74661, 100.53481);
    assert.equal(first.source, 'NOMINATIM');
    assert.equal(first.shortAddress, 'ถนนพระราม 1, ปทุมวัน');
    assert.equal(redis.sets[0].ttl, 60 * 60 * 24 * 30);

    const second = await svc.reverseGeocode(13.74664, 100.53484);
    assert.equal(second.source, 'CACHE');
    assert.equal(calls, 1, 'nearby coordinates in same 4-decimal grid must hit Redis cache');

    axios.get = async () => {
      throw new Error('timeout');
    };
    const fallback = await svc.reverseGeocode(13.9999, 100.9999);
    assert.equal(fallback.source, 'FALLBACK');
    assert.equal(fallback.shortAddress, '13.9999, 100.9999');
  } finally {
    axios.get = origGet;
  }
});
