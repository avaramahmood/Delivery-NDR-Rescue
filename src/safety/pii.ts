// PII masking for anything that leaves our server (LLM prompts) or lands in logs.
// Legal requirement from the brief: no customer phone numbers or addresses in third-party AI logs.
// Silent failure: a new PII shape (e.g. a landline, an Aadhaar number) passing through unmasked.
// Defence in depth: every digit run of 3+ is masked, and the engine never calls the LLM for
// messages that look like addresses (those are parsed locally by nlu.ts).
import { createHash } from 'node:crypto';

const PHONE = /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{9}(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const PINCODE = /(?<!\d)[1-9]\d{5}(?!\d)/g;
const DIGITS = /\d{3,}/g;

const PLACE = 'villas?|apartments?|apts?|residency|enclave|heights|society|tower|road|rd|street|marg|nagar|colony|layout|sector|gali|mohalla|chowk|bazaar|vihar|puram';
const W = "[\\p{L}\\p{M}\\p{N}'.]+";
// "Rose Villa", "MG Road", "behind Shiv Mandir": addresses often carry no number at all
const PLACE_LATIN = new RegExp(`(?:${W}\\s+){1,2}(?:${PLACE})(?![\\p{L}])`, 'giu');
const PLACE_INDIC = new RegExp(`(?:${W}\\s+){1,2}(?:विला|अपार्टमेंट|रोड|मार्ग|नगर|कॉलोनी|गली|मोहल्ला|चौक|தெரு|நகர்|சாலை|ரோடு)(?![\\p{L}\\p{M}])`, 'gu');
const LANDMARK = new RegExp(`(?<![\\p{L}])(?:near|behind|opposite|opp|next to|beside)\\s+${W}(?:\\s+${W})?`, 'giu');
const LANDMARK_AFTER = new RegExp(`(?:${W}\\s+){1,2}(?:ke\\s+(?:paas|saamne|peeche)|के\\s+(?:पास|सामने|पीछे)|அருகில்|எதிரில்)`, 'giu');
const SAID_NAME = new RegExp(`((?:ask\\s+for|my\\s+name\\s+is|mera\\s+naam|मेरा नाम|என் பெயர்)\\s+)${W}`, 'giu');

/** Cheap gate: anything that smells like an address stays on our server and is never sent to an LLM. */
export function looksLikeAddress(text: string): boolean {
  return [PLACE_LATIN, PLACE_INDIC, LANDMARK, LANDMARK_AFTER, PINCODE].some((re) => text.search(re) >= 0);
}

export type KnownPii = { name?: string; phone?: string; line1?: string };

export function maskPii(text: string, known: KnownPii = {}): string {
  let out = text;
  if (known.line1 && known.line1.length > 3) out = out.split(known.line1).join('[ADDRESS]');
  out = out.replace(EMAIL, '[EMAIL]').replace(PHONE, '[PHONE]').replace(PINCODE, '[PINCODE]').replace(DIGITS, '[NUM]');
  for (const re of [PLACE_LATIN, PLACE_INDIC, LANDMARK, LANDMARK_AFTER]) out = out.replace(re, '[ADDRESS]');
  out = out.replace(SAID_NAME, '$1[NAME]');
  for (const part of (known.name ?? '').split(/\s+/).filter((p) => p.length >= 3)) {
    out = out.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[NAME]');
  }
  return out;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `${'*'.repeat(Math.max(digits.length - 4, 0))}${digits.slice(-4)}` : '****';
}

export function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Lighter masking for logs: phones, emails and pincodes, but AWBs and IDs stay readable for debugging. */
export function maskForLog(text: string): string {
  return text.replace(EMAIL, '[EMAIL]').replace(PHONE, '[PHONE]').replace(PINCODE, '[PINCODE]');
}

const PII_KEYS = new Set(['phone', 'name', 'customer_name', 'line1', 'landmark', 'address', 'email', 'tms_api_key', 'tenant_key', 'authorization']);

/** Deep copy with PII fields replaced and PII patterns masked inside every string. */
export function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[DEPTH]';
  if (typeof value === 'string') return maskForLog(value);
  if (Array.isArray(value)) return value.map((v) => redactForLog(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = PII_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactForLog(v, depth + 1);
    return out;
  }
  return value;
}
