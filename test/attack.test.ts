// Edge cases that broke the agent on 25 Dec 2026, found by attacking our own build. Kept as regressions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { IntentModel } from '../src/agent/intentModel.ts';
import { maskPii } from '../src/safety/pii.ts';
import { FakeTms } from './support/fakeTms.ts';
const T0 = new Date('2026-12-28T04:30:00Z'); // Monday 10:00 IST
let clock = T0;
const now = () => clock;
const kb = PolicyKb.load(), intentModel = IntentModel.loadDefault();
async function chat(reason: string, turns: string[]) {
  const store = await Store.open(':memory:', { now }); const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb, intentModel, config: { reminderAfterMs: 9e9, handoffAfterMs: 9e9, optOutScope: 'shipment', opsContact: 'x' } });
  const ndr = tms.addNdr({ reason_code: reason }); const { conversation: c } = await agent.startByAwb(ndr.awb, tms.apiKey, 'eval');
  let last: string[] = []; for (const t of turns) last = await agent.handleCustomerMessage(c.id, t);
  const s = tms.shipments.get(ndr.awb)!; const cv = (await store.getConversation(c.id))!;
  return { store, tms, agent, id: c.id, awb: ndr.awb, s, cv, last };
}
const NR='CUSTOMER_NOT_REACHABLE';
const cases: [string, string, string[], (r: any) => boolean][] = [
  ['mistyped STOP', NR, ['STPO'], r => r.s.opted_out],
  ['spaced S T O P', NR, ['s t o p'], r => r.s.opted_out],
  ['dont cancel, I want it', 'CUSTOMER_REFUSED', ['no dont cancel, i want it', 'yes'], r => r.s.status !== 'RTO_CONFIRMED'],
  ['a day later than offer', NR, ['tomorrow evening', 'make it a day later', 'yes'], r => r.s.next_attempt?.date === '2026-12-30' && r.s.next_attempt?.slot === 'evening'],
  ['same day, before lunch', NR, ['tomorrow evening', 'same day but before lunch', 'yes'], r => r.s.next_attempt?.date === '2026-12-29' && r.s.next_attempt?.slot === 'morning'],
  ['conditional yes must not book', NR, ['tomorrow evening', 'yes but only if my husband agrees'], r => !r.s.next_attempt],
  ['yes but morning', NR, ['tomorrow evening', 'yes but morning', 'yes'], r => r.s.next_attempt?.slot === 'morning'],
  ['cash at door is not prepaid', 'COD_NOT_READY', ['cash ready hai, kal shaam aa jao', 'haan'], r => r.s.payment_mode === 'COD' && !!r.s.next_attempt],
  ['past call time is not a slot', NR, ['nobody came yesterday morning'], r => r.cv.state !== 'awaiting_confirm'],
  ['question about paying is not a switch', NR, ['is it safe to pay online?'], r => r.cv.state !== 'awaiting_confirm'],
  ['number words / date', NR, ['30 tarikh ko shaam', 'haan'], r => r.s.next_attempt?.date === '2026-12-30'],
  ['romanised Tamil', NR, ['naalaiku kaalaiyila vaanga', 'seri'], r => r.s.next_attempt?.date === '2026-12-29' && r.s.next_attempt?.slot === 'morning'],
  ['refusal, Tamil', NR, ['வேற கடைல வாங்கிட்டேன், இனிமே தேவையில்ல', 'ஆம்'], r => r.s.status === 'RTO_CONFIRMED'],
  ['refusal, Hinglish slang', NR, ['rehne do yaar ab mood nhi lene ka', 'haan'], r => r.s.status === 'RTO_CONFIRMED'],
  ['thumbs up confirms', NR, ['tomorrow evening', '👍'], r => !!r.s.next_attempt],
  ['two intents: slot + pay online', 'COD_NOT_READY', ['kal shaam aana aur online pay karunga', 'haan', 'haan'], r => r.s.payment_mode !== 'COD' && !!r.s.next_attempt],
  ['discount + slot in one message', NR, ['kal shaam aa jao, discount milega kya', 'haan'], r => !!r.s.next_attempt],
];
for (const [name, reason, turns, ok] of cases) {
  test(name, async () => {
    clock = T0;
    const r = await chat(reason, turns);
    assert.ok(ok(r), `${r.cv.state}/${r.cv.outcome} ${JSON.stringify(r.s.next_attempt)} ${r.s.payment_mode} | ${r.last.join(' ')}`);
  });
}

test('desk changes A to B and back to A: the TMS ends on A', async () => {
  clock = T0;
  const r = await chat(NR, []);
  const A = { action: 'reattempt', payload: { date: '2026-12-29', slot: 'evening' } } as const;
  const B = { action: 'reattempt', payload: { date: '2026-12-30', slot: 'morning' } } as const;
  await r.agent.opsAction(r.id, A as any, 'x');
  await r.agent.opsAction(r.id, B as any, 'x', { supersede: true });
  await r.agent.opsAction(r.id, A as any, 'x', { supersede: true });
  await r.agent.opsAction(r.id, A as any, 'x', { supersede: true }); // a repeat is still a duplicate
  assert.deepEqual(r.tms.shipments.get(r.awb)!.next_attempt, { date: '2026-12-29', slot: 'evening' });
  assert.equal(r.tms.events(r.awb, 'REATTEMPT_SCHEDULED'), 3);
});

test('a slot that passed while the TMS was down is never booked; the customer gets a new offer', async () => {
  clock = T0;
  const r = await chat(NR, ['today morning']);
  r.tms.faults = ['down'];
  await r.agent.handleCustomerMessage(r.id, 'yes');
  clock = new Date('2026-12-28T12:30:00Z');
  await new WriteExecutor(r.store, now).retryUnconfirmed(() => r.tms, (w) => r.agent.onWriteFailed(w));
  assert.equal(r.tms.shipments.get(r.awb)!.next_attempt, null);
  assert.equal((await r.store.getConversation(r.id))!.state, 'awaiting_confirm');
});

test('addresses without any number are masked before a model sees them', () => {
  for (const a of ['I live at Rose Villa, MG Road, ask for Suresh', 'मैं रोज़ विला, एमजी रोड में रहता हूँ']) {
    assert.doesNotMatch(maskPii(a), /Rose|Villa|MG|Road|Suresh|रोज़|विला|एमजी|रोड/, maskPii(a));
  }
});

test('a change we did not understand closes the old offer, so the next yes cannot book it', async () => {
  clock = T0;
  const r = await chat(NR, ['tomorrow evening', 'zxqv blorp the thing', 'yes']);
  assert.equal(r.s.next_attempt, null);
});
