import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TmsClient, TmsError } from '../src/tms/client.ts';
import { RateLimiter } from '../src/tms/rateLimiter.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
type Scripted = { status: number; body?: unknown; headers?: Record<string, string> } | 'network-error';

function harness(script: Scripted[], limit = 30) {
  let t = 0;
  const slept: number[] = [];
  const calls: Call[] = [];
  const now = () => t;
  const sleep = async (ms: number) => {
    slept.push(ms);
    t += ms;
  };
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body as string | undefined,
    });
    const next = script.shift();
    if (!next) throw new Error('script exhausted');
    if (next === 'network-error') throw new TypeError('fetch failed');
    return new Response(next.body === undefined ? '' : JSON.stringify(next.body), {
      status: next.status,
      headers: { 'content-type': 'application/json', ...(next.headers ?? {}) },
    });
  };
  const limiter = new RateLimiter({ limit, windowMs: 60_000, now, sleep });
  const client = new TmsClient({ baseUrl: 'https://tms.test', apiKey: 'k1', limiter, fetchImpl, sleep, random: () => 0.5 });
  return { client, calls, slept, limiter, now };
}

const PIN = { pincode: '400013', valid: true, serviceable: true };
const SHIPMENT_OK = {
  awb: 'A1',
  status: 'REATTEMPT_SCHEDULED',
  payment_mode: 'COD',
  address: { line1: 'x', city: 'Mumbai', pincode: '400013' },
  next_attempt: { date: '2026-12-26', slot: 'evening' },
  opted_out: false,
  payment_link: null,
};

test('retries 5xx with backoff and returns the eventual success', async () => {
  const h = harness([{ status: 500 }, { status: 503 }, { status: 200, body: PIN }]);
  assert.deepEqual(await h.client.checkPincode('400013'), PIN);
  assert.equal(h.calls.length, 3);
  assert.ok(h.slept.length >= 2, 'backed off between attempts');
});

test('429 waits at least Retry-After seconds before retrying', async () => {
  const h = harness([{ status: 429, headers: { 'retry-after': '7' } }, { status: 200, body: PIN }]);
  const start = h.now();
  await h.client.checkPincode('400013');
  assert.ok(h.now() - start >= 7000, `waited ${h.now() - start}ms`);
});

test('a write retried after a lost response reuses the same Idempotency-Key', async () => {
  // attempt 1: the TMS applies the write but the response never arrives
  const h = harness(['network-error', { status: 200, body: SHIPMENT_OK }]);
  await h.client.reattempt('A1', { date: '2026-12-26', slot: 'evening' }, 'idem-123');
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].headers['idempotency-key'], 'idem-123');
  assert.equal(h.calls[1].headers['idempotency-key'], 'idem-123');
});

test('business errors (4xx) are not retried and carry the TMS error code', async () => {
  const h = harness([{ status: 400, body: { error: { code: 'SUNDAY', message: 'No deliveries on Sunday' } } }]);
  await assert.rejects(h.client.reattempt('A1', { date: '2026-12-27', slot: 'morning' }, 'k'), (e: unknown) => {
    assert.ok(e instanceof TmsError);
    assert.equal(e.code, 'SUNDAY');
    assert.equal(e.transient, false);
    return true;
  });
  assert.equal(h.calls.length, 1);
});

test('gives up after max attempts with a transient error', async () => {
  const h = harness(Array.from({ length: 10 }, () => ({ status: 500 }) as Scripted));
  await assert.rejects(h.client.checkPincode('400013'), (e: unknown) => e instanceof TmsError && e.transient === true);
  assert.ok(h.calls.length <= 6);
});

test('pagination follows next_page until null', async () => {
  const ndr = (i: number) => ({
    ndr_id: `N${i}`,
    awb: `A${i}`,
    brand: 'b',
    reason_code: 'COD_NOT_READY',
    attempt_no: 1,
    attempted_at: '2026-12-25T00:00:00Z',
    payment_mode: 'COD',
    cod_amount: 1,
    customer: { name: 'n', phone: '9999999999', preferred_language: null },
    address: { line1: 'l', city: 'c', pincode: '400013' },
    items: [],
  });
  const h = harness([
    { status: 200, body: { data: [ndr(1), ndr(2)], page: 1, per_page: 2, total: 3, next_page: 2 } },
    { status: 500 },
    { status: 200, body: { data: [ndr(3)], page: 2, per_page: 2, total: 3, next_page: null } },
  ]);
  const ids: string[] = [];
  for await (const n of h.client.iterateNdrs({ status: 'open', perPage: 2 })) ids.push(n.ndr_id);
  assert.deepEqual(ids, ['N1', 'N2', 'N3']);
  assert.match(h.calls[2].url, /page=2/);
});

test('a response that does not match the schema fails loudly instead of being half-read', async () => {
  const h = harness([{ status: 200, body: { pincode: '400013', ok: true } }]);
  await assert.rejects(h.client.checkPincode('400013'), (e: unknown) => e instanceof TmsError && e.code === 'SCHEMA_MISMATCH');
});

test('rate limiter: the call over the per-minute limit waits for the window to roll', async () => {
  const h = harness(Array.from({ length: 4 }, () => ({ status: 200, body: PIN }) as Scripted), 3);
  for (let i = 0; i < 4; i++) await h.client.checkPincode('400013');
  assert.ok(h.now() >= 60_000, `4th call at ${h.now()}ms`);
});
