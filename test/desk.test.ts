import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { createApp } from '../src/server.ts';
import { loadConfig } from '../src/config.ts';
import { suggestedReplies } from '../src/agent/suggest.ts';
import { promiseViolation } from '../src/safety/guard.ts';
import { twilioSignature, voiceToken } from '../src/voice/twilio.ts';
import { WebDialer } from '../src/voice/web.ts';
import { FakeTms } from './support/fakeTms.ts';

let clock = Date.parse('2026-12-28T04:30:00Z');
const now = () => new Date((clock += 5)); // every row gets its own time, as in real life
const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function boot() {
  const config = loadConfig({ NODE_ENV: 'test', ENABLE_EVAL_HOOKS: 'true', CRON_SECRET: 'cron', SESSION_SECRET: 's3', PUBLIC_URL: 'https://api.test', OPS_ADMIN_PASSWORD: 'admin-pw', OPS_AGENT_PASSWORD: 'agent-pw', OPS_VIEWER_PASSWORD: 'viewer-pw' });
  const store = await Store.open(':memory:', { now, secret: 's3' });
  const tms = new FakeTms({ apiKey: 'grader-key', now });
  const writer = new WriteExecutor(store);
  const reader = { read: async (t: string) => (/never came/.test(t) ? { intent: 'complaint', confidence: 0.97, ranked: [['complaint', 0.97]] as [string, number][] } : { intent: 'reschedule', confidence: 0.3, ranked: [] }) };
  const agent = new Agent({ store, writer, tmsFor: () => tms, now, config: config.agent, reader });
  const app = createApp({ config, store, agent, writer, tmsFor: () => tms, opsTms: tms, now, voiceAuthToken: 'twilio-token' });
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = async (role: string) => ({ authorization: `Bearer ${((await (await call('POST', '/api/ops/login', { role, password: `${role}-pw`, user: role })).json()) as { token: string }).token}` });
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_REFUSED', customer: { name: 'Asha Verma', phone: '9876543210', preferred_language: 'en' } });
  const id = ((await (await call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' })).json()) as { conversation_id: string }).conversation_id;
  return { call, login, store, id, agent };
}

test('courier-system keys are encrypted in the database and still usable', async () => {
  const h = await boot();
  const raw = (await h.store.client.execute('SELECT tenant_key FROM conversations')).rows[0]!.tenant_key as string;
  assert.match(raw, /^enc1:/);
  assert.ok(!raw.includes('grader-key'));
  assert.equal((await h.store.getConversation(h.id))!.tenant_key, 'grader-key');
});

test('keys saved before encryption existed are sealed at the next start', async () => {
  const url = `file:${join(mkdtempSync(join(tmpdir(), 'ndr-')), 't.db').replaceAll('\\', '/')}`;
  const old = await Store.open(url);
  await old.createConversation({
    id: 'c1', tenant_key: 'plain-key', tenant_id: 't', source: 'eval', awb: 'A', ndr_id: 'N', brand: 'B', reason_code: 'R', customer_name: 'X', phone_masked: 'x', phone_hash: 'h', city: 'C', ndr: {}, language: 'en',
    state: 'queued', mode: 'bot', pending: null, outcome: null, outcome_detail: null, reminder_count: 0, needs_ops: 0, ops_reason: null, assigned_to: null, llm_calls: 0, llm_cost_inr: 0,
    contacted_at: null, first_reply_at: null, resolved_at: null, last_agent_at: null, last_customer_at: null,
  } as never);
  old.client.close();
  const again = await Store.open(url, { secret: 'k' });
  assert.match((await again.client.execute('SELECT tenant_key FROM conversations')).rows[0]!.tenant_key as string, /^enc1:/);
  assert.equal((await again.getConversation('c1'))!.tenant_key, 'plain-key');
  again.client.close();
});

test('after the server secret changes, old cases still open but cannot use the old key', async () => {
  const url = `file:${join(mkdtempSync(join(tmpdir(), 'ndr-')), 't.db').replaceAll('\\', '/')}`;
  const a = await Store.open(url, { secret: 'one' });
  const h = await boot();
  const { created_at: _c, updated_at: _u, ...base } = (await h.store.getConversation(h.id))!;
  await a.createConversation(base);
  a.client.close();
  const b = await Store.open(url, { secret: 'two' });
  assert.equal((await b.getConversation(h.id))!.tenant_key, '');
  b.client.close();
});

test('every answer carries security headers; API answers are never cached', async () => {
  const h = await boot();
  const r = await h.call('GET', `/api/chat/${h.id}`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('an unsigned phone-call webhook is refused, a signed one is accepted', async () => {
  const h = await boot();
  const path = `/api/voice/twiml?c=${h.id}&t=${voiceToken('s3', h.id)}`;
  assert.equal((await h.call('POST', path)).status, 403);
  const signed = await h.call('POST', path, undefined, { 'x-twilio-signature': twilioSignature('twilio-token', `https://api.test${path}`, {}) });
  assert.equal(signed.status, 200);
});

test('a dispute is counted, and the desk can correct a reading; the export has no personal details', async () => {
  const h = await boot();
  await h.call('POST', `/api/eval/conversations/${h.id}/messages`, { text: 'Asha here 9876543210, your courier never came' });
  const [agent, viewer, admin] = await Promise.all(['agent', 'viewer', 'admin'].map((r) => h.login(r)));
  const m = (await (await h.call('GET', '/api/ops/metrics', undefined, viewer)).json()) as { courierDisputed: number; courierDisputedPct: number };
  assert.deepEqual([m.courierDisputed, m.courierDisputedPct], [1, 100]);

  const d = (await (await h.call('GET', `/api/ops/conversations/${h.id}`, undefined, agent)).json()) as { events: { id: number; type: string }[] };
  const event_id = d.events.find((e) => e.type === 'READER_READ')!.id;
  const fix = (headers: Record<string, string>, id = event_id) => h.call('POST', `/api/ops/conversations/${h.id}/corrections`, { event_id: id, intent: 'contact_trouble' }, headers);
  assert.equal((await fix(viewer!)).status, 403);
  assert.equal((await fix(agent!, 99999)).status, 404);
  assert.equal((await fix(agent!)).status, 200);
  assert.equal((await h.call('GET', '/api/ops/corrections.jsonl', undefined, agent)).status, 403);
  const line = JSON.parse(await (await h.call('GET', '/api/ops/corrections.jsonl', undefined, admin)).text()) as Record<string, string>;
  assert.equal(line.label, 'contact_trouble');
  assert.match(line.text!, /never came/);
  assert.ok(!/9876543210|Asha/.test(line.text!), line.text);
});

test('ready replies are in the customer language and promise nothing', async () => {
  const h = await boot();
  const c = (await h.store.getConversation(h.id))!;
  const list = suggestedReplies({ ...c, language: 'ta', ops_reason: 'customer_says_paid' }, '1800', new Date('2026-12-28T04:30:00Z'));
  assert.ok(list.length >= 5);
  assert.match(list[0]!.english, /don't pay again/);
  for (const s of list) {
    assert.match(s.text, /[஀-௿]/);
    assert.ok(!/\{\w+\}/.test(s.text + s.english), `unfilled: ${s.text}`);
    if (s.label !== 'Decline a discount') assert.equal(promiseViolation(s.english), null, s.english);
  }
});

test('the case export is safe to open in Excel and carries no phone number', async () => {
  const h = await boot();
  await h.store.updateConversation(h.id, { brand: '=HYPERLINK("http://x")' });
  const csv = await (await h.call('GET', '/api/ops/export.csv', undefined, await h.login('viewer'))).text();
  assert.match(csv, /"'=HYPERLINK/);
  assert.ok(!/9876543210|Asha/.test(csv));
});

test('urgent order: the case waiting longest for a person comes first', async () => {
  const h = await boot();
  const c = (await h.store.getConversation(h.id))!;
  const { created_at: _c, updated_at: _u, ...base } = c;
  for (const [id, needs] of [['calm', 0], ['newer', 1]] as const) await h.store.createConversation({ ...base, id, needs_ops: needs });
  await h.store.updateConversation(h.id, { needs_ops: 1 });
  await h.store.updateConversation('newer', { needs_ops: 1 });
  await h.store.updateConversation('calm', {});
  assert.deepEqual((await h.store.listConversations({ urgentFirst: true })).map((x) => x.id), [h.id, 'newer', 'calm']);
});

test('silent customer: one reminder, then the open page rings; keys go through the same confirm-before-write', async () => {
  const config = loadConfig({ NODE_ENV: 'test', SESSION_SECRET: 's3' });
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ apiKey: 'k', now });
  const writer = new WriteExecutor(store);
  const webDialer = new WebDialer();
  const agent = new Agent({ store, writer, tmsFor: () => tms, now, config: config.agent, voice: webDialer });
  const server = createApp({ config, store, agent, writer, tmsFor: () => tms, opsTms: tms, now, voice: webDialer, webDialer }).listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: unknown) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'A', phone: '9876543210', preferred_language: 'en' } });
  const id = (await agent.startByAwb(ndr.awb, 'k', 'demo')).conversation.id;
  const chat = `/api/chat/${id}`;

  assert.equal((await call(`${chat}/call`, { action: 'answer' })).status, 404, 'nothing is ringing yet');
  await call(`${chat}/skip-wait`, {});
  assert.equal((await store.getConversation(id))!.reminder_count, 1);
  assert.equal((await call(chat)).body.call, undefined);
  await call(`${chat}/skip-wait`, {});
  assert.equal((await call(chat)).body.call, 'ringing');

  assert.match((await call(`${chat}/call`, { action: 'answer' })).body.say[0], /Press 2 for tomorrow evening/);
  const asked = await call(`${chat}/call`, { action: 'input', digits: '2' });
  assert.match(asked.body.say.join(' '), /Tue, 29 Dec, evening[\s\S]*Press 1 to confirm/);
  assert.equal(tms.writeCalls.length, 0, 'nothing is written before the customer confirms');
  const done = await call(`${chat}/call`, { action: 'input', digits: '1' });
  assert.equal(done.body.done, true);
  assert.deepEqual(tms.shipments.get(ndr.awb)!.next_attempt, { date: '2026-12-29', slot: 'evening' });
  assert.equal((await call(`${chat}/call`, { action: 'input', digits: '1' })).status, 404, 'the call is over');
});

test('nobody has the page open: no call, the case goes to the desk; only demo chats can skip the wait', async () => {
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ apiKey: 'k', now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, config: loadConfig({ NODE_ENV: 'test' }).agent, voice: new WebDialer() });
  const demo = (await agent.startByAwb(tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' }).awb, 'k', 'demo')).conversation.id;
  await agent.skipWait(demo);
  await agent.skipWait(demo);
  const c = (await store.getConversation(demo))!;
  assert.deepEqual([c.state, c.outcome], ['handed_off', 'no_reply']);
  const real = (await agent.startByAwb(tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' }).awb, 'k', 'eval')).conversation.id;
  await assert.rejects(agent.skipWait(real), /Only demo chats/);
});
