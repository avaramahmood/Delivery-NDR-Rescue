// Joins the two ways we read a message. Rules are exact about facts (day, time, pincode, STOP) but match words;
// our trained reader understands the sentence but can be wrong. So the reader decides what a message is about only
// when it is sure, facts always come from the rules, and nothing here can turn a doubt into a yes.
import type { Lang } from './lang.ts';
import type { Parsed } from './nlu.ts';
import type { Reading } from './reader.ts';

export const SURE = 0.8;
export const LIKELY = 0.55;

const PLAIN =
  /^[\s\W]*(yes|yeah|yep|yup|ya|ok|okay|sure|correct|confirm|done|no|nope|haan|han|ha|haa|ji|ji haan|haan ji|theek hai|sahi hai|nahi|online|return|हाँ|हां|जी|जी हाँ|ठीक है|सही है|नहीं|ஆம்|ஆமா|சரி|இல்லை|seri|aama|aamaam)[\s\W]*$/i;
/** Buttons and one-word answers the rules already read exactly. */
export const isPlainReply = (text: string) => PLAIN.test(text);

const LANGUAGE: Array<[RegExp, Lang]> = [
  [/\bhinglish\b/i, 'hinglish'],
  [/\b(english|angrezi|inglish)\b|अंग्रेज़?ी|इंग्लिश|ஆங்கில|இங்கிலீஷ்/i, 'en'],
  [/\b(tamil|thamizh|tamizh)\b|तमिल|தமிழ்/i, 'ta'],
  [/\b(hindi)\b|हिंदी|हिन्दी|ஹிந்தி|இந்தி/i, 'hi'],
];
export const languageAsked = (text: string): Lang | null => LANGUAGE.find(([re]) => re.test(text))?.[1] ?? null;

const SITUATIONS = new Set([
  'already_paid', 'already_received', 'change_item', 'change_language', 'change_number', 'complaint', 'contact_trouble', 'damaged',
  'directions', 'far_date', 'greeting', 'instruction', 'legal_threat', 'no_money', 'not_that_day', 'otp_issue', 'price_dispute',
  'repeat', 'self_pickup', 'time_earlier', 'time_later', 'wait_short', 'which_order',
]);

const namesDay = (p: Parsed) => p.dayOffset !== undefined || p.weekday !== undefined || p.dayOfMonth !== undefined;

/** Did the rules see anything they can act on? */
function rulesFoundSomething(p: Parsed): boolean {
  return !!(p.abusive || p.discountAsk || p.refuse || p.wantsPrepaid || p.wantsDelivery || p.offTopic || p.yes || p.no || p.slot || p.slotAmbiguous ||
    p.address || p.notDay !== undefined || p.postpone || p.unsure || p.note || p.wrongNumber || p.callMe || p.statusAsk || p.dayShift !== undefined || p.conditional || namesDay(p));
}

/** Returns `p` itself when the reader changes nothing. */
export function fuse(p: Parsed, r: Reading): Parsed {
  if (p.optOut) return p;
  // "you are useless, stop bothering me": insults close politely with a contact; a plain request to stop is an opt-out
  if (r.intent === 'opt_out') return r.confidence >= 0.85 && !p.abusive ? { ...p, optOut: true } : p;
  if (r.confidence < (rulesFoundSomething(p) ? SURE : LIKELY)) return p;

  // Keep the facts and the no-promises guard; what the message is about now comes from the reader.
  const q: Parsed = {
    ...p, abusive: false, refuse: false, wantsPrepaid: false, offTopic: false, yes: false, no: false,
    postpone: undefined, unsure: undefined, wrongNumber: undefined, callMe: undefined, statusAsk: undefined, conditional: undefined,
  };
  switch (r.intent) {
    case 'confirm_yes':
      // two readers must not disagree on a yes: it is what authorises a write
      return p.no || p.conditional || p.isQuestion || p.refuse || p.unsure || p.postpone || r.confidence < 0.9 ? p : { ...q, yes: true };
    case 'confirm_no':
      return p.yes ? p : { ...q, no: true };
    case 'reschedule':
      return { ...q, wantsDelivery: true };
    case 'keep_order':
      return { ...q, wantsDelivery: true };
    case 'day_later':
    case 'day_earlier':
      return namesDay(p) ? { ...q, wantsDelivery: true } : { ...q, dayShift: r.intent === 'day_later' ? 1 : -1 };
    case 'postpone':
      return { ...q, postpone: true };
    case 'unsure':
      return { ...q, unsure: true };
    case 'conditional':
      return { ...q, conditional: true };
    case 'refuse':
      return { ...q, refuse: true, discountAsk: false };
    case 'discount':
      return { ...q, discountAsk: true };
    case 'prepaid':
      return { ...q, wantsPrepaid: true };
    case 'abuse':
      return r.confidence >= 0.85 ? { ...q, abusive: true } : p;
    case 'off_topic':
      return { ...q, offTopic: true };
    case 'question':
      return { ...q, isQuestion: true };
    case 'status':
      return { ...q, statusAsk: true };
    case 'callback':
      return { ...q, callMe: true };
    case 'wrong_number':
      return { ...q, wrongNumber: true };
    case 'address':
      return p.address ? { ...q, address: p.address } : { ...q, situation: 'address' };
    default:
      return SITUATIONS.has(r.intent) ? { ...q, situation: r.intent } : p;
  }
}
