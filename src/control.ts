// Who decides, per brand: the bot by itself, the bot for visits only (a person approves address, payment and
// returns), the bot with a person approving everything, or people only.
// This is how a pilot starts (week 0: approve everything, week 1: visits) and how a bad day stops (pause one brand, not all).
// A setting covers every chat of the brand except the automated tests, which must always see the normal bot.
// Silent failure: a pause that everyone forgot. Each one shows who set it and when, and a time limit can end it.
import type { Store, ConvSource } from './store.ts';

export const BRAND_MODES = ['live', 'visits', 'approve', 'paused'] as const;
export type BrandMode = (typeof BRAND_MODES)[number];
export type BrandSetting = { mode: BrandMode; by: string; at: string; until: string | null };

const LIVE: BrandSetting = { mode: 'live', by: '', at: '', until: null };
const key = (brand: string) => `brand_mode:${brand}`;

export class BrandControl {
  private readonly store: Store;
  private readonly now: () => Date;
  private readonly resetMs: number;
  private cache: Map<string, BrandSetting> | null = null;

  /** resetMs 0 = a setting stays until someone changes it */
  constructor(store: Store, now: () => Date, resetMs = 0) {
    this.store = store;
    this.now = now;
    this.resetMs = resetMs;
  }

  private async all(): Promise<Map<string, BrandSetting>> {
    // read once, then kept in memory: this process is the only one that changes it
    this.cache ??= new Map((await this.store.kvStartingWith(key(''))).map(({ k, v }) => [k.slice(key('').length), JSON.parse(v) as BrandSetting]));
    return this.cache;
  }

  async get(brand: string): Promise<BrandSetting> {
    const s = (await this.all()).get(brand);
    return !s || (s.until && s.until <= this.now().toISOString()) ? LIVE : s;
  }

  async modeFor(c: { brand: string; source: ConvSource }): Promise<BrandMode> {
    return c.source === 'eval' ? 'live' : (await this.get(c.brand)).mode;
  }

  async set(brand: string, mode: BrandMode, by: string): Promise<BrandSetting> {
    const at = this.now();
    const s: BrandSetting = { mode, by, at: at.toISOString(), until: mode !== 'live' && this.resetMs ? new Date(at.getTime() + this.resetMs).toISOString() : null };
    const all = await this.all();
    await this.store.setKv(key(brand), JSON.stringify(s));
    all.set(brand, s);
    await this.store.addEvent({ conversation_id: null, awb: '-', type: 'BRAND_MODE_SET', actor: 'ops', detail: { brand, mode, user: by, until: s.until } });
    return s;
  }

  async paused(): Promise<string[]> {
    const out: string[] = [];
    for (const brand of (await this.all()).keys()) if ((await this.get(brand)).mode === 'paused') out.push(brand);
    return out;
  }
}
