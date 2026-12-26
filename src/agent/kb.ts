// Grounded policy answers with hybrid retrieval and abstention.
// Two signals, fused: BM25 over words (exact vocabulary) and character-trigram Dice similarity
// (robust to Hinglish spelling drift: "kitne paise dene padenge" vs "kitne paise dene honge").
// The answer is returned verbatim from config/policies.json, never generated. Below the threshold,
// or when two entries are too close to call, it abstains and the agent asks or hands to a human.
// Silent failure: a confident match on the wrong entry. The margin rule and the fixed answers
// limit the damage to an irrelevant (but true) policy statement, never a false promise.
import { readFileSync } from 'node:fs';
import type { Lang } from './lang.ts';
import { normalize } from './nlu.ts';

type Entry = { id: string; phrases: Record<Lang, string[]>; answer: Record<Lang, string> };
type Doc = { entry: Entry; tokens: string[]; grams: Set<string> };

const STOP = new Set([
  'is', 'the', 'a', 'an', 'this', 'that', 'do', 'i', 'to', 'you', 'me', 'my', 'of', 'for', 'it', 'are', 'can', 'what', 'will',
  'be', 'there', 'in', 'on', 'or', 'and', 'how', 'kya', 'hai', 'ye', 'yeh', 'ho', 'ko', 'ka', 'ki', 'ke', 'se', 'mein', 'hain',
  'क्या', 'है', 'यह', 'को', 'का', 'की', 'के', 'से', 'में', 'हैं', 'इது', 'இது', 'என்ன',
]);

export const KB_THRESHOLD = 0.45;
const KB_MARGIN = 0.05;
const K1 = 1.2;
const B = 0.75;

function tokens(text: string): string[] {
  return (normalize(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((t) => !STOP.has(t));
}

function trigrams(text: string): Set<string> {
  const chars = Array.from(` ${normalize(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `);
  const out = new Set<string>();
  for (let i = 0; i + 3 <= chars.length; i++) out.add(chars.slice(i, i + 3).join(''));
  return out;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return (2 * inter) / (a.size + b.size);
}

export type KbHit = { id: string; text: string; score: number };

export class PolicyKb {
  private readonly docs: Doc[];
  private readonly df = new Map<string, number>();
  private readonly avgdl: number;

  constructor(entries: Entry[]) {
    this.docs = entries.flatMap((entry) =>
      Object.values(entry.phrases)
        .flat()
        .map((p) => ({ entry, tokens: tokens(p), grams: trigrams(p) })),
    );
    for (const d of this.docs) for (const t of new Set(d.tokens)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.avgdl = this.docs.reduce((s, d) => s + d.tokens.length, 0) / Math.max(this.docs.length, 1);
  }

  static load(path = new URL('../../config/policies.json', import.meta.url)): PolicyKb {
    return new PolicyKb(JSON.parse(readFileSync(path, 'utf8')).entries as Entry[]);
  }

  private bm25(q: string[], d: Doc): number {
    const n = this.docs.length;
    let score = 0;
    for (const t of new Set(q)) {
      const tf = d.tokens.filter((x) => x === t).length;
      if (!tf) continue;
      const df = this.df.get(t) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.tokens.length) / this.avgdl));
    }
    return score;
  }

  /** The fixed answer to a question the rules already recognised. */
  byId(id: string, lang: Lang, vars: Record<string, string | number> = {}): string | null {
    const entry = this.docs.find((d) => d.entry.id === id)?.entry;
    return entry ? (entry.answer[lang] ?? entry.answer.en).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) : null;
  }

  /** Best grounded answer, or null to abstain. */
  answer(text: string, lang: Lang, vars: Record<string, string | number> = {}): KbHit | null {
    const q = tokens(text);
    const g = trigrams(text);
    const best = new Map<string, number>();
    for (const d of this.docs) {
      const lexical = this.bm25(q, d);
      const fused = 0.5 * (lexical / (lexical + 2)) + 0.5 * dice(g, d.grams);
      if (fused > (best.get(d.entry.id) ?? 0)) best.set(d.entry.id, fused);
    }
    const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
    const [top, second] = ranked;
    if (!top || top[1] < KB_THRESHOLD) return null;
    if (second && top[1] - second[1] < KB_MARGIN) return null;
    const entry = this.docs.find((d) => d.entry.id === top[0])!.entry;
    const template = entry.answer[lang] ?? entry.answer.en;
    return { id: entry.id, score: Number(top[1].toFixed(3)), text: template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) };
  }
}
