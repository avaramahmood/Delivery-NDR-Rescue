// Client for the Dellivery TMS: retries with jittered exponential backoff, honours 429 Retry-After,
// paginates, validates every response against a schema, and sends Idempotency-Key on writes.
// It is deliberately dumb about business rules; the WriteExecutor (writer.ts) owns idempotency keys and verification.
import type { z } from 'zod';
import {
  NdrPageSchema,
  NdrSchema,
  PincodeSchema,
  ShipmentSchema,
  TmsErrorBodySchema,
  WRITE_PAYLOADS,
  type Ndr,
  type NdrPage,
  type PincodeResult,
  type Shipment,
  type WriteAction,
  type WritePayload,
} from '../schemas.ts';
import { RateLimiter, realSleep } from './rateLimiter.ts';

export class TmsError extends Error {
  readonly status: number;
  readonly code: string;
  /** true = worth retrying later (5xx, network, timeout); false = the TMS rejected it */
  readonly transient: boolean;
  constructor(message: string, opts: { status: number; code: string; transient: boolean }) {
    super(message);
    this.name = 'TmsError';
    this.status = opts.status;
    this.code = opts.code;
    this.transient = opts.transient;
  }
}

export type TmsSpan = {
  method: string;
  path: string;
  attempt: number;
  status: number;
  ms: number;
  idempotencyKey?: string;
  error?: string;
};

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type TmsClientOptions = {
  baseUrl: string;
  apiKey: string;
  limiter: RateLimiter;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number;
  timeoutMs?: number;
  observer?: (span: TmsSpan) => void;
};

const WRITE_PATHS: Record<WriteAction, string> = {
  reattempt: 'reattempt',
  address: 'address',
  payment_mode: 'payment-mode',
  rto: 'rto',
  opt_out: 'opt-out',
};

/** The surface the rest of the app depends on, so tests and the eval harness can swap in a fake TMS. */
export interface TmsApi {
  readonly apiKey: string;
  listNdrs(q: { status?: 'open' | 'closed'; page?: number; perPage?: number }): Promise<NdrPage>;
  iterateNdrs(q: { status?: 'open' | 'closed'; perPage?: number }): AsyncGenerator<Ndr>;
  getNdrByAwb(awb: string): Promise<Ndr | undefined>;
  getShipment(awb: string): Promise<Shipment>;
  checkPincode(pincode: string): Promise<PincodeResult>;
  write<A extends WriteAction>(action: A, awb: string, payload: WritePayload<A>, idempotencyKey: string): Promise<Shipment>;
  createSandboxNdr?(body: { reason_code: string; language: string; customer_name: string }): Promise<Ndr>;
  registerWebhook?(url: string): Promise<void>;
}

export type ShipmentApi = Pick<TmsApi, 'getShipment' | 'checkPincode' | 'write'>;

export class TmsClient implements TmsApi {
  readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;
  private readonly observer?: (span: TmsSpan) => void;

  constructor(opts: TmsClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.limiter = opts.limiter;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.sleep = opts.sleep ?? realSleep;
    this.random = opts.random ?? Math.random;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.observer = opts.observer;
  }

  static async createTenant(baseUrl: string, name: string): Promise<{ tenant_id: string; api_key: string }> {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/sandbox/tenants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error(`tenant creation failed: ${res.status}`);
    return (await res.json()) as { tenant_id: string; api_key: string };
  }

  listNdrs(q: { status?: 'open' | 'closed'; page?: number; perPage?: number }): Promise<NdrPage> {
    const params = new URLSearchParams();
    if (q.status) params.set('status', q.status);
    params.set('page', String(q.page ?? 1));
    params.set('per_page', String(q.perPage ?? 50));
    return this.request('GET', `/v1/ndr?${params}`, NdrPageSchema, { background: true }); // only the poller reads the feed
  }

  async *iterateNdrs(q: { status?: 'open' | 'closed'; perPage?: number }): AsyncGenerator<Ndr> {
    let page: number | null = 1;
    while (page !== null) {
      const res: NdrPage = await this.listNdrs({ ...q, page });
      yield* res.data;
      page = res.next_page;
    }
  }

  async getNdrByAwb(awb: string): Promise<Ndr | undefined> {
    const res = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`, NdrPageSchema);
    return res.data.find((n) => n.awb === awb);
  }

  getShipment(awb: string): Promise<Shipment> {
    return this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`, ShipmentSchema);
  }

  checkPincode(pincode: string): Promise<PincodeResult> {
    return this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`, PincodeSchema);
  }

  createSandboxNdr(body: { reason_code: string; language: string; customer_name: string }): Promise<Ndr> {
    return this.request('POST', '/v1/sandbox/ndr', NdrSchema, { body });
  }

  async registerWebhook(url: string): Promise<void> {
    await this.request('POST', '/v1/webhooks', undefined, { body: { url } });
  }

  write<A extends WriteAction>(action: A, awb: string, payload: WritePayload<A>, idempotencyKey: string): Promise<Shipment> {
    // Bounded tool execution: nothing leaves for the TMS unless it matches the strict payload schema.
    const checked = WRITE_PAYLOADS[action].parse(payload);
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/${WRITE_PATHS[action]}`, ShipmentSchema, {
      body: checked,
      idempotencyKey,
    });
  }

  reattempt(awb: string, payload: WritePayload<'reattempt'>, idempotencyKey: string): Promise<Shipment> {
    return this.write('reattempt', awb, payload, idempotencyKey);
  }

  private backoffMs(attempt: number): number {
    const base = Math.min(8_000, 400 * 2 ** (attempt - 1));
    return Math.round(base * (0.5 + this.random() / 2));
  }

  private async request<S extends z.ZodType>(
    method: string,
    path: string,
    schema: S | undefined,
    opts: { body?: unknown; idempotencyKey?: string; background?: boolean } = {},
  ): Promise<z.infer<S>> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}`, accept: 'application/json' };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);

    let attempt = 0;
    let throttled = 0;
    let lastError: TmsError | undefined;
    while (attempt < this.maxAttempts) {
      await this.limiter.acquire(this.apiKey, opts.background);
      const started = Date.now();
      const span = (status: number, error?: string) =>
        this.observer?.({ method, path, attempt: attempt + 1, status, ms: Date.now() - started, idempotencyKey: opts.idempotencyKey, error });

      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs) });
      } catch (e) {
        // Covers timeouts and dropped connections. For writes this is the "lost response" case:
        // the TMS may have applied it, so the retry must carry the same Idempotency-Key (it does).
        attempt++;
        lastError = new TmsError(`network error: ${(e as Error).message}`, { status: 0, code: 'NETWORK', transient: true });
        span(0, lastError.message);
        if (attempt < this.maxAttempts) await this.sleep(this.backoffMs(attempt));
        continue;
      }

      if (res.status === 429) {
        throttled++;
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 30) * 1000;
        span(429, `throttled, retry after ${waitMs}ms`);
        this.limiter.block(this.apiKey, waitMs);
        if (throttled > 6) throw new TmsError('rate limited too many times', { status: 429, code: 'RATE_LIMITED', transient: true });
        continue; // a 429 does not use up a retry; the limiter makes the next call wait
      }

      if (res.status >= 500) {
        attempt++;
        lastError = new TmsError(`TMS ${res.status}`, { status: res.status, code: `HTTP_${res.status}`, transient: true });
        span(res.status, lastError.message);
        if (attempt < this.maxAttempts) await this.sleep(this.backoffMs(attempt));
        continue;
      }

      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      span(res.status);

      if (!res.ok) {
        const err = TmsErrorBodySchema.safeParse(json);
        throw new TmsError(err.success ? err.data.error.message : `TMS ${res.status}`, {
          status: res.status,
          code: err.success ? err.data.error.code : `HTTP_${res.status}`,
          transient: false,
        });
      }
      if (!schema) return json as z.infer<S>;
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new TmsError(`unexpected TMS response shape for ${method} ${path}: ${parsed.error.message.slice(0, 300)}`, {
          status: res.status,
          code: 'SCHEMA_MISMATCH',
          transient: false,
        });
      }
      return parsed.data;
    }
    throw lastError ?? new TmsError('TMS unavailable', { status: 0, code: 'UNAVAILABLE', transient: true });
  }
}
