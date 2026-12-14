// In-app inbox + notification fan-out for DAR §12: delivery must persist, and
// the citizen room must be the requester's own room.
const test = require('node:test');
const assert = require('node:assert/strict');

const { DisasterInboxService } = require('../dist/disaster-response/disaster-inbox.service.js');
const { DisasterNotifyService } = require('../dist/disaster-response/disaster-notify.service.js');

function fakeGateway() {
  const emits = [];
  return {
    emits,
    emit(room, event, payload) {
      emits.push({ room, event, payload });
    },
    emitMany(rooms, event, payload) {
      for (const room of rooms) emits.push({ room, event, payload });
    },
  };
}

const incident = (overrides = {}) => ({
  id: 'inc-1',
  requestId: 'req-1',
  category: 'FOOD_WATER',
  incidentState: 'VERIFIED',
  priority: 'P3',
  affectedCount: 4,
  vulnerable: { elderly: 1, children: 2, disabled: 0, medical: 0 },
  reporterIsVictim: true,
  reporterName: null,
  needDescription: null,
  addressText: null,
  floodDepthCm: null,
  lat: null,
  lng: null,
  requesterPhone: null,
  requesterUserId: 'user-42',
  organizationId: 'org-9',
  verifiedAt: null,
  referredTo: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

test('inbox: items persist, newest first, and unread counts across the inbox', async () => {
  const inbox = new DisasterInboxService();
  const target = { kind: 'USER', id: 'user-42' };

  const first = await inbox.deliver(target, { type: 'A', title: 'one', body: 'b1' });
  await inbox.deliver(target, { type: 'B', title: 'two', body: 'b2' });

  const listed = await inbox.list(target);
  assert.equal(listed.items.length, 2);
  assert.equal(listed.items[0].title, 'two', 'newest item is first');
  assert.equal(listed.unread, 2);

  const read = await inbox.markRead(target, first.id);
  assert.equal(read.updated, true);
  const after = await inbox.list(target);
  assert.equal(after.unread, 1);
  assert.ok(after.items.find((i) => i.id === first.id).readAt);

  const all = await inbox.markAllRead(target);
  assert.equal(all.updated, 1);
  assert.equal((await inbox.list(target)).unread, 0);

  // Idempotent: marking the same item read twice changes nothing.
  assert.equal((await inbox.markRead(target, first.id)).updated, false);
});

test('inbox: separate recipients never share a key', async () => {
  const inbox = new DisasterInboxService();
  await inbox.deliver({ kind: 'USER', id: 'u1' }, { type: 'X', title: 't', body: 'b' });
  await inbox.deliver({ kind: 'PROVIDER', id: 'u1' }, { type: 'X', title: 'p', body: 'b' });

  assert.equal(inbox.key({ kind: 'USER', id: 'u1' }), 'disaster:inbox:user:u1');
  assert.equal(inbox.key({ kind: 'PROVIDER', id: 'u1' }), 'disaster:inbox:provider:u1');
  assert.equal((await inbox.list({ kind: 'ADMIN' })).items.length, 0);
  assert.equal((await inbox.list({ kind: 'ORG', id: 'u1' })).items.length, 0);
});

test('incidentCreated notifies admin + org inboxes and the requester, in the requester room', async () => {
  const gateway = fakeGateway();
  const inbox = new DisasterInboxService();
  const notify = new DisasterNotifyService(gateway, inbox);

  await notify.incidentCreated(incident());

  const admin = await inbox.list({ kind: 'ADMIN' });
  assert.equal(admin.unread, 1);
  assert.equal(admin.items[0].type, 'DISASTER_INCIDENT_CREATED');

  const org = await inbox.list({ kind: 'ORG', id: 'org-9' });
  assert.equal(org.items.length, 1, 'the accountable organization is notified too');

  const citizen = await inbox.list({ kind: 'USER', id: 'user-42' });
  assert.equal(citizen.items[0].type, 'DISASTER_INCIDENT_ACKNOWLEDGED');

  const rooms = gateway.emits.map((e) => e.room);
  assert.ok(rooms.includes('disaster:user:user-42'), 'citizen room is the requester user id');
  assert.equal(rooms.includes('disaster:user:inc-1'), false, 'never the incident id');
  assert.ok(rooms.includes('disaster:admin'));
});

test('incidentUpdated tells the requester in plain language and keeps admin in sync', async () => {
  const gateway = fakeGateway();
  const inbox = new DisasterInboxService();
  const notify = new DisasterNotifyService(gateway, inbox);

  await notify.incidentUpdated(incident({ incidentState: 'EN_ROUTE' }));

  const citizen = await inbox.list({ kind: 'USER', id: 'user-42' });
  assert.equal(citizen.items[0].body, 'ทีมกำลังเดินทางไป');
  assert.equal(citizen.items[0].data.incidentState, 'EN_ROUTE');

  const socketEvent = gateway.emits.find((e) => e.room === 'disaster:user:user-42');
  assert.equal(socketEvent.event, 'DISASTER_INCIDENT_UPDATED');
});

test('offerNew lands in the team inbox and its own room only', async () => {
  const gateway = fakeGateway();
  const inbox = new DisasterInboxService();
  const notify = new DisasterNotifyService(gateway, inbox);

  await notify.offerNew('prov-7', { assignmentId: 'a1', incidentId: 'inc-1' });

  const provider = await inbox.list({ kind: 'PROVIDER', id: 'prov-7' });
  assert.equal(provider.items[0].type, 'DISASTER_OFFER_NEW');
  assert.equal(provider.items[0].data.assignmentId, 'a1');

  assert.equal(gateway.emits.length, 1);
  assert.equal(gateway.emits[0].room, 'disaster:provider:prov-7');
  assert.equal((await inbox.list({ kind: 'PROVIDER', id: 'prov-8' })).items.length, 0);
});

test('UNVERIFIED alerts are never delivered, verified ones reach the desk', async () => {
  const inbox = new DisasterInboxService();
  const notify = new DisasterNotifyService(fakeGateway(), inbox);

  await notify.alertPublished({ id: 'al-1', category: 'FLOOD_WARNING', title: 'rumour', confidence: 'UNVERIFIED' });
  assert.equal((await inbox.list({ kind: 'ADMIN' })).items.length, 0);

  await notify.alertPublished({ id: 'al-2', category: 'FLOOD_WARNING', title: 'น้ำขึ้น', confidence: 'VERIFIED' });
  const admin = await inbox.list({ kind: 'ADMIN' });
  assert.equal(admin.items.length, 1);
  assert.match(admin.items[0].title, /น้ำขึ้น/);
});

test('inbox read failures degrade to the memory copy instead of throwing', async () => {
  const broken = new DisasterInboxService({
    lpush: async () => {
      throw new Error('redis down');
    },
    lrange: async () => {
      throw new Error('redis down');
    },
    ltrim: async () => {},
    expire: async () => {},
  });
  const target = { kind: 'USER', id: 'u9' };
  await broken.deliver(target, { type: 'A', title: 'still here', body: 'b' });
  const listed = await broken.list(target);
  assert.equal(listed.items[0].title, 'still here');
});
