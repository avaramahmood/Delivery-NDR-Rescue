// Our own trained reader: a small MuRIL student (43 situations; English, Hindi, Hinglish, Tamil, Tanglish).
// It only says what a message means. Rules own STOP, dates and pincodes; the engine owns every reply and write.
// Runs inside this process, so customer text never leaves the server. If the model files or the runtime are
// missing, load() returns null and the agent falls back to the rules and the small n-gram model.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../obs.ts';

export type Reading = { intent: string; confidence: number; ranked: Array<[string, number]> };

type Meta = { labels: string[]; emoji?: Record<string, string>; validation?: number };
type TokenizerFile = { model: { vocab: Record<string, number>; max_input_chars_per_word?: number } };
type Tensor = { data: Float32Array | number[] };
type Session = { inputNames: string[]; outputNames: string[]; run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>> };
type Ort = {
  Tensor: new (type: 'int64', data: BigInt64Array, dims: number[]) => unknown;
  InferenceSession: { create(path: string, options: Record<string, unknown>): Promise<Session> };
};

const MAX_TOKENS = 64;
const CACHE_SIZE = 500;

const isCjk = (c: number) => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x2fa1f);
const SPACE = /\s/u;
const CONTROL = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}]/u;
const PUNCTUATION = /[\p{P}!-/:-@[-`{-~]/u;

/** BERT WordPiece, matching the Hugging Face tokenizer the model was trained with (cased, accents kept). */
export class WordPiece {
  private readonly vocab: Map<string, number>;
  private readonly maxChars: number;
  private readonly unk: number;
  private readonly cls: number;
  private readonly sep: number;

  constructor(file: TokenizerFile) {
    this.vocab = new Map(Object.entries(file.model.vocab));
    this.maxChars = file.model.max_input_chars_per_word ?? 100;
    const id = (t: string) => {
      const v = this.vocab.get(t);
      if (v === undefined) throw new Error(`tokenizer has no ${t}`);
      return v;
    };
    [this.unk, this.cls, this.sep] = [id('[UNK]'), id('[CLS]'), id('[SEP]')];
  }

  private words(text: string): string[] {
    const out: string[] = [];
    let word = '';
    const end = () => {
      if (word) out.push(word);
      word = '';
    };
    for (const ch of text) {
      const code = ch.codePointAt(0)!;
      if (SPACE.test(ch)) end();
      else if (code === 0 || code === 0xfffd || CONTROL.test(ch)) continue;
      else if (PUNCTUATION.test(ch) || isCjk(code)) {
        end();
        out.push(ch);
      } else word += ch;
    }
    end();
    return out;
  }

  encode(text: string): number[] {
    const ids = [this.cls];
    for (const word of this.words(text)) {
      const chars = [...word];
      if (chars.length > this.maxChars) {
        ids.push(this.unk);
        continue;
      }
      const pieces: number[] = [];
      for (let start = 0; start < chars.length; ) {
        let end = chars.length;
        let found: number | undefined;
        for (; end > start; end--) {
          found = this.vocab.get((start ? '##' : '') + chars.slice(start, end).join(''));
          if (found !== undefined) break;
        }
        if (found === undefined) {
          pieces.length = 0;
          pieces.push(this.unk);
          break;
        }
        pieces.push(found);
        start = end;
      }
      ids.push(...pieces);
    }
    ids.push(this.sep);
    return ids;
  }
}

export class Reader {
  readonly labels: string[];
  readonly validation: number | null;
  readonly tokenizer: WordPiece;
  private readonly emoji: Array<[string, string]>;
  private readonly ort: Ort;
  private readonly session: Session;
  private readonly cache = new Map<string, Reading>();

  private constructor(ort: Ort, session: Session, meta: Meta, tokenizer: WordPiece) {
    this.ort = ort;
    this.session = session;
    this.labels = meta.labels;
    this.validation = meta.validation ?? null;
    this.emoji = Object.entries(meta.emoji ?? {});
    this.tokenizer = tokenizer;
  }

  static async load(dir: string): Promise<Reader | null> {
    const file = join(dir, 'reader.q8.onnx');
    if (!existsSync(file)) return null;
    try {
      const name = 'onnxruntime-node'; // optional dependency: resolved at run time
      const mod = (await import(name)) as { default?: Ort } & Ort;
      const ort = mod.default ?? mod;
      const meta = JSON.parse(readFileSync(join(dir, 'reader.json'), 'utf8')) as Meta;
      const tokenizer = new WordPiece(JSON.parse(readFileSync(join(dir, 'tok', 'tokenizer.json'), 'utf8')) as TokenizerFile);
      const session = await ort.InferenceSession.create(file, { intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false });
      const reader = new Reader(ort, session, meta, tokenizer);
      await reader.read('ok'); // warm up, and fail here rather than on a customer's message
      return reader;
    } catch (e) {
      log('error', 'reader_unavailable', { error: (e as Error).message });
      return null;
    }
  }

  /** Same clean-up as in training: thumbs become words, other emoji are dropped. */
  prepare(text: string): string {
    let t = text;
    for (const [from, to] of this.emoji) t = t.replaceAll(from, to);
    t = t.replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, ' ').replace(/\s+/g, ' ').trim();
    return t || '?';
  }

  /** for scripts: frees the model so the process can end; the server keeps it for its whole life */
  async close() {
    await (this.session as unknown as { release?: () => Promise<void> }).release?.();
  }

  async read(text: string): Promise<Reading> {
    const clean = this.prepare(text);
    const hit = this.cache.get(clean);
    if (hit) return hit;
    const ids = this.tokenizer.encode(clean).slice(0, MAX_TOKENS);
    const tensor = (values: number[]) => new this.ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, values.length]);
    const all: Record<string, unknown> = {
      input_ids: tensor(ids),
      attention_mask: tensor(ids.map(() => 1)),
      token_type_ids: tensor(ids.map(() => 0)),
    };
    const feeds = Object.fromEntries(this.session.inputNames.map((n) => [n, all[n]]));
    const scores = Array.from((await this.session.run(feeds))[this.session.outputNames[0]!]!.data, Number);
    const sum = scores.reduce((a, b) => a + b, 0);
    let probs = scores;
    if (Math.abs(sum - 1) > 1e-3 || Math.min(...scores) < 0) {
      const top = Math.max(...scores);
      const exp = scores.map((s) => Math.exp(s - top));
      const total = exp.reduce((a, b) => a + b, 0);
      probs = exp.map((e) => e / total);
    }
    const ranked = probs
      .map((p, i): [string, number] => [this.labels[i]!, Number(p.toFixed(4))])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const reading = { intent: ranked[0]![0], confidence: ranked[0]![1], ranked };
    if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(clean, reading);
    return reading;
  }
}
