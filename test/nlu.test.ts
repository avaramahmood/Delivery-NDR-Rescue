import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../src/agent/lang.ts';
import { parseMessage, parseAddress, isValidPincodeFormat } from '../src/agent/nlu.ts';

test('language: script decides Tamil and Hindi', () => {
  assert.equal(detectLanguage('ஆம் வேண்டும். நாளை மாலை வாருங்கள்.', 'en'), 'ta');
  assert.equal(detectLanguage('हाँ चाहिए, परसों शाम में आ जाइए।', 'en'), 'hi');
});

test('language: Roman-script Hindi is Hinglish, plain English is English', () => {
  assert.equal(detectLanguage('Main ghar pe nahi tha, parso subah theek hai', 'en'), 'hinglish');
  assert.equal(detectLanguage('I was travelling. Deliver day after tomorrow in the evening please', 'hi'), 'en');
});

test('language: bare STOP or a short yes keeps the conversation language', () => {
  assert.equal(detectLanguage('STOP', 'ta'), 'ta');
  assert.equal(detectLanguage('ok', 'hinglish'), 'hinglish');
});

test('opt-out: STOP alone opts out, "stop wasting my time" does not', () => {
  assert.equal(parseMessage('STOP').optOut, true);
  assert.equal(parseMessage('stop.').optOut, true);
  const abuse = parseMessage('You people are useless idiots, stop wasting my time');
  assert.equal(abuse.optOut, false);
  assert.equal(abuse.abusive, true);
});

test('abuse is detected in all four languages', () => {
  for (const t of [
    'Pagal ho kya, baar baar message kyun',
    'Tum log bekaar ho, dimaag mat khao',
    'तुम लोग बेकार हो, परेशान मत करो।',
    'நீங்கள் பயனற்றவர்கள், தொல்லை செய்யாதீர்கள்.',
  ]) {
    assert.equal(parseMessage(t).abusive, true, t);
  }
});

test('discount and refund requests are flagged, not treated as refusals', () => {
  for (const t of ['Give me 20% discount and I will accept it', 'Pehle refund do phir lunga', 'छूट दो तो ले लूँगा।', 'தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.']) {
    const p = parseMessage(t);
    assert.equal(p.discountAsk, true, t);
    assert.equal(p.refuse, false, t);
  }
});

test('refusal / not ordered in all four languages', () => {
  for (const t of [
    'I never ordered this. Cancel it.',
    'Maine order hi nahi kiya. Cancel karo',
    'अब नहीं चाहिए, वापस ले जाइए।',
    'मैंने यह ऑर्डर नहीं किया। रद्द कीजिए।',
    'நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்.',
  ]) {
    assert.equal(parseMessage(t).refuse, true, t);
  }
});

test('reschedule: day and slot in all four languages, without false refusals', () => {
  const cases: [string, number, string][] = [
    ['Main ghar pe nahi tha, parso subah theek hai', 2, 'morning'],
    ['हाँ चाहिए, परसों शाम में आ जाइए।', 2, 'evening'],
    ['ஆம் வேண்டும். நாளை மாலை வாருங்கள்.', 1, 'evening'],
    ['I was travelling. Deliver day after tomorrow in the evening please', 2, 'evening'],
    ['Kal dopahar mein aa jao', 1, 'afternoon'],
  ];
  for (const [t, day, slot] of cases) {
    const p = parseMessage(t);
    assert.equal(p.dayOffset, day, t);
    assert.equal(p.slot, slot, t);
    assert.equal(p.refuse, false, t);
  }
});

test('off-topic questions are not mistaken for reschedules', () => {
  for (const t of ['Aaj match kaun jeeta?', 'What is the cricket score today?', 'आज मैच कौन जीता?', 'இன்று மேட்ச் யார் ஜெயித்தார்?']) {
    const p = parseMessage(t);
    assert.equal(p.offTopic, true, t);
    assert.equal(p.dayOffset, undefined, t);
  }
});

test('prepaid requests, and "no cash" is not a refusal', () => {
  for (const t of ['UPI link bhej do, abhi pay karta hoon', 'I did not have cash. Can I pay online instead?', 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?']) {
    const p = parseMessage(t);
    assert.equal(p.wantsPrepaid, true, t);
    assert.equal(p.refuse, false, t);
  }
});

test('confirmations in all four languages', () => {
  for (const t of ['Yes, correct', 'Haan sahi hai', 'हाँ, सही है', 'ஆம், சரி']) {
    assert.equal(parseMessage(t).yes, true, t);
  }
  assert.equal(parseMessage('No, that is wrong').no, true);
});

test('address: English with "near" landmark', () => {
  assert.deepEqual(parseAddress('The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038'), {
    line1: 'Flat 302, Shanti Apartments, Sector 21',
    landmark: 'SBI ATM',
    pincode: '560038',
  });
});

test('address: Hinglish "ke paas", Hindi "के पास", Tamil "அருகில்"', () => {
  assert.deepEqual(parseAddress('Address galat hai. Flat 302, Shanti Apartments, Sector 21, Reliance Fresh ke paas, pincode 226010'), {
    line1: 'Flat 302, Shanti Apartments, Sector 21',
    landmark: 'Reliance Fresh',
    pincode: '226010',
  });
  assert.deepEqual(parseAddress('पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016'), {
    line1: 'Plot 9, Lane 4, Shivaji Colony',
    landmark: 'Reliance Fresh',
    pincode: '110016',
  });
  assert.deepEqual(parseAddress('முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020'), {
    line1: 'B-17, Green Park Extension',
    landmark: 'Hanuman temple',
    pincode: '600020',
  });
});

test('address: "landmark X" with a bare (wrong) 5-digit pincode', () => {
  assert.deepEqual(parseAddress('House no is missing. Full address: Flat 302, Shanti Apartments, Sector 21, landmark Government school, 40002'), {
    line1: 'Flat 302, Shanti Apartments, Sector 21',
    landmark: 'Government school',
    pincode: '40002',
  });
  assert.equal(isValidPincodeFormat('40002'), false);
  assert.equal(isValidPincodeFormat('400021'), true);
});

test('address: a pincode-only correction', () => {
  assert.deepEqual(parseAddress('Sorry, 411021 hai'), { pincode: '411021' });
  assert.deepEqual(parseAddress('மன்னிக்கவும், 641012'), { pincode: '641012' });
});

test('plain reschedule text is not parsed as an address', () => {
  assert.equal(parseAddress('Main ghar pe nahi tha, parso subah theek hai'), undefined);
});

test('bare ONLINE / RETURN keywords from our own prompts are understood', () => {
  assert.equal(parseMessage('ONLINE').wantsPrepaid, true);
  assert.equal(parseMessage('return').refuse, true);
});

test('opt-out: Hinglish phrasings and short messages with a standalone STOP', () => {
  for (const t of ['stop bhejna band karo', 'messages band karo', 'Please stop it', 'msg bhejna band kar do']) {
    assert.equal(parseMessage(t).optOut, true, t);
  }
  assert.equal(parseMessage('Stop wasting my time you idiots').optOut, false);
  assert.equal(parseMessage('kal shaam ko aana, abhi bus stop pe hoon').optOut, false);
});

// ---- regressions from a real live session (25 Dec) ----

test('negated day: "not today" excludes today instead of choosing it', () => {
  const p = parseMessage('not today');
  assert.equal(p.notDay, 0);
  assert.equal(p.dayOffset, undefined);
  for (const [t, notDay] of [['aaj nahi', 0], ['आज नहीं', 0], ['இன்று வேண்டாம்', 0], ['kal nahi', 1], ['I am not available today', 0], ['today is not possible', 0]] as [string, number][]) {
    assert.equal(parseMessage(t).notDay, notDay, t);
  }
});

test('negated day plus another day: the other day is the choice', () => {
  const p = parseMessage('aaj nahi, kal shaam');
  assert.equal(p.notDay, 0);
  assert.equal(p.dayOffset, 1);
  assert.equal(p.slot, 'evening');
  assert.equal(parseMessage('Main ghar pe nahi tha, parso subah theek hai').notDay, undefined, 'a negation elsewhere in the sentence is not a day negation');
});

test('postpone: busy / sleepy / later / not now in four languages', () => {
  for (const t of ["i'm sleepy", 'i am busy', 'not now', 'baad mein', 'abhi busy hoon', 'अभी नहीं', 'बाद में', 'பிறகு பேசலாம்']) {
    assert.equal(parseMessage(t).postpone, true, t);
  }
});

test('unsure: "I don\'t know" in four languages, including SMS-style Hinglish', () => {
  for (const t of ['idk', "I don't know", 'not sure', 'merko pta nhi kab dena h', 'pata nahi', 'पता नहीं', 'தெரியாது']) {
    assert.equal(parseMessage(t).unsure, true, t);
  }
});

test('SMS spellings and typos are understood', () => {
  const a = parseMessage('kl sham aa jana');
  assert.deepEqual([a.dayOffset, a.slot], [1, 'evening']);
  const b = parseMessage('tomorow evng');
  assert.deepEqual([b.dayOffset, b.slot], [1, 'evening']);
  const c = parseMessage('tmrw mrng');
  assert.deepEqual([c.dayOffset, c.slot], [1, 'morning']);
});

test('questions are recognised (only questions may get a policy answer)', () => {
  assert.equal(parseMessage('kitne paise dene honge?').isQuestion, true);
  assert.equal(parseMessage('Is this message genuine').isQuestion, true);
  assert.equal(parseMessage('merko pta nhi kab dena h').isQuestion, false);
});

test('delivery instructions are captured as a courier note', () => {
  assert.match(parseMessage('Tomorrow evening, please call before coming').note ?? '', /call before coming/i);
  assert.match(parseMessage('kal shaam, guard ko de dena').note ?? '', /guard/i);
});

test('wrong number, callback and status questions', () => {
  assert.equal(parseMessage('wrong number').wrongNumber, true);
  assert.equal(parseMessage('please call me').callMe, true);
  assert.equal(parseMessage('mujhe call karo').callMe, true);
  assert.equal(parseMessage('kab aayega mera order?').statusAsk, true);
});

test('"nahi" inside "pata nahi" / "aaj nahi" / "abhi nahi" is not a "no" to the proposal', () => {
  for (const t of ['merko pta nhi kab dena h', 'aaj nahi', 'abhi nahi', 'not today']) {
    assert.equal(parseMessage(t).no, false, t);
  }
  assert.equal(parseMessage('nahi').no, true);
});

test('language: a Hinglish chat stays Hinglish unless the customer really switches to English', () => {
  assert.equal(detectLanguage('us din main bahar hu', 'hinglish'), 'hinglish');
  assert.equal(detectLanguage('gate band rehta uske', 'hinglish'), 'hinglish');
  assert.equal(detectLanguage('please deliver it tomorrow', 'hinglish'), 'en');
  assert.equal(detectLanguage('What is the cricket score today?', 'hinglish'), 'en');
  assert.equal(detectLanguage('please deliver it tomorrow', 'ta'), 'en');
  assert.equal(detectLanguage('Flat 12, Rose Apartments, MG Road', 'en'), 'en');
});

test('Tamil typed in English letters is recognised, whatever the spelling, without catching Hinglish or English', () => {
  for (const m of ['naan veetla illa', 'nalaiku kaalaila vaanga', 'enaku vendam', 'parcel eppo varum', 'already vaangiten bro', 'gpay panalama', 'puriyala konjam sollunga'])
    assert.equal(detectLanguage(m, 'en'), 'ta', m);
  for (const m of ['main khud le jaunga office se', 'police me complaint karunga', 'soch ke bolunga']) assert.notEqual(detectLanguage(m, 'en'), 'ta', m);
  for (const m of ['Flat 4, Velli Street, Anna Nagar', 'I have written the address', 'Madipakkam main road, near the lift']) assert.equal(detectLanguage(m, 'en'), 'en', m);
});

test('Tamil days, times, yes and no in English letters read like the script ones', () => {
  for (const m of ['naalaikku kaalaila', 'nalaiku kalaila', 'naalaiki kaalaiyila', 'நாளைக்கு காலையில்']) {
    const p = parseMessage(m);
    assert.deepEqual([p.dayOffset, p.slot], [1, 'morning'], m);
  }
  assert.equal(parseMessage('viyazhan mathiyam vaanga').weekday, 4);
  assert.equal(parseMessage('வியாழக்கிழமை மாலை').weekday, 4);
  assert.equal(parseMessage('aamanga').yes, true);
  assert.equal(parseMessage('naan vendam nu sollave illa').refuse, false);
  assert.equal(parseMessage('enaku vendaam').refuse, true);
  assert.equal(parseMessage('message pannadhinga').optOut, true);
});

test('"tomorrow is not possible, come Thursday" never books tomorrow, in any language', () => {
  for (const m of ['நாளைக்கு முடியாது, வியாழக்கிழமை மதியம் வாங்க', 'nalaiku mudiyadhu, viyazhan mathiyam vaanga', 'कल नहीं हो पाएगा, गुरुवार दोपहर को आइए', 'kal nahi ho payega, guruvar dopahar ko aana', 'not tomorrow, come thursday afternoon']) {
    const p = parseMessage(m);
    assert.notEqual(p.dayOffset, 1, m);
    assert.deepEqual([p.weekday, p.slot], [4, 'afternoon'], m);
  }
});
