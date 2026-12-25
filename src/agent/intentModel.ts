// A small trained intent classifier: hashed character and word n-grams into a multinomial logistic
// regression (softmax), trained with seeded SGD. Same featurizer at training and inference time,
// so what the tests measure is exactly what ships (model/intent-model.json, scripts/train-intent.ts).
//
// Role: decide the intent of messages the hand-written rules can't place. Never extracts dates,
// pincodes or addresses, never overrides STOP / abuse / discount rules, and its output still goes
// through read-back and an explicit "yes" before anything is written to the TMS.
// Silent failure: confident and wrong on a phrasing unlike its training data. Mitigation: a
// confidence gate (below it, the LLM then a human decide), and docs/model-card.md tracks accuracy
// on held-out real conversations, not just on the synthetic validation split.
import { readFileSync, existsSync } from 'node:fs';
import { normalize, smsNormalize } from './nlu.ts';

export const INTENTS = [
  'reschedule',
  'postpone',
  'unsure',
  'address',
  'prepaid',
  'refuse',
  'discount',
  'abuse',
  'opt_out',
  'off_topic',
  'question',
  'confirm_yes',
  'confirm_no',
  'wrong_number',
  'callback',
  'status',
] as const;
export type Intent = (typeof INTENTS)[number];

const DIM = 1 << 15;
const PRUNE = 4e-3;
// weights ship as integers (w * SCALE); training applies the same quantization, so the tested model is the shipped one
const SCALE = 1e4;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function prep(text: string): string {
  return smsNormalize(normalize(text))
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}?' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sparse, L2-normalised feature vector: hashed bucket -> weight. */
export function featurize(text: string): Map<number, number> {
  const t = prep(text);
  const feats = new Map<number, number>();
  const add = (f: string, w = 1) => {
    const k = fnv1a(f) % DIM;
    feats.set(k, (feats.get(k) ?? 0) + w);
  };
  const chars = Array.from(` ${t.replace(/\?/g, '')} `);
  for (const n of [2, 3, 4]) for (let i = 0; i + n <= chars.length; i++) add(`c${n}:${chars.slice(i, i + n).join('')}`);
  const words = t.replace(/\?/g, ' ').split(' ').filter(Boolean);
  for (const w of words) add(`w:${w}`, 2);
  for (let i = 0; i + 1 < words.length; i++) add(`b:${words[i]}_${words[i + 1]}`, 2);
  if (/\?/.test(t)) add('q:?', 2);
  let norm = 0;
  for (const v of feats.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (const [k, v] of feats) feats.set(k, v / norm);
  return feats;
}

export type Prediction = { intent: string; confidence: number; ranked: { intent: string; p: number }[] };

type ModelJSON = { version: 1; dim: number; labels: string[]; bias: number[]; weights: [number, number][][]; meta?: Record<string, unknown> };

export class IntentModel {
  readonly labels: string[];
  private readonly W: Float32Array;
  private readonly b: Float32Array;
  meta: Record<string, unknown>;

  constructor(labels: string[], W: Float32Array, b: Float32Array, meta: Record<string, unknown> = {}) {
    this.labels = labels;
    this.W = W;
    this.b = b;
    this.meta = meta;
  }

  predict(text: string): Prediction {
    const x = featurize(text);
    const K = this.labels.length;
    const logits = new Float64Array(K);
    for (let k = 0; k < K; k++) {
      let z = this.b[k];
      const off = k * DIM;
      for (const [f, v] of x) z += this.W[off + f] * v;
      logits[k] = z;
    }
    const max = Math.max(...logits);
    let sum = 0;
    const p = Array.from(logits, (z) => {
      const e = Math.exp(z - max);
      sum += e;
      return e;
    }).map((e) => e / sum);
    const ranked = p
      .map((pk, k) => ({ intent: this.labels[k], p: Number(pk.toFixed(4)) }))
      .sort((a, b) => b.p - a.p)
      .slice(0, 3);
    return { intent: ranked[0].intent, confidence: ranked[0].p, ranked };
  }

  toJSON(): ModelJSON {
    const K = this.labels.length;
    const weights: [number, number][][] = [];
    for (let k = 0; k < K; k++) {
      const row: [number, number][] = [];
      for (let f = 0; f < DIM; f++) {
        const w = this.W[k * DIM + f];
        if (w !== 0) row.push([f, Math.round(w * SCALE)]);
      }
      weights.push(row);
    }
    return { version: 1, dim: DIM, labels: this.labels, bias: Array.from(this.b), weights, meta: this.meta };
  }

  static fromJSON(j: ModelJSON): IntentModel {
    if (j.dim !== DIM) throw new Error(`model dim ${j.dim} != featurizer dim ${DIM}`);
    const W = new Float32Array(j.labels.length * DIM);
    j.weights.forEach((row, k) => {
      for (const [f, q] of row) W[k * DIM + f] = q / SCALE;
    });
    return new IntentModel(j.labels, W, Float32Array.from(j.bias), j.meta ?? {});
  }

  /** The shipped model, or null if it hasn't been trained yet. */
  static loadDefault(path = new URL('../../model/intent-model.json', import.meta.url)): IntentModel | null {
    return existsSync(path) ? IntentModel.fromJSON(JSON.parse(readFileSync(path, 'utf8'))) : null;
  }
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type TrainOptions = { epochs?: number; lr?: number; l2?: number; seed?: number; labels?: readonly string[] };

export function trainSoftmax(data: { text: string; label: string }[], opts: TrainOptions = {}): IntentModel {
  const epochs = opts.epochs ?? 20;
  const lr0 = opts.lr ?? 0.5;
  const l2 = opts.l2 ?? 1e-5;
  const rand = mulberry32(opts.seed ?? 1);
  const labels = [...(opts.labels ?? [...new Set(data.map((d) => d.label))])];
  const K = labels.length;
  const X = data.map((d) => [...featurize(d.text)]);
  const y = data.map((d) => {
    const i = labels.indexOf(d.label);
    if (i < 0) throw new Error(`unknown label ${d.label}`);
    return i;
  });
  const W = new Float32Array(K * DIM);
  const b = new Float32Array(K);
  const order = data.map((_, i) => i);
  const logits = new Float64Array(K);

  for (let epoch = 0; epoch < epochs; epoch++) {
    const lr = lr0 / (1 + epoch * 0.1);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const n of order) {
      const x = X[n];
      for (let k = 0; k < K; k++) {
        let z = b[k];
        const off = k * DIM;
        for (const [f, v] of x) z += W[off + f] * v;
        logits[k] = z;
      }
      let max = -Infinity;
      for (let k = 0; k < K; k++) max = Math.max(max, logits[k]);
      let sum = 0;
      for (let k = 0; k < K; k++) sum += logits[k] = Math.exp(logits[k] - max);
      for (let k = 0; k < K; k++) {
        const g = logits[k] / sum - (k === y[n] ? 1 : 0);
        b[k] -= lr * g;
        const off = k * DIM;
        for (const [f, v] of x) W[off + f] -= lr * (g * v + l2 * W[off + f]);
      }
    }
  }
  for (let i = 0; i < W.length; i++) W[i] = Math.abs(W[i]) < PRUNE ? 0 : Math.round(W[i] * SCALE) / SCALE;
  return new IntentModel(labels, W, b);
}
