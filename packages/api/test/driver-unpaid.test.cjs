// Driver unpaid-fare report: own completed trip only, one ticket per trip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DriverController } = require('../dist/driver.controller.js');
const status = (e) => (typeof e.getStatus === 'function' ? e.getStatus() : 0);

function ctl(trip, existing = []) {
  const tickets = [];
  const ds = { query: async (q) => (q.includes('FROM trips') ? (trip ? [trip] : []) : existing) };
  const support = { createTicket: async (t) => { tickets.push(t); return { ticketNo: 'TCK-1' }; } };
  return { c: new DriverController({}, undefined, ds, support), tickets };
}
const req = { user: { sub: 'd1' } };

test('cannot report someone else\'s or an unfinished trip', async () => {
  await assert.rejects(ctl({ id: 't', driver_id: 'd2', status: 'COMPLETED' }).c.reportUnpaidFare('t', {}, req), (e) => status(e) === 403);
  await assert.rejects(ctl({ id: 't', driver_id: 'd1', status: 'IN_PROGRESS' }).c.reportUnpaidFare('t', {}, req), (e) => status(e) === 403);
});

test('creates one HIGH priority UNPAID_FARE ticket per trip', async () => {
  const { c, tickets } = ctl({ id: 't', driver_id: 'd1', passenger_id: 'p1', fare: 40, status: 'COMPLETED' });
  const r = await c.reportUnpaidFare('t', { note: 'วิ่งหนี' }, req);
  assert.equal(r.ticketNo, 'TCK-1');
  assert.equal(tickets[0].category, 'UNPAID_FARE');
  assert.equal(tickets[0].priority, 'HIGH');
  const again = ctl({ id: 't', driver_id: 'd1', status: 'COMPLETED' }, [{ ticket_no: 'TCK-1' }]);
  assert.equal((await again.c.reportUnpaidFare('t', {}, req)).alreadyReported, true);
  assert.equal(again.tickets.length, 0);
});
