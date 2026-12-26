// Mistakes found by playing chats written by people who never saw this agent. Wording here is our own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, parseAddress } from '../src/agent/nlu.ts';
import { fuse } from '../src/agent/understand.ts';
import { resolveReattemptDate } from '../src/agent/dates.ts';

test('a day the customer cannot do is not the day we offer', () => {
  for (const [t, off] of [["sorry, I'm travelling tomorrow. Monday evening?", 1], ['kal main bahar hoon, monday shaam ko', 1], ['busy today, monday evening please', 0]] as const) {
    const p = parseMessage(t);
    assert.equal(p.notDay, off, t); assert.equal(p.dayOffset, undefined, t); assert.equal(p.weekday, 1, t); assert.equal(p.slot, 'evening', t);
  }
  assert.equal(parseMessage('tomorrow evening').dayOffset, 1);
});

test('"next friday" said on a friday is a week away, never today', () => {
  const fri = new Date('2027-01-08T05:00:00Z');
  assert.equal(resolveReattemptDate(fri, parseMessage('next friday morning')).ok, false);
  assert.deepEqual(resolveReattemptDate(fri, parseMessage('friday evening')), { ok: true, date: '2027-01-08' });
  assert.deepEqual(resolveReattemptDate(fri, parseMessage('next monday evening')), { ok: true, date: '2027-01-11' });
});

test('a pincode correction changes the pincode and nothing else', () => {
  for (const t of ['no, it is 600042 not 600024', '600042 instead of 600024', 'pin 600024 galat hai, 600042 sahi hai', 'पिन 600024 गलत है, 600042 सही है', 'not 600024 but 600042', '600024 illa 600042', 'sorry ek 6 zyada ho gaya, 600042', '600042 hai, ek 0 chhoot gaya tha'])
    assert.deepEqual(parseAddress(t), { pincode: '600042' }, t);
});

test('the day in an address message never becomes part of the address', () => {
  assert.deepEqual(parseAddress('Plot 8, Sector 4, Vashi, Inorbit Mall ke samne 400703. aur budhwar shaam ko bhejna'), { line1: 'Plot 8, Sector 4, Vashi', landmark: 'Inorbit Mall ke samne', pincode: '400703' });
  assert.deepEqual(parseAddress('House 5, Lake Road, near the milk booth 110091. come on saturday morning'), { line1: 'House 5, Lake Road', landmark: 'the milk booth', pincode: '110091' });
  assert.deepEqual(parseAddress('Please note:\n3rd floor, 20 Hill Road\nopp City Bank\nBandra 400050'), { line1: '3rd floor, 20 Hill Road', landmark: 'opp City Bank', pincode: '400050' });
  assert.deepEqual(parseAddress('purana address chala gaya. naya ye h - 14 Rose Villa, Aundh, Big Bazaar ke piche, 411007'), { line1: '14 Rose Villa, Aundh', landmark: 'Big Bazaar ke piche', pincode: '411007' });
});

test('words that only look like a discount or loose change', () => {
  assert.equal(parseMessage('मकान नंबर छूट गया था').discountAsk, false);
  assert.equal(parseMessage('कुछ छूट मिलेगी?').discountAsk, true);
  assert.equal(parseMessage('100% sure').discountAsk, false);
  assert.notEqual(parseMessage('address change karna h. 9 Park Lane, Pune 411001').situation, 'needs_change');
});

test('no UPI means cash; no cash means online', () => {
  for (const t of ["I don't have UPI, come tomorrow morning", 'upi nahi hai mere paas']) { const p = parseMessage(t); assert.equal(p.wantsPrepaid, false, t); assert.equal(p.situation, 'cash_only', t); }
  const t = "could i pay online? i dont keep cash", p = parseMessage(t);
  assert.equal(fuse(p, { intent: 'cash_only', confidence: 0.95 } as never, t).wantsPrepaid, true);
});

test('the time they want wins over the time they ruled out', () => {
  for (const [t, s] of [['dopahar nahi subah', 'morning'], ['सुबह नहीं शाम में, कल', 'evening'], ['மாலை முடியாது, காலையில வாங்க', 'morning'], ['evening instead of morning', 'evening'], ['I said evening but morning would be easier', 'morning'], ['tomorrow post lunch', 'afternoon'], ['i get home from work around 8, tomorrow', 'evening']] as const)
    assert.equal(parseMessage(t).slot, s, t);
});

test('a yes with a note for the courier is still a yes', () => {
  for (const t of ['haan, aane se pehle call kar dena', 'சரி, வர்றதுக்கு முன்னாடி கால் பண்ணுங்க', 'yes, call me before coming']) {
    const p = parseMessage(t); assert.equal(p.yes, true, t); assert.ok(p.note, t);
    assert.equal(fuse(p, { intent: 'instruction', confidence: 0.97 } as never, t).yes, true, t);
  }
  for (const t of ['haan lekin pehle batao', 'yes but call me first']) assert.equal(parseMessage(t).yes, false, t);
  for (const t of ['spot on, go for it', '100 percent', 'super, fix pannunga']) assert.equal(parseMessage(t).yes, true, t);
});

test('contact, person and return requests said another way', () => {
  assert.equal(parseMessage('I do not consent to being contacted').optOut, true);
  assert.equal(parseMessage("I don't want any more messages").optOut, true);
  assert.equal(parseMessage("I don't want this parcel").optOut, false);
  assert.equal(parseMessage('kisi bande se baat karwao').situation, 'person_requested');
  assert.equal(parseMessage('ऑर्डर लौटा दीजिए').refuse, true);
  assert.equal(parseMessage('24th evening').dayOfMonth, 24);
  assert.equal(parseMessage('23 ko dopahar me aana').dayOfMonth, 23);
  assert.equal(parseMessage('4th Floor, Palm Court').dayOfMonth, undefined);
});

test('a bus stop is a place, a question is not a STOP', () => {
  for (const t of ['next to the bus stop', 'opp metro stop', "stop today's delivery", 'why did you never message me before']) assert.equal(parseMessage(t).optOut, false, t);
  for (const t of ['please opt me out', 'I withdraw my consent', 'stop', 'please stop it', 'never message me', "don't text me"]) assert.equal(parseMessage(t).optOut, true, t);
  const t = 'next to the bus stop';
  assert.equal(fuse(parseMessage(t), { intent: 'opt_out', confidence: 0.99 } as never, t).optOut, false);
});

test('"till" names the day a problem ends, a greeting names no time', () => {
  const a = parseMessage('out of town till tomorrow, come on Wednesday morning');
  assert.deepEqual([a.dayOffset, a.weekday, a.slot], [undefined, 3, 'morning']);
  assert.equal(parseMessage('23 tak bahar hoon, 24 ko dopahar').dayOfMonth, 24);
  assert.equal(parseMessage('Good morning! tomorrow evening please').slot, 'evening');
  assert.equal(parseMessage('meeting in the morning, can you do evening').slot, 'evening');
  assert.equal(parseMessage('subah office jaana hai, shaam ko karo').slot, 'evening');
});

test('a full address with a pincode correction keeps the address', () => {
  assert.deepEqual(parseAddress('Flat 6, Hill View, Aundh, Pune, near Star Bakery. PIN is not 411001, it is 411007'), { line1: 'Flat 6, Hill View, Aundh, Pune', landmark: 'Star Bakery', pincode: '411007' });
  assert.deepEqual(parseAddress('New address: Tower B, 904, Palm Court, Wakad, Pune 411057, landmark: Croma'), { line1: 'Tower B, 904, Palm Court, Wakad, Pune', landmark: 'Croma', pincode: '411057' });
});

test('the corrected day counts, the ruled-out day does not', () => {
  const day = (t: string) => { const p = parseMessage(t); return [p.dayOffset, p.weekday, p.slot]; };
  assert.deepEqual(day('Tomorrow. No wait, Thursday. Evening.'), [undefined, 4, 'evening']);
  assert.deepEqual(day('somvar ko nahi, guruvar ko subah'), [undefined, 4, 'morning']);
  assert.deepEqual(day('cancel tomorrow, come on friday morning'), [undefined, 5, 'morning']);
  assert.equal(parseMessage('back on the 21st, so 22nd morning').dayOfMonth, 22);
  assert.equal(parseMessage('kal dopahar se pehle').slot, 'morning');
  assert.equal(parseMessage('कल दोपहर से पहले').slot, 'morning');
  assert.equal(parseMessage('thursday, mornings only').slot, 'morning');
});

test('what they want to stop: messages, calls or the wrong address', () => {
  assert.equal(parseMessage('stop calling me so many times, just deliver tomorrow morning').optOut, false);
  assert.equal(parseMessage('stop sending it to my old address').optOut, false);
  for (const t of ['stop calling me', 'stop messaging me and deliver tomorrow', 'stop sending me messages']) assert.equal(parseMessage(t).optOut, true, t);
  assert.equal(parseMessage('yes, no problem').yes, true);
  assert.equal(parseMessage("i don't want to pay online, cash is ready").wantsPrepaid, false);
});

test('a landmark after the pincode is still a landmark', () => {
  assert.deepEqual(parseAddress('20 Church Lane, Pune 411001 near metro'), { line1: '20 Church Lane, Pune', landmark: 'metro', pincode: '411001' });
  assert.deepEqual(parseAddress('Room 9, Om Hostel, Pune 411052, next to City College, tomorrow evening'), { line1: 'Room 9, Om Hostel, Pune', landmark: 'next to City College', pincode: '411052' });
});

test('two days in one message: the one they ask for, and never a yes to the old one', () => {
  for (const [t, wd] of [['theek hai par kal ki jagah monday', 1], ["i don't want it tomorrow, i want it on friday evening", 5], ['salary comes on wednesday so come thursday evening', 4], ['ok, but friday instead of tomorrow', 5]] as const) {
    const p = parseMessage(t); assert.equal(p.yes, false, t); assert.equal(p.dayOffset, undefined, t); assert.equal(p.weekday, wd, t);
  }
  assert.equal(parseMessage('nahi nahi kal subah').dayOffset, 1);
  assert.equal(parseMessage('guruvaar dopahar').weekday, 4);
  assert.equal(parseMessage('haan, ghar par hoon').yes, true);
});

test('"sat ok" names saturday, it does not accept the day on offer', () => {
  for (const t of ['sat ok', 'sat works', 'Sat, please']) assert.equal(parseMessage(t).weekday, 6, t);
  assert.equal(parseMessage('sun ok').weekday, 0);
  assert.equal(parseMessage('i sat at home').weekday, undefined);
  assert.equal(parseMessage('sun bhai kal aana').weekday, undefined);
});
