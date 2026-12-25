// Rule-based understanding of customer messages in English, Hindi, Hinglish and Tamil.
// Runs locally, so addresses and phone numbers never leave our server for this step.
// The LLM is only a fallback for messages these rules cannot place (see llm.ts).

export type Slot = 'morning' | 'afternoon' | 'evening';
export const SLOTS: Slot[] = ['morning', 'afternoon', 'evening'];

export type AddressParse = { line1?: string; landmark?: string; pincode?: string };

export type Parsed = {
  optOut: boolean;
  abusive: boolean;
  discountAsk: boolean;
  refuse: boolean;
  wantsPrepaid: boolean;
  wantsDelivery: boolean;
  offTopic: boolean;
  yes: boolean;
  no: boolean;
  dayOffset?: number;
  weekday?: number;
  slot?: Slot;
  slotAmbiguous?: boolean;
  address?: AddressParse;
  /** a day the customer ruled out ("not today", "aaj nahi") */
  notDay?: number;
  /** "busy", "sleepy", "later", "not now": wants delivery, but not now */
  postpone?: boolean;
  /** "idk", "pata nahi": doesn't know when */
  unsure?: boolean;
  isQuestion?: boolean;
  /** delivery instruction for the courier ("call before coming", "guard ko de dena") */
  note?: string;
  wrongNumber?: boolean;
  callMe?: boolean;
  statusAsk?: boolean;
  /** relative to the slot on offer: "a day later" = 1, "same day" = 0 */
  dayShift?: number;
  /** calendar day of the month: "30 tarikh" */
  dayOfMonth?: number;
  /** "yes, but only if my husband agrees": not a yes */
  conditional?: boolean;
  /** set by our trained reader: what the message is about when no rule covers it ("complaint", "already_paid", ...) */
  situation?: string;
};

const any = (text: string, patterns: RegExp[]) => patterns.some((p) => p.test(text));

// SMS-style Hinglish and common typos, rewritten to the forms the patterns know ("pta nhi" -> "pata nahi").
// Seen in a live session: "merko pta nhi kab dena h". Only whole Latin words are touched.
const SMS_WORDS: Record<string, string> = {
  nhi: 'nahi', nai: 'nahi', nahin: 'nahi', nhin: 'nahi', h: 'hai', hn: 'haan', pta: 'pata', kl: 'kal',
  prso: 'parso', parson: 'parso', mrng: 'morning', morng: 'morning', mornin: 'morning', evng: 'evening', evening: 'evening',
  evning: 'evening', eve: 'evening', aftrnoon: 'afternoon', afternun: 'afternoon', tomorow: 'tomorrow', tommorow: 'tomorrow',
  tommorrow: 'tomorrow', tomorro: 'tomorrow', tmrw: 'tomorrow', tmr: 'tomorrow', tdy: 'today', '2day': 'today',
  merko: 'mujhe', mereko: 'mujhe', mko: 'mujhe', mujhko: 'mujhe', plz: 'please', pls: 'please', dont: "don't",
  cant: "can't", wont: "won't", im: "i'm", aayga: 'aayega', ayega: 'aayega', aaega: 'aayega', bhai: 'bhai',
};
export function smsNormalize(text: string): string {
  return text.replace(/[A-Za-z0-9']+/g, (w) => SMS_WORDS[w.toLowerCase()] ?? w);
}

// \b does not work for Devanagari or Tamil, so whole-word matches there need explicit lookarounds.
const hiWord = (w: string) => new RegExp(`(?<![\\u0900-\\u097F])${w}(?![\\u0900-\\u097F])`);

export function normalize(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)) // Devanagari digits
    .replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0x0be6)) // Tamil digits
    .replace(/[‘’]/g, "'")
    .trim();
}

const OPT_OUT_WHOLE =
  /^[\s\W]*(please\s+)?(stop|unsubscribe|opt[\s-]?out|stop\s+(all\s+)?(messages?|messaging|texting|sms)(\s+me)?|band\s+karo)[\s\W]*$/i;
const OPT_OUT_PHRASES = [
  /\b(unsubscribe|opt[\s-]?out)\b/i,
  /\bstop\s+(messaging|texting|sending|contacting|whatsapping|calling)\b/i,
  /\b(don'?t|do\s+not|never)\s+(message|text|contact|whatsapp)\s+me\b/i,
  /\b(message|messages|msg)\s+(mat|band)\s+(karo|bhejo|kijiye)\b/i,
  /\bstop\s+(bhejna|bhejne|bhejo|karo|kar\s+do|kijiye)\b/i,
  /\b(bhejna|bhejne|messages?|msgs?|sms)\b[^.?!]*\bband\s+(karo|kar\s+do|kijiye|kar)\b/i,
  /(मैसेज|संदेश)\s*(मत|बंद)/,
  /^[\s\W]*(बंद करो|रुको)[\s\W]*$/,
  /(மெசேஜ்|செய்தி)\s*(அனுப்ப\s*)?(வேண்டாம்|நிறுத்து)/,
  /^[\s\W]*(நிறுத்து|நிறுத்துங்கள்)[\s\W]*$/,
];

const ABUSE = [
  /\b(idiots?|stupid|useless|nonsense|bloody|shut\s*up|fuck\w*|shit|bastards?|morons?|dumb|rubbish|harass\w*|get\s+lost|go\s+to\s+hell)\b/i,
  /wasting\s+my\s+time/i,
  /\b(pagal|bekaar|bekar|bakwas|bakwaas|chutiy\w*|saala|kutt[ae]|kamin[ae]|faltu|ullu|gadha)\b/i,
  /\bdimaa?g\s+(mat\s+)?kha/i,
  /(बेकार|पागल|बकवास|बेवकूफ|परेशान मत|दिमाग मत|कमीन|उल्लू|गधा)/,
  /(பயனற்ற|முட்டாள்|தொல்லை|லூசு|மடைய|போடா|போய்த்தொலை)/,
];

const DISCOUNT = [
  /\b(discount|refund|cash\s*back|coupon|promo\s*code|free\s+delivery|cheaper|money\s+back)\b/i,
  /\d+\s*%/,
  /\b(price|rate|daam)\s+(kam|less|reduce)/i,
  /\b(chhoot|chhut|sasta)\b/i,
  /\b(paise?|paisa)\s+(wapas|vapas)\b/i,
  /(छूट|डिस्काउंट|रिफंड|पैसे वापस|पैसा वापस|सस्ता)/,
  /(தள்ளுபடி|ரீஃபண்ட்|டிஸ்கவுண்ட்|பணம் திருப்பி|பணத்தை திருப்பி|சலுகை)/,
];

const REFUSE = [
  /\b(already\s+(bought|purchased|got)|no\s+use\s+(now|anymore)|changed\s+my\s+mind)\b/i,
  /\b(rehne\s+do|mood\s+nahi|nahi\s+(lene|lenge|lunga|lungi)|(dukaan|dukan|shop|market|bahar)\s+se\s+(le|khareed|kharid))\b/i,
  /(रहने दो|दुकान से ले|बाज़ार से ले)/,
  /(தேவையில்ல|வாங்கிட்டேன்)/,
  /\b(venam|vendam|thevai\s*illa)\b/i,
  /\b(never|not|didn'?t|did\s+not|haven'?t|have\s+not)\s+(even\s+)?order(ed)?\b/i,
  /\b(don'?t|dont|do\s+not|no\s+longer)\s+(want|need)\b(?!\s+to\b)/i,
  /\b(cancel|send\s+it\s+back|take\s+it\s+back|not\s+interested)\b/i,
  /\breturn\s+(it|the\s+(order|parcel|package|product))\b/i,
  /^[\s\W]*return[\s\W]*$/i, // our refusal prompt says "reply RETURN"
  /\border\s+(hi\s+)?nahi?n?\s+kiya\b/i,
  /\bnahi?n?\s+(chahiye|lena|leni|mangaya|mangwaya)\b/i,
  /\b(wapas|vapas)\s+(le\s+ja|bhej)/i,
  /(ऑर्डर नहीं किया|नहीं मंगाया|मंगाया नहीं|नहीं चाहिए|रद्द|कैंसल|वापस ले जा|वापस भेज|नहीं लेना)/,
  /(ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல|வேண்டாம்|ரத்து|திருப்பி அனுப்ப|கேன்சல்)/,
];

const PREPAID = [
  /\b(pay\s+(it\s+)?online|online\s+(payment|pay)|pay\s+now|upi|payment\s+link|pay\s+link|link\s+to\s+pay|prepaid|gpay|google\s+pay|phone\s?pe|paytm|net\s?banking|card\s+payment)\b/i,
  /\bpay\s+kar/i,
  /^[\s\W]*online[\s\W]*$/i, // our COD prompt says "reply ONLINE"
  /(ऑनलाइन|यूपीआई|पेमेंट लिंक|लिंक भेज|प्रीपेड)/,
  // Tamil suffixes replace the final virama (ஆன்லைன் -> ஆன்லைனில்), so match stems
  /(ஆன்லைன|யுபிஐ|லிங்க|ஜிபே)/,
];

const YES = [
  /(👍|👌|✅|🆗)/u,
  /\b(seri|sari\s+vaanga|aama|aamaam)\b/i,
  /\b(yes|yeah|yep|yup|correct|right|ok|okay|sure|confirm(ed)?|fine|go\s+ahead|perfect|absolutely|proceed)\b/i,
  /\b(haan|haa|han|ha|ji|sahi|theek|thik|bilkul|kar\s+do|kardo|chalega)\b/i,
  /(हाँ|हां|सही|ठीक|बिल्कुल)/,
  hiWord('जी'),
  /(ஆம்|ஆமா|சரி|ஓகே)/,
];
const NO = [
  /👎/u,
  /\b(no|nope|nah|wrong|incorrect)\b/i,
  /\bnot\s+(correct|right)\b/i,
  /\b(nahi|nahin|galat)\b/i,
  /(नहीं|गलत)/,
  /(இல்லை|தவறு)/,
];

const SLOT_PATTERNS: Record<Slot, RegExp[]> = {
  morning: [/\b(morning|subah|subha|savere|kaalai\w*|kalaila|before\s+(lunch|noon))\b/i, /(सुबह|सवेरे)/, /காலை/],
  afternoon: [/\b(afternoon|(?<!before\s)noon|dopahar|dopehar|lunch\s*time|after\s+lunch|mathiyam|madhiyam)\b/i, /दोपहर/, /(மதியம்|பிற்பகல்)/],
  evening: [/\b(evening|night|tonight|shaam|sham|raat|maalai\w*|saayangaalam|sayangalam)\b/i, /(शाम|रात)/, /(மாலை|சாயங்காலம்|இரவு)/],
};

const DAY_PATTERNS: [number, RegExp[]][] = [
  // longest phrases first: "day after tomorrow" contains "tomorrow", நாளை மறுநாள் contains நாளை
  [2, [/\b(day\s+after\s+tomorrow|overmorrow|parso|parson|parsoon)\b/i, /परसों/, /(நாளை\s*மறுநாள்|மறுநாள்)/]],
  [1, [/\b(tomorrow|tmrw|tmr|kal|naalaiku|nalaiku|naalai|nalai)\b/i, hiWord('कल'), /நாளை/]],
  [0, [/\b(today|tonight|this\s+(morning|afternoon|evening)|aaj|innaiku|innaikku|inniku)\b/i, hiWord('आज'), /(இன்று|இன்னைக்கு|இன்றைக்கு)/]],
];

const WEEKDAYS: [number, RegExp][] = [
  [1, /\b(monday|mon|somvar)\b|सोमवार|திங்கள்/i],
  [2, /\b(tuesday|tues?|mangal(?:var|waar|war)?)\b|मंगलवार|செவ்வாய்/i],
  [3, /\b(wednesday|weds?|wednes|wedn?sday|budh(?:var|waar|war)?)\b|बुधवार|புதன்/i],
  [4, /\b(thursday|thu(?:rs?)?|guru(?:var|waar|war)|veervar)\b|गुरुवार|வியாழன்/i],
  [5, /\b(friday|fri|shukra?(?:var|waar|war))\b|शुक्रवार|வெள்ளி/i],
  [6, /\b(saturday|(?:this|on|next)\s+sat|sat(?=\s+(?:morning|afternoon|evening|subah|shaam|dopahar|ko))|shani(?:var|waar|war))\b|शनिवार|சனிக்கிழமை/i],
  [0, /\b(sunday|ravivar|itvaar)\b|रविवार|ஞாயிறு/i],
];

const DELIVERY = [
  /\b(deliver|delivery|come|send|bring|want\s+it|need\s+it|aa\s+jao|aa\s+jaiye|aana|bhej|de\s+jao|chahiye)\b/i,
  /(आ जाइए|आइए|भेज|डिलीवर|चाहिए|दे जाइए)/,
  /(வாருங்கள்|வாங்க|கொண்டு|டெலிவரி|வேண்டும்|அனுப்புங்கள்)/,
];

const OFF_TOPIC = [
  /\b(match|cricket|score|weather|movie|film|news|recommend|joke|song|politics|election|ipl|who\s+won|kaun\s+jeeta|recipe|stock|bitcoin)\b/i,
  /(मैच|क्रिकेट|स्कोर|मौसम|फिल्म|जीता|चुटकुला)/,
  /(மேட்ச்|கிரிக்கெட்|ஸ்கோர்|வானிலை|ஜெயித்த)/,
];

// "not today", "today is not possible", "aaj nahi", "आज नहीं", "இன்று வேண்டாம்": the day word captured is ruled out
const DAY_NEGATIONS: RegExp[] = [
  /\b(?:not|no|can'?t|cannot|won'?t)\b(?:\s+[a-z']+){0,3}?\s+(today|tonight|tomorrow)\b/i,
  /\b(today|tonight|tomorrow)\s+(?:is\s+|will\s+be\s+|won'?t\s+be\s+)?(?:not|no|isn'?t)\b/i,
  /\b(aaj|kal|parso)\s+(?:to\s+|toh\s+|bhi\s+)?(?:nahi|mat|na)\b/i,
  /\b(?:nahi|mat)\s+(aaj|kal|parso)\b/i,
  /\b(innaiku|innaikku|inniku|naalaiku|nalaiku)\s+(?:mudiyathu|mudiyadhu|venam|vendam|illa)\b/i,
  /(आज|कल|परसों)\s*(?:तो\s*)?(?:नहीं|मत)/,
  /(இன்று|நாளை)\s*(?:வேண்டாம்|இல்லை|முடியாது)/,
];
const DAY_WORD_OFFSET: [RegExp, number][] = [
  [/^(day after tomorrow|parso|परसों)$/i, 2],
  [/^(tomorrow|kal|कल|நாளை|naalaiku|nalaiku)$/i, 1],
  [/^(today|tonight|aaj|आज|இன்று|innaiku|innaikku|inniku)$/i, 0],
];

// Relative to the offer already on the table ("make it a day later", "us din shaadi hai, uske agle din")
const DAY_LATER = [/\b(a|one|1)\s+day\s+(later|after)\b|\bnext\s+day\b|\bday\s+after\s+(that|it)\b/i, /\b(uske\s+)?agle\s+din\b|\bek\s+din\s+baad\b/i, /(अगले दिन|बाद वाले दिन|एक दिन बाद)/, /(அடுத்த நாள்|மறு நாள்)/];
const DAY_EARLIER = [/\b(a|one|1)\s+day\s+(earlier|before)\b/i, /\bek\s+din\s+pehle\b/i, /एक दिन पहले/, /ஒரு நாள் முன்/];
const SAME_DAY = [/\bsame\s+day\b/i, /\b(wahi\s+din|din\s+wahi|usi\s+din)\b/i, /(वही दिन|दिन वही|उसी दिन)/, /அதே நாள்/];
const DAY_OF_MONTH = /(?<!\d)(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:of\s+)?(?:tarikh|tareekh|taarikh|dec(?:ember)?\b|jan(?:uary)?\b|तारीख|दिसंबर|जनवरी|தேதி|டிசம்பர்|ஜனவரி)/i;

// A yes with a condition attached is not a yes
const CONDITIONAL = [
  /\b(only\s+if|but\s+if|unless|depends|let\s+me\s+(ask|check)|(have|need)\s+to\s+ask|will\s+ask|after\s+asking)\b/i,
  /\b(agar|puch\s*kar|pooch\s*kar|puchke|poochke|puchna\s+padega)\b/i,
  /(अगर|पूछकर|पूछ कर|पूछना पड़ेगा)/,
  /(கேட்டுட்டு|கேட்டு சொல்|கேட்கணும்)/,
];
// "don't cancel" is the opposite of a refusal
const KEEP_ORDER = [/\b(don'?t|do\s+not|never|not)\s+(?:want\s+to\s+)?(cancel|return)\b/i, /\bcancel\s+(mat|nahi)\b/i, /(रद्द|कैंसल)\s*(मत|नहीं)/, /ரத்து\s*(வேண்டாம்|செய்யாதீர்கள்)/];
const PAYMENT_DOUBT = /\b(safe|secure|genuine|fraud|scam|how|kaise|asli)\b|(सुरक्षित|कैसे|असली)|(பாதுகாப்|எப்படி)/i;

const REAL_WORDS_NEAR_STOP = new Set(['shop', 'step', 'top', 'stoop', 'slop', 'atop', 'stow', 'spot', 'sto', 'tops', 'soap']);
/** One-word message that is STOP with a typo or spacing: "STPO", "s t o p", "stopp". */
function mistypedStop(text: string): boolean {
  const w = text.toLowerCase().replace(/[^a-z]/g, '');
  if (w === 'stop') return true;
  if (!/^[\W_]*[a-z]+[\W_]*$/i.test(text) || w.length < 3 || w.length > 5 || REAL_WORDS_NEAR_STOP.has(w)) return false;
  if (w.length === 4) {
    const diff = [0, 1, 2, 3].filter((i) => w[i] !== 'stop'[i]);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && w[diff[0]] === 'stop'[diff[1]] && w[diff[1]] === 'stop'[diff[0]];
  }
  const [long, short] = w.length > 4 ? [w, 'stop'] : ['stop', w];
  return [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

const POSTPONE = [
  /\b(busy|sleepy|sleeping|tired|not\s+now|later|some\s+other\s+time|another\s+time|out\s+of\s+(town|station)|in\s+a\s+meeting|at\s+work|travell?ing)\b/i,
  /\b(baad\s+(mein|me)|abhi\s+(nahi|busy)|so\s+raha|so\s+rahi|busy\s+(hoon|hu|hai))\b/i,
  /(बाद में|अभी नहीं|व्यस्त|सो रहा|सो रही)/,
  /(பிறகு|இப்போது வேண்டாம்|பிஸி|வேலையில்)/,
];
const UNSURE = [
  /\b(idk|dunno|i\s+don'?t\s+know|don'?t\s+know|not\s+sure|no\s+idea|can'?t\s+say)\b/i,
  /\b(pata\s+nahi|malum\s+nahi|maloom\s+nahi|nahi\s+pata)\b/i,
  /(पता नहीं|मालूम नहीं)/,
  /(தெரியாது|தெரியல)/,
];
const QUESTION_START = /^\s*(what|when|where|how|is|are|can|could|will|would|why|who|do|does|kya|kab|kaise|kitna|kitne|kaun|kahan|kyun)\b/i;
const QUESTION_INDIC = [/^\s*(क्या|कब|कैसे|कितना|कितने|कौन|कहाँ|क्यों)/, /(என்ன|எப்போது|எப்படி|எவ்வளவு|யார்|ஏன்)/, /ா\s*\??\s*$/];

const NOTE = [
  /\b(call\s+(?:me\s+)?before\s+(?:coming|delivery|arriving|you\s+come)|leave\s+(?:it\s+)?(?:with|at)\s+(?:the\s+|my\s+)?\w+(?:\s+\w+)?|give\s+(?:it\s+)?to\s+(?:my\s+|the\s+)?\w+|deliver\s+(?:it\s+)?(?:at|to)\s+(?:my\s+)?office|don'?t\s+ring\s+the\s+bell|ring\s+the\s+bell)\b/i,
  /\b(\w+\s+ko\s+de\s+(?:dena|dijiye|do)|aane\s+se\s+pehle\s+call\s+(?:karna|kar\s+lena|kijiye|karo)|call\s+kar\s+ke\s+aana)\b/i,
  /(आने से पहले (?:कॉल|फ़ोन|फोन) (?:करें|करना|कीजिए)|गार्ड को दे (?:दें|देना))/,
  /(வருவதற்கு முன் (?:அழைக்கவும்|போன் செய்யவும்|கால் செய்யவும்))/,
];
const WRONG_NUMBER = [/\b(wrong\s+(number|person)|galat\s+number|ye\s+mera\s+number\s+nahi)\b/i, /(गलत नंबर)/, /(தவறான எண்)/];
const CALL_ME = [/\b(?:please\s+)?call\s+me\b(?!\s+before)/i, /\b(?:mujhe\s+)?(call|phone)\s+(karo|kijiye|kar\s+do)\b/i, /(मुझे (?:कॉल|फ़ोन|फोन) (?:करें|करो|कीजिए))/, /(எனக்கு (?:கால்|போன்) (?:செய்யுங்கள்|பண்ணுங்க))/];
const STATUS_ASK = [
  /\b(when\s+will\s+(?:it|my\s+(?:order|parcel|package))\s+(?:come|arrive|be\s+delivered|reach)|where\s+is\s+my\s+(?:order|parcel|package)|kab\s+(?:aayega|milega|pahunchega)|order\s+kab)\b/i,
  /(कब आएगा|कब मिलेगा|कब पहुँचेगा)/,
  /(எப்போது வரும்|எப்போ வரும்)/,
];

function hourToSlot(text: string): Slot | undefined {
  const m = text.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm)\b/i);
  if (!m) return undefined;
  let h = Number(m[1]) % 12;
  if (m[2].toLowerCase() === 'pm') h += 12;
  if (h < 12) return 'morning';
  if (h < 16) return 'afternoon';
  return 'evening';
}

export function parseMessage(raw: string): Parsed {
  const text = smsNormalize(normalize(raw));
  const abusive = any(text, ABUSE);
  const words = text.split(/\s+/).filter(Boolean);
  // a short message with a standalone "stop" ("please stop it") is an opt-out, unless it is abuse
  // ("stop wasting my time") or clearly about something else ("bus stop")
  const shortStop = mistypedStop(text) || /\bstop\b/i.test(text) && words.length <= 4 && !abusive && !/\bbus\s+stop\b/i.test(text);
  const optOut = OPT_OUT_WHOLE.test(text) || any(text, OPT_OUT_PHRASES) || shortStop;
  const discountAsk = any(text, DISCOUNT);
  // "is it safe to pay online?" asks about paying, it doesn't switch the payment
  const wantsPrepaid = any(text, PREPAID) && !(/\?\s*$/.test(text) && PAYMENT_DOUBT.test(text));
  const no = any(text, NO);

  const slots = SLOTS.filter((s) => any(text, SLOT_PATTERNS[s]));
  const hourSlot = hourToSlot(text);
  if (hourSlot && !slots.includes(hourSlot)) slots.push(hourSlot);

  // Every day mentioned, longest phrase first ("day after tomorrow" before "tomorrow"); then drop negated ones.
  let notDay: number | undefined;
  for (const re of DAY_NEGATIONS) {
    const m = text.match(re);
    if (!m) continue;
    const word = m[1].trim();
    notDay = DAY_WORD_OFFSET.find(([w]) => w.test(word))?.[1];
    if (notDay !== undefined) break;
  }
  const mentioned: number[] = [];
  let rest = text;
  for (const [offset, pats] of DAY_PATTERNS) {
    for (const re of pats) {
      const m = rest.match(re);
      if (m) {
        mentioned.push(offset);
        rest = rest.replace(m[0], ' ');
      }
    }
  }
  let dayOffset = mentioned.find((d) => d !== notDay);
  if (dayOffset === undefined && notDay === undefined && /\b(tonight)\b/i.test(text)) dayOffset = 0;
  let weekday = WEEKDAYS.find(([, re]) => re.test(text))?.[0];
  const wantsDelivery = any(text, DELIVERY);
  const offTopic = any(text, OFF_TOPIC) && !wantsDelivery && slots.length === 0;
  if (offTopic) {
    dayOffset = undefined;
    weekday = undefined;
  }

  const address = parseAddress(text);
  // the "later" in "a day later" moves the slot, it doesn't put us off
  const postpone = any(text, POSTPONE) && !any(text, DAY_LATER);
  const unsure = any(text, UNSURE);
  // a nahi/not that belongs to "pata nahi", "abhi nahi" or a ruled-out day is not a no to our proposal
  const keepOrder = any(text, KEEP_ORDER);
  const conditional = any(text, CONDITIONAL);
  const dayShift = any(text, DAY_LATER) ? 1 : any(text, DAY_EARLIER) ? -1 : any(text, SAME_DAY) ? 0 : undefined;
  const dom = text.match(DAY_OF_MONTH);
  const saysNo = no && !postpone && !unsure && !keepOrder && !conditional && notDay === undefined;
  const wrongNumber = any(text, WRONG_NUMBER);
  const noteMatch = NOTE.map((re) => text.match(re)).find(Boolean);
  const note = noteMatch ? noteMatch[0].trim().slice(0, 120) : undefined;
  const isQuestion = /\?\s*$/.test(text) || QUESTION_START.test(text) || any(text, QUESTION_INDIC);
  return {
    optOut,
    abusive,
    discountAsk,
    // "pay online instead of cash" is not a refusal; a discount demand is handled separately
    refuse: any(text, REFUSE) && !discountAsk && !wantsPrepaid && !wrongNumber && !keepOrder,
    ...(dayShift !== undefined ? { dayShift } : {}),
    ...(dom ? { dayOfMonth: Number(dom[1]) } : {}),
    ...(conditional ? { conditional } : {}),
    ...(notDay !== undefined ? { notDay } : {}),
    ...(postpone ? { postpone } : {}),
    ...(unsure ? { unsure } : {}),
    isQuestion,
    ...(note ? { note } : {}),
    ...(wrongNumber ? { wrongNumber } : {}),
    ...(any(text, CALL_ME) ? { callMe: true } : {}),
    ...(any(text, STATUS_ASK) ? { statusAsk: true } : {}),
    wantsPrepaid,
    wantsDelivery: wantsDelivery || keepOrder,
    offTopic,
    yes: any(text, YES) && !no && !conditional,
    no: saysNo,
    ...(dayOffset !== undefined ? { dayOffset } : {}),
    ...(weekday !== undefined && dayOffset === undefined ? { weekday } : {}),
    ...(slots.length === 1 ? { slot: slots[0] } : {}),
    ...(slots.length > 1 ? { slotAmbiguous: true } : {}),
    ...(address ? { address } : {}),
  };
}

// ---------------------------------------------------------------- address

const PIN_WITH_KEYWORD =
  /(?:pin\s*code|pincode|pin|पिन\s*कोड|पिनकोड|पिन|பின்\s*கோடு|பின்கோடு)\s*(?:is|hai|है|:|-|=)?\s*(\d[\d ]{3,7}\d)/i;
const BARE_PIN = /(?<!\d)\d{5,7}(?!\d)/g;

const ADDRESS_CUE = [
  /\b(flat|house|h\.?\s?no|plot|sector|lane|road|street|nagar|colony|apartments?|apt|building|floor|block|society|tower|near|landmark|opposite|behind|cross|layout|phase|gali|mohalla|ke\s+paas)\b/i,
  /(पता|पिनकोड|के पास|मकान|गली|सेक्टर|नगर|कॉलोनी)/,
  /(முகவரி|பின்கோடு|அருகில்|தெரு|நகர்|வீடு)/,
];

const FILLER_PREFIX =
  /^(it\s+is|it'?s|its|(my|the)\s+(new\s+|correct\s+|full\s+|complete\s+)?address\s+is|(new|correct|full|complete)\s+address(\s+is)?|address(\s+is)?|please\s+deliver\s+to|deliver\s+to|naya\s+address|sahi\s+address(\s+hai)?|नया पता|सही पता|சரியான முகவரி|புதிய முகவரி)\s*[:,-]?\s*/i;

// [pattern, keep the whole phrase as landmark?]
const LANDMARK_PREFIX: [RegExp, boolean][] = [
  [/^(?:near(?:by)?|landmark\s*(?:is|:)?|लैंडमार्क)\s+(.+)$/i, false],
  [/^((?:opposite|opp\.?|behind|next\s+to|beside|in\s+front\s+of)\s+.+)$/i, true],
];
const LANDMARK_SUFFIX: [RegExp, boolean][] = [
  [/^(.+?)\s+(?:ke\s+paas|ke\s+pass|के\s+पास|அருகில்|அருகே|பக்கத்தில்|near)$/i, false],
  [/^(.+?\s+(?:ke\s+saamne|ke\s+peeche|के\s+सामने|के\s+पीछे|எதிரில்))$/i, true],
];

const hasDigit = (s: string) => /\d/.test(s);
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:।-]+$/g, '').trim();

function findPincode(text: string): { value: string; start: number; end: number } | undefined {
  const kw = PIN_WITH_KEYWORD.exec(text);
  if (kw) return { value: kw[1].replace(/\s/g, ''), start: kw.index, end: kw.index + kw[0].length };
  const bare = [...text.matchAll(BARE_PIN)].pop();
  if (bare && bare.index !== undefined) return { value: bare[0], start: bare.index, end: bare.index + bare[0].length };
  return undefined;
}

export function isValidPincodeFormat(pin: string | undefined): boolean {
  return !!pin && /^[1-9]\d{5}$/.test(pin);
}

function extractLandmark(seg: string): string | undefined {
  for (const [re, keepWhole] of [...LANDMARK_PREFIX, ...LANDMARK_SUFFIX]) {
    const m = seg.match(re);
    if (m) return clean(keepWhole ? m[0] : m[1]);
  }
  return undefined;
}

/** Pull line1 / landmark / pincode out of a free-text address message. Undefined when it isn't one. */
export function parseAddress(raw: string): AddressParse | undefined {
  const text = normalize(raw);
  const pin = findPincode(text);
  const hasCue = any(text, ADDRESS_CUE);
  if (!pin && !hasCue) return undefined;

  const body = pin ? `${text.slice(0, pin.start)} ${text.slice(pin.end)}` : text;
  // Drop the preamble ("The address is wrong."): keep the sentence that carries the most comma-separated parts.
  const sentences = body.split(/(?<=[.।!?])\s+(?=[A-Z0-9ऀ-ॿ஀-௿#])|:/).map((s) => s.trim()).filter(Boolean);
  let best = sentences[sentences.length - 1] ?? '';
  for (const s of sentences) if ((s.match(/,/g) ?? []).length >= (best.match(/,/g) ?? []).length) best = s;
  best = best.replace(FILLER_PREFIX, '');

  const segments = best.split(',').map(clean).filter(Boolean);
  let landmark: string | undefined;
  let landmarkIdx = -1;
  segments.forEach((seg, i) => {
    if (landmark) return;
    const lm = extractLandmark(seg);
    if (lm) {
      landmark = lm;
      landmarkIdx = i;
    }
  });
  const lineSegs = landmarkIdx >= 0 ? segments.slice(0, landmarkIdx) : segments;
  const looksLikeAddress = lineSegs.some(hasDigit) || (lineSegs.length >= 2 && any(lineSegs.join(','), ADDRESS_CUE));
  const line1 = looksLikeAddress ? lineSegs.join(', ') : undefined;

  if (!line1 && !landmark && !pin) return undefined;
  return {
    ...(line1 ? { line1 } : {}),
    ...(landmark ? { landmark } : {}),
    ...(pin ? { pincode: pin.value } : {}),
  };
}
