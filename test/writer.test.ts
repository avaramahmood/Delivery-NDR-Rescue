import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { WriteExecutor, idempotencyKey } from '../src/tms/writer.ts';
import { FakeTms } from './support/fakeTms.ts';

const NOW = new Date('2026-12-25T06:00:00Z'); // Friday, 11:30 IST

async function setup() {
  const store = await Store.open(':memory:');
  const tms = new FakeTms({ now: () => NOW });
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const writer = new WriteExecutor(store, () => NOW);
  const ctx = { conversationId: 'c1', awb: ndr.awb, ndrId: ndr.ndr_id };
  return { store, tms, ndr, writer, ctx };
}

const SAT_EVENING = { date: '2026-12-26', slot: 'evening' as const };

test('idempotency key is stable for the same intent and changes with the payload', () => {
  const a = idempotencyKey('A1', 'N1', 'reattempt', { date: '2026-12-26', slot: 'evening' });
  const b = idempotencyKey('A1', 'N1', 'reattempt', { slot: 'evening', date: '2026-12-26' });
  const c = idempotencyKey('A1', 'N1', 'reattempt', { date: '2026-12-26', slot: 'morning' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('lost response: the write is confirmed by reading the shipment back, and applied once', async () => {
  const { tms, writer, ctx } = await setup();
  tms.faults = ['lost'];
  const r = await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.verifiedBy, 'readback');
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('the same write executed twice (duplicate message) reaches the TMS once', async () => {
  const { tms, writer, ctx } = await setup();
  await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  const second = await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  assert.equal(second.ok && second.replayed, true);
  assert.equal(tms.writeCalls.length, 1);
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('TMS down and readback fails: reported as unconfirmed, then a background retry applies it once', async () => {
  const { tms, writer, ctx, store } = await setup();
  tms.faults = ['down'];
  tms.readFaults = ['down'];
  const r = await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  assert.deepEqual(r.ok === false && [r.code, r.retryable], ['TMS_UNAVAILABLE', true]);
  assert.equal((await store.writesByStatus('unconfirmed')).length, 1);

  const retried = await writer.retryUnconfirmed(() => tms);
  assert.equal(retried.length, 1);
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 1);
  assert.equal((await store.writesByStatus('unconfirmed')).length, 0);
});

test('a retry after a lost write whose readback failed still lands exactly once', async () => {
  const { tms, writer, ctx } = await setup();
  tms.faults = ['lost'];
  tms.readFaults = ['down'];
  const first = await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  assert.equal(first.ok, false);
  await writer.retryUnconfirmed(() => tms);
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('business rejection comes back with the TMS code and is not retried', async () => {
  const { tms, writer, ctx } = await setup();
  const r = await writer.execute(tms, ctx, 'reattempt', { date: '2026-12-27', slot: 'morning' });
  assert.deepEqual(r.ok === false && [r.code, r.retryable], ['SUNDAY', false]);
  assert.equal(tms.writeCalls.length, 1);
});

test('a second, different reschedule for the same NDR is blocked (no double booking)', async () => {
  const { tms, writer, ctx } = await setup();
  await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  const r = await writer.execute(tms, ctx, 'reattempt', { date: '2026-12-28', slot: 'morning' });
  assert.equal(r.ok === false && r.code, 'ALREADY_SCHEDULED');
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('nothing is re-scheduled after an RTO, even though the TMS itself would allow it', async () => {
  const { tms, writer, ctx } = await setup();
  await writer.execute(tms, ctx, 'rto', { reason: 'Customer says not ordered' });
  const r = await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  assert.equal(r.ok === false && r.code, 'RTO_CONFIRMED');
  assert.equal(tms.events(ctx.awb, 'REATTEMPT_SCHEDULED'), 0);
});

test('every write leaves a timeline trail', async () => {
  const { tms, writer, ctx, store } = await setup();
  tms.faults = ['lost'];
  await writer.execute(tms, ctx, 'reattempt', SAT_EVENING);
  const types = (await store.listEvents({ awb: ctx.awb })).map((e) => e.type);
  assert.deepEqual(types, ['TMS_WRITE_REQUESTED', 'TMS_WRITE_UNCONFIRMED', 'TMS_WRITE_VERIFIED']);
});

test('two identical writes racing each other reach the TMS once', async () => {
  const { tms, writer, ctx } = await setup();
  const [a, b] = await Promise.all([
    writer.execute(tms, ctx, 'reattempt', SAT_EVENING),
    writer.execute(tms, ctx, 'reattempt', SAT_EVENING),
  ]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(tms.writeCalls.length, 1);
});
