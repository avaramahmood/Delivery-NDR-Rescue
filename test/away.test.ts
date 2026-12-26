// "I am on vacation": the days we can book do not suit them, so ask who else could receive it, then a person decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cityFor, parseMessage } from '../src/agent/nlu.ts';
import { Store } from '../src/store.ts';
import { Agent } from '../src/agent/engine.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { FakeTms } from './support/fakeTms.ts';

async function chat(reason_code = 'CUSTOMER_NOT_REACHABLE') {
  const now = () => new Date('2026-12-26T04:30:00Z');
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb: PolicyKb.load(),
    config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800-000-0000' } });
  const ndr = tms.addNdr({ reason_code });
  const id = (await agent.startByAwb(ndr.awb, tms.apiKey, 'eval')).conversation.id;
  return { tms, ndr, say: async (m: string) => (await agent.handleCustomerMessage(id, m)).join('\n'), conv: async () => (await store.getConversation(id))! };
}

test('a real chat: on vacation, a date too far, then the neighbour at another address', async () => {
  const h = await chat();
  assert.match(await h.say('i am not available for upto 3 days... I am on vacation'), /someone else receive it/);
  assert.match(await h.say('Jan 3rd'), /asked our delivery team/);
  assert.equal((await h.conv()).ops_reason, 'away_too_long');
  assert.match(await h.say("I'm telling you it doesn't work I am not available"), /asked our delivery team/);
  const other = await h.say('can you give to my neighbour');
  assert.match(other, /hand it to them[\s\S]*cash with them[\s\S]*Choose a day/);
  assert.doesNotMatch(other, /full address/);
  await h.say('5/1, 2nd cross, bismillahnagar');
  await h.say('560029');
  const back = await h.say('nandiini shop');
  assert.match(back, /Bengaluru – 560029/);
  assert.doesNotMatch(back, /Mumbai/);
  assert.match(await h.say('YES'), /address is updated[\s\S]*Choose a day/);
  assert.match(await h.say("you didn't ask me the time"), /Choose a day/);
  assert.match(await h.say('monday evening'), /28 Dec, evening[\s\S]*neighbour/);
  await h.say('yes');
  const s = h.tms.shipments.get(h.ndr.awb)!;
  assert.deepEqual(s.next_attempt, { date: '2026-12-28', slot: 'evening' });
  assert.equal((s.address as { city: string }).city, 'Bengaluru');
  assert.match(String((await h.conv()).outcome_detail!.note), /neighbour/, 'the courier reads it');
  assert.equal((await h.conv()).needs_ops, 0, 'a booked visit clears the request to the desk');
});

test('nobody else can receive it: the desk decides, and nothing is booked or promised', async () => {
  const h = await chat();
  await h.say('I am out of station');
  const r = await h.say('no');
  assert.match(r, /asked our delivery team[\s\S]*by Tue, 29 Dec/);
  const c = await h.conv();
  assert.deepEqual([c.state, c.needs_ops, c.ops_reason], ['handed_off', 1, 'away_too_long']);
  assert.equal(h.tms.writeCalls.length, 0);
});

for (const [name, who, note] of [['named', 'my neighbour', /my neighbour/], ['a yes and a name', 'yes my brother', /brother/], ['a plain yes', 'yes', /Someone else/]] as [string, string, RegExp][])
  test(`the answer to "who else can receive it": ${name}`, async () => {
    const h = await chat();
    await h.say('on vacation');
    assert.match(await h.say(who), /hand it to them[\s\S]*Choose a day/);
    await h.say('monday evening');
    const done = await h.say('yes');
    assert.match(done, /Share it only with the person receiving/);
    assert.match(String((await h.conv()).outcome_detail!.note), note);
  });

test('back in time after all: the yes books the day on offer', async () => {
  const h = await chat();
  await h.say('on vacation');
  await h.say('back on monday');
  await h.say('evening');
  assert.match(await h.say('yes'), /scheduled for Mon, 28 Dec, evening/);
  const g = await chat();
  for (const m of ['on vacation', 'yes', 'my neighbour', 'monday evening']) await g.say(m);
  assert.match(await g.say('yes'), /scheduled for Mon, 28 Dec, evening/);
  assert.match(String((await g.conv()).outcome_detail!.note), /my neighbour/);
});

test('the neighbour receives it and the customer pays online: the note and the day are not lost', async () => {
  const h = await chat();
  await h.say('can you give to my neighbour');
  await h.say('i will pay online');
  assert.match(await h.say('yes'), /Choose a day/);
  assert.match(await h.say('monday evening'), /neighbour/);
  await h.say('yes');
  assert.deepEqual(h.tms.shipments.get(h.ndr.awb)!.next_attempt, { date: '2026-12-28', slot: 'evening' });
});

test('two days we cannot book in a row: ask who else can receive it instead of listing the days again', async () => {
  const h = await chat();
  assert.match(await h.say('Jan 10th'), /within the next 3 days/);
  assert.match(await h.say('ok Jan 8th then'), /someone else receive it/);
});

test('the four languages', () => {
  for (const m of ['I am on vacation', 'out of station', 'not available for 5 days', 'main shahar se bahar hoon', 'chutti par hoon', 'gaon gaya hoon', '5 din tak nahi hoon', 'मैं शहर से बाहर हूँ', 'छुट्टी पर हूँ', 'நான் ஊர்ல இல்ல', 'வெளியூர் போயிருக்கேன்', 'naan oorla illa'])
    assert.equal(parseMessage(m).situation, 'away', m);
  for (const m of ['can you give to my neighbour', 'please leave it with the security guard', 'my mother can receive it', 'padosi ko de do', 'mummy le lengi', 'पड़ोसी को दे दो', 'मम्मी ले लेंगी', 'பக்கத்து வீட்டுல குடுங்க', 'I am not home, give it to my neighbour'])
    assert.equal(parseMessage(m).situation, 'someone_else', m);
  for (const m of ["you didn't ask me the time", 'time to pucha hi nahi', 'समय तो पूछा ही नहीं', 'நேரம் கேட்கவே இல்ல']) assert.equal(parseMessage(m).situation, 'ask_time', m);
  for (const m of ['not available today', 'I am at home', 'tomorrow morning', 'give me a call', 'the courier never came', 'deliver to my neighbour\'s address', 'not today, give it on monday', 'I am not on vacation', "don't give it to my neighbour", 'do not leave it with the guard', 'did you give it to my neighbour?', 'padosi ko mat dena', 'padosi ko de diya kya', 'पड़ोसी को मत देना', 'पड़ोसी को दे दिया', 'மனைவி வாங்கிட்டாங்க', 'பக்கத்து வீட்ல வாங்கி வெச்சிருந்தாங்க, கிடைச்சிடுச்சு', 'பக்கத்து வீட்டுல குடுக்க வேண்டாம்'])
    assert.ok(!['away', 'someone_else', 'ask_time'].includes(parseMessage(m).situation ?? ''), m);
});

test('the city follows the pincode between metros, and is left alone otherwise', () => {
  assert.equal(cityFor('560029', 'Mumbai'), 'Bengaluru');
  assert.equal(cityFor('560029', 'Bangalore'), 'Bangalore');
  assert.equal(cityFor('400601', 'Thane'), 'Thane');
  assert.equal(cityFor('682001', 'Mumbai'), 'Mumbai');
});

test('a "don\'t" is never turned into its opposite in the note to the courier', () => {
  assert.equal(parseMessage("don't give it to my neighbour").note, "don't give it to my neighbour");
  assert.match(parseMessage('tomorrow evening, please do not leave it with the guard').note!, /do not leave it with the guard/);
  assert.equal(parseMessage('why did you give it to my neighbour?').note, undefined);
  assert.equal(parseMessage('give it to my neighbour').note, 'give it to my neighbour');
});
