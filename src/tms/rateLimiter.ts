// Sliding-window limiter, one window per TMS API key (the TMS limits 30 requests/minute per key).
// Callers for the same key are served in order through a promise chain.
// Silent failure: running more than one server instance; each would get its own window and together exceed the limit.
// That is why the app runs as a single instance, and why the default limit (28) sits under the TMS's 30.

type Opts = {
  limit: number;
  windowMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly stamps = new Map<string, number[]>();
  private readonly blockedUntil = new Map<string, number>();
  private readonly queues = new Map<string, Promise<void>>();

  constructor(opts: Opts) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs ?? 60_000;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
  }

  acquire(key: string): Promise<void> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.take(key));
    this.queues.set(key, next.catch(() => undefined));
    return next;
  }

  /** The TMS said 429: nobody uses this key until the Retry-After has passed. */
  block(key: string, ms: number): void {
    const until = this.now() + ms;
    this.blockedUntil.set(key, Math.max(this.blockedUntil.get(key) ?? 0, until));
  }

  private async take(key: string): Promise<void> {
    for (;;) {
      const now = this.now();
      const blocked = this.blockedUntil.get(key) ?? 0;
      if (now < blocked) {
        await this.sleep(blocked - now);
        continue;
      }
      const recent = (this.stamps.get(key) ?? []).filter((t) => t > now - this.windowMs);
      if (recent.length < this.limit) {
        recent.push(now);
        this.stamps.set(key, recent);
        return;
      }
      this.stamps.set(key, recent);
      await this.sleep(recent[0] + this.windowMs - now);
    }
  }
}
