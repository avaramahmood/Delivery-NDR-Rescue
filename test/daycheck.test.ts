// The one check before a booked visit: "will someone be home, with the cash ready?"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { Agent } from '../src/agent/engine.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { FakeTms } from './support/fakeTms.ts';

const at = (day: number, hour: number) => new Date(Date.UTC(2026, 11, day, hour, 0) - 330 * 60_000); // IST

async function booked(source: 'poller' | 'demo' | 'eval' = 'poller', payment: 'COD' | 'PREPAID' = 'COD', lang = 'en') {
  let clock = at(28, 10);
  const now = () => clock;
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb: PolicyKb.load(),
    config: { reminderAfterMs: 15 * 60_000, handoffAfterMs: 30 * 60_000, optOutScope: 'shipment', opsContact: '1800-000-0000' } });
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: payment, customer: { name: 'Asha', phone: '9000000001', preferred_language: lang } });
  const id = (await agent.startByAwb(ndr.awb, tms.apiKey, source)).conversation.id;
  await agent.handleCustomerMessage(id, 'tomorrow evening');
  await agent.handleCustomerMessage(id, 'yes');
  assert.equal(tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
  const said = async () => (await store.listMessages(id)).filter((m) => m.sender === 'agent').at(-1)!.text;
  return { store, tms, agent, ndr, id, said, go: (day: number, hour: number) => { clock = at(day, hour); }, say: async (m: string) => (await agent.handleCustomerMessage(id, m)).join('\n'), conv: async () => (await store.getConversation(id))! };
}

test('asks once, on the day, before the slot', async () => {
  const h = await booked();
  for (const [d, hr] of [[28, 15], [29, 9], [29, 14]] as const) { h.go(d, hr); assert.equal((await h.agent.sweepDayChecks()).asked, 0, `${d} ${hr}:00`); }
  h.go(29, 15);
  assert.equal((await h.agent.sweepDayChecks()).asked, 1);
  assert.match(await h.said(), /someone be home, with ₹\d+ ready/);
  assert.equal((await h.agent.sweepDayChecks()).asked, 0, 'never twice');
});

test('too late to help: not sent', async () => {
  const h = await booked();
  h.go(29, 18);
  assert.equal((await h.agent.sweepDayChecks()).asked, 0);
});

test('a prepaid customer is not asked for cash, and test chats are left alone', async () => {
  const p = await booked('poller', 'PREPAID');
  p.tms.shipments.get(p.ndr.awb)!.payment_mode = 'PREPAID';
  p.go(29, 15);
  await p.agent.sweepDayChecks();
  assert.match(await p.said(), /someone be home to take it/);
  assert.doesNotMatch(await p.said(), /₹|pay online/);
  const e = await booked('eval');
  e.go(29, 15);
  assert.equal((await e.agent.sweepDayChecks()).asked, 0);
});

test('not sent when the visit is gone from the TMS, a person has the chat, or the customer said STOP', async () => {
  const moved = await booked();
  moved.tms.shipments.get(moved.ndr.awb)!.next_attempt = null;
  moved.go(29, 15);
  assert.equal((await moved.agent.sweepDayChecks()).asked, 0);
  const human = await booked();
  await human.agent.takeover(human.id, 'ops');
  human.go(29, 15);
  assert.equal((await human.agent.sweepDayChecks()).asked, 0);
  const stop = await booked();
  await stop.say('STOP');
  stop.go(29, 15);
  assert.equal((await stop.agent.sweepDayChecks()).asked, 0);
});

test('a yes keeps the booking and writes nothing; silence changes nothing', async () => {
  for (const [lang, m] of [['en', 'yes'], ['en', 'cash is ready'], ['hinglish', 'haan ghar par hoon'], ['hi', 'हाँ, पैसे तैयार हैं'], ['ta', 'ஆம், வீட்டுல இருப்பேன்']] as const) {
    const h = await booked('poller', 'COD', lang);
    h.go(29, 15);
    await h.agent.sweepDayChecks();
    const writes = h.tms.writeCalls.length;
    await h.say(m);
    const c = await h.conv();
    assert.equal(c.outcome_detail?.check, 'ready', m);
    assert.equal(c.needs_ops, 0, m);
    assert.equal(h.tms.writeCalls.length, writes, m);
  }
});

test('not ready goes to a person before the trip, and the visit is never called off by itself', async () => {
  for (const [lang, m] of [['en', 'no'], ['en', "yes but I won't be home"], ['en', 'come on wednesday instead'], ['hinglish', 'ghar par koi nahi hai'], ['hinglish', 'cash nahi hai abhi'], ['hi', 'नहीं, मैं बाहर हूँ'], ['ta', 'இல்லை, வெளியூர்ல இருக்கேன்']] as const) {
    const h = await booked('poller', 'COD', lang);
    h.go(29, 15);
    await h.agent.sweepDayChecks();
    const writes = h.tms.writeCalls.length;
    await h.say(m);
    const c = await h.conv();
    assert.deepEqual([c.needs_ops, c.ops_reason, c.state], [1, 'not_ready_for_visit', 'resolved'], m);
    assert.equal(h.tms.writeCalls.length, writes, m);
  }
});

test('"pay online" after the check still needs its own yes, and the visit stays', async () => {
  const h = await booked();
  h.go(29, 15);
  await h.agent.sweepDayChecks();
  const writes = h.tms.writeCalls.length;
  await h.say('pay online');
  assert.equal(h.tms.writeCalls.length, writes);
  await h.say('yes');
  const s = h.tms.shipments.get(h.ndr.awb)!;
  assert.equal(s.payment_mode, 'PREPAID_PENDING');
  assert.equal(s.next_attempt?.date, '2026-12-29');
});

test('STOP after the check stops everything', async () => {
  const h = await booked();
  h.go(29, 15);
  await h.agent.sweepDayChecks();
  await h.say('STOP');
  assert.equal((await h.conv()).state, 'opted_out');
});

test('demo: the button jumps to the check once; a real chat cannot use it', async () => {
  const d = await booked('demo');
  await d.agent.skipWait(d.id);
  assert.equal((await d.conv()).outcome_detail?.check, 'asked');
  await d.agent.skipWait(d.id);
  assert.equal((await d.store.listMessages(d.id)).filter((m) => /someone be home/.test(m.text)).length, 1);
  await assert.rejects((await booked()).agent.skipWait((await booked()).id));
});

test('an unclear answer is asked once more, then a person reads it; a question is just answered', async () => {
  const h = await booked();
  h.go(29, 15);
  await h.agent.sweepDayChecks();
  assert.match(await h.say('what time will he come?'), /booked for Tue, 29 Dec, evening/);
  assert.match(await h.say('hmm the thing with the blue gate'), /reply YES or NO/);
  assert.equal((await h.conv()).needs_ops, 0);
  await h.say('hmm the thing with the blue gate');
  assert.equal((await h.conv()).ops_reason, 'not_ready_for_visit');
  const y = await booked();
  y.go(29, 15);
  await y.agent.sweepDayChecks();
  await y.say('hmm the thing with the blue gate');
  await y.say('yes');
  assert.equal((await y.conv()).outcome_detail?.check, 'ready');
});
