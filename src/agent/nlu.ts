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
  /** "next friday" */
  nextWeek?: boolean;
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
  /** a yes with a "wait", a "but" or a question in it ("haan bolo", "ok but why", "yes?"): never books */
  hesitant?: boolean;
  /** "anytime tomorrow": we may pick the time (still read back) */
  anytime?: boolean;
  /** set by our trained reader: what the message is about when no rule covers it ("complaint", "already_paid", ...) */
  situation?: string;
};

const any = (text: string, patterns: RegExp[]) => patterns.some((p) => p.test(text));

// SMS-style Hinglish and common typos, rewritten to the forms the patterns know ("pta nhi" -> "pata nahi").
// Seen in a live session: "merko pta nhi kab dena h". Only whole Latin words are touched.
const SMS_WORDS: Record<string, string> = {
  nhi: 'nahi', nai: 'nahi', nahin: 'nahi', nhin: 'nahi', h: 'hai', hn: 'haan', pta: 'pata', kl: 'kal',
  mornig: 'morning', moring: 'morning', evenin: 'evening', tuseday: 'tuesday', wensday: 'wednesday', wednsday: 'wednesday', thrusday: 'thursday', satuday: 'saturday',
  prso: 'parso', parson: 'parso', mrng: 'morning', morng: 'morning', mornin: 'morning', evng: 'evening', evening: 'evening',
  evning: 'evening', eve: 'evening', aftrnoon: 'afternoon', afternun: 'afternoon', tomorow: 'tomorrow', tommorow: 'tomorrow',
  tommorrow: 'tomorrow', tomorro: 'tomorrow', tmrw: 'tomorrow', tmr: 'tomorrow', tdy: 'today', '2day': 'today',
  merko: 'mujhe', mereko: 'mujhe', mko: 'mujhe', mujhko: 'mujhe', plz: 'please', pls: 'please', dont: "don't",
  cant: "can't", wont: "won't", im: "i'm", aayga: 'aayega', ayega: 'aayega', aaega: 'aayega', bhai: 'bhai',
};
// Tamil in English letters has no fixed spelling: bring the words the rules read (days, times, yes, no) to one form.
const TANGLISH_FORMS: [RegExp, string][] = [
  [/^na+l+a+i*k+[ui]*$/i, 'naalaiku'],
  [/^in+a*i*k+[ui]$/i, 'innaiku'],
  [/^(?:na+la+n?i+k+u|na+lan+i+k+[ui]|ma[rn]u?na+l)$/i, 'parso'],
  [/^ka+la+i*(?:yi+)?la*$/i, 'kaalaila'],
  [/^mat?dh?i?yam|^madh?yanam$/i, 'mathiyam'],
  [/^sa+[iy]+[ao]n?[gk]+a+la+m|^ma+laiyila$|^eveningku$/i, 'sayangalam'],
  [/^mudiy?[aá](?:th|dh|d|t)h?u$|^mudiyala$/i, 'mudiyathu'],
  [/^(?:ve+n[dt]a+m|ve+na+m)$/i, 'vendam'],
  [/^a+ma+(?:nga|m)$|^a+ma$/i, 'aama'],
  [/^se+ri+(?:nga)?$|^sa+ri+nga$/i, 'seri'],
  [/^thinga(?:l|t|zh)?(?:kizhamai)?$/i, 'monday'],
  [/^(?:sev+a+i|chev+a+i)$/i, 'tuesday'],
  [/^(?:budhan|pudhan|puthan)$/i, 'wednesday'],
  [/^(?:vi?ya+[zl]h?an|vi?ya+[zl]ha*k+i[zl]h?ama?i)$/i, 'thursday'],
  [/^vel+i(?:k+i[zl]h?ama?i)?$/i, 'friday'],
  [/^sani(?:k+i[zl]h?ama?i)?$/i, 'saturday'],
  [/^(?:nya+yiru|gna+yiru|nja+yiru|nya+yitru\w*)$/i, 'sunday'],
];
export function smsNormalize(text: string): string {
  return text.replace(/[A-Za-z0-9']+/g, (w) => SMS_WORDS[w.toLowerCase()] ?? TANGLISH_FORMS.find(([p]) => p.test(w))?.[1] ?? w);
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
  /\b(?:say(?:ing)?|said|told\s+you(?:\s+to)?|asking\s+you\s+to|please|again)\s*[:,!-]?\s*['"]?stop\b(?:\s+(?:please|now|already))?[\s.!'"]*$/i,
  /\b(unsubscribe|opt[\s-]?out)\b/i,
  /\bstop\s+(messaging|texting|sending|contacting|whatsapping|calling)\b/i,
  /(?<!\b(?:why|you)\s(?:did\s|do\s)?(?:you\s)?)\b(don'?t|do\s+not|never)\s+(message|text|contact|whatsapp)\s+me\b(?!\s+(?:before|earlier|back))/i,
  /\bopt\s+(?:me|us)\s+out\b|\b(?:withdraw|revoke|take\s+back)\w*\s+(?:my\s+)?(?:consent|permission)\b/i,
  /\b(message|messages|msg)\s+(mat|band)\s+(karo|bhejo|kijiye)\b/i,
  /\b(message|messages|msg|msgs|sms)\s+(?:pann|anup)\w*(?:dh|th)(?:i|ee)nga\b/i,
  /\bstop\s+(bhejna|bhejne|bhejo|karo|kar\s+do|kijiye)\b/i,
  /\b(bhejna|bhejne|messages?|msgs?|sms)\b[^.?!]*\bband\s+(karo|kar\s+do|kijiye|kar)\b/i,
  /(मैसेज|संदेश)\s*(मत|बंद)/,
  /^[^\p{L}\p{M}\p{N}]*(बंद करो|रुको)[^\p{L}\p{M}\p{N}]*$/u,
  /\b(?:not|don'?t|never|no)\s+(?:consent|agree|(?:give\s+(?:you\s+)?)?permission|want)\s+(?:to\s+)?(?:be(?:ing)?\s+)?(?:(?:any|more|these|your|further)\s+)*(?:contacted|messaged|texted|messages?|texts)\b/i,
  /अकेला\s+छोड़\s+दो/,
  /\b(leave\s+me\s+alone|remove\s+(me|my\s+number))\b/i,
  /^[^\p{L}\p{M}\p{N}]*(मुझे\s+)?परेशान\s+मत\s+(करो|कीजिए|करिए)[^\p{L}\p{M}\p{N}]*$/u,
  /லிஸ்ட்ல\s*இருந்து\s*(எடு|நீக்கு)/,
  /(மெசேஜ்|செய்தி)\s*(அனுப்ப\s*)?(வேண்டாம்|நிறுத்து)/,
  /^[^\p{L}\p{M}\p{N}]*(நிறுத்து|நிறுத்துங்க|நிறுத்துங்கள்)[^\p{L}\p{M}\p{N}]*$/u,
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
  /(?<!\d)(?!100\s*%)\d+\s*%/,
  /\b(price|rate|daam)\s+(kam|less|reduce)/i,
  /\b(chhoot|chhut|sasta)\b(?!\s+ga)/i,
  /\b(paise?|paisa)\s+(wapas|vapas)\b/i,
  /(छूट(?!\s*ग)|डिस्काउंट|रिफंड|पैसे वापस|पैसा वापस|सस्ता)/,
  /(தள்ளுபடி|ரீஃபண்ட்|டிஸ்கவுண்ட்|பணம் திருப்பி|பணத்தை திருப்பி|சலுகை)/,
];

const REFUSE = [
  /\b(already\s+(bought|purchased|got)|no\s+use\s+(now|anymore)|changed\s+my\s+mind)\b/i,
  /\b(rehne\s+do|mood\s+nahi|nahi\s+(lene|lenge|lunga|lungi)|(dukaan|dukan|shop|market|bahar)\s+se\s+(le|khareed|kharid))\b/i,
  /(रहने दो|दुकान से (?:ले|खरीद)|बाज़ार से ले)/,
  /(தேவையில்ல|வாங்கிட்டேன்)/,
  /\bthiru+p+i+\s+(?:anup\w*|eduth\w*)|\b(?:en|ennoda)\s+order\s+(?:illa|ille|illai)\b/i,
  /\b(venam|vendam|thevai\s*illa)\b/i,
  /\b(never|not|didn'?t|did\s+not|haven'?t|have\s+not)\s+(even\s+)?order(ed)?\b/i,
  /\b(don'?t|dont|do\s+not|no\s+longer)\s+(want|need)\b(?!\s+to\b)/i,
  /\b(?:don'?t|do\s+not)\s+remember\s+(?:ordering|placing)/i,
  /\b(cancel(?!\s+(?:today|tomorrow|for\s))|send\s+it\s+back|take\s+it\s+back|not\s+interested)\b/i,
  /\breturn\s+(it|the\s+(order|parcel|package|product))\b/i,
  /^[\s\W]*return[\s\W]*$/i, // our refusal prompt says "reply RETURN"
  /\border\s+(hi\s+)?nahi?n?\s+kiya\b/i,
  /\bnahi?n?\s+(chahiye|lena|leni|mangaya|mangwaya)\b/i,
  /\b(wapas|vapas)\s+(le\s+ja|bhej)/i,
  /(ऑर्डर नहीं किया|नहीं मंगाया|मंगाया नहीं|नहीं चाहिए|अब मत भेज|मत भेजना|रद्द|कैंसल|वापस ले जा|वापस भेज|लौटा\s*(?:दो|दीजिए|दें|दे)|नहीं लेना)/,
  /(ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல|(?<!(?:கால்|போன்|மெசேஜ்|அன்னைக்கு|இன்னைக்கு|இன்று|நாளை|நாளைக்கு|இப்போ|இப்போது)\s*)வேண்டாம்|ரத்து|திருப்பி அனுப்ப|கேன்சல்)/,
];

const PREPAID = [
  /\b(pay\s+(it\s+)?online|online\s+(payment|pay)|pay\s+now|upi|payment\s+link|pay\s+link|link\s+to\s+pay|online\s+(?:de|kar|le)\s*(?:dunga|dungi|denge|doonga|deta|deti|lo|lunga)|prepaid|gpay|google\s+pay|phone\s?pe|paytm|net\s?banking|card\s+payment)\b/i,
  /\bpay\s+kar/i,
  /\b(?:online|gpay|phonepe|upi)\s*(?:la|laye)\s+(?:pay|kattu|katt|anupp?[iu]d|tha?r|kudu)\w*/i, // Tamil in English letters
  /^[\s\W]*online[\s\W]*$/i, // our COD prompt says "reply ONLINE"
  /(ऑनलाइन|यूपीआई|पेमेंट लिंक|लिंक भेज|प्रीपेड)/,
  // Tamil suffixes replace the final virama (ஆன்லைன் -> ஆன்லைனில்), so match stems
  /(ஆன்லைன|யுபிஐ|லிங்க|ஜிபே)/,
];

/** short yeses in SMS spelling: only when they are the whole message */
export const SHORT_YES = /^\s*(?:ya+h?|hn+(?:\s*ji)?|hanji+|a+ma+m|a+ma+nga|do\s+it|pannunga)[\s.!]*$|^\s*(?:(?:yes|ok(?:ay)?|haan|super|great|spot\s+on|go\s+for\s+it|exactly|(?:100|hundred)\s*(?:%|percent)|(?:idha?[iy]e?\s+)?fix\s+(?:pannunga|kar\s*do|karo)|yahi\s+(?:pata|address)\s+hai)[\s,.!]*)+$/i;
const YES = [
  SHORT_YES,
  /(👍|👌|✅|🆗)/u,
  /\b(seri|sari\s+vaanga|aama|aamaam|kandip+a+)\b/i,
  /கண்டிப்பா/,
  /^\s*(?:ok(?:ay)?\s+)?done\s*[.!]*$/i,
  /\b(yes|yeah|yep|yup|correct|right|ok|okay|sure|confirm(ed)?|fine|go\s+ahead|perfect|absolutely|proceed)\b/i,
  /\b(haan|haa|han|ha|ji|sahi|theek|thik|bilkul|kar\s+do|kardo|chalega)\b/i,
  // whole words only: "कहाँ" (where) contains "हाँ", "சரியில்ல" (not right) contains "சரி"
  hiWord('(?:हाँ|हां|हा|सही|ठीक|बिल्कुल|जी)'),
  /(?<![\u0B80-\u0BFF])(ஆம்|ஆமா|ஆமாம்|ஆமாங்க|சரி|சரிங்க|சரிதான்|ஓகே|ஓகேங்க)(?![\u0B80-\u0BFF])/,
];
const NO = [
  /👎/u,
  /\b(no|nope|nah|wrong|incorrect)\b/i,
  /\b(?:not|isn'?t|never)\s+(?:a\s+|so\s+|that\s+|very\s+)?(?:correct|right|ok|okay|fine|good|possible|confirm(?:ed)?|sure|perfect)\b/i,
  /\b(?:don'?t|do\s+not)\s+(?:confirm|book|proceed|go\s+ahead|do\s+(?:it|that))\b/i,
  /\b(?:confirm|book|ok|theek|sahi)\s+mat\b/i,
  /(?:कन्फर्म|बुक)\s+मत/,
  /\b(nahi|nahin|galat)\b/i,
  /(नहीं|गलत)/,
  /(?<![\u0B80-\u0BFF])இல்ல(?![\u0B80-\u0BFF])/,
  /\b(?:ok|okay|seri|sari|confirm)\s+(?:illa|ille|vendam|pann\w*(?:dh|th)\w*)\b/i,
  /(இல்லை|தவறு|சரியில்ல|சரி இல்ல|தப்பு)/,
  /^[\s\W]*(?:ille|illa|illai|illanga|illainga)\b/i,
  /\bthappu\b/i,
];

const SLOT_PATTERNS: Record<Slot, RegExp[]> = {
  morning: [/\b(mornings?|first\s+thing|subah|subha|savere|kaalai\w*|kalaila|before\s+(lunch|noon)|dopahar\s+se\s+pehle)\b/i, /(सुबह|सवेरे|दोपहर\s+से\s+पहले)/, /காலை|மதிய\S*\s+முன்/],
  afternoon: [/\b(afternoons?|(?<!before\s)noon|dopahar|dopehar|lunch\s*time|(?:after|post)\s+lunch|mathiyam|madhiyam)\b(?!\s+se\s+pehle)/i, /दोपहर(?!\s+से\s+पहले)/, /(மதியம்|பிற்பகல்)/],
  evening: [/\b(evenings?|night|tonight|shaam|sham|raat|maalai\w*|sa+ya?nga+lam\w*|sa+yan(?:dh?|th?)i?ram\w*)\b/i, /(शाम|रात)/, /(மாலை|சாயங்கால|சாயந்த|சாயந்தி|இரவு)/],
};

const DAY_PATTERNS: [number, RegExp[]][] = [
  // longest phrases first: "day after tomorrow" contains "tomorrow", நாளை மறுநாள் contains நாளை
  [2, [/\b(day\s+after\s+tomorrow|overmorrow|parso|parson|parsoon)\b/i, /परसों/, /(நாளை\s*மறுநாள்|மறுநாள்)/,
    /\b(?:in|after)\s+(?:2|two)\s+days\b|\b(?:2|two)\s+days\s+(?:later|from\s+(?:now|today))\b|\b(?:2|do)\s+din\s+(?:ke\s+)?baad\b|\b(?:2|rendu|irandu)\s+na+l\s+(?:kazh?i(?:chu|ththu|thu)|apparam)\b/i,
    /(?:2|दो)\s+दिन\s+(?:के\s+)?बाद/, /(?:2|ரெண்டு|இரண்டு)\s*நாள்?\s*(?:கழி|அப்புறம்)\S*/]],
  [3, [/\b(?:in|after)\s+(?:3|three)\s+days\b|\b(?:3|three)\s+days\s+(?:later|from\s+(?:now|today))\b|\b(?:3|teen)\s+din\s+(?:ke\s+)?baad\b|\b(?:3|moonu|mu+nu)\s+na+l\s+(?:kazh?i(?:chu|ththu|thu)|apparam)\b/i,
    /(?:3|तीन)\s+दिन\s+(?:के\s+)?बाद/, /(?:3|மூணு|மூன்று)\s*நாள்?\s*(?:கழி|அப்புறம்)\S*/]],
  [1, [/\b(tomorrow|tmrw|tmr|kal|naalaiku|nalaiku|naalai|nalai)\b/i, hiWord('कल'), /நாளை/]],
  [0, [/\b(today|tonight|this\s+(morning|afternoon|evening)|aaj|innaiku|innaikku|inniku)\b/i, hiWord('आज'), /(இன்று|இன்னைக்கு|இன்றைக்கு)/]],
];

const WEEKDAYS: [number, RegExp][] = [
  [1, /\b(monday|mon|somvar)\b|सोमवार|திங்கள்|திங்கட்/i],
  [2, /\b(tuesday|tues?|mangal(?:var|vaar|waar|war)?)\b|मंगलवार|செவ்வாய்/i],
  [3, /\b(wednesday|weds?|wednes|wedn?sday|budh(?:var|vaar|waar|war)?)\b|बुधवार|புதன்/i],
  [4, /\b(thursday|thu(?:rs?)?|guru(?:var|vaar|waar|war)|veervar)\b|गुरुवार|வியாழ/i],
  [5, /\b(friday|fri|shukra?(?:var|vaar|waar|war))\b|शुक्रवार|வெள்ளி/i],
  [6, /\b(saturday|(?:this|on|next)\s+sat|(?<=^\W*)sat(?=\s*(?:ok|okay|works?|fine|is|pls|please|[,.!]|$))|sat(?=\s+(?:morning|afternoon|evening|subah|shaam|dopahar|ko))|shani(?:var|vaar|waar|war))\b|शनिवार|சனிக்கிழமை|சனி(?![\u0B80-\u0BFF])/i],
  [0, /\b(sunday|(?<=^\W*)sun(?=\s+(?:ok|okay|works?|fine|morning|afternoon|evening))|ravivar|itvaar)\b|रविवार|ஞாயிறு|ஞாயிற்று/i],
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
  /\b(?:cancel|except|skip|avoid|instead\s+of|rather\s+than)\s+(?:for\s+)?(today|tomorrow)\b/i,
  /\bdon'?t\s+(?:want|come|deliver|send|bring)(?:\s+(?:it|this|the|parcel|order|on|for)){0,3}\s+(today|tomorrow)\b/i,
  /\b(aaj|kal|parso)\s+ki?\s+(?:jagah|bajay)\b/i,
  /(आज|कल|परसों)\s+की\s+जगह/,
  /\b(innaiku|innaikku|inniku|naalaiku|nalaiku)\s+(?:mudiyathu|mudiyadhu|venam|vendam|illa)\b/i,
  /(आज|कल|परसों)\s*(?:तो\s*)?(?:नहीं|मत)/,
  /(இன்று|இன்னைக்கு|இன்றைக்கு|நாளைக்கு|நாளை)\s*(?:எல்லாம்\s*)?(?:வேண்டாம்|வேணாம்|இல்லை|முடியாது|முடியல)/,
  /(आज|कल|परसों)\s+(?:हम\s+|मैं\s+)?(?:घर\s+(?:पर|पे)\s+)?नहीं/,
  /\b(parso)\s+(?:mudiyathu|vendam|illa)\b/i,
  // "I'm travelling tomorrow", "kal main bahar hoon"
  /\b(?:travell?ing|busy|away|out\s+of\s+(?:town|station))\s+(today|tonight|tomorrow)\b/i,
  /\b(today|tomorrow)\s+i(?:'m|\s+am|\s+will\s+be|'ll\s+be)\s+(?:travell?ing|busy|away|out)\b/i,
  /\b(aaj|kal|parso)\s+(?:to\s+|toh\s+)?(?:main\s+|mai\s+|mein\s+|hum\s+)?(?:bahar|busy|travel\w*)\b/i,
  /(आज|कल|परसों)\s+(?:मैं\s+|हम\s+)?(?:बाहर|व्यस्त)/,
];
/** "nahi kal shaam" is "no, tomorrow evening"; "kal nahi" rules tomorrow out. Hindi puts the not after the day. */
const NO_THEN_DAY = /^\s*(?:nahi|नहीं)[\s,]+(?=(?:aaj|kal|parso|आज|कल|परसों)\s+(?:ko\s+)?(?:subah|dopahar|shaam|sham|morning|afternoon|evening|सुबह|दोपहर|शाम)(?:\s+(?:ko|mein|me|को|में))?[\s.!।]*$)/i;
const DAY_WORD_OFFSET: [RegExp, number][] = [
  [/^(day after tomorrow|parso|परसों)$/i, 2],
  [/^(tomorrow|kal|कल|நாளை|நாளைக்கு|naalaiku|nalaiku)$/i, 1],
  [/^(today|tonight|aaj|आज|இன்று|இன்னைக்கு|இன்றைக்கு|innaiku|innaikku|inniku)$/i, 0],
];

// Relative to the offer already on the table ("make it a day later", "us din shaadi hai, uske agle din")
const DAY_LATER = [/\b(a|one|1)\s+day\s+(later|after)\b|\bnext\s+day\b|\bday\s+after\s+(that|it)\b/i, /\b(uske\s+)?agle\s+din\b|\bek\s+din\s+baad\b/i, /(अगले दिन|बाद वाले दिन|एक दिन बाद)/, /(அடுத்த நாள்|மறு நாள்)/];
const DAY_EARLIER = [/\b(a|one|1)\s+day\s+(earlier|before)\b/i, /\bek\s+din\s+pehle\b/i, /एक दिन पहले/, /ஒரு நாள் முன்/];
const SAME_DAY = [/\bsame\s+day\b/i, /\b(wahi\s+din|din\s+wahi|usi\s+din)\b/i, /(वही दिन|दिन वही|उसी दिन)/, /அதே நாள்/];
const LAST = (re: RegExp, text: string) => [...text.matchAll(new RegExp(re.source, re.flags + 'g'))].pop() ?? null; // "back on the 23rd, so 24th"
const DAY_OF_MONTH = /(?<!\d)(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:of\s+)?(?:tarikh|tareekh|taarikh|dec(?:ember)?\b|jan(?:uary)?\b|तारीख|दिसंबर|जनवरी|தேதி|டிசம்பர்|ஜனவரி)/i;

// "24th evening", "23 ko dopahar": a date without its month (not "4th floor", "12th main")
const DAY_ALONE = /(?<![\d/-])(\d{1,2})(?:st|nd|rd|th)\b(?!\s*(?:floor|cross|main|street|st\b|road|block|phase|lane|avenue|stage|time|attempt))|(?<![\d/-])(\d{1,2})\s*(?:ko|को)(?![\p{L}\p{M}])/iu;

// A yes with a condition attached is not a yes
const CONDITIONAL = [
  /\b(only\s+if|but\s+if|unless|depends|let\s+me\s+(ask|check)|(have|need)\s+to\s+ask|will\s+ask|after\s+asking)\b/i,
  /\b(agar|puch\s*kar|pooch\s*kar|puchke|poochke|puchna\s+padega)\b/i,
  /(अगर|पूछकर|पूछ कर|पूछना पड़ेगा)/,
  /\S\s+तो\s+(हाँ|हां|ठीक|सही)/,
  /(சொன்னா|இருந்தா|கிடைச்சா|வந்தா)(?![\u0B80-\u0BFF])/,
  /\b(sonna|iruntha|irundha|kedacha+|vandha)\s+(ok|okay|seri|aama)\b/i,
  /(கேட்டுட்டு|கேட்டு சொல்|கேட்கணும்)/,
];
// "don't cancel" is the opposite of a refusal
const HESITANT = [
  /[?؟]\s*$/,
  /\b(?:hai|haan|ok|okay|ji)\s*,?\s+par\b|(?:है|हाँ|हां|जी)\s*,?\s+पर(?![\u0900-\u097F])|\binstead\b|\bki\s+jagah\b|की\s+जगह/i,
  /\b(wait|hold\s+on|but|why|what|who|which|first|angry|let\s+me|is\s+(?:that|this|it)\s+(?:right|correct|ok|fine)|correct\s+(?:my|the|it|this))\b/i,
  /\b(ruko|rukiye|ruk|lekin|magar|kya|kaun|kyun|kyu|bolo|boliye|batao|bataiye|pehle|sochke|soch)\b/i,
  /(रुको|रुकिए|रुकिये|लेकिन|मगर|क्या|कौन|क्यों|बोलिए|बोलो|बताइए|बताओ|पहले|सोच)/,
  /(சொல்லுங்க|ஆனா|ஆனால்|யோசி|முதல்ல|ஏன்|என்ன|யார|இரு(?:ங்க)?(?![\u0B80-\u0BFF]))/,
  /\b(sollunga|sollu|aana+|yosi\w*|mudhalla|yen|enna|yaaru|irunga|iru)\b/i,
];
const KEEP_ORDER = [/किसने\s+(?:कहा|बोला)/, /\bvendam\s*n+u\s+(?:naan\s+)?soll\w*\s*(?:illa|ille)?\b/i, /\bcancel\s+(?:pann|seiy)\w*(?:dh|th)(?:i|ee)nga\b/i, /\b(don'?t|do\s+not|never|not)\s+(?:want\s+to\s+)?(cancel|return)\b/i, /\bcancel\s+(mat|nahi)\b/i, /(रद्द|कैंसल)\s*(मत|नहीं)/, /ரத்து\s*(வேண்டாம்|செய்யாதீர்கள்)/];
const PAYMENT_DOUBT = /\b(safe|secure|genuine|fraud|scam|how|kaise|asli)\b|(सुरक्षित|कैसे|असली)|(பாதுகாப்|எப்படி)/i;

// These statements have specific consequences even if the statistical reader disagrees.
const DENIAL = /\b(?:didn'?t|did\s+not|don'?t|do\s+not|haven'?t|have\s+not|never|not)\s+(?:even\s+|actually\s+|yet\s+)?(?:(?:say|said|saying|mean|meant|a)\s+)?['"]?(?:yes|ok(?:ay)?|confirm(?:ed|ing)?|agree[dt]?|consent(?:ed)?|approve[ds]?)\b/i;
const CASH_ONLY = /\b(?:(?:i(?:'ll| will)?|can|prefer to)\s+pay\s+(?:in\s+|by\s+)?cash|(?:only|just)\s+pay\s+(?:in\s+|by\s+)?cash|(?:cash|cod)\s+only|(?:only|prefer|keep)\s+(?:cash|cod)|(?:no|not|don'?t want)\s+(?:online|upi|prepaid)|(?:online|upi)\s+(?:is\s+)?(?:a\s+)?(?:fraud|scam)|(?:don'?t|do\s+not|won'?t)\s+(?:want\s+to\s+)?pay\s+online|(?:don'?t|do\s+not)\s+(?:have|use)\s+(?:any\s+)?(?:online|upi|gpay|google\s+pay|phone\s?pe|paytm|net\s?banking)|(?:upi|gpay|phone\s?pe|paytm)\s+(?:nahi|illa)(?:\s+hai)?)\b/i;
const PERSON_REQUEST = /^(?:please\s+)?(?:a\s+)?(?:(?:real|live|human|support)\s+)?(?:agent|person|human)(?:\s+please)?[.!?]*$|\b(?:speak|talk|connect me|transfer me)\s+(?:with|to)\s+(?:a[n]?\s+)?(?:real\s+|live\s+)?(?:agent|person|human)\b|\b(?:insaan|aadmi|agent|bande|manager)\s+se\s+(?:hi\s+)?(?:baat|call|phone)\b|\b(?:aal|aalu|manushan|agent)\s*(?:kitta|kita|kooda|ta)\s+pes\w*|(?:इंसान|आदमी|एजेंट)\s+से\s+(?:ही\s+)?बात|(?:ஆள்|மனுஷ\S*|ஏஜென்ட்)\s*(?:கிட்ட|கூட)\s*பேச/i;
const UNKNOWN_PIN = /\b(?:(?:don'?t know|do not know|forgot|unsure (?:of|about)|can'?t remember)\s+(?:(?:the|my|our)\s+)?pin\s*code|pin\s*code\s+(?:pata nahi|unknown))\b/i;
const MISSED_VISIT = /\b(?:(?:nobody|no one|no-?one)\s+(?:ever\s+)?(?:came|visited|showed up)|(?:courier|driver|rider|delivery (?:boy|agent))\s+(?:never|didn'?t|did not)\s+(?:came|come|visit|show up))\b/i;
const BAD_ADDRESS = /\b(?:address\s+(?:is\s+)?(?:wrong|incorrect|galat)|(?:wrong|incorrect|galat)\s+address|(?:change|fix|correct)\s+(?:my|the)\s+address)\b/i;

// Questions with a fixed answer (config/policies.json), in the short forms people type.
const ASKS: Array<[string, RegExp]> = [
  ['genuine', /\b(?:fraud|scam|fake|farzi)\b[^.!]*\b(?:nahi|nhi)\s+(?:hai|h|ho)\b|\b(?:fraud|scam|fake)\s+(?:illaye|illa|ah)\b|(?:फ्रॉड|फ़्रॉड|धोखा)[^।!]*(?:नहीं है|तो नहीं)|(?:மோசடி|ஃப்ராடு|ஃபிராடு)\s*(?:இல்ல|யா|ஆ)/i],
  ['amount', /\b(?:evlo|evalo|evvalavu|ethana)\s+(?:kaasu|kasu|panam|amount|rupa\w*|aagum|kudukanum|katanum)\b|\b(?:kaasu|kasu|panam|amount)\s+(?:evlo|evvalavu)\b|எவ்(?:ளோ|வளவு)\s*(?:காசு|பணம்|ஆகும்|கட்ட|கொடுக்க|குடுக்க|தரணும்)|(?:மொத்தம்|பணம்|காசு)\s*எவ்(?:ளோ|வளவு)/i],
  ['days', /\b(?:kaun\s*sa|konsa|kaunsa|kon\s*sa|which|what|endha)\s+(?:time|slots?|samay|timings?|neram)(?:\s+(?:slots?|milega|milegi|hai|will\s+i\s+get|do\s+you\s+have|are\s+(?:there|available)|kidaikum|iruku))+\b|(?:कौन\s*सा|कौन\s*से)\s+(?:समय|टाइम|स्लॉट)|(?:எந்த|என்னென்ன)\s+(?:டைம்|நேரம்|ஸ்லாட்)\s*(?:கிடைக்கும்|இருக்கு)/i],
];
/** After a booking with a door word: is the customer telling us the courier got it wrong? Any of the four languages. */
export function doorWordWrong(raw: string): boolean {
  const text = normalize(raw);
  if (/\b(?:address|pata|pincode|time|date|day|din|amount|item|size)\b|पता\s|पिनकोड|समय|அட்ரஸ்|முகவரி|நேரம்/i.test(text) && !/\bword\b|शब्द|வார்த்தை/i.test(text)) return false;
  return [
    /\b(?:galat|glt|alag|kuch\s+aur|koi\s+aur)\b.*\b(?:bol|bta|bata|keh)\w*/i, /\b(?:bol|bola|bata|bataya)\w*\s+(?:hi\s+)?(?:nahi|nhi|galat)\b/i, /\b(?:nahi|nhi)\s+(?:bol|bta|bata)\s*(?:ra|rha|raha|rhe|rahe|paya|pa)\w*/i,
    /\b(?:word|shabd)\b.*\b(?:galat|nahi|nhi|alag|wrong|different|mismatch|theriyala|illa|vera|thappu)\b/i, /\b(?:usko|usse|unko)\s+(?:word\s+)?(?:nahi|nhi)\s+pata\b/i,
    /\b(?:he|she|they|courier|rider|driver|guy|boy)\b.*\b(?:wrong|different|another|other|something\s+else|(?:doesn'?t|didn'?t|does\s+not|did\s+not|won'?t|not|refus\w*)\s+(?:to\s+)?(?:know|say|saying|tell|telling|match))\b/i,
    /^\W*(?:wrong|its\s+wrong|it'?s\s+wrong|doesn'?t\s+match|not\s+matching|no\s+match|galat|galat\s+hai|mismatch)\W*$/i,
    /(?:ग़लत|गलत|अलग|कुछ और).*(?:बोल|बता|कह)|(?:बोल|बता)\S*\s+(?:ही\s+)?नहीं|नहीं\s+(?:बोल|बता)|शब्द.*(?:ग़लत|गलत|नहीं|अलग)|उस(?:को|े)\s+.*नहीं\s+पता|^\s*(?:ग़लत|गलत)(?:\s+है)?\s*$/,
    /(?:தப்ப|தவற|வேற).*(?:சொல்|சொன்ன)|சொல்ல(?:ல|வே இல்ல|\s*மாட்ட)|வார்த்தை.*(?:தெரியல|தெரியாது|இல்ல|வேற|தப்ப)/,
    /\b(?:thapp?a|thappu|vera)\b.*\b(?:sol|son)\w*|\bsolla\s*(?:la|le|matt\w*|maat\w*)\b|\bword\s+theriyal\w*/i,
  ].some((re) => re.test(text));
}

const PART_PAYMENT = /\b(?:half|aadha|adha|aadhe|paathi|pathi|part(?:ial)?)\b[^.?!]*\b(?:cash|online|upi|pay|payment|paise|paisa|kaasu|panam|amount)\b|आध[ाे][^।?!]*(?:कैश|नकद|ऑनलाइन|पैसे|पेमेंट|भुगतान)|பாதி[^.?!]*(?:கேஷ்|காசு|பணம்|ஆன்லைன்)/i;
const OPEN_FIRST = /\b(?:open|check|see|try|inspect)\b[^.?!]*\b(?:before|first|then)\b[^.?!]*(?:\bpay\w*|\btak\w*|\?|$)|\bopen\s*box\b|\b(?:khol|kholke|dekh|dekhke)\w*\b[^.?!]*\b(?:pehle|phir|fir|sakt\w*|baad)\b|(?:खोल|देख)\S*[^।?!]*(?:पहले|सकत|फिर|बाद)|(?:திறந்து|தொறந்து|பிரிச்சு|பிரித்து)\s*(?:பா|பார்)|\b(?:thorandhu|pirichu)\s+pa\w*/i;
const NEEDS_CHANGE = /\b(?:change|chhutt?a|khull?a|chutta|chillarai|chillara)\b[^.!]*\b(?:for|have|get|bring|hai|hoga|milega|laana|lana|rakhna|iruk\w*|venum|\d{3,4})\b|\b(?:500|2000|200)\b[^.!]*\b(?:change|chhutt?a|khull?a|chutta|chillarai)\b|(?:छुट्ट|खुल्ल)[ाे]|சில்லறை\s*(?:இருக்|வேணும்|கிடை|எடு|கொண்டு)/i;

// Away for longer than the three days we can book: asking for a day again is no help
const MANY = '(?:[3-9]|[1-9]\\d|three|four|five|six|seven|ten|few|some|couple\\s+of|teen|char|paanch|panch|kuch|hafte?|week)';
const AWAY = [
  new RegExp(`\\b(?:not|won'?t|isn'?t|can'?t|nobody|no\\s?one|away|gone|travell?ing)\\b[^.?!]*\\b(?:for|upto|up\\s+to|till|until|next)\\s+(?:the\\s+|another\\s+|at\\s+least\\s+|about\\s+|up\\s?to\\s+|next\\s+|a\\s+)*${MANY}\\b`, 'i'),
  /(?<!not )\b(?:on|for|in)\s+(?:a\s+|my\s+|the\s+)?(?:family\s+)?(?:vacation|holidays?|trip|honeymoon)\b|\b(?:out\s+of|outside)\s+(?:the\s+)?(?:town|station|city|country|india)\b/i,
  /\b(?:shahar|sheher|shehar|city|gaon|ghar)\s+(?:se|ke)\s+bahar\b|\b(?:chh?utt?iy?on?|chh?utti|vacation|holiday)\s+(?:pe|par|pr|mein|me)\b|\bgaon\s+(?:gay[aei]|aay[aei]|mein|me)\b|\b(?:oorla|oorle|veliyoor\w*|veliyur\w*)\b/i,
  new RegExp(`\\b${MANY}\\s+(?:din|dino|hafte|hafta|mahine|naal)\\s+(?:tak|ke\\s+liye|ke\\s+baad)\\b[^.?!]*\\b(?:nahi|bahar)\\b`, 'i'),
  /शहर\s+(?:से|के)\s+बाहर|छुट्टि?(?:यों|ी)\s+(?:पर|में|पे)|गा[ँं]?व\s+(?:गय|आय|में)|वेकेशन|(?:[3-9३-९]|तीन|चार|पा[ँं]च|कुछ)\s*(?:दिन|दिनों|हफ़?्ते)\s+(?:तक|के\s+लिए)[^।?!]*(?:नहीं|बाहर)/,
  /ஊர்ல\s*இல்ல|ஊரில்\s*இல்லை|வெளியூர்|சுற்றுலா|விடுமுறையில்/,
];
const PERSON_EN = '(?:neighbou?rs?|security(?:\\s+guard)?|guard|watch\\s?m[ae]n|receptionist|reception|mother|mom|mum|father|dad|wife|husband|brother|sister|son|daughter|room\\s?mate|flat\\s?mate|friend|parents|landlord|maid|family|someone\\s+else)';
const PERSON_HG = '(?:pad+osi|padosan|neighbou?r|guard|watchman|mummy|mumm?y|mamm?i|papa|maa|bhai|behen|biwi|wife|husband|pati|dost|beta|beti|kisi\\s+aur|gharwal\\w*)';
const PERSON_HI = '(?:पड़ोस(?:ी|न)?|पड़ोसी|गार्ड|वॉचमैन|मम्मी|माँ|मां|पापा|भाई|बहन|पत्नी|पति|दोस्त|बेटे?|बेटी|किसी और)';
const PERSON_TA = '(?:பக்கத்து\\s*வீட்\\S*|அம்மா\\S*|அப்பா\\S*|வாட்ச்மேன்\\S*|செக்யூரிட்டி\\S*|மனைவி\\S*|கணவ\\S*|தம்பி\\S*|அண்ண\\S*|வேற\\s*யார்\\S*)';
const SOMEONE_ELSE = [
  new RegExp(`\\b(?:give|hand|leave|deliver|drop|hand\\s?over)\\b[^.?!]*\\b(?:to|with|at)\\s+(?:my\\s+|the\\s+|our\\s+|a\\s+)?(?:next\\s+door\\s+)?${PERSON_EN}\\b(?!'s\\s+(?:address|place|house|home))`, 'i'),
  new RegExp(`\\b${PERSON_EN}\\s+(?:can|will|would|could|is\\s+going\\s+to|may)\\s+(?:please\\s+)?(?:take|receive|collect|accept|get|pick|be\\s+(?:there|home|at\\s+home))\\b`, 'i'),
  new RegExp(`\\b${PERSON_HG}\\s+ko\\s+(?:hi\\s+)?(?:de|dede|dena)\\b|\\b${PERSON_HG}\\s+(?:le|rakh|receive\\s+kar)\\s+l(?:ega|egi|enge|engi)\\b|\\bpakkathu\\s+veet\\w*`, 'i'),
  new RegExp(`${PERSON_HI}\\s+को\\s+(?:ही\\s+)?(?:दे|दो)|${PERSON_HI}\\s+(?:ले|रख)\\s+ले(?:गा|गी|ंगे|ंगी)`),
  new RegExp(`${PERSON_TA}\\s*(?:கிட்ட|கிட்டே|இடம்)?\\s*(?:குடு(?!த்த)|கொடு(?!த்த)|வாங்குவ|வாங்கிக்க|வாங்கிப்ப)`),
];
// "don't give it to the guard", "did you give it to my neighbour?", "padosi ko de diya": not a request to hand it over
const NOT_A_HANDOVER = /\b(?:don'?t|do\s+not|never|not\s+to|did\s+(?:you|he|she|they)|did|already|why)\s+(?:\w+\s+){0,2}?(?:give|gave|given|hand|leave|left|deliver|drop)\b|\bde\s+(?:di(?:ya|ye|yaa)|chuke?)\b|दे\s+(?:दिया|दी|चुके)|(?:குடுக்க|கொடுக்க)\s*(?:வேண்டா|வேணா|கூடாது)/i;
// "you didn't ask me the time": a missed question, not a complaint about the courier
const ASK_ME_WHEN = [
  /\b(?:didn'?t|did\s+not|haven'?t|not|never|forgot\s+to)\s+(?:even\s+)?ask(?:ed)?\b[^.?!]*\b(?:time|timing|day|date|when|slot)\b|^\W*(?:and\s+|but\s+)?what\s+about\s+(?:the\s+|my\s+)?(?:time|timing|day|date|slot|delivery\s+(?:time|day|date))\W*$/i,
  /\b(?:time|timing|din|day|date|slot)\s+(?:to|toh|tho)?\s*(?:pu+ch+a|poo?ch+a|pu+cha)\s+(?:hi\s+)?nahi\b/i,
  /(?:समय|टाइम|दिन)\s+(?:तो\s+)?पूछा\s+(?:ही\s+)?नहीं|(?:நேரம்|டைம்|நாள்|எப்போ\S*)\s*(?:கேட்கவே|கேக்கவே|கேட்க|கேக்க)\s*(?:இல்ல|ல)/,
];
/** "my neighbour", "yes my brother": who will receive it, named on its own */
const PERSON = new RegExp(`\\b(?:${PERSON_EN}|${PERSON_HG})\\b|${PERSON_HI}|${PERSON_TA}`, 'i');
export const namesReceiver = (raw: string) => PERSON.test(normalize(raw));
/** "it doesn't work, I am not available": none of the days we listed suit them */
export const noneSuits = (raw: string) =>
  /\b(?:not|n'?t\s+be)\s+(?:available|free|home|at\s+home|there|around|possible)\b|\b(?:doesn'?t|don'?t|does\s+not|won'?t|not)\s+(?:work|suit)\w*|\b(?:none|neither)\s+(?:of|work|suit)\w*|\bnahi\s+(?:hoon|hu|ho\s+paa?y|chalega|hoga|rahunga|rahungi)\w*|\bkoi\s+(?:bhi\s+)?(?:din\s+)?nahi\b|\bmudiya\w*|नहीं\s+(?:हूँ|हूं|हो\s+पाए|चलेगा|होगा|रहूँगा|रहूंगा|रहूँगी|रहूंगी)|कोई\s+(?:भी\s+)?(?:दिन\s+)?नहीं|முடியாது|இருக்க\s*மாட்ட/i.test(smsNormalize(normalize(raw)));

function explicitSituation(text: string): string | undefined {
  if (PART_PAYMENT.test(text)) return 'part_payment';
  if (OPEN_FIRST.test(text) && !parseAddress(text)) return 'open_box';
  if (NEEDS_CHANGE.test(text) && !/\b(?:address|pata|pin\s*code)\b|पता/i.test(text) && !/\b(?:no|not|dont|don'?t|nahi|nhi|illa)\b|नहीं|இல்ல/i.test(text)) return 'needs_change';
  const asks = ASKS.find(([, re]) => re.test(text));
  if (asks) return 'ask_' + asks[0];
  if (/\b(?:want|send|deliver|bring)\b[^.]*\b(?:at|to)\s+(?:my\s+|the\s+)?(?:office|work\s*place|shop)\b(?:\s+instead)?[\s.!]*$/i.test(text) && /\b(?:not\s+(?:at\s+)?(?:my\s+)?home|instead)\b/i.test(text)) return 'address';
  if (/\b(?:(?:personal|private|his|her|their|own)\s+(?:upi|qr|gpay|phonepe|paytm)|upi\s+(?:to\s+)?(?:his|her|their|personal|private)|(?:pay|send)\s+(?:him|her|the courier)\s+(?:by|via|on|using)\s+upi)\b/i.test(text)) return 'personal_upi';
  if (/\bdoor\s*(?:word|code)\b/i.test(text) && /\b(?:wrong|no|missing|different|mismatch|refus\w*|forgot\w*|doesn'?t|didn'?t|won'?t|can'?t|not)\b/i.test(text)) return 'door_word_mismatch';
  if (/\bdelivered\b/i.test(text) && /\b(?:never|not|didn'?t|haven'?t|wasn'?t|hasn'?t|missing|no parcel|no delivery|nothing|nobody|no one|falsely|fake)\b/i.test(text) && /\b(?:marked|shows?|says?|status|received?|got|get|falsely|fake|missing|nothing)\b/i.test(text)) return 'delivery_disputed';
  if (/\b(?:courier|rider|driver|delivery (?:boy|agent|person|guy))\s+(?:is\s+|got\s+)?(?:lost|can'?t find|cannot find|unable to find|needs directions)\b/i.test(text)) return 'courier_lost';
  if (/\b(?:pay(?:ing)? twice|charged twice|paid twice|double charged|why (?:should|would|must) i pay again)\b/i.test(text)) return 'already_paid';
  if (/\b(?:why again[,\s]+i (?:already )?have (?:it|the parcel)|i already have (?:the|my) (?:parcel|package))\b/i.test(text)) return 'already_received';
  if (DENIAL.test(text)) return 'denied_confirmation';
  if (/^(?:ye\s+kaun\s+hai|kaun\s+hai\s+ye|who\s+is\s+this)[?!.\s]*$/i.test(text)) return 'identity_check';
  if (/\b(?:tell|go to|going to|call|inform|post)\b[^.?!]*\b(?:the\s+)?(?:media|press|newspapers?|news channel|police|consumer (?:court|forum))\b/i.test(text)) return 'legal_threat';
  if (PERSON_REQUEST.test(text) || /\b(?:want|need|like)\s+to\s+(?:complain|(?:file|make|raise|register)\s+a?\s*complaint)\b|\bcomplaint\s+(?:karni|karna|karunga|karungi|pannanum)\b|(?:शिकायत|कंप्लेंट)\s+कर/i.test(text)) return 'person_requested';
  if (UNKNOWN_PIN.test(text)) return 'pincode_unknown';
  if (/\bare you (?:a[n]? )?(?:robot|bot|ai|chatbot|human|real person)\b/i.test(text)) return 'bot_identity';
  if (MISSED_VISIT.test(text)) return 'complaint';
  if (BAD_ADDRESS.test(text)) return 'address';
  if (/(?:ऑनलाइन|यूपीआई)\s+(?:नहीं|मत)|\bonline\s+(?:nahi|mat)\b/i.test(text)) return 'cash_only';
  if (CASH_ONLY.test(text) && !/\b(?:no|not|can'?t pay|don'?t (?:have|keep|carry))\s+cash\b/i.test(text)) return 'cash_only';
  if (any(text, ASK_ME_WHEN)) return 'ask_time';
  if (any(text, SOMEONE_ELSE) && !NOT_A_HANDOVER.test(text)) return 'someone_else';
  if (/\bpareshan\s+mat\s+ho(?:na)?\b.*\b(?:message|msg)\s+kar\b/i.test(text)) return 'message_requested';
}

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
const QUESTION_START = /^\s*(what|when|where|how|is|are|can|could|may|should|will|would|why|who|do|does|kya|kab|kaise|kitna|kitne|kaun|kahan|kyun)\b/i;
const QUESTION_INDIC = [/^\s*(क्या|कब|कैसे|कितना|कितने|कौन|कहाँ|क्यों)/, /(என்ன|எப்போது|எப்படி|எவ்வளவு|யார்|ஏன்)/, /ா\s*\??\s*$/];

const NOTE = [
  /\b(call\s+(?:me\s+)?before\s+(?:coming|delivery|arriving|you\s+come)|leave\s+(?:it\s+)?(?:with|at)\s+(?:the\s+|my\s+)?\w+(?:\s+\w+)?|give\s+(?:it\s+)?to\s+(?:my\s+|the\s+)?\w+|deliver\s+(?:it\s+)?(?:at|to)\s+(?:my\s+)?office|don'?t\s+ring\s+the\s+bell|ring\s+the\s+bell)\b/i,
  /\b(\w+\s+ko\s+de\s+(?:dena|dijiye|do)|aane\s+se\s+pehle\s+call\s+(?:karna|kar\s+lena|kijiye|karo)|call\s+kar\s+ke\s+aana)\b/i,
  /\baane\s+se\s+pehle\s+(?:ek\s+)?(?:call|phone)\s+kar\s+(?:dena|dijiye|do)\b/i,
  /வர்?ற?(?:து|த)(?:ற்கு|க்கு)\s*முன்(?:னாடி|னால|பு)?\s*(?:கால்|போன்|ஃபோன்)\s*(?:பண்ணுங்க|செய்யுங்க|பண்ணு)\S*/,
  /(?:आने\s+से\s+पहले\s+)(?:कॉल|फ़ोन|फोन)\s+कर\s+(?:देना|दीजिए|दो)|வரும்போது\s*(?:கூப்பிடு|கால்|போன்)\S*(?:\s*(?:பண்ணுங்க|செய்யுங்க))?/,
  /(आने से पहले (?:कॉल|फ़ोन|फोन) (?:करें|करना|कीजिए)|गार्ड को दे (?:दें|देना))/,
  /(வருவதற்கு முன் (?:அழைக்கவும்|போன் செய்யவும்|கால் செய்யவும்))/,
];
// the reader is least sure about broken parcels in Hindi and Tamil
const LEGAL_TA = /லீகல்|வக்கீல்|நுகர்வோர்|கன்ஸ்யூமர்|legal\s+notice\s+(?:varum|anup)/i;
const DAMAGED = /not\s+working\s+at\s+all|நாத்தம்|(?:टूटा|टूटी|टूट\s+गय|फटा\s+हुआ|फटी\s+हुई|चल\s+ही\s+नहीं\s+रह|काम\s+नहीं\s+कर\s+रह|(?:डिब्बे|बॉक्स|पैकेट)\s+में\s+\S+\s+नहीं)|\b(?:od[ae]n[jd]\w*|udan[jd]\w*|ki[zl]h?in[jd]\w*)\b|உடைஞ்|உடைந்த|கிழிஞ்|கிழிந்த/i;
const WRONG_NUMBER = [
  /(?:அப்படி|அந்த\s+பேர்ல|அந்த\s+பெயரில்)\s*யாரும்\s*(?:இங்க\S*\s*)?இல்ல/,/\b(wrong\s+(number|person)|galat\s+number|ye\s+mera\s+number\s+nahi)\b/i, /(गलत नंबर)/, /(தவறான எண்)/];
const CALL_ME = [/(?<!पहले\s)(?:कॉल|फ़ोन|फोन)\s+(?:करो|करें|कीजिए|कर\s+दो)(?![\u0900-\u097F])/, /\b(?:please\s+)?call\s+me\b(?!\s+before)/i, /\b(?:mujhe\s+)?(call|phone)\s+(karo|kijiye|kar\s+do)\b/i, /(मुझे (?:कॉल|फ़ोन|फोन) (?:करें|करो|कीजिए))/, /(எனக்கு (?:கால்|போன்) (?:செய்யுங்கள்|பண்ணுங்க))/];
const STATUS_ASK = [
  /\b(when\s+will\s+(?:it|my\s+(?:order|parcel|package))\s+(?:come|arrive|be\s+delivered|reach)|where\s+is\s+my\s+(?:order|parcel|package)|kab\s+(?:aayega|milega|pahunchega)|order\s+kab)\b/i,
  /(कब आएगा|कब मिलेगा|कब पहुँचेगा)/,
  /(எப்போது வரும்|எப்போ வரும்)/,
];

// "after 7", "between 4 and 6", "6 baje", "5 manikku": 8 and 9 could be either end of the day, so those are asked
const CLOCK = /(?:\b(?:after|around|by|at|between|from|post)\s+(\d{1,2})(?:\s*(?:and|to|-)\s*\d{1,2})?|(?<!\d)(\d{1,2})\s*(?:baje|bje|mani\w*|बजे|மணி\S*|o'?\s?clock))(?!\s*(?:\d|st|nd|rd|th|min|day|din|rs|rupee|floor|km|%))/i;
function clockToSlot(text: string): Slot | undefined {
  const m = text.match(CLOCK);
  const h = Number(m?.[1] ?? m?.[2] ?? 0);
  if (h >= 5 && h <= 9 && /\bghar\b|\b(?:from|after)\s+(?:work|office)\b|\boffice\s+(?:se|ke\s+baad)\b/i.test(text)) return 'evening';
  return h === 10 || h === 11 ? 'morning' : h === 12 || (h >= 1 && h <= 3) ? 'afternoon' : h >= 4 && h <= 7 ? 'evening' : undefined;
}
const SLOT_WORD: Record<Slot, string> = {
  morning: 'morning|subah|savere|kaalaila|सुबह|காலை\\S*', afternoon: 'afternoon|dopahar|mathiyam|दोपहर|மதியம்|மதிய\\S*', evening: 'evening|night|shaam|sham|raat|sayangalam|शाम|रात|மாலை\\S*|சாயங்கால\\S*',
};
const slotRuledOut = (text: string, s: Slot) =>
  new RegExp(`(?:\\b(?:not|instead\\s+of|rather\\s+than)\\s+(?:in\\s+)?(?:the\\s+)?(?:${SLOT_WORD[s]})|(?:${SLOT_WORD[s]})\\s+(?:ko\\s+|mein\\s+|me\\s+|को\\s+|में\\s+)?(?:nahi|mat|mudiyathu|vendam|नहीं|मत|முடியாது|வேண்டாம்))(?![\\p{L}\\p{M}])`, 'iu').test(text);
const ANYTIME = /\b(any\s?time|any\s+slot|whenever|(?:kabhi|kbhi)\s+bhi|kisi\s+bhi\s+(?:time|samay|din)|ep+o\s*(?:vena+|venum)\w*|any\s+day)\b|कभी भी|किसी भी (?:समय|दिन|वक्त)|எப்போ(?:து)?\s*(?:வேணா|வேண்டுமானா)/i;
// A death in the family, or a question about a different parcel: a person should take these, not a scheduling bot
const BEREAVED = /\b(passed\s+away|is\s+no\s+more|has\s+died|(?:he|she|father|mother|husband|wife)\s+died|guzar\s+ga[yi]\w*|dehant|death\s+(?:ho|in)|iran?dhu(?:t+|p+)\w*|sethu(?:t+|p+)\w*)\b|देहांत|गुज़र गए|गुजर गए|मृत्यु|இறந்து|காலமா|தவறிட்ட/i;
const OTHER_PARCEL = /\b(?:my\s+)?(?:other|another|second|dusra|doosra|innoru)\s+(?:parcel|order|package)\b|दूसरा\s+(?:पार्सल|ऑर्डर)|இன்னொரு\s+(?:பார்சல்|ஆர்டர்)/i;

function hourToSlot(text: string): Slot | undefined {
  const m = text.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm)\b/i);
  if (!m) return undefined;
  let h = Number(m[1]) % 12;
  if (m[2].toLowerCase() === 'pm') h += 12;
  if (h < 12) return 'morning';
  if (h < 16) return 'afternoon';
  return 'evening';
}

const GOOD_DAY = /\bgood\s+(?:morning|afternoon|evening|night|noon)\b/gi;
// "out of town till tomorrow", "23 tak bahar hoon": the day a problem ends, not the day to come
const UNTIL = /\b(?:till|until|upto|up\s+to)\s+(?:the\s+)?(?:\d{1,2}(?:st|nd|rd|th)?|day\s+after\s+tomorrow|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|(?:\b(?:aaj|kal|parso|\d{1,2}|\w+var)|आज|कल|परसों|\S+वार)\s+(?:tak\b|तक(?![\u0900-\u097F]))/giu;
const CORRECTION = /\b(?:no\s*,?\s*wait|wait\s*,?\s*no|scratch\s+that|i\s+mean|sorry|nahi\s+nahi)\b(.*)$/i;
const CANNOT = /\b(?:meeting|busy|exam|doctor|not\s+(?:free|home|there|available)|can'?t|jaana|jana|nahi|poganum|velai|class)\b|\bat\s+(?:work|office)\b|\boffice\s+(?:hai|mein|me|jaana)\b|जाना|मीटिंग|நேரமில்ல|போகணும்|வேலை/i;

export function parseMessage(raw: string): Parsed {
  const said = smsNormalize(normalize(raw));
  // facts about the day come from what is left without greetings and "till ..." (only when another day or time remains)
  const without = said.replace(GOOD_DAY, ' ').replace(UNTIL, ' ');
  const text = (/\p{L}/u.test(without) ? without.trim() : said).replace(/\bno\s+(?:problem|issues?|worries)\b|\bif\s+(?:it'?s|it\s+is)\s+not\b/gi, ' ').trim() || said;
  const abusive = any(text, ABUSE);
  const words = text.split(/\s+/).filter(Boolean);
  // a short message with a standalone "stop" ("please stop it") is an opt-out, unless it is abuse
  // ("stop wasting my time") or clearly about something else ("bus stop")
  const shortStop = mistypedStop(text) || /\bstop\b/i.test(text) && words.length <= 4 && !abusive && !/\b(?:bus|metro|auto|tram)\s+stop\b|\bstop\b.*\b(?:deliver\w*|parcel|order|courier|package)\b|\b(?:near|opp|opposite|behind|beside|next\s+to)\b/i.test(text);
  // "stop calling me ten times, just deliver tomorrow morning" and "stop sending it to my old address" are about the parcel
  const aboutParcel = !mistypedStop(text) && (/\bstop\s+sending\b.*\bto\s+(?:my|the)\s+(?:old|wrong)\b/i.test(text) || (/\bstop\s+calling\b/i.test(text) && /\b(?:deliver|bring|come|send)\b/i.test(text) && !/\b(?:messag|text|whatsapp)\w*/i.test(text)));
  const optOut = !aboutParcel && (OPT_OUT_WHOLE.test(text) || any(text, OPT_OUT_PHRASES) || shortStop);
  const discountAsk = any(text, DISCOUNT);
  // "is it safe to pay online?" asks about paying, it doesn't switch the payment
  const situation = BEREAVED.test(text) ? 'bereaved' : OTHER_PARCEL.test(text) ? 'other_parcel' : LEGAL_TA.test(text) ? 'legal_threat' : DAMAGED.test(text) ? 'damaged' : explicitSituation(text) ?? (any(said, AWAY) ? 'away' : undefined);
  const wantsPrepaid = situation !== 'cash_only' && any(text, PREPAID) && !(/\?\s*$/.test(text) && PAYMENT_DOUBT.test(text));
  const no = situation === 'denied_confirmation' || any(text, NO);

  let slots = SLOTS.filter((s) => any(text, SLOT_PATTERNS[s]));
  if (slots.length > 1) {
    // "dopahar nahi subah", "evening but morning would be easier": keep the time they want
    const kept = slots.filter((s) => !slotRuledOut(text, s));
    const better = /\bbut\b(.*\b(?:easier|better|prefer\w*|works?|suits?)\b.*)/i.exec(text)?.[1];
    const after = better ? slots.filter((s) => any(better, SLOT_PATTERNS[s])) : [];
    slots = after.length === 1 ? after : kept.length ? kept : slots;
    // "I have a meeting in the morning, can you do evening": the time in the clause without the problem
    if (slots.length > 1) {
      const free = text.split(/[,.;।]|\b(?:but|so|lekin|isliye)\b/i).filter((c) => !CANNOT.test(c)).flatMap((c) => SLOTS.filter((s) => any(c, SLOT_PATTERNS[s])));
      if (new Set(free).size === 1) slots = [free[0]!];
    }
  }
  const hourSlot = hourToSlot(text);
  if (hourSlot && !slots.includes(hourSlot)) slots.push(hourSlot);

  // "tomorrow. no wait, wednesday": the day after the correction counts
  const fixed = CORRECTION.exec(text)?.[1] ?? '';
  const namesDay = (s: string) => DAY_PATTERNS.some(([, r]) => any(s, r)) || WEEKDAYS.some(([, r]) => r.test(s));
  const dayText = (namesDay(fixed) ? fixed : text).replace(NO_THEN_DAY, '');
  // Every day mentioned, longest phrase first ("day after tomorrow" before "tomorrow"); then drop negated ones.
  let notDay: number | undefined;
  for (const re of DAY_NEGATIONS) {
    const m = dayText.match(re);
    if (!m) continue;
    const word = m[1].trim();
    notDay = DAY_WORD_OFFSET.find(([w]) => w.test(word))?.[1];
    if (notDay !== undefined) break;
  }
  const mentioned: number[] = [];
  let rest = dayText;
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
  const weekdays = WEEKDAYS.filter(([, re]) => re.test(dayText));
  let weekday = (weekdays.length > 1 ? weekdays.find(([, re]) => !new RegExp(`(?:\\b(?:not|except|cancel)\\s+(?:on\\s+)?(?:${re.source}))|(?:${re.source})\\s*(?:ko\\s+|को\\s+)?(?:nahi|mat|नहीं|vendam|வேண்டாம்)`, 'i').test(dayText)) : weekdays[0])?.[0];
  // "salary comes on wednesday so come thursday": the day beside the request
  if (weekdays.length > 1) {
    const asked = /.*\b(?:so|then|come|deliver|send|bring)\b(.*)$/i.exec(dayText)?.[1] ?? '';
    const there = weekdays.filter(([, re]) => re.test(asked));
    if (there.length === 1) weekday = there[0]![0];
  }
  const address = parseAddress(text);
  const dom = LAST(DAY_OF_MONTH, text) ?? (address ? null : LAST(DAY_ALONE, text));
  if (!slots.length && !dom && (dayOffset !== undefined || weekday !== undefined || words.length <= 4)) {
    const at = clockToSlot(text);
    if (at) slots.push(at);
  }
  const anytime = ANYTIME.test(text);
  if (anytime && !slots.length && (dayOffset !== undefined || weekday !== undefined)) slots.push('evening');
  const wantsDelivery = any(text, DELIVERY);
  const offTopic = any(text, OFF_TOPIC) && !wantsDelivery && slots.length === 0;
  if (offTopic) {
    dayOffset = undefined;
    weekday = undefined;
  }

  // the "later" in "a day later" moves the slot, it doesn't put us off
  const postpone = (any(text, POSTPONE) && !any(text, DAY_LATER)) || (anytime && !slots.length);
  const unsure = any(text, UNSURE);
  // a nahi/not that belongs to "pata nahi", "abhi nahi" or a ruled-out day is not a no to our proposal
  const keepOrder = any(text, KEEP_ORDER);
  const conditional = any(text, CONDITIONAL);
  const dayShift = any(text, DAY_LATER) ? 1 : any(text, DAY_EARLIER) ? -1 : any(text, SAME_DAY) ? 0 : undefined;
  const saysNo = no && !postpone && !unsure && !keepOrder && !conditional && notDay === undefined;
  const wrongNumber = any(text, WRONG_NUMBER);
  const noteMatch = NOTE.map((re) => text.match(re)).find(Boolean);
  // "don't give it to my neighbour" must never reach the courier as "give it to my neighbour"
  const notHanded = noteMatch && NOT_A_HANDOVER.test(text);
  const note = !noteMatch ? undefined : !notHanded ? noteMatch[0].trim().slice(0, 120) : /\b(?:don'?t|do\s+not|never|not\s+to)\b/i.test(text) && !/\?\s*$/.test(text) ? text.trim().slice(0, 120) : undefined;
  // "haan, aane se pehle call kar dena": the "pehle" belongs to the note, it is not a doubt
  const besideNote = noteMatch ? text.replace(noteMatch[0], ' ') : text;
  const hesitant = any(besideNote, HESITANT);
  const isQuestion = /\?\s*$/.test(text) || QUESTION_START.test(text) || any(text, QUESTION_INDIC);
  return {
    optOut,
    abusive,
    discountAsk,
    // "pay online instead of cash" is not a refusal; a discount demand is handled separately
    refuse: any(text, REFUSE) && !/\b(?:can|may|could)\s+i\s+return\b/i.test(text) && !discountAsk && !wantsPrepaid && !wrongNumber && !keepOrder,
    ...(dayShift !== undefined ? { dayShift } : {}),
    ...(dom ? { dayOfMonth: Number(dom[1] ?? dom[2]) } : {}),
    ...(conditional ? { conditional } : {}),
    ...(notDay !== undefined ? { notDay } : {}),
    ...(postpone ? { postpone } : {}),
    ...(unsure ? { unsure } : {}),
    isQuestion,
    ...(note ? { note } : {}),
    ...(anytime ? { anytime } : {}),
    ...(situation ? { situation } : {}),
    ...(wrongNumber ? { wrongNumber } : {}),
    ...(any(text, CALL_ME) ? { callMe: true } : {}),
    ...(any(text, STATUS_ASK) ? { statusAsk: true } : {}),
    wantsPrepaid,
    wantsDelivery: wantsDelivery || keepOrder,
    offTopic,
    ...(hesitant ? { hesitant: true } : {}),
    yes: any(text, YES) && !no && !conditional && !hesitant,
    no: saysNo,
    ...(dayOffset !== undefined ? { dayOffset } : {}),
    ...(weekday !== undefined && dayOffset === undefined ? { weekday, ...(/\b(?:next|agle|adutha)\s+(?:week\s+)?\p{L}/iu.test(text) ? { nextWeek: true } : {}) } : {}),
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
  /^(.*?\b(?:naya|sahi|new|correct)\s+(?:address\s+|pata\s+)?(?:ye|yeh|is)(?:\s+(?:hai|h))?\s*[-:]|address\s+ye[h]?\s+hai|it\s+is|it'?s|its|(my|the)\s+(new\s+|correct\s+|full\s+|complete\s+)?address\s+is|(new|correct|full|complete)\s+address(\s+is)?|address(\s+is)?|please\s+deliver\s+to|deliver\s+to|naya\s+address|sahi\s+address(\s+hai)?|नया पता|सही पता|சரியான முகவரி|புதிய முகவரி)\s*[:,-]?\s*/i;

// [pattern, keep the whole phrase as landmark?]
const LANDMARK_PREFIX: [RegExp, boolean][] = [
  [/^(?:near(?:by)?|landmark\s*(?:is|:)?|लैंडमार्क)\s+(.+)$/i, false],
  [/^((?:opposite|opp\.?|behind|next\s+to|beside|in\s+front\s+of)\s+.+)$/i, true],
];
const LANDMARK_SUFFIX: [RegExp, boolean][] = [
  [/^(.+?)\s+(?:ke\s+paas|ke\s+pass|के\s+पास|அருகில்|அருகே|பக்கத்தில்|பக்கத்துல|பக்கத்துல இருக்கு|கிட்ட|pa[kt]+[ae]th?u?la|kitta|near)$/i, false],
  [/^(.+?\s+(?:ke\s+sa+mne|ke\s+p(?:ee|i)ch+h?[ea]y?|ke\s+bagal(?:\s+me(?:in|i)?)?|பின்னாடி|பின்னால்|பின்புறம்|முன்னாடி|के\s+सामने|के\s+पीछे|எதிரில்|எதிர்ல|ethir(?:e|la|il)))$/i, true],
];
/** "the address is right": they are not sending a new one */
const ADDRESS_IS_RIGHT = /(?:पता|एड्रेस)\s+(?:तो\s+)?(?:बिल्कुल\s+)?(?:सही|ठीक)\s+(?:है|ही)|(?:முகவரி|அட்ரஸ்)\s*(?:எல்லாம்\s*)?(?:சரி(?!யான|\s*இல்ல|யில்ல))/;

const hasCueIn = (s: string) => any(s, ADDRESS_CUE) || s.split(',').filter((x) => /\p{L}/u.test(x)).length > 2;
const hasDigit = (s: string) => /\d/.test(s);
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:।-]+$/g, '').trim();

function findPincode(text: string): { value: string; start: number; end: number } | undefined {
  const kw = PIN_WITH_KEYWORD.exec(text);
  if (kw) return { value: kw[1].replace(/\s/g, ''), start: kw.index, end: kw.index + kw[0].length };
  const bare = [...text.matchAll(BARE_PIN)].pop();
  if (bare && bare.index !== undefined) return { value: bare[0], start: bare.index, end: bare.index + bare[0].length };
  return undefined;
}

/** "500081 not 500085", "500085 galat hai, 500081 sahi": the pincode they mean, when the message names two. */
function correctedPin(text: string): string | undefined {
  const pins = [...text.matchAll(/(?<!\d)\d{6}(?!\d)/g)];
  if (pins.length !== 2 || pins[0]![0] === pins[1]![0]) return undefined;
  const wrong = pins.findIndex((m) =>
    /^\s*(?:is\s+|hai\s+)?(?:wrong|incorrect|galat|nahi|nhi|illa|thappu|ग़?लत|गलत|नहीं|இல்ல|தப்பு|தவறு)/i.test(text.slice(m.index! + 6)) || /\b(?:not|instead\s+of|rather\s+than)\s*$/i.test(text.slice(0, m.index)));
  return wrong < 0 ? undefined : pins[1 - wrong]![0];
}
// "sorry ek 3 zyada lag gaya, 302020": about the pincode, not an address
const PIN_CHATTER = /\b(?:sorry|zyada|extra|typo|mistake|missed|digit|galti|re?h\s+gaya|ch+h?oo?t\s+gaya|lag\s+gaya)\b|गलती|ज़?्?ज्यादा|छूट\s*गय|रह\s*गय|விட்டுப்போ|தப்பா/i;

export function isValidPincodeFormat(pin: string | undefined): boolean {
  return !!pin && /^[1-9]\d{5}$/.test(pin);
}

// The metros, by the first three digits. Only used to avoid printing "Mumbai" beside a Bengaluru pincode.
const METRO: [string, RegExp, RegExp][] = [
  ['Mumbai', /^(?:mumbai|bombay)$/i, /^400/], ['Bengaluru', /^(?:bengaluru|bangalore)$/i, /^560/], ['Delhi', /^(?:new\s+)?delhi$/i, /^110/],
  ['Chennai', /^(?:chennai|madras)$/i, /^600/], ['Hyderabad', /^hyderabad$/i, /^500/], ['Kolkata', /^(?:kolkata|calcutta)$/i, /^700/], ['Pune', /^pune$/i, /^411/],
];
export function cityFor(pin: string | undefined, city: string): string {
  const now = METRO.find(([, name]) => name.test(city.trim()));
  const there = METRO.find(([, , pins]) => pins.test(pin ?? ''));
  return now && there && now !== there ? there[0] : city;
}

/** The answer to "which landmark is nearby?": whatever place they name, without "near" around it. */
export function landmarkAnswer(raw: string): string | undefined {
  const text = clean(normalize(raw).replace(/^(?:it'?s|its|it\s+is|there\s+is|there'?s|we\s+are|ghar|वो|यह)\s+/i, ''));
  if (/^(?:hai|h|yes|iruk+u|irukku|है|இருக்கு)$/i.test(text) || text.length < 3 || text.length > 90 || !/\p{L}{2}/u.test(text)) return undefined;
  return extractLandmark(text) || text;
}
/** "R Mall ke samne", "near the bakery": a landmark said on its own */
export const landmarkOnly = (raw: string) => (/\d{5,}/.test(raw) ? undefined : extractLandmark(clean(normalize(raw))));
export const namesAPlace = (raw: string) =>
  !!extractLandmark(clean(normalize(raw))) ||
  /\b(?:temple|mandir|masjid|mosque|church|school|college|hospital|clinic|bank|atm|park|mall|market|shop|store|dukaa?n|station|stop|stand|pump|gate|chowk|circle|signal|tower|theatre|hotel|kovil|kadai|palli|pallikoodam|aaspathiri)\b|मंदिर|मस्जिद|स्कूल|अस्पताल|बैंक|पार्क|दुकान|चौक|स्टेशन|பள்ளி|ஸ்கூல்|கோவில்|கோயில்|கடை|பேங்க்|வங்கி|ஆஸ்பத்திரி|மருத்துவமனை|பார்க்|ஸ்டாண்ட்|ஸ்டேஷன்|மசூதி|சர்ச்/i.test(normalize(raw));

function extractLandmark(raw: string): string | undefined {
  const seg = raw.replace(/\s+(?:iruk+u|iruk+ku|hai|है|இருக்கு|இருக்கிறது)$/i, '');
  for (const [re, keepWhole] of [...LANDMARK_PREFIX, ...LANDMARK_SUFFIX]) {
    const m = seg.match(re);
    if (m) return clean(keepWhole ? m[0] : m[1]);
  }
  return undefined;
}

// One line of an address, sent on its own: "Lake View Towers", "Hill Road", "gali no 3", "makan no 14".
const DOOR = /^(?:(?:flat|house|room|door|plot|shop|h|d|makan|makaan|ghar|kamra|veedu)\b\.?|फ्लैट|मकान|घर|कमरा|வீடு|பிளாட்|ஃபிளாட்)\s*(?:(?:no|number|num)\b\.?|नंबर|न\.|எண்)?\s*[-:#]?\s*[a-z]?[-/ ]?\d|^#?\s*(?:[a-z][-/ ]?)?\d{1,4}(?:[-/]\d{1,4})?[a-z]?$/iu;
const NUMBERED = /^(?:sector|block|phase|floor|gali|lane|street|road|cross|ward|wing|tower|building|सेक्टर|गली|ब्लॉक|தெரு)\s*(?:(?:no|number)\b\.?|नंबर|எண்)?\s*[-:#]?\s*[a-z]?-?\d{1,3}[a-z]?$|^\d{1,2}(?:st|nd|rd|th)\s+(?:floor|cross|main|street|block|phase|lane)$/iu;
const PLACE_END = /(?:\s(?:roa?d|street|lane|marg|gali|nagar|colony|apartments?|appartments?|apts?|towers?|heights|residency|residences?|enclave|villas?|society|complex|bh?avan|bhawan|niwas|nivas|vihar|puram?|layout|extension|chawl|mohalla|building|house|hostel|pg|plaza|gardens?|estate|east|west|north|south)|\s(?:रोड|मार्ग|गली|नगर|कॉलोनी|अपार्टमेंट|सोसाइटी|भवन|निवास|विहार|मोहल्ला)|\s(?:தெரு|நகர்|சாலை|ரோடு|காலனி|அபார்ட்மெண்ட்|டவர்ஸ்|இல்லம்))$/iu;
// a sentence that happens to mention a road or a building is not a line of the address
const SENTENCE = /(?<![\p{L}\p{M}])(?:i|i'?m|am|is|are|was|my|me|we|you|he|she|it|the|this|that|a|on|at|in|to|from|for|and|or|but|not|no|don'?t|why|what|where|when|who|how|please|pls|call|send|deliver|come|came|go|going|want|need|wrong|change|old|new|driver|courier|guy|boy|same|wait|main|mein|mera|meri|mere|hai|hoon|hu|tha|thi|nahi|mat|aap|kyu|kyun|kya|kaha|kahan|kab|bhai|bhejo|aana|aao|karo|galat|purana|है|हूँ|था|नहीं|मेरा|मैं|क्या|गलत|பழைய|தப்பு|இல்ல\S*|என்ன|வேண்டா\S*)(?![\p{L}\p{M}])/iu;

export function addressPiece(raw: string): string | undefined {
  const s = clean(normalize(raw));
  if (!s || s.length > 60 || s.split(' ').length > 6 || /[?₹%,]|\d{5,}/.test(s) || extractLandmark(s)) return undefined;
  if (DOOR.test(s) || NUMBERED.test(s)) return SENTENCE.test(s.replace(/\bno\b\.?/i, '')) ? undefined : s;
  return PLACE_END.test(s) && !SENTENCE.test(s) ? s : undefined;
}

const partKind = (s: string): string | undefined =>
  DOOR.test(s) ? 'door' : (/^(sector|block|phase|floor|wing|ward)\b/i.exec(s)?.[1] ?? /\b(road|street|lane|gali|nagar|colony|sector|floor)$/i.exec(s)?.[1] ?? /^(gali|lane|street|road)\b/i.exec(s)?.[1])?.toLowerCase();
export const doorOnly = (line: string) => !line.includes(',') && DOOR.test(line) && !/\d\S*\s+\S/.test(line);

/** Add what they just sent to the lines we already have. The same kind of line sent again ("flat 10" after "flat 9") corrects it. */
export function joinLine(before: string | undefined, sent: string): string {
  const now = sent.replace(/^(?:sorry|actually|i\s+mean|no|nahi)[\s,]+(?=.*\d)/i, '').trim() || sent;
  if (!before) return now;
  const old = before.split(',').map(clean).filter(Boolean);
  const add = now.split(',').map(clean).filter(Boolean);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (add.length > 1) {
    // several lines at once are the address written out again, unless they only continue it
    const continues = !add.some((x) => partKind(x) === 'door' || old.some((o) => same(o, x))) && (!add.some(hasDigit) || old.every((o) => partKind(o) === 'door' || !hasDigit(o)));
    return continues ? [...old, ...add].join(', ') : now;
  }
  const one = add[0] ?? now;
  if (old.some((o) => same(o, one))) return before;
  const kind = partKind(one);
  const at = kind ? old.findIndex((o) => partKind(o) === kind) : -1;
  if (at >= 0) return old.map((o, i) => (i === at ? one : o)).join(', ');
  return (kind === 'door' ? [one, ...old] : [...old, one]).join(', ');
}

/** Pull line1 / landmark / pincode out of a free-text address message. Undefined when it isn't one. */
export function parseAddress(raw: string): AddressParse | undefined {
  const text = normalize(raw).replace(/\s*\n+\s*/g, ', ').replace(/([:,])\s*,/g, '$1').replace(/\b(landmark|लैंडमार्क)\s*[:-]\s*/gi, '$1 ')
    .replace(/\b(?:mere|papa|mummy|bhai|unke|hamare)\s+ke?\s*paas\s+(?=cash|paise|paisa)/gi, '');
  const meant = correctedPin(text);
  if (meant) {
    // "Flat 12, Lake View, Pune, near the bakery. PIN is not 411001, it is 411002" carries the address as well
    const rest = parseAddress(text.split(/(?<=[.।!?])\s+/).filter((s) => !/\d{6}/.test(s)).join(' '));
    return { ...(rest ?? {}), pincode: meant };
  }
  const pin = findPincode(text);
  if (!pin && !hasDigit(text) && ADDRESS_IS_RIGHT.test(text)) return undefined;
  const hasCue = any(text, ADDRESS_CUE);
  if (!pin && !hasCue) return undefined;

  // "... 400080. aur budhwar shaam ko bhejna": what follows the pincode is the day, not the address
  const after = pin ? text.slice(pin.end) : '';
  const aboutTheDay = (s: string) => !any(s, ADDRESS_CUE) && !extractLandmark(clean(s)) && (SLOTS.some((x) => any(s, SLOT_PATTERNS[x])) || DAY_PATTERNS.some(([, r]) => any(s, r)) || WEEKDAYS.some(([, r]) => r.test(s)));
  const kept = after.split(/(?<=[,.;।])/).filter((s) => !aboutTheDay(s)).join('');
  const body = pin ? `${text.slice(0, pin.start)}, ${kept}` : text;
  if (pin && PIN_CHATTER.test(body) && !hasCueIn(body)) return { pincode: pin.value };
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
