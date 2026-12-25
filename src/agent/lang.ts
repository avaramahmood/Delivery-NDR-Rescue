export type Lang = 'en' | 'hi' | 'hinglish' | 'ta';
export const LANGS: Lang[] = ['en', 'hi', 'hinglish', 'ta'];

const TAMIL = /[஀-௿]/;
const DEVANAGARI = /[ऀ-ॿ]/;

// Roman-script Hindi markers. Words that are also common English words ("do", "main", "to") are left out.
const HINGLISH_WORDS = new Set([
  'hai', 'hain', 'nahi', 'nahin', 'kal', 'parso', 'parson', 'subah', 'subha', 'shaam', 'sham', 'dopahar',
  'karo', 'karna', 'kya', 'haan', 'haa', 'chahiye', 'galat', 'theek', 'thik', 'bhej', 'bhejo', 'ghar', 'mein',
  'aaj', 'abhi', 'lunga', 'lungi', 'toh', 'hoon', 'sahi', 'paas', 'tha', 'thi', 'kyun', 'baar', 'dijiye',
  'kijiye', 'jao', 'aao', 'aana', 'wapas', 'vapas', 'pagal', 'bekaar', 'bekar', 'dimaag', 'khao', 'maine',
  'din', 'hu', 'hun', 'ho', 'bahar', 'nhi', 'mujhe', 'mera', 'meri', 'mere', 'aap', 'raha', 'rahi', 'rahe', 'wala', 'wale', 'karke', 'baad', 'yaar', 'arre',
  'kar', 'kiya', 'tum', 'log', 'pehle', 'phir', 'karta', 'karti', 'kaun', 'jeeta', 'ji', 'bhai', 'paise', 'paisa',
]);

// Tamil typed in Latin letters. We answer in Tamil script. Spelling is free-form, so common words are listed as
// patterns with their usual variants, and Tamil verb endings catch the rest.
const TANGLISH_WORD = new RegExp(
  '^(?:' +
    [
      // time
      'na+la+i+k*u*', 'nala+i+ku', 'in+a*i+k+u', 'in+ik+u', 'ne+th+u', 'ka+la+i*la*', 'ka+laiyila', 'ma+laiyila', 'mathiyam', 'madh?iyam', 'sa+y[ao]n?ga+lam', 'ma[rn]u?na+l', 'na+l', 'ki[zl]h?ama?i', 'thinga[ln]', 'sev+a+i', 'pudhan', 'viya[zl]han', 'vel+i', 'ni[mn]isham', 'ipp?o+', 'epp?o+', 'ap+[ou]ram?', 'apram', 'munnadi\\w*', 'neram', 'ma+sam', 'manik+u',
      // yes, no, want
      'a+ma+(?:nga|m)?', 'sa*ri+nga', 'seri(?:nga)?', 'il+a+(?:i|nga|inga)?', 'il+e', 've+n[dt]*a+m', 've+n[ud]*m', 'theva[iy]\\w*', 'mudiy\\w+', 'mudiuma?', 'ka+lam', 'edu(?:k+\\w*|th\\w*)', 'dhan', 'kedacha+', 'aagu\\w*', 'aagi\\w*', 'pogala', 'poven', 'tharen', 'loosu', 'mut+al', 'ma[ta]+hi', 'mat+um', 'thirut+u', 'entha', 'ithu', 'ethirla', 'pakathula', 'thappana', 'o+kva', 'kandip+a',
      // people and things
      'na+n(?:e|ga)?', 'neenga', 'enn?ak+u', 'enn?oda', 'unga(?:l\\w*)?', 'yar+a*u*m*', 'ya+r\\w*', 'v[ei]+t+(?:u|la|uk+u)', 'v[ei]+du', 'pa[kt]+athu\\w*', 'pakkathula', 'kovil', 'ma+di', 'panam', 'ka+su', 'kaila', 'porul', 'mugavari', 'oru', 'ren?du', 'andha', 'indha', 'idhu', 'adhu', 'adhe', 'vera', 'innum', 'konjam', 'romba', 'thap+[ua]', 'pudhu', 'kitta', 'mela', 'pola', 'dhaan',
      // questions and manners
      'enn?a', 'enga', 'ep+[ai]di', 'evl?o+', 'evalavu', 'ethana', 'endha', 'edhu\\w*', 'yen', 'nandri', 'vanak+am', 'an+a', 'ak+a', 'inime', 'ini', 'thirumba', 'thirupi', 'seek+ira*m',
      // verbs by ending: irukken, vaanga, sollunga, anupidunga, vandhuduchu, maaritten...
      'iru(?:k|n)\\w*', 'va+(?:nga|ngo|ru\\w*|ralam)', 'van(?:dh|th)\\w*', 'varu(?:m|v\\w+)', 'varal+a', 'varala*m', 'so+l+\\w*', 'pan+(?:unga|ala*|ren|a|i\\w*|ra\\w*|ad\\w*)', 'anup+\\w+', 'kudu\\w*', 'pesa\\w*', 'theri\\w+', 'puri(?:yala|la|yudhu|yuthu)', 'ka[tl]+i(?:ten|t+en|chu)', 'po(?:dunga|ittu|chu|nga)', '(?:so+l|pan|anup|po[dt]|kod|nil|ve[ck]h?|edu|pesa|paru|ke+l|ma+[tr]h?|eduth|ta+r|th[ae]+r|vi[dt]|a+ku|varu)\\w*(?:unga|inga)', '\\w{2,}(?:pasanga|maten\\w*|matran|t+en|duchu|dhuchu|nuchu|lama+|kanum|adh?een?ga|athinga|adhinga|reenga)',
    ].join('|') +
    ')$',
  'i',
);
// spelled like Tamil, but Hindi, English or a place name
const NOT_TANGLISH = new Set(['yen', 'often', 'kitten', 'written', 'rotten', 'batten', 'gotten', 'bitten', 'tighten', 'velli', 'mela', 'dhan', 'oru', 'ini', 'anna', 'madi', 'ungal', 'illa']);

// Leaving a Hinglish, Hindi or Tanglish chat for English needs real English words, not just a message we have no markers for.
const ENGLISH_WORDS = new Set([
  'the', 'is', 'are', 'was', 'i', 'my', 'you', 'your', 'it', 'this', 'that', 'please', 'want', 'can', 'will', 'not', 'have', 'with', 'for', 'and', 'but',
  'what', 'when', 'where', 'why', 'how', 'who', 'deliver', 'tomorrow', 'today', 'send', 'come', 'after', 'before', 'they', 'me', 'at', 'in', 'on', 'of',
]);

const SHORT_NEUTRAL = /^[\s\W]*(ok|okay|k|yes|yeah|yep|no|stop|thanks|thank you|done|correct|sure|fine)[\s\W]*$/i;

/** Detect the language of one customer message; fall back to the conversation's language when unclear. */
export function detectLanguage(text: string, fallback: Lang): Lang {
  if (TAMIL.test(text)) return 'ta';
  if (DEVANAGARI.test(text)) return 'hi';
  if (!/[a-z]/i.test(text) || SHORT_NEUTRAL.test(text)) return fallback;
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const hits = words.filter((w) => HINGLISH_WORDS.has(w)).length;
  const tamil = words.filter((w) => TANGLISH_WORD.test(w));
  const clear = tamil.filter((w) => !NOT_TANGLISH.has(w) && !HINGLISH_WORDS.has(w)).length;
  if (clear > hits || (clear > 0 && tamil.length > hits) || (fallback === 'ta' && tamil.length > hits)) return 'ta';
  if (hits >= 1) return 'hinglish';
  const english = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  if (fallback !== 'en' && english < 2 && english < words.length / 2) return fallback === 'hi' ? 'hinglish' : fallback;
  // "Yes, correct" style replies in a Hinglish conversation stay Hinglish
  if (words.length <= 3 && fallback === 'hinglish') return fallback;
  return 'en';
}
