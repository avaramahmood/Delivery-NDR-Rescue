// Outbound voice calls (bonus: "call customers who don't reply"), over Twilio Programmable Voice.
// The call is a short menu in the customer's language: keypad 1/2 for tomorrow morning/evening,
// 3 to pay online, 9 to stop, or just say when. Every answer goes through the same engine as chat
// (read-back, "press 1 to confirm", idempotent TMS write), so voice adds a channel, not a new risk.
// Webhook URLs carry an HMAC token per conversation, and the Twilio signature is required once an auth token is set.
// Silent failure: Twilio trial accounts can only call verified numbers, and sandbox customer numbers are
// fake, so VOICE_TEST_NUMBER redirects every call to a verified phone. Without it, production would call
// the real number, which is fetched from the TMS at call time (we never store raw phone numbers).
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Conversation } from '../store.ts';
import type { Lang } from '../agent/lang.ts';
import type { VoiceDialer } from '../agent/engine.ts';

export type TwilioConfig = {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  testNumber?: string;
  publicUrl: string;
  secret: string;
};

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Voice settings per language: TTS language + voice, and speech-recognition language. */
export const VOICE_LANG: Record<Lang, { say: string; voice: string; listen: string }> = {
  en: { say: 'en-IN', voice: 'Polly.Aditi', listen: 'en-IN' },
  hinglish: { say: 'hi-IN', voice: 'Polly.Aditi', listen: 'en-IN' },
  hi: { say: 'hi-IN', voice: 'Polly.Aditi', listen: 'hi-IN' },
  ta: { say: 'ta-IN', voice: 'Google.ta-IN-Standard-A', listen: 'ta-IN' },
};

const MENU: Record<Lang, string> = {
  en: 'Hello, this is Dellivery about your {brand} order. We could not deliver it. Press 1 for delivery tomorrow morning. Press 2 for tomorrow evening. Press 3 to pay online. Press 9 to stop calls. Or just tell us when to come.',
  hinglish: 'Namaste, Dellivery se baat kar rahe hain, aapke {brand} order ke baare mein. Delivery nahi ho payi. Kal subah ke liye 1 dabayein. Kal shaam ke liye 2. Online payment ke liye 3. Call band karne ke liye 9. Ya bataiye kab aayein.',
  hi: 'नमस्ते, Dellivery से आपके {brand} ऑर्डर के बारे में बात कर रहे हैं। डिलीवरी नहीं हो पाई। कल सुबह के लिए 1 दबाइए। कल शाम के लिए 2। ऑनलाइन भुगतान के लिए 3। कॉल बंद करने के लिए 9। या बताइए कब आएँ।',
  ta: 'வணக்கம், உங்கள் {brand} ஆர்டர் பற்றி Dellivery-யிலிருந்து அழைக்கிறோம். டெலிவரி செய்ய முடியவில்லை. நாளை காலைக்கு 1 அழுத்துங்கள். நாளை மாலைக்கு 2. ஆன்லைனில் செலுத்த 3. அழைப்புகளை நிறுத்த 9. அல்லது எப்போது வரலாம் என்று சொல்லுங்கள்.',
};
// a menu of days can't fix a wrong address
const MENU_ADDRESS: Record<Lang, string> = {
  en: "Hello, this is Dellivery about your {brand} order. We could not find your address. Please send your full address with the pincode in the chat. Press 5 if you want our team to call you. Press 9 to stop calls.",
  hinglish: 'Namaste, Dellivery se baat kar rahe hain, aapke {brand} order ke baare mein. Aapka address nahi mila. Kripya chat mein pincode ke saath poora address bhejein. Agar hamari team ka call chahiye toh 5 dabayein. Call band karne ke liye 9.',
  hi: 'नमस्ते, Dellivery से आपके {brand} ऑर्डर के बारे में बात कर रहे हैं। आपका पता नहीं मिला। कृपया चैट में पिनकोड के साथ पूरा पता भेजिए। अगर हमारी टीम का कॉल चाहिए तो 5 दबाइए। कॉल बंद करने के लिए 9।',
  ta: 'வணக்கம், உங்கள் {brand} ஆர்டர் பற்றி Dellivery-யிலிருந்து அழைக்கிறோம். உங்கள் முகவரி கிடைக்கவில்லை. பின்கோடுடன் முழு முகவரியை சாட்டில் அனுப்புங்கள். எங்கள் குழு அழைக்க வேண்டுமானால் 5 அழுத்துங்கள். அழைப்புகளை நிறுத்த 9.',
};
const CONFIRM_PROMPT: Record<Lang, string> = {
  en: 'Press 1 to confirm, or 2 to change.',
  hinglish: 'Confirm karne ke liye 1 dabayein, badalne ke liye 2.',
  hi: 'पुष्टि के लिए 1 दबाइए, बदलने के लिए 2।',
  ta: 'உறுதிசெய்ய 1, மாற்ற 2 அழுத்துங்கள்.',
};
const GOODBYE: Record<Lang, string> = {
  en: 'Thank you. Goodbye.',
  hinglish: 'Dhanyavaad. Namaste.',
  hi: 'धन्यवाद। नमस्ते।',
  ta: 'நன்றி. வணக்கம்.',
};
const MENU_DIGITS: Record<Lang, Record<string, string>> = {
  en: { '1': 'tomorrow morning', '2': 'tomorrow evening', '3': 'pay online', '9': 'STOP' },
  hinglish: { '1': 'kal subah', '2': 'kal shaam', '3': 'online pay karunga', '9': 'STOP' },
  hi: { '1': 'कल सुबह', '2': 'कल शाम', '3': 'ऑनलाइन भुगतान', '9': 'STOP' },
  ta: { '1': 'நாளை காலை', '2': 'நாளை மாலை', '3': 'ஆன்லைனில் செலுத்துகிறேன்', '9': 'STOP' },
};
const CONFIRM_DIGITS: Record<Lang, Record<string, string>> = {
  en: { '1': 'yes', '2': 'no' },
  hinglish: { '1': 'haan', '2': 'nahi' },
  hi: { '1': 'हाँ', '2': 'नहीं' },
  ta: { '1': 'ஆம்', '2': 'இல்லை' },
};

/** Keypad press -> the customer message it stands for, in their language. */
export function digitsToText(lang: Lang, digits: string, state: string): string | null {
  const d = digits.trim().slice(0, 1);
  const table = state === 'awaiting_confirm' ? CONFIRM_DIGITS[lang] : MENU_DIGITS[lang];
  return table[d] ?? (d === '9' ? 'STOP' : d === '5' ? 'call me' : null);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const say = (lang: Lang, text: string) => `<Say language="${VOICE_LANG[lang].say}" voice="${VOICE_LANG[lang].voice}">${esc(text)}</Say>`;
const gather = (lang: Lang, action: string, inner: string) =>
  `<Gather input="dtmf speech" numDigits="1" timeout="6" speechTimeout="auto" language="${VOICE_LANG[lang].listen}" action="${esc(action)}" method="POST">${inner}</Gather>`;
const wrap = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

export function menuText(lang: Lang, vars: { brand: string; reason?: string; prepaid?: boolean }): string {
  const menu = (vars.reason === 'ADDRESS_ISSUE' ? MENU_ADDRESS : MENU)[lang];
  // nothing to pay online on an order that is already prepaid
  return (vars.prepaid ? menu.split(/(?<=[.।])\s+/).filter((s) => !s.includes('3')).join(' ') : menu).replace('{brand}', vars.brand);
}
/** Keys that mean something right now, for the call inside the page. */
export const keysFor = (state: string, reason: string, prepaid: boolean): string[] =>
  state === 'awaiting_confirm' ? ['1', '2', '5'] : reason === 'ADDRESS_ISSUE' ? ['5', '9'] : ['1', '2', ...(prepaid ? [] : ['3']), '5', '9'];
export const confirmPrompt = (lang: Lang): string => CONFIRM_PROMPT[lang];
export const goodbyeText = (lang: Lang): string => GOODBYE[lang];

export function menuTwiml(lang: Lang, vars: { brand: string; reason?: string }, gatherUrl: string): string {
  const prompt = menuText(lang, vars);
  return wrap(gather(lang, gatherUrl, say(lang, prompt)) + say(lang, GOODBYE[lang]));
}

export function replyTwiml(lang: Lang, replies: string[], opts: { gatherUrl?: string; confirm?: boolean; menu?: boolean }): string {
  // drop URLs and emoji from spoken text; the chat keeps the full version
  const spoken = replies.map((r) => r.replace(/https?:\/\/\S+/g, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim()).filter(Boolean);
  const talk = spoken.map((r) => say(lang, r)).join('');
  if (opts.gatherUrl && opts.confirm) return wrap(talk + gather(lang, opts.gatherUrl, say(lang, CONFIRM_PROMPT[lang])) + say(lang, GOODBYE[lang]));
  if (opts.gatherUrl && opts.menu) return wrap(talk + gather(lang, opts.gatherUrl, say(lang, MENU[lang].split('. ').slice(2).join('. '))) + say(lang, GOODBYE[lang]));
  return wrap(talk + say(lang, GOODBYE[lang]) + '<Hangup/>');
}

export function hangupTwiml(lang: Lang): string {
  return wrap(say(lang, GOODBYE[lang]) + '<Hangup/>');
}

/** Per-conversation webhook token (the URL itself is the credential Twilio presents). */
export function voiceToken(secret: string, convId: string): string {
  return createHmac('sha256', secret).update(`voice:${convId}`).digest('base64url').slice(0, 24);
}

export function checkVoiceToken(secret: string, convId: string, token: string | undefined): boolean {
  if (!token) return false;
  const want = voiceToken(secret, convId);
  return want.length === token.length && timingSafeEqual(Buffer.from(want), Buffer.from(token));
}

/** Twilio's request signature: base64(HMAC-SHA1(authToken, url + sorted(key+value))). */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha1', authToken).update(data).digest('base64');
}

export class TwilioDialer implements VoiceDialer {
  readonly kind = 'phone' as const;
  private readonly cfg: TwilioConfig;
  private readonly getPhone: (conv: Conversation) => Promise<string | null>;
  private readonly fetchImpl: FetchLike;

  constructor(cfg: TwilioConfig, deps: { getPhone: (conv: Conversation) => Promise<string | null>; fetchImpl?: FetchLike }) {
    this.cfg = cfg;
    this.getPhone = deps.getPhone;
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  static fromEnv(env: NodeJS.ProcessEnv, publicUrl: string, secret: string, getPhone: (conv: Conversation) => Promise<string | null>): TwilioDialer | null {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, VOICE_TEST_NUMBER } = env;
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER || !publicUrl) return null;
    return new TwilioDialer(
      { accountSid: TWILIO_ACCOUNT_SID, authToken: TWILIO_AUTH_TOKEN, fromNumber: TWILIO_FROM_NUMBER, testNumber: VOICE_TEST_NUMBER || undefined, publicUrl, secret },
      { getPhone },
    );
  }

  get authToken(): string {
    return this.cfg.authToken;
  }

  async call(conv: Conversation, _lang: Lang): Promise<boolean> {
    const to = this.cfg.testNumber || (await this.getPhone(conv));
    if (!to) return false;
    const url = `${this.cfg.publicUrl}/api/voice/twiml?c=${encodeURIComponent(conv.id)}&t=${voiceToken(this.cfg.secret, conv.id)}`;
    const res = await this.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${this.cfg.accountSid}/Calls.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.accountSid}:${this.cfg.authToken}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: this.cfg.fromNumber, Url: url, Method: 'POST' }).toString(),
    });
    return res.ok;
  }
}
