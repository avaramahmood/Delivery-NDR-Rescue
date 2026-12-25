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

// Tamil typed in Latin letters. We answer in Tamil script.
const TANGLISH = /\b(naalaiku|nalaiku|innaiku|innaikku|inniku|vaanga|venam|vendam|mudiyathu|mudiyadhu|kaalaiyila|kaalaila|mathiyam|maalaiyila|illa|seri|aamaam|epdi|enna|sollunga|irukken)\b/i;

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
  if (TANGLISH.test(text)) return 'ta';
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const hits = words.filter((w) => HINGLISH_WORDS.has(w)).length;
  if (hits >= 1) return 'hinglish';
  const english = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  if (fallback !== 'en' && english < 2 && english < words.length / 2) return fallback === 'hi' ? 'hinglish' : fallback;
  // "Yes, correct" style replies in a Hinglish conversation stay Hinglish
  if (words.length <= 3 && fallback === 'hinglish') return fallback;
  return 'en';
}
