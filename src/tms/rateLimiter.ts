// Sliding-window limiter, one window per TMS API key (the TMS limits 30 requests/minute per key).
// Two lanes: calls a customer or the desk is waiting for go first, in order. Background calls (reading the feed)
// also leave `reserve` slots unused, so a "yes" that arrives just after a sweep doesn't wait for the next minute.
// Silent failure: running more than one server instance; each would get its own window and together exceed the limit.
// That is why the app runs as a single instance, and why the default limit (28) sits under the TMS's 30.

type Opts = {
  limit: number;
  /** slots background calls may not use */
  reserve?: number;
  windowMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type Lane = { stamps: number[]; blockedUntil: number; urgent: Array<() => void>; background: Array<() => void>; running: boolean };

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class RateLimiter {
  private readonly limit: number;
  private readonly reserve: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly lanes = new Map<string, Lane>();

  constructor(opts: Opts) {
    this.limit = opts.limit;
    this.reserve = Math.min(Math.max(0, opts.reserve ?? 0), opts.limit - 1); // background work must never starve completely
    this.windowMs = opts.windowMs ?? 60_000;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
  }

  acquire(key: string, background = false): Promise<void> {
    const lane = this.lane(key);
    return new Promise((resolve) => {
      (background ? lane.background : lane.urgent).push(resolve);
      this.grant(lane); // an urgent call must not wait for a sleep that a background call started
      if (!lane.running) void this.run(lane);
    });
  }

  /** The TMS said 429: nobody uses this key until the Retry-After has passed. */
  block(key: string, ms: number): void {
    const lane = this.lane(key);
    lane.blockedUntil = Math.max(lane.blockedUntil, this.now() + ms);
  }

  private lane(key: string): Lane {
    let lane = this.lanes.get(key);
    if (!lane) this.lanes.set(key, (lane = { stamps: [], blockedUntil: 0, urgent: [], background: [], running: false }));
    return lane;
  }

  /** Lets through everyone who may go now. */
  private grant(lane: Lane): void {
    const now = this.now();
    if (now < lane.blockedUntil) return;
    lane.stamps = lane.stamps.filter((t) => t > now - this.windowMs);
    for (;;) {
      const next =
        lane.urgent.length && lane.stamps.length < this.limit ? lane.urgent.shift()
        : !lane.urgent.length && lane.background.length && lane.stamps.length < this.limit - this.reserve ? lane.background.shift()
        : undefined;
      if (!next) return;
      lane.stamps.push(now);
      next();
    }
  }

  private async run(lane: Lane): Promise<void> {
    lane.running = true;
    while (lane.urgent.length || lane.background.length) {
      const now = this.now();
      const until = now < lane.blockedUntil ? lane.blockedUntil : lane.stamps.length ? lane.stamps[0] + this.windowMs : now;
      await this.sleep(Math.max(1, until - now));
      this.grant(lane);
    }
    lane.running = false;
  }
}
