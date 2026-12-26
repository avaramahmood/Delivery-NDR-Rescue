import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { BrandRegistry } from '../src/brands.ts';
import { fuse, isPlainReply, languageAsked } from '../src/agent/understand.ts';
import { WordPiece, Reader, type Reading } from '../src/agent/reader.ts';
import { parseMessage } from '../src/agent/nlu.ts';
import { FakeTms } from './support/fakeTms.ts';

const says = (intent: string, confidence = 0.95): Reading => ({ intent, confidence, ranked: [[intent, confidence]] });
const now = () => new Date('2026-12-28T04:30:00Z'); // Monday 10:00 IST

async function chat(reason: string, readings: Record<string, Reading | Error>) {
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const reader = {
    read: async (t: string) => {
      const r = readings[t] ?? says('confirm_yes', 0.1);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, brands: BrandRegistry.load(), reader, config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800' } });
  const ndr = tms.addNdr({ reason_code: reason, customer: { name: 'A', phone: '9876543210', preferred_language: 'en' } });
  const id = (await agent.startByAwb(ndr.awb, tms.apiKey, 'eval')).conversation.id;
  return {
    say: async (t: string) => (await agent.handleCustomerMessage(id, t)).join('\n'),
    conv: async () => (await store.getConversation(id))!,
    shipment: () => tms.shipments.get(ndr.awb)!,
    writes: () => tms.writeCalls.length,
    takeover: () => agent.takeover(id, 'desk'),
    opsReply: () => agent.opsSend(id, 'hello', 'desk'),
  };
}

const NR = 'CUSTOMER_NOT_REACHABLE';
test('questions about paying twice, having the parcel and who is messaging reach a person', async () => {
  for (const [msg, reason] of [['why should i pay twice', 'customer_says_paid'], ['why again, i have it', 'customer_says_received'], ['kaun hai ye', 'identity_check']]) {
    const c = await chat(NR, { [msg]: says('which_order') });
    await c.say('tomorrow evening');
    const reply = await c.say(msg);
    assert.equal((await c.conv()).ops_reason, reason);
    assert.equal((await c.conv()).needs_ops, 1);
    assert.doesNotMatch(reply, /₹|stop messaging/);
    assert.equal(c.writes(), 0);
  }
});

test('a denial cancels the offer even if a reader hears yes or a refusal', async () => {
  for (const msg of ["I didn't say yes", 'I never said yes', 'I did not confirm', 'I haven’t agreed', 'not a yes']) {
    for (const offer of ['tomorrow evening', 'RETURN', 'ONLINE']) {
      const c = await chat(NR, { [msg]: says(offer === 'RETURN' ? 'refuse' : 'confirm_yes', 0.99) });
      await c.say(offer);
      await c.say(msg);
      assert.equal((await c.conv()).state, 'awaiting_reply', msg);
      await c.say('yes');
      assert.equal(c.writes(), 0, msg);
    }
  }
});

test('a repeated STOP also works during desk takeover, while an invitation to message stays open', async () => {
  const stop = 'Third time I am saying STOP';
  for (const human of [false, true]) {
    const c = await chat(NR, { [stop]: says('complaint') });
    if (human) await c.takeover();
    assert.ok(await c.say(stop));
    assert.equal(c.shipment().opted_out, true);
    assert.equal(await c.say('hello'), '');
    await assert.rejects(c.opsReply(), /blocked/i);
    assert.equal(c.writes(), 1);
  }
  const msg = 'pareshan mat ho, message kar dena';
  const c = await chat(NR, { [msg]: says('opt_out') });
  assert.ok(await c.say(msg));
  assert.equal(c.writes(), 0);
  assert.equal((await c.conv()).state, 'awaiting_reply');
});

test('customer help requests go to the desk without a wrong-number close', async () => {
  for (const msg of ['agent please', "I don't know the pincode"]) {
    const c = await chat('ADDRESS_ISSUE', { [msg]: says('wrong_number') });
    const reply = await c.say(msg);
    assert.match(reply, /team/i);
    assert.doesNotMatch(reply, /stop messaging/i);
    assert.equal((await c.conv()).state, 'handed_off');
    assert.equal((await c.conv()).needs_ops, 1);
  }
});

test('cash preference withdraws a pending payment switch', async () => {
  const msg = 'Online is fraud, I pay cash';
  const c = await chat('COD_NOT_READY', { [msg]: says('prepaid') });
  await c.say('ONLINE');
  const reply = await c.say(msg);
  assert.match(reply, /cash/i);
  assert.doesNotMatch(reply, /online|prepaid/i);
  assert.doesNotMatch(await c.say('yes'), /online|prepaid/i);
  assert.equal(c.writes(), 0);
});

test('a yes restating the offered date and slot confirms only that exact offer', async () => {
  const msg = 'yes, tomorrow evening';
  for (const [offer, count] of [['tomorrow evening', 1], ['Tuesday evening', 1], ['tomorrow morning', 0], ['Wednesday evening', 0], ['', 0]] as const) {
    const c = await chat(NR, { [msg]: says('reschedule') });
    if (offer) await c.say(offer);
    await c.say(msg);
    assert.equal(c.writes(), count, offer);
    if (!count) assert.equal((await c.conv()).state, 'awaiting_confirm');
  }
});

test('a dispute or address issue after booking preserves the booking and alerts the desk', async () => {
  for (const [msg, intent] of [['my address is wrong', 'address'], ['nobody came again', 'complaint']]) {
    const c = await chat(NR, { [msg]: says(intent) });
    await c.say('tomorrow evening');
    await c.say('yes');
    const reply = await c.say(msg);
    assert.doesNotMatch(reply, /already taken care/i);
    assert.match(reply, /team/i);
    const conv = await c.conv();
    assert.equal(conv.needs_ops, 1);
    assert.equal(conv.outcome, 'reattempt');
    assert.equal(c.writes(), 1);
  }
});

test('tracking and bot questions get direct answers without losing an offer', async () => {
  const c = await chat(NR, { 'are you a robot': says('off_topic') });
  assert.match(await c.say('where is my parcel'), /attempt|couldn.t deliver/i);
  await c.say('tomorrow evening');
  assert.match(await c.say('are you a robot'), /automated[\s\S]*29 Dec/i);
  await c.say('yes');
  assert.match(await c.say('where is my parcel'), /booked.*29 Dec/i);
  assert.equal(c.writes(), 1);
});

test('fuse: an unsure reader never overrides the rules', () => {
  const p = parseMessage('tomorrow evening');
  assert.equal(fuse(p, says('refuse', 0.7)), p);
});

test('fuse: rules keep the facts when the reader sets the meaning', () => {
  const q = fuse(parseMessage("don't cancel, bring it tomorrow evening"), says('keep_order'));
  assert.equal(q.refuse, false);
  assert.equal(q.dayOffset, 1);
  assert.equal(q.slot, 'evening');
});

test('fuse: a reader yes cannot override a rule no, a condition or a question', () => {
  for (const t of ['no', 'only if my husband agrees', 'is that ok?']) assert.equal(fuse(parseMessage(t), says('confirm_yes', 0.99)).yes, parseMessage(t).yes && !parseMessage(t).conditional, t);
  assert.equal(fuse(parseMessage('mm'), says('confirm_yes', 0.85)).yes, false, 'below 90% is not a yes');
});

test('fuse: STOP from the rules always wins; abuse is not turned into an opt-out', () => {
  assert.equal(fuse(parseMessage('STOP'), says('confirm_yes', 0.99)).optOut, true);
  assert.equal(fuse(parseMessage('you useless idiots'), says('opt_out', 0.99)).optOut, false);
});

test('plain replies skip the reader; a language request is recognised', () => {
  assert.ok(isPlainReply('YES') && isPlainReply(' हाँ ') && !isPlainReply('yes but not tomorrow'));
  assert.equal(languageAsked('tamil la pesunga'), 'ta');
  assert.equal(languageAsked('please talk in English'), 'en');
  assert.equal(languageAsked('kal aana'), null);
});

test('customer already has the parcel: no booking, a person checks', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', { 'i got it yesterday only': says('already_received') });
  assert.match(await c.say('i got it yesterday only'), /check this/);
  assert.equal((await c.conv()).ops_reason, 'customer_says_received');
  assert.equal(c.writes(), 0);
});

test('already paid: told not to pay again, handed to a person', async () => {
  const c = await chat('COD_NOT_READY', { 'payment is done from my side': says('already_paid') });
  assert.match(await c.say('payment is done from my side'), /don't pay again/);
  assert.equal((await c.conv()).needs_ops, 1);
});

test('a side question keeps the offer open: the next yes still books it once', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', { 'what is in it': says('which_order') });
  await c.say('tomorrow evening');
  const r = await c.say('what is in it');
  assert.match(r, /₹/);
  assert.match(r, /Tue, 29 Dec, evening/);
  await c.say('yes');
  assert.deepEqual([c.shipment().next_attempt?.date, c.shipment().next_attempt?.slot, c.writes()], ['2026-12-29', 'evening', 1]);
});

test('"that day does not work" moves the offer and does not book the old one', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', { 'i have a wedding then': says('not_that_day') });
  await c.say('tomorrow morning');
  assert.match(await c.say('i have a wedding then'), /Wed, 30 Dec, morning/);
  assert.equal(c.writes(), 0);
});

test('no later than evening: says so and keeps the offer', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', { 'even later': says('time_later') });
  await c.say('tomorrow evening');
  assert.match(await c.say('even later'), /latest delivery time[\s\S]*Tue, 29 Dec, evening/);
});

test('return: "no, I don\'t want it" at the final check returns it; keeping it cancels the return', async () => {
  const a = await chat('CUSTOMER_REFUSED', { "no, i don't want it": says('refuse') });
  await a.say('RETURN');
  await a.say("no, i don't want it");
  assert.equal(a.shipment().status, 'RTO_CONFIRMED');
  const b = await chat('CUSTOMER_REFUSED', { 'wait, keep it': says('keep_order') });
  await b.say('RETURN');
  await b.say('wait, keep it');
  await b.say('yes');
  assert.notEqual(b.shipment().status, 'RTO_CONFIRMED');
  assert.equal(b.writes(), 0);
});

test('after an address fix the customer can still pick a slot', async () => {
  const c = await chat('ADDRESS_ISSUE', {});
  await c.say('House 7, Lake Street, opposite City Hospital, pincode 400050');
  await c.say('yes');
  await c.say('come tomorrow morning');
  await c.say('yes');
  assert.equal(c.shipment().next_attempt?.date, '2026-12-29');
  assert.equal(c.shipment().address.pincode, '400050');
});

test('a second booking for the same failed delivery still goes to a person', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', {});
  await c.say('tomorrow morning');
  await c.say('yes');
  await c.say('make it wednesday evening');
  assert.equal(c.writes(), 1);
  assert.equal((await c.conv()).ops_reason, 'change_after_resolution');
});

test('a broken reader does not break the chat', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', { 'tomorrow evening': new Error('boom') });
  assert.match(await c.say('tomorrow evening'), /Tue, 29 Dec, evening/);
});

test('tokenizer: longest pieces first, punctuation apart, unknown words marked', () => {
  const vocab = Object.fromEntries(['[PAD]', '[UNK]', '[CLS]', '[SEP]', 'kal', 'aa', '##na', '!', '?'].map((t, i) => [t, i]));
  const tok = new WordPiece({ model: { vocab } });
  assert.deepEqual(tok.encode('kal aana!'), [2, 4, 5, 6, 7, 3]);
  assert.deepEqual(tok.encode('xyz ?'), [2, 1, 8, 3]);
});

test('missing model files: no reader, no crash', async () => {
  assert.equal(await Reader.load('does/not/exist'), null);
});

test('a word inside another word is not a yes or a STOP (Hindi and Tamil)', () => {
  for (const m of ['मेरा सामान कहाँ है', 'नेटवर्क खराब है यहाँ लिखो', 'घर में किसी का देहांत हो गया है', 'சரியில்ல', 'நெட்வொர்க் சரியில்ல']) assert.equal(parseMessage(m).yes, false, m);
  for (const m of ['बाहर रुको कुत्ता खुला है', 'पर्स ढूँढ रहा हूँ रुको', 'சந்து சின்னது பைக் வெளிய நிறுத்துங்க']) assert.equal(parseMessage(m).optOut, false, m);
  for (const m of ['हाँ', 'जी हाँ!', 'ठीक है', 'ஆமா', 'சரிங்க']) assert.equal(parseMessage(m).yes, true, m);
  for (const m of ['डिब्बे में चार्जर नहीं है', 'मेरा सामान कहाँ है जी', 'நான் வீட்டில் இல்லை']) assert.equal(isPlainReply(m), false, `${m} must reach the reader`);
  assert.equal(isPlainReply('हाँ जी।'), false);
  assert.equal(isPlainReply('नहीं!'), true);
});

test('loose times are understood, unclear ones are still asked', () => {
  for (const [m, slot] of [['tomorrow after 7', 'evening'], ['tomorrow between 4 and 6', 'evening'], ['kal 11 baje', 'morning'], ['nalaiku 5 manikku', 'evening'], ['anytime tomorrow', 'evening'], ['tomorrow at 9', undefined], ['Flat 12, near 5 star bakery, by 7 hills road', undefined]] as const)
    assert.equal(parseMessage(m).slot, slot, m);
  assert.equal(parseMessage('any day any time').postpone, true, 'we propose a slot');
});

test('a bereavement, another parcel and an unreadable language all go to a person', () => {
  assert.equal(parseMessage('the person who ordered has passed away').situation, 'bereaved');
  assert.equal(parseMessage('what about my other parcel').situation, 'other_parcel');
  assert.equal(fuse(parseMessage('घर में किसी का देहांत हो गया है'), says('postpone', 0.99)).situation, 'bereaved');
});

test('a pincode is never taken for a payment, and a doubtful yes never counts, whatever the model says', () => {
  for (const m of ['pincode 400021', '600040', 'pin 560038']) assert.equal(fuse(parseMessage(m), says('prepaid', 0.99), m).wantsPrepaid, false, m);
  for (const m of ['yes?', 'ok wait', 'ok but why', 'not ok', 'haan bolo', 'ok ruko', 'theek nahi hai', 'confirm mat karo', 'हाँ बोलिए', 'ठीक नहीं है', 'சரி இல்லை', 'ஆமா சொல்லுங்க', 'ok illa', 'aama sollunga'])
    assert.equal(fuse(parseMessage(m), says('confirm_yes', 0.99), m).yes, false, m);
  for (const m of ['yes please', 'haan ji', 'जी हाँ', 'ஆமா வாங்க', 'seri anupunga', 'done', 'kandippa']) assert.equal(parseMessage(m).yes, true, m);
});
