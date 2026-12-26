// Joins the two ways we read a message. Rules are exact about facts (day, time, pincode, STOP) but match words;
// our trained reader understands the sentence but can be wrong. So the reader decides what a message is about only
// when it is sure, facts always come from the rules, and nothing here can turn a doubt into a yes.
import type { Lang } from './lang.ts';
import { landmarkOnly, SHORT_YES } from './nlu.ts';
import type { Parsed } from './nlu.ts';
import type { Reading } from './reader.ts';

export const SURE = 0.8;
export const LIKELY = 0.55;

// (not \W: that counts every Hindi and Tamil letter as punctuation)
const PLAIN =
  /^[^\p{L}\p{M}\p{N}]*(yes|yeah|yep|yup|ya|ok|okay|sure|correct|confirm|done|no|nope|haan|han|ha|haa|ji|ji haan|haan ji|theek hai|sahi hai|nahi|online|return|हाँ|हां|जी|जी हाँ|ठीक है|सही है|नहीं|ஆம்|ஆமா|ஆமாங்க|சரி|சரிங்க|இல்லை|seri|aama|aamaam)[^\p{L}\p{M}\p{N}]*$/iu;
/** Buttons and one-word answers the rules already read exactly. */
export const isPlainReply = (text: string) => PLAIN.test(text) || SHORT_YES.test(text);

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
  'cash_only', 'courier_lost', 'delivery_disputed', 'door_word_mismatch', 'payment_trouble', 'personal_upi', 'repeat', 'self_pickup', 'time_earlier', 'time_later', 'wait_short', 'which_order',
]);

const ABOUT_THE_PARCEL = new Set(['refuse', 'prepaid', 'complaint', 'contact_trouble', 'already_received', 'already_paid', 'damaged', 'callback', 'wrong_number', 'abuse']);
const WITH_PINCODE = new Set(['refuse', 'keep_order', 'complaint', 'contact_trouble', 'already_received', 'already_paid', 'address', 'directions', 'instruction', 'wrong_number', 'reschedule']);
const namesDay = (p: Parsed) => p.dayOffset !== undefined || p.weekday !== undefined || p.dayOfMonth !== undefined;

/** Did the rules see anything they can act on? */
function rulesFoundSomething(p: Parsed): boolean {
  return !!(p.abusive || p.discountAsk || p.refuse || p.wantsPrepaid || p.wantsDelivery || p.offTopic || p.yes || p.no || p.slot || p.slotAmbiguous ||
    p.address || p.notDay !== undefined || p.postpone || p.unsure || p.note || p.wrongNumber || p.callMe || p.statusAsk || p.dayShift !== undefined || p.conditional || namesDay(p));
}

/** Returns `p` itself when the reader changes nothing. */
const DONT_KNOW = /^[^\p{L}\p{M}\p{N}]*(?:i\s+)?(?:don'?t|do not|dont)\s+know[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:(?:mujhe|muje|merko|mereko|mko)\s+)?(?:nahi|nahin|nhi|nai)\s+(?:pata|pta|malum|maloom)(?:\s+(?:hai|h))?[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:मुझे\s+)?नहीं\s+(?:पता|मालूम)(?:\s+है)?[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:enakku\s+)?theriya\w*[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:எனக்கு(?:த்)?\s+)?தெரிய(?:ல\S*|ாது)[^\p{L}\p{M}\p{N}]*$/iu;
const CASH_OR_NO = /\b(?:cash|cod|note|rokda|nakad|kaasu|no|not|never|can'?t|won'?t|don'?t|nahi|nahin|nhi|mat|illa\w*|mat+en|mudiya\w*|ven[ad]a+m|theriyad\w*)\b|कैश|नकद|नहीं|मत|கேஷ்|காசு|பணமா|இல்ல|மாட்ட|முடிய|வேண்டா|வேணா|தெரியா/i;
export function fuse(p: Parsed, r: Reading, text = 'x'): Parsed {
  if (p.optOut || p.situation || p.wrongNumber) return p;
  // A literal restatement only counts when the engine also matches it to the pending offer.
  if (p.yes && p.slot && namesDay(p) && /^(?:yes|yeah|ok(?:ay)?|haan)[,\s]+(?:today|tomorrow|day after tomorrow|kal|parso|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\s+(?:morning|evening|afternoon|subah|shaam|dopahar)[.!]*$/i.test(text.trim())) return p;
  // "yes, call me before coming": the note does not undo the yes
  if (p.yes && p.note && r.intent === 'instruction') return p;
  if (p.refuse && r.intent === 'already_received' && /दुकान|\b(?:shop|store|dukaa?n|market)\b/i.test(text)) return p; // bought elsewhere
  // "wrong size, please take it back" is a return, not a request to change the item
  if (p.refuse && r.intent === 'change_item' && /\b(?:take\s+it\s+back|return|cancel)\b/i.test(text) && !/\b(?:exchange|replace\w*|different|new\s+one)\b/i.test(text)) return p;
  // "I don't keep cash, can I pay online?"
  if (r.intent === 'cash_only' && p.wantsPrepaid && /\b(?:don'?t|do\s+not|no|never)\s+(?:(?:keep|have|carry|use)\s+)?(?:any\s+)?cash\b/i.test(text)) return p;
  // "600040", "12/4": digits carry facts, not a meaning. "achha" and "hmm" mean "I see", never a yes.
  if (!/\p{L}/u.test(text) || (r.intent === 'confirm_yes' && /^[\s\W]*(a+c+h+a+|h+m+)[\s\W]*$/i.test(text))) return p;
  // "you are useless, stop bothering me": insults close politely with a contact; a plain request to stop is an opt-out
  if (r.intent === 'opt_out' && (landmarkOnly(text) || /\b(?:bus|metro)\s+stop\b/i.test(text) || /^\s*why\b/i.test(text) || (/\b(?:deliver\w*|parcel|address)\b/i.test(text) && !/\b(?:messag|text|contact|whatsapp|unsub)\w*/i.test(text)))) return p;
  if (r.intent === 'opt_out') return r.confidence >= 0.85 && !p.abusive ? { ...p, optOut: true } : p;
  // "any day, any time": we propose a slot, unless the message is really about something else
  if (p.anytime && p.postpone && !ABOUT_THE_PARCEL.has(r.intent)) return p;
  // a pincode is an address answer, not a payment or a price
  if (p.address?.pincode && !WITH_PINCODE.has(r.intent)) return p;
  // a longer "yes" the reader does not see as one is not enough to act on: we ask again
  if (p.yes && !['confirm_yes', 'reschedule', 'prepaid'].includes(r.intent) && r.confidence < SURE && text.trim().includes(' ')) return { ...p, yes: false };
  if (r.confidence < (rulesFoundSomething(p) ? SURE : LIKELY)) return p;
  // "can I pay online?" names online payment, no cash and no refusal: it is never "cash only"
  if (r.intent === 'cash_only' && p.wantsPrepaid && !CASH_OR_NO.test(text)) return p;

  // Keep the facts and the no-promises guard; what the message is about now comes from the reader.
  const q: Parsed = {
    ...p, abusive: false, refuse: false, wantsPrepaid: false, offTopic: false, yes: false, no: false,
    postpone: undefined, unsure: undefined, wrongNumber: undefined, callMe: undefined, statusAsk: undefined, conditional: undefined,
  };
  switch (r.intent) {
    case 'confirm_yes':
      // two readers must not disagree on a yes: it is what authorises a write
      return p.no || p.conditional || p.hesitant || p.isQuestion || p.refuse || p.unsure || p.postpone || r.confidence < 0.9 ? p : { ...q, yes: true };
    case 'confirm_no':
      return { ...q, no: true };
    case 'reschedule':
      // "ok saturday evening is fine": the engine books only if it matches the offer exactly
      return { ...q, wantsDelivery: true, yes: p.yes && !p.isQuestion, ...(p.anytime && !p.slot ? { postpone: true } : {}) };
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
      if (p.isQuestion && !p.refuse) return p; // "can I return it later?" asks, it doesn't refuse
      return { ...q, refuse: true, discountAsk: false };
    case 'discount':
      return { ...q, discountAsk: true };
    case 'prepaid':
      return { ...q, wantsPrepaid: true, yes: p.yes && !p.isQuestion }; // "yes, send the link"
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
      // this closes the chat, so "I don't know" is never enough
      if (DONT_KNOW.test(text)) return { ...q, unsure: true };
      return { ...q, wrongNumber: true, refuse: p.refuse && /\border|ऑर्डर|ஆர்டர்/i.test(text) && !/number|नंबर|நம்பர்|எண்/i.test(text) };
    case 'address':
      return p.address ? { ...q, address: p.address } : { ...q, situation: 'address' };
    default:
      return SITUATIONS.has(r.intent) ? { ...q, situation: r.intent } : p;
  }
}
