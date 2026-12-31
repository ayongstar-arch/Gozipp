// The trip room carries chat, status and live positions: it must be empty once the trip is over,
// and an offer must not show the passenger's private landmark note.
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { AppGateway } = require('../dist/app.gateway.js');
const { PassengerService } = require('../dist/passenger.service.js');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

function gateway(status) {
  const calls = [];
  let onMessage;
  const g = Object.assign(Object.create(AppGateway.prototype), {
    logger: quiet,
    connectedUsers: new Map([['s', { userId: 'u', role: 'PASSENGER' }]]),
    subscriber: { subscribe: async () => {}, on: (_e, fn) => (onMessage = fn) },
    server: {
      in: (room) => ({ socketsLeave: (r) => calls.push(['leave', room, r]), socketsJoin: () => {} }),
      to: (room) => ({ emit: (event, data) => calls.push(['emit', room, event, data]) }),
    },
    passengerService: { getTripStatusFor: async () => status },
    chatService: { saveMessage: async (m) => (calls.push(['saved']), m) },
  });
  const client = { id: 's', join: (r) => calls.push(['join', r]), emit: (e, d) => calls.push(['reply', e, d]) };
  return { g, calls, client, relay: async (evt) => { await g.onModuleInit(); onMessage('admin:trip:intervention', JSON.stringify(evt)); } };
}

for (const type of ['TRIP_CANCELLED', 'TRIP_COMPLETED']) {
  test(`${type}: everybody is told first, then the room is emptied`, async () => {
    const { calls, relay } = gateway();
    await relay({ type, tripId: 't', passengerId: 'p', driverId: 'd', status: type.slice(5) });
    assert.deepEqual(calls.at(-1), ['leave', 'trip:t', 'trip:t']);
    assert.ok(calls.some((c) => c[1] === 'trip:t' && c[2] === 'TRIP_STATUS_UPDATE'));
  });
}

test('a live trip can be joined; a finished one only says how it ended; a stranger is refused', async () => {
  const live = gateway('IN_PROGRESS');
  await live.g.handleTripJoinRoom({ tripId: 't' }, live.client);
  assert.deepEqual(live.calls, [['join', 'trip:t']]);
  const over = gateway('COMPLETED');
  await over.g.handleChatJoinRoom({ tripId: 't' }, over.client);
  assert.deepEqual(over.calls, [['reply', 'TRIP_STATUS_UPDATE', { tripId: 't', status: 'COMPLETED' }]]);
  const stranger = gateway(null);
  await stranger.g.handleTripJoinRoom({ tripId: 't' }, stranger.client);
  assert.equal(stranger.calls[0][1], 'TRIP_ERROR');
});

test('no chat message is stored or sent after the trip', async () => {
  const { g, calls, client } = gateway('CANCELLED');
  await g.handleChatSend({ tripId: 't', content: 'hello' }, client);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'CHAT_ERROR');
});

test('an offer carries the pickup address but not the landmark note', async () => {
  const service = Object.assign(Object.create(PassengerService.prototype), {
    tripRepo: { findOne: async () => ({ id: 't', passenger_id: 'p', pickup_address: 'A', pickup_note: 'SECRET', fare: 1 }) },
    passengerRepo: { findOne: async () => null },
  });
  const trip = await service.getTripForDispatch('t');
  assert.equal(trip.pickup.address, 'A');
  assert.ok(!JSON.stringify(trip).includes('SECRET'));
});
