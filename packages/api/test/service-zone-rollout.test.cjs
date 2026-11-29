const test = require('node:test');
const assert = require('node:assert/strict');

const { ServiceZoneService } = require('../dist/service-zone.service.js');

function createSilentZoneService() {
  const svc = new ServiceZoneService();
  svc.redis = {
    get: async () => null,
    set: async () => 'OK',
    lpush: async () => 1,
    ltrim: async () => 'OK',
    on: () => {},
  };
  return svc;
}

test('GEO-01: Samut Prakan pilot zone is preconfigured and enforces RESTRICTED_ZONES accurately', async () => {
  const svc = createSilentZoneService();
  await svc.setRolloutMode('RESTRICTED_ZONES');

  // Inside Samut Prakan (Pak Nam / Samrong / Bang Phli / Suvarnabhumi)
  const pakNam = svc.checkAvailability(13.5991, 100.5998, 'MOTO');
  assert.equal(pakNam.available, true);
  assert.equal(pakNam.matchedZone.id, 'ZONE-SAMUTPRAKAN');

  const suvarnabhumi = svc.checkAvailability(13.6900, 100.7501, 'TAXI');
  assert.equal(suvarnabhumi.available, true);
  assert.equal(suvarnabhumi.matchedZone.id, 'ZONE-SAMUTPRAKAN');

  // Outside Samut Prakan (Chiang Mai & Don Mueang)
  const chiangMai = svc.checkAvailability(18.7883, 98.9853, 'MOTO');
  assert.equal(chiangMai.available, false);
  assert.equal(chiangMai.reason, 'OUT_OF_SERVICE_AREA');
  assert.ok(chiangMai.message.includes('สมุทรปราการ'));
  assert.ok(chiangMai.nearestZone.distanceKm > 500);
});

test('GEO-02: Per-zone MOTO vs TAXI switches isolate services independently', async () => {
  const svc = createSilentZoneService();
  await svc.setRolloutMode('RESTRICTED_ZONES');
  await svc.toggleZone('ZONE-SAMUTPRAKAN', { allowMoto: true, allowTaxi: false });

  const motoOk = svc.checkAvailability(13.5991, 100.6350, 'MOTO');
  assert.equal(motoOk.available, true);

  const taxiBlocked = svc.checkAvailability(13.5991, 100.6350, 'TAXI');
  assert.equal(taxiBlocked.available, false);
  assert.equal(taxiBlocked.reason, 'SERVICE_DISABLED_IN_ZONE');
});

test('GEO-03: Admin can activate/add a new zone with 1 click and expand coverage immediately', async () => {
  const svc = createSilentZoneService();
  await svc.setRolloutMode('RESTRICTED_ZONES');

  // Before opening Chiang Mai
  assert.equal(svc.checkAvailability(18.7883, 98.9853, 'MOTO').available, false);

  // Admin adds & activates Chiang Mai zone
  await svc.upsertZone({
    id: 'ZONE-CHIANGMAI',
    name: 'โซนจังหวัดเชียงใหม่',
    province: 'เชียงใหม่',
    centerLat: 18.7883,
    centerLng: 98.9853,
    radiusKm: 12,
    isActive: true,
    allowMoto: true,
    allowTaxi: true,
  });

  const after = svc.checkAvailability(18.7883, 98.9853, 'MOTO');
  assert.equal(after.available, true);
  assert.equal(after.matchedZone.id, 'ZONE-CHIANGMAI');
});

test('GEO-04: Out-of-zone ride attempts are clustered into expansion hotspots for Admin', async () => {
  const svc = createSilentZoneService();
  await svc.recordOutOfZoneDemand(13.8621, 100.5144, 'MOTO', 'แคราย นนทบุรี');
  await svc.recordOutOfZoneDemand(13.8625, 100.5148, 'TAXI', 'งามวงศ์วาน นนทบุรี');
  await svc.recordOutOfZoneDemand(18.7883, 98.9853, 'MOTO', 'นิมมาน เชียงใหม่');

  const demand = svc.getOutOfZoneDemand();
  assert.equal(demand.totalAttempts, 3);
  assert.equal(demand.hotspots[0].count, 2);
  assert.equal(demand.hotspots[0].services.MOTO, 1);
  assert.equal(demand.hotspots[0].services.TAXI, 1);
});
