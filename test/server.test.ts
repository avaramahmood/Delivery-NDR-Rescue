import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { createApp } from '../src/server.ts';
import { Poller } from '../src/poller.ts';
import { loadConfig } from '../src/config.ts';
import { FakeTms } from './support/fakeTms.ts';
import { TmsError } from '../src/tms/client.ts';

const NOW = new Date('2026-12-28T04:30:00Z'); // Monday 10:00 IST
const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function boot(env: Record<string, string> = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    ENABLE_EVAL_HOOKS: 'true',
    CRON_SECRET: 'cron-secret',
    SESSION_SECRET: 'session-secret',
    OPS_ADMIN_PASSWORD: 'admin-pw',
    OPS_AGENT_PASSWORD: 'agent-pw',
    OPS_VIEWER_PASSWORD: 'viewer-pw',
    ...env,
  });
  const store = await Store.open(':memory:', { now: () => NOW });
  const tms = new FakeTms({ apiKey: 'grader-key', now: () => NOW });
  const writer = new WriteExecutor(store);
  const agent = new Agent({ store, writer, tmsFor: () => tms, now: () => NOW, config: config.agent });
  const poller = new Poller({ store, agent, tms, now: () => NOW, autoContactPerTick: 5, contactWindowHours: 6, pagesPerTick: 5 });
  const app = createApp({ config, store, agent, writer, tmsFor: () => tms, poller, opsTms: tms, now: () => NOW,
    reader: { read: async () => ({ ranked: [['prepaid', 0.934], ['question', 0.05], ['status', 0.01]] as Array<[string, number]> }) } });
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const login = async (role: string, password: string) => {
    const r = await call('POST', '/api/ops/login', { role, password, user: `${role}-tester` });
    return { authorization: `Bearer ${r.body.token}` };
  };
  return { call, login, tms, store };
}

test('eval hooks: start, converse, and the TMS is updated before the reply returns', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const start = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  assert.equal(start.status, 200);
  assert.ok(start.body.conversation_id);
  assert.ok(start.body.messages[0].text.length > 10);

  const id = start.body.conversation_id;
  const r1 = await h.call('POST', `/api/eval/conversations/${id}/messages`, { text: 'Kal shaam ko aa jao' });
  assert.equal(r1.status, 200);
  assert.ok(Array.isArray(r1.body.messages));
  await h.call('POST', `/api/eval/conversations/${id}/messages`, { text: 'Haan sahi hai' });
  assert.deepEqual(h.tms.shipments.get(ndr.awb)!.next_attempt, { date: '2026-12-29', slot: 'evening' });
});

test('eval hooks: validation, unknown AWB, and the env flag', async () => {
  const h = await boot();
  assert.equal((await h.call('POST', '/api/eval/conversations', { awb: 'X' })).status, 400);
  assert.equal((await h.call('POST', '/api/eval/conversations', { awb: 'NOPE', tms_api_key: 'k' })).status, 404);
  assert.equal((await h.call('POST', '/api/eval/conversations/nope/messages', { text: 'hi' })).status, 404);
  const off = await boot({ ENABLE_EVAL_HOOKS: 'false' });
  assert.equal((await off.call('POST', '/api/eval/conversations', { awb: 'X', tms_api_key: 'k' })).status, 404);
});

test('try the model: returns the two best meanings, refuses empty and long text, stores nothing', async () => {
  const { call } = await boot();
  const r = await call('POST', '/api/read', { text: 'online pay karunga' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.ranked, [{ meaning: 'prepaid', sure: 93 }, { meaning: 'question', sure: 5 }]);
  assert.equal((await call('POST', '/api/read', { text: '  ' })).status, 400);
  assert.equal((await call('POST', '/api/read', { text: 'x'.repeat(201) })).status, 400);
});

test('after STOP the eval hook returns an empty message list', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'ADDRESS_ISSUE' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  const stop = await h.call('POST', `/api/eval/conversations/${body.conversation_id}/messages`, { text: 'STOP' });
  assert.equal(stop.body.messages.length, 1);
  const after = await h.call('POST', `/api/eval/conversations/${body.conversation_id}/messages`, { text: 'hello' });
  assert.deepEqual(after.body.messages, []);
});

test('customer chat API returns the transcript and accepts messages', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'COD_NOT_READY' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  const r = await h.call('POST', `/api/chat/${body.conversation_id}/messages`, { text: 'ONLINE' });
  assert.match(r.body.messages[0].text, /₹/);
  const t = await h.call('GET', `/api/chat/${body.conversation_id}`);
  assert.equal(t.body.messages.length, 3);
  assert.equal(t.body.conversation.brand, ndr.brand);
  assert.equal(t.body.conversation.reason, 'COD_NOT_READY');
  assert.equal(JSON.stringify(t.body).includes('9876543210'), false, 'no raw phone in the chat payload');
});

test('ops auth: wrong password rejected, viewer is read-only, agent can take over', async () => {
  const h = await boot();
  assert.equal((await h.call('POST', '/api/ops/login', { role: 'admin', password: 'nope', user: 'x' })).status, 401);
  assert.equal((await h.call('GET', '/api/ops/conversations')).status, 401);
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });

  const viewer = await h.login('viewer', 'viewer-pw');
  const list = await h.call('GET', '/api/ops/conversations', undefined, viewer);
  assert.equal(list.status, 200);
  assert.equal(list.body.conversations.length, 1);
  assert.equal((await h.call('POST', `/api/ops/conversations/${body.conversation_id}/takeover`, {}, viewer)).status, 403);

  const agent = await h.login('agent', 'agent-pw');
  assert.equal((await h.call('POST', `/api/ops/conversations/${body.conversation_id}/takeover`, {}, agent)).status, 200);
  const detail = await h.call('GET', `/api/ops/conversations/${body.conversation_id}`, undefined, agent);
  assert.equal(detail.body.conversation.mode, 'human');
  assert.ok(detail.body.events.some((e: { type: string }) => e.type === 'HUMAN_TAKEOVER'));
});

test('ops messages that promise a discount are blocked by policy', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  const agent = await h.login('agent', 'agent-pw');
  const r = await h.call('POST', `/api/ops/conversations/${body.conversation_id}/messages`, { text: 'OK I will give you 10% off' }, agent);
  assert.equal(r.status, 422);
  const ok = await h.call('POST', `/api/ops/conversations/${body.conversation_id}/messages`, { text: 'Hi, this is Fatima from Dellivery.' }, agent);
  assert.equal(ok.status, 200);
});

test('ops action writes through the same idempotent writer', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  const agent = await h.login('agent', 'agent-pw');
  const action = { action: 'reattempt', payload: { date: '2026-12-29', slot: 'morning' } };
  assert.equal((await h.call('POST', `/api/ops/conversations/${body.conversation_id}/actions`, action, agent)).status, 200);
  await h.call('POST', `/api/ops/conversations/${body.conversation_id}/actions`, action, agent);
  assert.equal(h.tms.events(ndr.awb, 'REATTEMPT_SCHEDULED'), 1);
});

test('cron tick requires the secret', async () => {
  const h = await boot();
  assert.equal((await h.call('POST', '/api/cron/tick')).status, 401);
  const ok = await h.call('POST', '/api/cron/tick', undefined, { 'x-cron-secret': 'cron-secret' });
  assert.equal(ok.status, 200);
  assert.ok('reminders' in ok.body);
});

test('poller ingests open NDRs once and contacts only fresh ones', async () => {
  const h = await boot();
  h.tms.addNdr({ reason_code: 'COD_NOT_READY' });
  h.tms.addNdr({ reason_code: 'ADDRESS_ISSUE', attempted_at: '2026-12-20T04:00:00Z' }); // stale
  const tick = async () => h.call('POST', '/api/cron/tick', undefined, { 'x-cron-secret': 'cron-secret' });
  await tick();
  await tick();
  const all = await h.store.allConversations();
  assert.equal(all.length, 2, 'each NDR ingested exactly once');
  assert.deepEqual(all.map((c) => c.state).sort(), ['awaiting_reply', 'queued']);
});

test('metrics: contacted, resolved, rescued %, time to resolve', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'COD_NOT_READY' });
  const { body } = await h.call('POST', '/api/eval/conversations', { awb: ndr.awb, tms_api_key: 'grader-key' });
  await h.call('POST', `/api/eval/conversations/${body.conversation_id}/messages`, { text: 'Send me a UPI link' });
  await h.call('POST', `/api/eval/conversations/${body.conversation_id}/messages`, { text: 'Yes' });
  const viewer = await h.login('viewer', 'viewer-pw');
  const m = await h.call('GET', '/api/ops/metrics', undefined, viewer);
  assert.equal(m.body.contacted, 1);
  assert.equal(m.body.resolved, 1);
  assert.equal(m.body.rescued, 1);
  assert.equal(m.body.rescuedPct, 100);
  assert.equal(typeof m.body.medianTimeToResolveMin, 'number');
});

test('sandbox failure offers a separate simulation, which can book without touching the sandbox', async () => {
  const h = await boot();
  const body = { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en' };
  h.tms.createSandboxNdr = async () => { throw new TmsError('down', { status: 503, code: 'DOWN', transient: true }); };
  const down = await h.call('POST', '/api/demo/start', body);
  assert.equal(down.status, 503);
  assert.equal(down.body.simulationAvailable, true);
  assert.equal((await h.store.allConversations()).length, 0);
  const start = await h.call('POST', '/api/demo/simulate', body);
  assert.equal(start.status, 200);
  assert.equal(start.body.simulated, true);
  const id = start.body.conversation_id;
  const path = '/api/chat/' + id;
  for (const text of ['tomorrow evening', 'yes', 'yes']) assert.equal((await h.call('POST', path + '/messages', { text })).status, 200);
  const c = (await h.call('GET', path)).body.conversation;
  assert.equal(c.simulated, true);
  assert.equal(c.state, 'resolved');
  const auth = await h.login('viewer', 'viewer-pw');
  const record = await h.call('GET', '/api/ops/conversations/' + id + '/tms', undefined, auth);
  assert.equal(record.body.simulated, true);
  assert.deepEqual(record.body.shipment.next_attempt, { date: '2026-12-29', slot: 'evening' });
  const totals = (await h.call('GET', '/api/ops/metrics', undefined, auth)).body;
  const samples = (await h.call('GET', '/api/ops/metrics?source=simulation', undefined, auth)).body;
  assert.deepEqual([totals.rescued, totals.writeEvents.TMS_WRITE_OK, totals.writes], [0, 0, {}]);
  assert.deepEqual([samples.rescued, samples.writeEvents.TMS_WRITE_OK, samples.writes.succeeded], [1, 1, 1]);
  assert.equal((await h.call('POST', '/api/eval/conversations', { awb: start.body.awb, tms_api_key: 'grader-key' })).status, 404);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('an opt-out in a simulation cannot suppress another sample customer', async () => {
  const h = await boot({ OPT_OUT_SCOPE: 'phone' });
  const start = async () => (await h.call('POST', '/api/demo/simulate', { reason_code: 'COD_NOT_READY', language: 'en' })).body;
  const first = await start();
  await h.call('POST', '/api/chat/' + first.conversation_id + '/messages', { text: 'STOP' });
  const second = await start();
  assert.notEqual(first.awb, second.awb);
  assert.ok(second.messages.length);
  for (const text of ['ONLINE', 'yes']) await h.call('POST', '/api/chat/' + second.conversation_id + '/messages', { text });
  const chat = (await h.call('GET', '/api/chat/' + second.conversation_id)).body;
  assert.equal(chat.conversation.state, 'resolved');
  assert.match(chat.messages.at(-1).text, /simulated/i);
  assert.doesNotMatch(chat.messages.at(-1).text, /https?:/);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('a customer who selected cash is offered scheduling chips and a new slot', async () => {
  const h = await boot();
  const start = await h.call('POST', '/api/demo/simulate', { reason_code: 'COD_NOT_READY', language: 'en' });
  const path = '/api/chat/' + start.body.conversation_id;
  await h.call('POST', path + '/messages', { text: 'Online is fraud, I pay cash' });
  const c = (await h.call('GET', path)).body.conversation;
  assert.equal(c.cashOnly, true);
  for (const text of ['tomorrow evening', 'yes']) await h.call('POST', path + '/messages', { text });
  assert.equal((await h.store.getConversation(c.id))!.outcome, 'reattempt');
});

test('public demo start creates a sandbox NDR and returns a chat link', async () => {
  const h = await boot();
  const r = await h.call('POST', '/api/demo/start', { reason_code: 'ADDRESS_ISSUE', language: 'ta' });
  assert.equal(r.status, 200);
  assert.ok(r.body.conversation_id);
  assert.match(r.body.messages[0].text, /[஀-௿]/);
  assert.equal((await h.call('POST', '/api/demo/start', { reason_code: 'NOPE', language: 'ta' })).status, 400);
});
