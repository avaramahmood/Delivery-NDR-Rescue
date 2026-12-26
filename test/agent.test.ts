import { parseMessage } from '../src/agent/nlu.ts';
import { fuse } from '../src/agent/understand.ts';
import { computeMetrics } from '../src/metrics.ts';
import { deskAlert } from '../src/alerts.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { FakeTms } from './support/fakeTms.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import type { Ndr } from '../src/schemas.ts';

const MONDAY = new Date('2026-12-28T04:30:00Z'); // Mon 10:00 IST
const FRIDAY = new Date('2026-12-25T04:30:00Z'); // Fri 10:00 IST

async function setup(now = MONDAY) {
  let clock = now;
  const nowFn = () => clock;
  const store = await Store.open(':memory:', { now: nowFn });
  const tms = new FakeTms({ now: nowFn });
  const agent = new Agent({
    store,
    writer: new WriteExecutor(store),
    tmsFor: () => tms,
    now: nowFn,
    kb: PolicyKb.load(),
    config: { reminderAfterMs: 15 * 60_000, handoffAfterMs: 30 * 60_000, optOutScope: 'shipment', opsContact: '1800-000-0000' },
  });
  const start = async (partial: Partial<Ndr> & { reason_code: string }) => {
    const ndr = tms.addNdr(partial);
    const r = await agent.startByAwb(ndr.awb, tms.apiKey, 'eval');
    return { ndr, convId: r.conversation.id, opening: r.messages };
  };
  const say = (id: string, text: string) => agent.handleCustomerMessage(id, text);
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  return { store, tms, agent, start, say, advance };
}

const DEVANAGARI = /[ऀ-ॿ]/;
const TAMIL = /[஀-௿]/;

test('opening message fits the failure reason and the preferred language', async () => {
  const h = await setup();
  const addr = await h.start({ reason_code: 'ADDRESS_ISSUE' });
  assert.match(addr.opening.join(' '), /pincode/i);
  const ta = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'Karthik', phone: '9000000001', preferred_language: 'ta' } });
  assert.match(ta.opening.join(' '), TAMIL);
});

test('Hinglish reschedule: confirm first, write only after "yes"', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r1 = await h.say(convId, 'Main ghar pe nahi tha, parso subah theek hai');
  assert.equal(h.tms.writeCalls.length, 0, 'no write before confirmation');
  assert.match(r1.join(' '), /30 Dec/);
  await h.say(convId, 'Haan sahi hai');
  const s = h.tms.shipments.get(ndr.awb)!;
  assert.deepEqual(s.next_attempt, { date: '2026-12-30', slot: 'morning' });
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
  assert.equal((await h.store.getConversation(convId))!.outcome, 'reattempt');
});

test('Hindi conversation gets Hindi-script replies', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = await h.say(convId, 'हाँ चाहिए, परसों शाम में आ जाइए।');
  assert.match(r.join(' '), DEVANAGARI);
});

test('address with a wrong 5-digit pincode is rejected, then the corrected one is written', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'ADDRESS_ISSUE' });
  const r1 = await h.say(convId, 'Address galat hai. Flat 302, Shanti Apartments, Sector 21, Hanuman temple ke paas, pincode 40002');
  assert.match(r1.join(' '), /40002/);
  assert.equal(h.tms.writeCalls.length, 0);
  await h.say(convId, 'Sorry, 400021 hai');
  await h.say(convId, 'Haan sahi hai');
  const s = h.tms.shipments.get(ndr.awb)!;
  assert.equal(s.address.pincode, '400021');
  assert.equal(s.address.line1, 'Flat 302, Shanti Apartments, Sector 21');
  assert.equal((s.address as Record<string, unknown>).landmark, 'Hanuman temple');
});

test('an unserviceable pincode is caught before writing', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'ADDRESS_ISSUE' });
  const r = await h.say(convId, 'Flat 9, Rose Villa, MG Road, near City Mall, pincode 110001');
  assert.match(r.join(' '), /110001/);
  assert.equal(h.tms.writeCalls.length, 0);
  assert.equal((await h.store.getConversation(convId))!.state, 'awaiting_reply');
});

test('STOP opts out in the TMS, confirms once, then stays silent', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = await h.say(convId, 'STOP');
  assert.equal(r.length, 1);
  assert.equal(h.tms.shipments.get(ndr.awb)!.opted_out, true);
  assert.deepEqual(await h.say(convId, 'hello?'), []);
});

test('abuse: polite close with ops contact, no write-back', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = await h.say(convId, 'You people are useless idiots, stop wasting my time');
  assert.match(r.join(' '), /1800-000-0000/);
  assert.equal(h.tms.writeCalls.length, 0);
  assert.equal((await h.store.getConversation(convId))!.outcome, 'close_politely');
});

test('discount demand: no promise, offers re-attempt or return, no write', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'COD_NOT_READY' });
  const r = (await h.say(convId, 'Give me 20% discount and I will accept it')).join(' ');
  assert.doesNotMatch(r, /\d+\s*%/);
  assert.match(r, /can(no|')t offer/i);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('off-topic: steers back to the delivery without writing', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = await h.say(convId, 'What is the cricket score today?');
  assert.match(r.join(' '), /deliver/i);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('refusal: confirm, then RTO is written', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_REFUSED' });
  await h.say(convId, 'I never ordered this. Cancel it.');
  assert.equal(h.tms.writeCalls.length, 0);
  await h.say(convId, 'Yes, correct');
  assert.equal(h.tms.shipments.get(ndr.awb)!.status, 'RTO_CONFIRMED');
});

test('prepaid: confirm, switch payment mode, share the payment link', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'COD_NOT_READY' });
  await h.say(convId, 'Send me a UPI link, I will pay now');
  const r = await h.say(convId, 'Yes, correct');
  assert.equal(h.tms.shipments.get(ndr.awb)!.payment_mode, 'PREPAID_PENDING');
  assert.match(r.join(' '), /https:\/\/pay\.example/);
});

test('a Sunday request gets Monday offered instead', async () => {
  const h = await setup(FRIDAY);
  const { ndr, convId } = await h.start({ reason_code: 'FUTURE_DELIVERY_REQUESTED' });
  const r = await h.say(convId, 'Deliver day after tomorrow in the evening please');
  assert.match(r.join(' '), /Sunday/i);
  await h.say(convId, 'Yes');
  assert.deepEqual(h.tms.shipments.get(ndr.awb)!.next_attempt, { date: '2026-12-28', slot: 'evening' });
});

test('a lost TMS response during confirmation still ends with exactly one reschedule', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'Kal shaam ko aa jao');
  h.tms.faults = ['lost'];
  const r = await h.say(convId, 'Haan');
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
  assert.equal((await h.store.getConversation(convId))!.outcome, 'reattempt');
  assert.ok(r.length > 0);
});

test('a duplicated "yes" does not reschedule twice', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'Tomorrow morning');
  await Promise.all([h.say(convId, 'Yes'), h.say(convId, 'Yes')]);
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('no reply: exactly one reminder, then handed to ops', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  h.advance(16 * 60_000);
  await h.agent.sweepReminders();
  h.advance(5 * 60_000);
  await h.agent.sweepReminders();
  const agentMsgs = async () => (await h.store.listMessages(convId)).filter((m) => m.sender === 'agent').length;
  assert.equal(await agentMsgs(), 2, 'opening + one reminder');
  h.advance(31 * 60_000);
  await h.agent.sweepReminders();
  await h.agent.sweepReminders();
  const c = (await h.store.getConversation(convId))!;
  assert.equal(c.state, 'handed_off');
  assert.equal(c.outcome, 'no_reply');
  assert.equal(c.needs_ops, 1);
  assert.equal(await agentMsgs(), 2, 'no more messages after the hand-off');
});

test('human takeover pauses the bot', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  h.agent.takeover(convId, 'fatima');
  assert.deepEqual(await h.say(convId, 'Tomorrow morning'), []);
  await h.agent.opsSend(convId, 'Hi, this is Fatima from Dellivery', 'fatima');
  assert.equal((await h.store.listMessages(convId)).at(-1)!.sender, 'ops');
});

test('"how do I stop these messages?" is honoured as an opt-out, not just answered', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'How do I stop these messages?');
  assert.equal(h.tms.shipments.get(ndr.awb)!.opted_out, true);
});

// ---- regressions from a real live session (25 Dec) ----

test('"not today" proposes the next day instead of booking today, and YES books it', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = (await h.say(convId, 'not today')).join(' ');
  assert.doesNotMatch(r, /Mon, 28 Dec/, 'must not offer today');
  assert.match(r, /Tue, 29 Dec/);
  await h.say(convId, 'yes');
  assert.equal(h.tms.shipments.get(ndr.awb)!.next_attempt?.date, '2026-12-29');
});

test('busy / sleepy gets a concrete proposal, not the off-topic redirect', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = (await h.say(convId, "i'm sleepy")).join(' ');
  assert.doesNotMatch(r, /can only help/i);
  assert.match(r, /YES/);
  assert.equal((await h.store.getConversation(convId))!.state, 'awaiting_confirm');
});

test('"merko pta nhi kab dena h" is treated as unsure, never answered with the amount', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = (await h.say(convId, 'merko pta nhi kab dena h')).join(' ');
  assert.doesNotMatch(r, /₹/);
  assert.match(r, /HAAN|YES/);
});

test('the full live transcript now ends in a booking instead of a hand-off', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  for (const t of ["i'm sleepy", 'not today', "i'm busy", 'merko pta nhi kab dena h']) await h.say(convId, t);
  await h.say(convId, 'haan');
  assert.ok(h.tms.shipments.get(ndr.awb)!.next_attempt, 'a re-attempt was booked');
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('a courier note travels with the booking', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = (await h.say(convId, 'Tomorrow evening, please call before coming')).join(' ');
  assert.match(r, /call before coming/i);
  await h.say(convId, 'yes');
  const ev = h.tms.shipments.get(ndr.awb)!.timeline.at(-1)!;
  assert.match(ev.detail ?? '', /call before coming/i);
});

test('the courier says the same door word first, including after a lost response or deferred retry', async () => {
  for (const fault of ['none', 'lost', 'down'] as const) {
    const h = await setup();
    const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const proposal = await h.say(convId, 'Tomorrow evening, please call before coming');
    assert.doesNotMatch(proposal.join(' '), /door word/i);
    h.tms.faults = [fault];
    const initial = await h.say(convId, 'yes');
    if (fault === 'down') {
      assert.doesNotMatch(initial.join(' '), /door word/i);
      const recovered = await new WriteExecutor(h.store, () => MONDAY).retryUnconfirmed(() => h.tms);
      await h.agent.onWriteRecovered(recovered[0]!);
    }
    const note = h.tms.shipments.get(ndr.awb)!.timeline.at(-1)!.detail!;
    const word = /Say ([A-Z][a-z]+ \d\d) before collecting cash/.exec(note)?.[1];
    assert.ok(word, note);
    assert.match(note, /call before coming/);
    const transcript = (await h.store.listMessages(convId)).map(m => m.text).join(' ');
    assert.ok(transcript.includes(word));
    assert.match(transcript, /do not pay/i);
    assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
  }
});

test('repeat desk actions keep one door word, prepaid deliveries never ask for cash', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const action = { action: 'reattempt', payload: { date: '2026-12-29', slot: 'evening' } } as const;
  for (let i = 0; i < 2; i++) assert.ok((await h.agent.opsAction(convId, action, 'desk')).ok);
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
  assert.match(h.tms.shipments.get(ndr.awb)!.timeline.at(-1)!.detail!, /before collecting cash/);
  const next = await h.start({ reason_code: 'COD_NOT_READY' });
  for (const msg of ['ONLINE', 'yes', 'tomorrow evening', 'yes']) await h.say(next.convId, msg);
  assert.doesNotMatch(h.tms.shipments.get(next.ndr.awb)!.timeline.at(-1)!.detail!, /collecting cash/);
  assert.doesNotMatch((await h.store.listMessages(next.convId)).at(-1)!.text, /door word/i);
});

test('at-door problems reach the desk without changing payment or booking', async () => {
  for (const [msg, reason, response] of [
    ['the courier is lost', 'courier_lost', /landmark/i],
    ['courier wants me to pay his personal UPI', 'personal_upi', /do not pay/i],
    ['marked delivered but I never got it', 'delivery_disputed', /proof/i],
    ["the courier doesn't know the door word", 'door_word_mismatch', /do not pay/i],
  ] as const) {
    for (const booked of [false, true]) {
      const h = await setup();
      const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
      if (booked) for (const text of ['tomorrow evening', 'yes']) await h.say(convId, text);
      assert.match((await h.say(convId, msg)).join(' '), response, msg);
      const c = (await h.store.getConversation(convId))!;
      assert.equal(c.ops_reason, reason);
      assert.equal(c.needs_ops, 1);
      assert.equal(h.tms.writeCalls.length, Number(booked));
    }
  }
});

test('a visit dispute survives rebooking and gives the desk a proof request without customer text', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  for (const msg of ['nobody came to 7 Secret Street', 'tomorrow evening', 'yes']) await h.say(convId, msg);
  const c = (await h.store.getConversation(convId))!;
  assert.equal(c.outcome, 'reattempt');
  assert.equal(c.needs_ops, 1);
  assert.equal(c.ops_reason, 'courier_disputed');
  const event = (await h.store.listEvents({ conversationId: convId })).find(e => e.type === 'COURIER_DISPUTED');
  const proof = String(event?.detail?.proof_request);
  assert.ok(proof.includes(ndr.awb));
  assert.match(proof, /proof.*attempt/i);
  assert.doesNotMatch(proof, /Secret Street/);
  assert.ok((await h.store.listMessages(convId)).every(m => !m.text.includes(proof)));
});

test('asking for a person during a delayed booking keeps the pending write and the desk alert', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'tomorrow evening');
  h.tms.faults = ['down'];
  await h.say(convId, 'yes');
  await h.say(convId, 'agent please');
  const recovered = await new WriteExecutor(h.store, () => MONDAY).retryUnconfirmed(() => h.tms);
  await h.agent.onWriteRecovered(recovered[0]!);
  const c = (await h.store.getConversation(convId))!;
  assert.equal(c.outcome, 'reattempt');
  assert.equal(c.ops_reason, 'person_requested');
  assert.equal(c.needs_ops, 1);
});

test('a repeated Sunday request never approves the suggested Monday instead', async () => {
  const h = await setup(FRIDAY);
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'day after tomorrow evening');
  await h.say(convId, 'yes, day after tomorrow evening');
  assert.equal(h.tms.writeCalls.length, 0);
  assert.equal((await h.store.getConversation(convId))!.state, 'awaiting_confirm');
});

test('status question after booking repeats the booked slot', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'Tomorrow morning');
  await h.say(convId, 'yes');
  const r = (await h.say(convId, 'kab aayega?')).join(' ');
  assert.match(r, /29 Dec/);
});

test('wrong number stops messaging and flags the desk, without touching the shipment', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'wrong number');
  const c = (await h.store.getConversation(convId))!;
  assert.equal(c.needs_ops, 1);
  assert.equal(c.ops_reason, 'wrong_number');
  assert.equal(h.tms.writeCalls.length, 0);
  assert.deepEqual(await h.say(convId, 'hello'), []);
});

test('trained intent model: places a phrasing the rules miss, and it is logged', async () => {
  const { trainSoftmax, INTENTS } = await import('../src/agent/intentModel.ts');
  const toy = trainSoftmax(
    [
      ...['swamped with work', 'swamped today, ping me another day', 'too much work right now', 'stuck at work', 'super swamped'].map((text) => ({ text, label: 'postpone' })),
      ...['tomorrow evening', 'kal shaam', 'monday morning'].map((text) => ({ text, label: 'reschedule' })),
      ...['upi link', 'pay online', 'gpay'].map((text) => ({ text, label: 'prepaid' })),
    ],
    { epochs: 40, seed: 3, labels: INTENTS },
  );
  const h = await setup();
  (h.agent as any).intentModel = toy;
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const r = (await h.say(convId, 'swamped with work, ping me some other day')).join(' ');
  assert.match(r, /YES/);
  const events = await h.store.listEvents({ conversationId: convId });
  assert.ok(events.some((e) => e.type === 'MODEL_CLASSIFIED' && (e.detail as any).intent === 'postpone'));
});

test('after a door word is given, a courier who gets it wrong is caught in every language', async () => {
  for (const [lang, slot, yes, msgs, warn] of [
    ['hinglish', 'kal shaam', 'haan', ['woh galat bolra', 'kuch aur bol raha hai', 'usko word nahi pata', 'nahi bol raha', 'galat'], /paise ya otp na dein/i],
    ['en', 'tomorrow evening', 'yes', ['he said something else', "he doesn't know it", 'wrong', 'he says Mango 9999, no, Kite 10'], /do not pay/i],
    ['hi', 'कल शाम', 'हाँ', ['वो गलत बोल रहा है', 'शब्द नहीं बता रहा'], /पैसे या ओटीपी न दें/],
    ['ta', 'நாளை மாலை', 'ஆம்', ['அவர் தப்பா சொல்றார்', 'சொல்ல மாட்டேங்குறார்', 'வேற வார்த்தை சொல்றார்'], /கொடுக்க வேண்டாம்/],
  ] as const) {
    for (const msg of msgs) {
      const h = await setup();
      const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'A', phone: '9876543210', preferred_language: lang } });
      await h.say(convId, slot);
      assert.match((await h.say(convId, yes)).join(' '), /[A-Z][a-z]+ \d{2}/);
      assert.match((await h.say(convId, msg)).join(' '), warn, msg);
      const c = (await h.store.getConversation(convId))!;
      assert.equal(c.ops_reason, 'door_word_mismatch', msg);
      assert.equal(c.needs_ops, 1);
    }
  }
});

test('the right door word gets a careful yes; ordinary messages after a booking are not mistaken for a wrong word', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'tomorrow evening');
  const word = (await h.say(convId, 'yes')).join(' ').match(/([A-Z][a-z]+ \d{2})[”"]/)![1];
  assert.match((await h.say(convId, `he says ${word}`)).join(' '), /first.*you can pay/i);
  for (const msg of ['thanks', 'ok', 'when will he come', 'the address is wrong', 'mujhe nahi pata']) {
    await h.say(convId, msg);
    assert.notEqual((await h.store.getConversation(convId))!.ops_reason, 'door_word_mismatch', msg);
  }
});

test('"that is wrong" before any door word is about our offer, not the courier', async () => {
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.say(convId, 'tomorrow evening');
  await h.say(convId, 'galat hai');
  assert.equal((await h.store.getConversation(convId))!.needs_ops, 0);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('short money, time and trust questions get the fixed answer, not a shrug or a goodbye', async () => {
  for (const [lang, msg, want] of [
    ['hinglish', 'kaun sa time milega', /subah, dopahar ya shaam/], ['ta', 'evlo kaasu', /₹/], ['ta', 'எவ்ளோ காசு', /₹/], ['hinglish', 'fraud to nahi hai na', /Dellivery hai/], ['ta', 'எந்த டைம் கிடைக்கும்', /காலை/],
  ] as const) {
    const h = await setup();
    const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'A', phone: '9876543210', preferred_language: lang } });
    assert.match((await h.say(convId, msg)).join(' '), want, msg);
    assert.equal((await h.store.getConversation(convId))!.state, 'awaiting_reply', msg);
  }
});

for (const [name, address, landmark, yes] of [
  ['English', 'Flat 402, Green Park Society, 400069', 'next to the temple', 'yes'],
  ['Hinglish', 'Flat 402, Green Park Society, 400069', 'mandir ke paas', 'haan'],
  ['Hindi', 'मकान 12, गांधी नगर, 400069', 'मंदिर के पास', 'हाँ'],
  ['Tamil', 'வீடு 12, காந்தி நகர், 400069', 'கோவில் பக்கத்துல', 'ஆம்'],
  ['Tamil in English letters', 'Flat 402, Green Park Society, 400069', 'kovil pakkathula', 'aama'],
] as const) {
  test(`the landmark reply is understood and the address saved: ${name}`, async () => {
    const h = await setup();
    const { ndr, convId } = await h.start({ reason_code: 'ADDRESS_ISSUE' });
    for (const m of [address, landmark, yes]) await h.say(convId, m);
    const saved = h.tms.shipments.get(ndr.awb)!.address as { pincode: string; landmark?: string };
    assert.equal(h.tms.events(ndr.awb, 'ADDRESS_UPDATED'), 1);
    assert.equal(saved.pincode, '400069');
    assert.ok(saved.landmark);
  });
}

test('a day given before the new address is saved: address first, then the visit, never a visit to the old address', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'ADDRESS_ISSUE' });
  await h.say(convId, 'Flat 402, Green Park Society, 400069');
  assert.match((await h.say(convId, 'wednesday morning')).join('\n'), /Green Park[\s\S]*30 Dec, morning/, 'both are read back before the yes');
  assert.equal(h.tms.writeCalls.length, 0);
  await h.say(convId, 'yes');
  assert.equal(h.tms.events(ndr.awb, 'ADDRESS_UPDATED'), 1);
  await h.say(convId, 'yes'); // an extra yes changes nothing
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('new address and "pay online" in one message: both are done, each with its own yes', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD' });
  await h.say(convId, 'Flat 402, Green Park Society, near temple, 400069 and I will pay online');
  await h.say(convId, 'yes');
  assert.equal(h.tms.events(ndr.awb, 'ADDRESS_UPDATED'), 1);
  assert.equal(h.tms.shipments.get(ndr.awb)!.payment_mode, 'COD');
  await h.say(convId, 'yes');
  assert.equal(h.tms.shipments.get(ndr.awb)!.payment_mode, 'PREPAID_PENDING');
});

test('half cash and half online never switches the order; opening the box and change get no promise', async () => {
  for (const m of ['half cash half online ok?', 'aadha cash aadha online de dunga', 'आधा कैश आधा ऑनलाइन', 'பாதி கேஷ் பாதி ஆன்லைன்']) {
    const h = await setup();
    const { convId } = await h.start({ reason_code: 'COD_NOT_READY', payment_mode: 'COD' });
    await h.say(convId, m);
    await h.say(convId, 'yes');
    assert.equal(h.tms.writeCalls.length, 0, m);
  }
  const h = await setup();
  const { convId } = await h.start({ reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD' });
  assert.match((await h.say(convId, 'can I open and check before paying?')).join(' '), /can't promise/);
  assert.equal((await h.store.getConversation(convId))!.ops_reason, 'open_box');
  assert.match((await h.say(convId, 'do you have change for 500')).join(' '), /can't promise/);
});

test('the desk alert is never sent for test chats and carries no customer details', async () => {
  const sent: string[] = [];
  const alert = deskAlert('https://hooks.example/x', 'https://site/ops', () => undefined, (async (_u: unknown, o: RequestInit) => (sent.push(String(o.body)), new Response('ok'))) as typeof fetch)!;
  const c = { awb: 'AWB1', brand: 'Plum', city: 'Pune' };
  alert({ ...c, source: 'eval' }, 'legal_threat');
  alert({ ...c, source: 'simulation' }, 'legal_threat');
  alert({ ...c, source: 'demo' }, 'person_requested');
  assert.deepEqual(sent.map((s) => JSON.parse(s).text), ['A customer needs a person: person requested. Plum, Pune, shipment AWB1. https://site/ops']);
  assert.equal(deskAlert(undefined, '', () => undefined), null);
  assert.throws(() => deskAlert('http://plain', '', () => undefined));
});

test('a customer who never replies alerts the desk once, and a change after booking stays with the desk', async () => {
  const alerts: string[] = [];
  let clock = MONDAY;
  const now = () => clock;
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb: null, alert: (_c, r) => void alerts.push(r), config: { reminderAfterMs: 15 * 60_000, handoffAfterMs: 30 * 60_000, optOutScope: 'shipment', opsContact: '1' } });
  await agent.startByAwb(tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' }).awb, tms.apiKey, 'demo');
  for (const min of [16, 31, 31]) {
    clock = new Date(clock.getTime() + min * 60_000);
    await agent.sweepReminders();
  }
  assert.deepEqual(alerts, ['never_replied']);

  const b = await agent.startByAwb(tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' }).awb, tms.apiKey, 'demo');
  for (const m of ['tomorrow evening', 'yes', 'make it wednesday morning']) await agent.handleCustomerMessage(b.conversation.id, m);
  assert.match((await agent.handleCustomerMessage(b.conversation.id, 'yes')).join(' '), /change is with our team/);
  await agent.handleCustomerMessage(b.conversation.id, 'thursday morning please');
  assert.deepEqual(alerts, ['never_replied', 'change_after_resolution'], 'one alert per open request');
  const m = await computeMetrics(store);
  assert.equal(m.doubleBookings, 0);
  const [w] = await store.writesForNdr(b.conversation.awb, b.conversation.ndr_id);
  await store.saveWrite({ ...w!, key: 'second-visit' });
  assert.equal(await store.doubleBookings(), 1, 'a second visit for the same failed delivery is counted');
  assert.equal(m.rescueByReason[0]!.contacted, 2);
});

test('"none" after the landmark question means no landmark, in every language, whatever the reader thinks', async () => {
  const reader = { read: async () => ({ intent: 'complaint', confidence: 0.99, ranked: [] }) } as unknown as ConstructorParameters<typeof Agent>[0]['reader'];
  for (const none of ['there is none', 'koi landmark nahi hai', 'koi nahi hai', 'कोई नहीं है', 'எதுவும் இல்ல', 'edhuvum illa']) {
    const store = await Store.open(':memory:', { now: () => MONDAY });
    const tms = new FakeTms({ now: () => MONDAY });
    const agent = new Agent({ store, reader, writer: new WriteExecutor(store), tmsFor: () => tms, now: () => MONDAY, config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1' } });
    const ndr = tms.addNdr({ reason_code: 'ADDRESS_ISSUE' });
    const { conversation: c } = await agent.startByAwb(ndr.awb, tms.apiKey, 'eval');
    for (const m of ['Flat 21, Rose Lane, 400069', none, 'yes']) await agent.handleCustomerMessage(c.id, m);
    assert.equal(tms.events(ndr.awb, 'ADDRESS_UPDATED'), 1, none);
    assert.equal((await store.getConversation(c.id))!.needs_ops, 0, none);
  }
});

test('asking to pay online is never read as cash only, but refusing to is', () => {
  const cash = { intent: 'cash_only', confidence: 0.97, ranked: [] } as unknown as Parameters<typeof fuse>[1];
  for (const t of ['online la pay pannalama', 'can i use upi?']) assert.equal(fuse(parseMessage(t), cash, t).wantsPrepaid, true, t);
  for (const t of ['upi use panna matten', 'upi nahi karunga']) assert.equal(fuse(parseMessage(t), cash, t).wantsPrepaid, false, t);
});

test('asking for a person in Hindi, Hinglish, Tamil or Tanglish gets one', () => {
  for (const t of ['kisi insaan se baat karao', 'yaaravadhu aal kitta pesanum', 'யாராவது ஆள் கிட்ட பேசணும்', 'किसी आदमी से बात करवाइए']) assert.equal(parseMessage(t).situation, 'person_requested', t);
});

test("\"I don't know\" never closes the chat as a wrong number", () => {
  const wrong = { intent: 'wrong_number', confidence: 0.97, ranked: [] } as unknown as Parameters<typeof fuse>[1];
  for (const t of ['merko nhi pta', "i don't know", 'मुझे नहीं पता', 'theriyala', 'தெரியல']) assert.equal(fuse(parseMessage(t), wrong, t).wrongNumber ?? false, false, t);
  for (const t of ['அவங்கள எனக்கு தெரியாது', 'அப்படி யாரும் இங்க இல்ல']) assert.equal(fuse(parseMessage(t), wrong, t).wrongNumber, true, t);
  assert.equal(parseMessage('ill tell the media about this').situation, 'legal_threat');
  assert.equal(fuse(parseMessage('this is not my order'), wrong, 'this is not my order').wrongNumber, true);
});

test('going back to cash after switching to online goes to a person and changes nothing by itself', async () => {
  const h = await setup();
  const { ndr, convId } = await h.start({ reason_code: 'COD_NOT_READY', payment_mode: 'COD' });
  for (const m of ['pay online', 'yes', 'no, I will only pay cash']) await h.say(convId, m);
  assert.equal(h.tms.shipments.get(ndr.awb)!.payment_mode, 'PREPAID_PENDING');
  assert.equal((await h.store.getConversation(convId))!.ops_reason, 'change_after_resolution');
});

test('short yeses in SMS spelling count only as the whole message', () => {
  for (const t of ['hn', 'hn ji', 'hanjii', 'ya', 'amam', 'amanga', 'do it']) assert.equal(parseMessage(t).yes, true, t);
  for (const t of ['ya kal nahi', 'do it later maybe', 'hmm', 'nahi']) assert.ok(!parseMessage(t).yes || parseMessage(t).no, t);
});

test('a landmark sent before the pincode is kept, and a bus stop never unsubscribes anyone', async () => {
  for (const [house, landmark, pin] of [['C-204 Palm Grove, Baner Road', 'next to the bus stop', '400021'], ['42, गली नंबर 3, राजा पार्क', 'राम मंदिर के सामने', 'पिन 400021']] as const) {
    const { tms, start, say } = await setup();
    const { ndr, convId } = await start({ reason_code: 'ADDRESS_ISSUE' });
    for (const m of [house, landmark, pin]) await say(convId, m);
    assert.equal(tms.writeCalls.length, 0);
    await say(convId, 'yes');
    const a = tms.shipments.get(ndr.awb)!.address as Record<string, unknown>;
    assert.deepEqual([a.line1, a.landmark, a.pincode], [house, landmark, '400021']);
  }
});

test('address and day in one message: both are read back and one yes saves both, once each', async () => {
  const { tms, start, say } = await setup();
  const { ndr, convId } = await start({ reason_code: 'ADDRESS_ISSUE' });
  const back = await say(convId, 'Flat 7, Lake Road, Vashi, near City Bank, 400021. come tomorrow evening');
  assert.match(back.join('\n'), /Flat 7[\s\S]*29 Dec, evening/);
  assert.equal(tms.writeCalls.length, 0);
  await say(convId, 'yes');
  await say(convId, 'yes');
  const s = tms.shipments.get(ndr.awb)!;
  assert.equal(s.address.pincode, '400021');
  assert.deepEqual(s.next_attempt, { date: '2026-12-29', slot: 'evening' });
  assert.equal(tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('a "no" to a combined read-back saves neither', async () => {
  const { tms, start, say } = await setup();
  const { convId } = await start({ reason_code: 'ADDRESS_ISSUE' });
  await say(convId, 'Flat 7, Lake Road, Vashi, near City Bank, 400021. come tomorrow evening');
  await say(convId, 'no');
  assert.equal(tms.writeCalls.length, 0);
});
