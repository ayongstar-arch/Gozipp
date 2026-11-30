const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class FakeRedis {
  constructor() {
    this.kv = new Map();
    this.lists = new Map();
  }
  on() {}
  async get(key) {
    return this.kv.has(key) ? this.kv.get(key) : null;
  }
  async set(key, value) {
    this.kv.set(key, String(value));
    return 'OK';
  }
  async lpush(key, value) {
    const arr = this.lists.get(key) || [];
    arr.unshift(String(value));
    this.lists.set(key, arr);
    return arr.length;
  }
  async ltrim(key, start, stop) {
    const arr = this.lists.get(key) || [];
    this.lists.set(key, arr.slice(start, stop + 1));
    return 'OK';
  }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ioredis') return { __esModule: true, default: FakeRedis };
  return originalLoad.call(this, request, parent, isMain);
};

const { ServiceZoneService } = require('../dist/service-zone.service.js');

test('ServiceZoneService enforces RESTRICTED_ZONES geo-fencing and service types', async () => {
  const svc = new ServiceZoneService();

  // Default mode is ALL_THAILAND unless GEO_ROLLOUT_MODE=RESTRICTED_ZONES
  const initialConfig = svc.getConfig();
  assert.equal(initialConfig.mode, 'ALL_THAILAND');
  assert.ok(initialConfig.zones.length >= 1);

  const chiangMaiOpen = svc.checkAvailability(18.7883, 98.9853, 'MOTO');
  assert.equal(chiangMaiOpen.available, true);
  assert.equal(chiangMaiOpen.mode, 'ALL_THAILAND');

  // Switch to RESTRICTED_ZONES
  await svc.setRolloutMode('RESTRICTED_ZONES');

  // Inside Samut Prakan pilot zone -> allowed
  const samutPrakan = svc.checkAvailability(13.5991, 100.6350, 'MOTO');
  assert.equal(samutPrakan.available, true);
  assert.equal(samutPrakan.reason, 'OK');
  assert.equal(samutPrakan.matchedZone.id, 'ZONE-SAMUTPRAKAN');

  // Outside all active zones -> blocked
  const chiangMaiBlocked = svc.checkAvailability(18.7883, 98.9853, 'MOTO');
  assert.equal(chiangMaiBlocked.available, false);
  assert.equal(chiangMaiBlocked.reason, 'OUT_OF_SERVICE_AREA');
  assert.equal(chiangMaiBlocked.matchedZone, null);

  // Toggle MOTO off in Samut Prakan -> MOTO blocked, TAXI still allowed
  await svc.toggleZone('ZONE-SAMUTPRAKAN', { allowMoto: false });
  const motoDisabled = svc.checkAvailability(13.5991, 100.6350, 'MOTO');
  assert.equal(motoDisabled.available, false);
  assert.equal(motoDisabled.reason, 'SERVICE_DISABLED_IN_ZONE');

  const taxiStillAllowed = svc.checkAvailability(13.5991, 100.6350, 'TAXI');
  assert.equal(taxiStillAllowed.available, true);
  assert.equal(taxiStillAllowed.reason, 'OK');
});

test('ServiceZoneService validates upsertZone, deletes zones, and clusters out-of-zone demand', async () => {
  const svc = new ServiceZoneService();
  await svc.setRolloutMode('RESTRICTED_ZONES');

  await assert.rejects(
    svc.upsertZone({ name: '', centerLat: 13.7, centerLng: 100.5, radiusKm: 10 }),
    /กรุณาระบุชื่อโซนพื้นที่/,
  );

  await assert.rejects(
    svc.upsertZone({ name: 'Bad Radius', centerLat: 13.7, centerLng: 100.5, radiusKm: 200 }),
    /รัศมีโซนต้องอยู่ระหว่าง 0\.5 ถึง 150 กม\./,
  );

  const created = await svc.upsertZone({
    id: 'ZONE-CUSTOM-TEST',
    name: 'โซนทดสอบเชียงใหม่',
    province: 'เชียงใหม่',
    centerLat: 18.7883,
    centerLng: 98.9853,
    radiusKm: 10,
    isActive: true,
    allowMoto: true,
    allowTaxi: true,
  });
  assert.equal(created.id, 'ZONE-CUSTOM-TEST');

  const inCustom = svc.checkAvailability(18.7883, 98.9853, 'MOTO');
  assert.equal(inCustom.available, true);
  assert.equal(inCustom.matchedZone.id, 'ZONE-CUSTOM-TEST');

  const delRes = await svc.deleteZone('ZONE-CUSTOM-TEST');
  assert.equal(delRes.success, true);

  await assert.rejects(svc.deleteZone('ZONE-CUSTOM-TEST'), /ไม่พบโซนพื้นที่รหัส/);

  // Out-of-zone demand clustering
  await svc.recordOutOfZoneDemand(18.7883, 98.9853, 'MOTO', 'Nimman, Chiang Mai');
  await svc.recordOutOfZoneDemand(18.7885, 98.9851, 'TAXI', 'Nimman, Chiang Mai');
  const summary = svc.getOutOfZoneDemand();
  assert.equal(summary.totalAttempts, 2);
  assert.equal(summary.hotspots.length, 1);
  assert.equal(summary.hotspots[0].count, 2);
  assert.equal(summary.hotspots[0].services.MOTO, 1);
  assert.equal(summary.hotspots[0].services.TAXI, 1);
});

test.after(() => {
  Module._load = originalLoad;
});
