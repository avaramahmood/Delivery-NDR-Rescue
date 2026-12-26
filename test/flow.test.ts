// A chat that goes wrong slowly: every message looks fine, and nothing gets settled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step, type Flow } from '../src/agent/flow.ts';
import { Store } from '../src/store.ts';
import { Agent } from '../src/agent/engine.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { FakeTms } from './support/fakeTms.ts';

const play = (steps: Parameters<typeof step>[1][]) => {
  let flow: Flow | undefined;
  return steps.map((s) => { const r = step(flow, s); flow = r.flow; return r.concern; });
};

test('five messages that settle nothing raise one flag, and progress starts the count again', () => {
  const idle = { settled: {}, confirming: false };
  assert.deepEqual(play([idle, idle, idle, idle, idle, idle, idle]), [null, null, null, null, 'going_in_circles', null, null]);
  const day = { settled: { kind: 'reattempt', date: '2026-12-30' }, confirming: false };
  assert.deepEqual(play([idle, idle, idle, idle, day, day, day, day, day]), Array(9).fill(null), 'choosing a day is progress');
  assert.equal(play([idle, idle, idle, idle, day, day, day, day, day, day]).at(-1), 'going_in_circles');
});

test('an address sent in pieces is progress', () => {
  const a = [{}, { line1: '12 MG Road' }, { line1: '12 MG Road', landmark: 'temple' }, { line1: '12 MG Road', landmark: 'temple', pincode: '560001' }];
  assert.deepEqual(play(a.map((s) => ({ settled: { kind: 'address', ...s }, confirming: false }))), [null, null, null, null]);
});

test('three unsure readings in a row, but not three spread out', () => {
  const m = (confidence?: number) => ({ settled: {}, confirming: false, confidence });
  assert.equal(play([m(0.4), m(0.3), m(0.5)]).at(-1), 'low_confidence');
  assert.deepEqual(play([m(0.4), m(0.3), m(0.95), m(0.4)]), [null, null, null, null]);
  assert.deepEqual(play([m(0.4), m(0.3), m(undefined), m(0.4)]), [null, null, null, null], 'a plain yes or no is not unsure');
});

async function chat(reason_code: string) {
  const now = () => new Date('2026-12-28T04:30:00Z');
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const alerts: string[] = [];
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb: PolicyKb.load(), alert: (_c, reason) => { alerts.push(reason); },
    config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800-000-0000' } });
  const ndr = tms.addNdr({ reason_code });
  const id = (await agent.startByAwb(ndr.awb, tms.apiKey, 'eval')).conversation.id;
  return { tms, ndr, alerts, say: async (m: string) => (await agent.handleCustomerMessage(id, m)).join('\n'), conv: async () => (await store.getConversation(id))! };
}

test('a customer who keeps changing the day: the desk is asked to look, the bot still books it', async () => {
  const h = await chat('CUSTOMER_NOT_REACHABLE');
  for (const m of ['tomorrow morning', 'wednesday evening', 'tomorrow evening']) await h.say(m);
  assert.equal((await h.conv()).needs_ops, 0);
  assert.match(await h.say('wednesday morning'), /30 Dec, morning[\s\S]*delivery team to look/);
  assert.equal((await h.conv()).ops_reason, 'keeps_changing');
  assert.equal(h.tms.writeCalls.length, 0);
  await h.say('yes');
  const c = await h.conv();
  assert.deepEqual([c.state, c.needs_ops], ['resolved', 0], 'a finished booking clears the flag');
  assert.deepEqual(h.tms.shipments.get(h.ndr.awb)!.next_attempt, { date: '2026-12-30', slot: 'morning' });
  assert.deepEqual(h.alerts, ['keeps_changing']);
});

test('a long but healthy chat is left alone', async () => {
  const h = await chat('ADDRESS_ISSUE');
  for (const m of ['hello', 'flat 12, Rose Apartments, Link Road', 'near the big temple', '400050', 'yes', 'tomorrow', 'evening', 'yes']) {
    await h.say(m);
    assert.equal((await h.conv()).needs_ops, 0, m);
  }
  assert.equal(h.alerts.length, 0);
});

test('questions that go round and round are noticed once', async () => {
  const h = await chat('CUSTOMER_NOT_REACHABLE');
  const said: string[] = [];
  for (let i = 0; i < 7; i++) said.push(await h.say(i % 2 ? 'what is in the parcel?' : 'how much do I have to pay?'));
  assert.equal((await h.conv()).needs_ops, 1);
  assert.equal(said.filter((m) => /delivery team to look/.test(m)).length <= 1, true);
});
