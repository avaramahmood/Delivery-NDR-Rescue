// Observability: structured JSON logs (PII-redacted) plus in-memory rolling windows of TMS calls and HTTP
// requests, summarised for the ops console's health panel. Every request carries a trace id that is
// also written on timeline events, so one customer turn can be followed across HTTP -> agent -> TMS.
// Silent failure: the TMS degrading slowly (more retries, higher latency) while every request still
// succeeds. The health panel surfaces retry rate and p95 latency, not just errors.
import { redactForLog } from './safety/pii.ts';
import type { TmsSpan } from './tms/client.ts';

type Level = 'debug' | 'info' | 'warn' | 'error';

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const line = JSON.stringify(redactForLog({ ts: new Date().toISOString(), level, msg, ...fields }));
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

type TimedSpan = TmsSpan & { at: number };
type HttpSpan = { at: number; method: string; route: string; status: number; ms: number };

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

export class Observability {
  private readonly tms: TimedSpan[] = [];
  private readonly http: HttpSpan[] = [];
  private readonly max: number;
  readonly startedAt = new Date().toISOString();

  constructor(max = 1000) {
    this.max = max;
  }

  recordTms(span: TmsSpan): void {
    this.tms.push({ ...span, at: Date.now() });
    if (this.tms.length > this.max) this.tms.shift();
    if (span.status === 0 || span.status >= 429) log('warn', 'tms_call_failed', { ...span });
  }

  recordHttp(span: Omit<HttpSpan, 'at'>): void {
    this.http.push({ ...span, at: Date.now() });
    if (this.http.length > this.max) this.http.shift();
  }

  summary() {
    const byStatus: Record<string, number> = {};
    for (const s of this.tms) byStatus[String(s.status)] = (byStatus[String(s.status)] ?? 0) + 1;
    const ok = this.tms.filter((s) => s.status > 0 && s.status < 500 && s.status !== 429);
    const writes = this.tms.filter((s) => s.idempotencyKey);
    return {
      startedAt: this.startedAt,
      tms: {
        calls: this.tms.length,
        byStatus,
        retries: this.tms.filter((s) => s.attempt > 1).length,
        throttled: byStatus['429'] ?? 0,
        writeCalls: writes.length,
        p50Ms: percentile(ok.map((s) => s.ms), 50),
        p95Ms: percentile(ok.map((s) => s.ms), 95),
        recentErrors: this.tms
          .filter((s) => s.error)
          .slice(-8)
          .map((s) => ({ at: new Date(s.at).toISOString(), method: s.method, path: s.path.replace(/\?.*$/, ''), status: s.status, attempt: s.attempt, error: s.error })),
      },
      http: {
        requests: this.http.length,
        errors5xx: this.http.filter((s) => s.status >= 500).length,
        p95Ms: percentile(this.http.map((s) => s.ms), 95),
      },
    };
  }
}
