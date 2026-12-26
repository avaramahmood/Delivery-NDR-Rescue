import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Store, type Conversation, type EventRow } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent, tenantIdOf } from '../src/agent/engine.ts';
import { createApp, createTick } from '../src/server.ts';
import { loadConfig } from '../src/config.ts';
import { tellStory } from '../src/story.ts';
import { disputeRates, chanceOf } from '../src/metrics.ts';
import { weeklyReview, trainingRows, splitOf } from '../src/review.ts';
import { FakeTms } from './support/fakeTms.ts';

const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function boot(env: Record<string, string> = {}, source: 'demo' | 'eval' = 'demo') {
  let clock = Date.parse('2026-12-28T04:30:00Z'); // Monday 10:00 IST
  const now = () => new Date((clock += 5));
  const config = loadConfig({ NODE_ENV: 'test', SESSION_SECRET: 's3', OPS_ADMIN_PASSWORD: 'admin-pw', OPS_AGENT_PASSWORD: 'agent-pw', OPS_VIEWER_PASSWORD: 'viewer-pw', ...env });
  const store = await Store.open(':memory:', { now, secret: 's3' });
  const tms = new FakeTms({ apiKey: 'k', now });
  const writer = new WriteExecutor(store);
  const reader = { read: async () => ({ intent: 'reschedule', confidence: 0.3, ranked: [] }) };
  const agent = new Agent({ store, writer, tmsFor: () => tms, now, config: config.agent, reader });
  const deps = { config, store, agent, writer, tmsFor: () => tms, opsTms: tms, now };
  const server = createApp(deps).listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const as = async (role: string, method: string, path: string, body?: unknown) => {
    const t = ((await (await fetch(`${base}/api/ops/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role, password: `${role}-pw`, user: 'Fatima' }) })).json()) as { token: string }).token;
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'Asha Verma', phone: '9876543210', preferred_language: 'en' } });
  const id = (await agent.startByAwb(ndr.awb, 'k', source)).conversation.id;
  const conv = async () => (await store.getConversation(id))!;
  return { store, tms, agent, as, ndr, id, conv, say: (t: string) => agent.handleCustomerMessage(id, t), tick: createTick(deps), move: (ms: number) => (clock += ms), now };
}

test('approval mode: a yes is held, nothing reaches the TMS until a person approves, and then it is booked once', async () => {
  const h = await boot();
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('tomorrow evening');
  assert.match((await h.say('yes')).join(' '), /team is checking this/);
  assert.equal(h.tms.writeCalls.length, 0);
  let c = await h.conv();
  assert.deepEqual([c.state, c.needs_ops, c.ops_reason], ['handed_off', 1, 'needs_approval']);
  assert.match((await h.say('ok thanks')).join(' '), /team is checking this/, 'a thank you changes nothing');
  assert.equal((await h.as('viewer', 'POST', `/api/ops/conversations/${h.id}/decision`, { approve: true })).status, 403);
  assert.equal((await h.as('agent', 'POST', `/api/ops/conversations/${h.id}/decision`, { approve: true })).status, 200);
  c = await h.conv();
  assert.deepEqual([c.state, c.outcome, c.needs_ops, c.pending], ['resolved', 'reattempt', 0, null]);
  assert.deepEqual(h.tms.shipments.get(h.ndr.awb)!.next_attempt, { date: '2026-12-29', slot: 'evening' });
  assert.equal((await h.as('agent', 'POST', `/api/ops/conversations/${h.id}/decision`, { approve: true })).status, 422, 'a second click does nothing');
  assert.equal(await h.store.doubleBookings(), 0);
});

test('approval mode: a customer who changes their mind takes the request back', async () => {
  const h = await boot();
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('tomorrow evening');
  await h.say('yes');
  assert.match((await h.say('no, make it wednesday morning')).join(' '), /Wed, 30 Dec, morning/);
  assert.deepEqual([(await h.conv()).state, (await h.conv()).needs_ops], ['awaiting_confirm', 0]);
  await assert.rejects(h.agent.decide(h.id, true, 'Fatima'), /Nothing is waiting/);
  await h.say('yes');
  await h.agent.decide(h.id, true, 'Fatima');
  assert.deepEqual(h.tms.shipments.get(h.ndr.awb)!.next_attempt, { date: '2026-12-30', slot: 'morning' });
});

test('approval mode: declining books nothing; a stale or past request cannot be approved', async () => {
  const h = await boot();
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('today evening');
  await h.say('yes');
  await h.agent.control.set(h.ndr.brand, 'paused', 'Fatima');
  await h.say('actually I am travelling');
  await assert.rejects(h.agent.decide(h.id, true, 'Fatima'), /wrote again/);
  assert.equal((await h.agent.decide(h.id, false, 'Fatima')).state, 'awaiting_reply');
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('today evening');
  await h.say('yes');
  h.move(14 * 3_600_000);
  await assert.rejects(h.agent.decide(h.id, true, 'Fatima'), /already passed/);
  assert.equal(h.tms.writeCalls.length, 0);
});

test('visits mode: the bot books a visit by itself, but an address change waits for a person', async () => {
  const h = await boot();
  await h.agent.control.set(h.ndr.brand, 'visits', 'Fatima');
  await h.say('my new address is Flat 402, Rose Lane, near Shiv temple, 400069');
  await h.say('yes');
  assert.equal((await h.conv()).ops_reason, 'needs_approval');
  assert.equal(h.tms.writeCalls.length, 0);
  await h.agent.decide(h.id, true, 'Fatima');
  assert.equal((await h.conv()).outcome, 'address_update');
  await h.say('tomorrow evening');
  await h.say('yes');
  assert.deepEqual([(await h.conv()).state, (await h.conv()).outcome], ['resolved', 'reattempt']);
});

test('approval mode keeps the reason a person was already needed', async () => {
  const h = await boot();
  await h.store.updateConversation(h.id, { needs_ops: 1, ops_reason: 'courier_disputed' });
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('tomorrow evening');
  await h.say('yes');
  await h.agent.decide(h.id, true, 'Fatima');
  assert.deepEqual([(await h.conv()).needs_ops, (await h.conv()).ops_reason], [1, 'courier_disputed']);
});

test('a paused brand: people answer, the customer is told once, STOP still works, nobody is reminded', async () => {
  const h = await boot();
  await h.say('tomorrow evening');
  await h.agent.control.set(h.ndr.brand, 'paused', 'Fatima');
  assert.match((await h.say('yes')).join(' '), /asked our delivery team/);
  assert.deepEqual(await h.say('hello?'), [], 'told once');
  assert.equal(h.tms.writeCalls.length, 0);
  assert.equal((await h.conv()).ops_reason, 'brand_paused');
  h.move(3 * 3_600_000);
  assert.equal((await h.agent.sweepReminders()).reminded, 0);
  await h.say('STOP');
  assert.equal((await h.conv()).state, 'opted_out');
});

test('a paused brand sends no first message and does not hold up the others', async () => {
  const h = await boot();
  const at = new Date(h.now().getTime() - 60_000).toISOString();
  const a = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', brand: 'Paused Co', attempted_at: at });
  const b = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', brand: 'Open Co', attempted_at: new Date(Date.parse(at) - 60_000).toISOString() });
  const [p, o] = [await h.agent.enqueue(a, 'k', 'poller'), await h.agent.enqueue(b, 'k', 'poller')];
  await h.agent.control.set('Paused Co', 'paused', 'Fatima');
  assert.deepEqual(await h.agent.contact(p.id), []);
  assert.equal((await h.store.getConversation(p.id))!.state, 'queued');
  assert.deepEqual(await h.store.freshQueued(tenantIdOf('k'), new Date(Date.parse(at) - 3_600_000), 1, await h.agent.control.paused()), [o.id]);
});

test('automated test chats always see the normal bot', async () => {
  const h = await boot({}, 'eval');
  await h.agent.control.set(h.ndr.brand, 'paused', 'Fatima');
  await h.say('tomorrow evening');
  await h.agent.control.set(h.ndr.brand, 'approve', 'Fatima');
  await h.say('yes');
  assert.equal((await h.conv()).state, 'resolved');
});

test('a setting survives a restart, ends by itself on the shared demo, and says who made it', async () => {
  const h = await boot();
  const r = await h.as('agent', 'POST', '/api/ops/brand-modes', { brand: h.ndr.brand, mode: 'paused' });
  assert.equal(r.body.by, 'Fatima');
  assert.equal((await h.as('viewer', 'POST', '/api/ops/brand-modes', { brand: h.ndr.brand, mode: 'live' })).status, 403);
  assert.equal((await h.as('agent', 'POST', '/api/ops/brand-modes', { brand: 'Nobody', mode: 'paused' })).status, 404);
  const { BrandControl } = await import('../src/control.ts');
  assert.equal((await new BrandControl(h.store, h.now).get(h.ndr.brand)).mode, 'paused');
  h.move(61 * 60_000);
  assert.equal((await h.agent.control.get(h.ndr.brand)).mode, 'live');
  assert.equal((await h.store.eventsOfType('BRAND_MODE_SET')).length, 1);
});

test('what happened: a booking shows the read-back, the yes and the TMS answer in order', async () => {
  const h = await boot();
  await h.say('tomorrow evening');
  await h.say('yes');
  const s = (await h.as('viewer', 'GET', `/api/ops/conversations/${h.id}/story`)).body;
  const titles = s.steps.map((x: any) => x.title).join(' | ');
  assert.match(titles, /A delivery failed.*messaged the customer in English.*read back a new visit.*customer said yes.*Sent to the TMS: a visit on Tue, 29 Dec, evening.*TMS accepted it/);
  assert.equal(s.steps.find((x: any) => x.title === 'The customer said yes').quote, 'yes');
  assert.match(s.steps.find((x: any) => /read back/.test(x.title)).quote, /29 Dec, evening/);
  assert.ok(s.checks.every((c: any) => c.ok === true), JSON.stringify(s.checks));
  await h.say('make it wednesday');
  assert.match((await h.as('viewer', 'GET', `/api/ops/conversations/${h.id}/story`)).body.steps.at(-1).title, /asked for a change after it was booked/);
});

test('what happened: a booking without a yes is reported as one, and a lost reply is explained', async () => {
  const h = await boot();
  await h.say('tomorrow evening');
  await h.say('yes');
  const c = await h.conv();
  const [m, e, w] = [await h.store.listMessages(h.id), await h.store.listEvents({ conversationId: h.id }), await h.store.writesForNdr(h.ndr.awb, h.ndr.ndr_id)];
  const noYes = tellStory(c, m, e.filter((x) => x.type !== 'CUSTOMER_CONFIRMED'), w);
  assert.ok(noYes.checks.some((x) => x.ok === false && /No customer yes/.test(x.text)));
  assert.ok(tellStory(c, m, e, w.map((x) => ({ ...x, verified_by: 'readback' }))).checks.some((x) => /lost a reply/.test(x.text)));
  assert.ok(tellStory(c, m, e, [...w, { ...w[0]!, key: 'other' }]).checks.some((x) => x.ok === false && /2 visits/.test(x.text)));
});

test('dispute rates: few replies give no verdict; a clearly worse city stands out; a normal big one does not', () => {
  const mk = (city: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${city}${i}`, city, first_reply_at: 'x' }) as Conversation);
  const all = [...mk('Mumbai', 400), ...mk('Patna', 150), ...mk('Jaipur', 5), ...mk('Pune', 300)];
  const bad = new Set([...Array.from({ length: 20 }, (_, i) => `Mumbai${i}`), ...Array.from({ length: 30 }, (_, i) => `Patna${i}`), ...Array.from({ length: 3 }, (_, i) => `Jaipur${i}`), ...Array.from({ length: 15 }, (_, i) => `Pune${i}`)]);
  const r = disputeRates(all, bad);
  assert.deepEqual(r[0], { city: 'Patna', replied: 150, disputed: 30, pct: 20, enough: true, unusual: true });
  assert.equal(r.find((x) => x.city === 'Mumbai')!.unusual, false, 'most complaints in number, normal in rate');
  assert.deepEqual([r.find((x) => x.city === 'Jaipur')!.enough, r.find((x) => x.city === 'Jaipur')!.unusual], [false, false]);
  assert.ok(Math.abs(chanceOf(2, 3, 0.5) - 0.5) < 1e-9);
  assert.equal(chanceOf(0, 10, 0.1), 1);
  assert.ok(chanceOf(400, 2000, 0.05) < 1e-9);
});

test('weekly check: judged messages stay on the list, count towards accuracy and export masked', async () => {
  const h = await boot();
  await h.say('I am Asha Verma, call 9876543210, I am busy with some work just now');
  const list = async () => (await h.as('agent', 'GET', '/api/ops/review')).body;
  const [item] = (await list()).items;
  assert.ok(item && item.verdict === null);
  assert.doesNotMatch(item.text, /9876543210|Asha/);
  await h.as('agent', 'POST', `/api/ops/conversations/${h.id}/corrections`, { event_id: item.id, intent: item.intent });
  const after1 = await list();
  assert.deepEqual([after1.checked, after1.right, after1.items[0].verdict], [1, 1, 'right']);
  await h.as('agent', 'POST', `/api/ops/conversations/${h.id}/corrections`, { event_id: item.id, intent: 'postpone' });
  assert.deepEqual([(await list()).right, (await list()).items[0].correct], [0, 'postpone']);
  const rows = await trainingRows(h.store);
  assert.deepEqual(rows.map((r) => r.label), ['postpone'], 'the last word wins, once');
  assert.ok(rows.every((r) => r.split === splitOf(item.id) && !/9876543210|Asha/.test(String(r.text))));
  const share = Array.from({ length: 2000 }, (_, i) => splitOf(i)).filter((x) => x === 'test').length / 2000;
  assert.ok(share > 0.16 && share < 0.24);
  assert.equal((await weeklyReview(h.store, h.now())).week, '2026-12-28');
});

test('erasing a case removes every personal detail and keeps the booking, the result and STOP', async () => {
  const h = await boot();
  await h.say('my new address is Flat 402, Rose Lane, near Shiv temple, 400069');
  await assert.rejects(h.agent.erase(h.id, 'x'), /still open/);
  await h.say('yes');
  await h.say('tomorrow evening');
  await h.say('yes');
  assert.equal((await h.as('agent', 'POST', `/api/ops/conversations/${h.id}/erase`, {})).status, 403, 'admins only');
  assert.equal((await h.as('admin', 'POST', `/api/ops/conversations/${h.id}/erase`, {})).status, 200);
  const dump = JSON.stringify([await h.conv(), await h.store.listMessages(h.id), await h.store.listEvents({ conversationId: h.id }), await h.store.writesForNdr(h.ndr.awb, h.ndr.ndr_id)]);
  assert.doesNotMatch(dump, /Rose Lane|Shiv|400069|Asha|Verma|3210/);
  const c = await h.conv();
  assert.deepEqual([c.outcome, c.awb], ['reattempt', h.ndr.awb]);
  assert.equal(await h.store.doubleBookings(), 0);
  assert.ok((await h.as('viewer', 'GET', `/api/ops/conversations/${h.id}/story`)).body.checks.length);
  const events = (await h.store.listEvents({ conversationId: h.id })) as EventRow[];
  assert.ok(events.some((e) => e.type === 'PERSONAL_DETAILS_ERASED'));
});

test('automatic clean-up is off unless a number of days is set, and never touches an open case', async () => {
  for (const [days, want] of [['0', 'Asha Verma'], ['30', 'Erased']] as const) {
    const h = await boot({ RETENTION_DAYS: days });
    const open = (await h.agent.startByAwb(h.tms.addNdr({ reason_code: 'CUSTOMER_REFUSED' }).awb, 'k', 'demo')).conversation.id;
    await h.say('tomorrow evening');
    await h.say('yes');
    await h.store.updateConversation(open, { mode: 'human' }); // a person has it: not swept to the desk
    h.move(31 * 86_400_000);
    await h.tick();
    assert.equal((await h.conv()).customer_name, want);
    assert.notEqual((await h.store.getConversation(open))!.customer_name, 'Erased');
  }
});

test('the desk queue: a customer who wrote is waiting, one who never answered is only on the call list', async () => {
  const h = await boot();
  const quiet = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.agent.startFromNdr(quiet, 'k', 'poller');
  const silent = (await h.store.findConversationByNdr(tenantIdOf('k'), quiet.ndr_id))!;
  await h.store.updateConversation(silent.id, { needs_ops: 1, ops_reason: 'no_reply', state: 'handed_off' });
  await h.say('I want to talk to a person');
  const stopped = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const st = await h.agent.startFromNdr(stopped, 'k', 'poller');
  await h.store.updateConversation(st.conversation.id, { needs_ops: 1, ops_reason: 'stalled', first_reply_at: '2026-12-28T04:31:00.000Z' });
  const all = (await h.as('viewer', 'GET', '/api/ops/metrics')).body;
  assert.deepEqual([all.needsOps, all.wentQuiet, all.contacted], [1, 2, 3]);
  const main = (await h.as('viewer', 'GET', '/api/ops/metrics?source=main')).body;
  assert.deepEqual([main.needsOps, main.wentQuiet, main.contacted, main.feedLeftOut], [1, 0, 1, 1]);
  const list = (await h.as('viewer', 'GET', '/api/ops/conversations?sort=urgent')).body.conversations;
  assert.equal(list[0].id, h.id);
  assert.equal(list.length, 3);
  assert.equal((await h.as('viewer', 'GET', '/api/ops/conversations?source=main')).body.conversations.length, 1);
});

test('time filter: old chats leave the numbers and the list', async () => {
  const h = await boot();
  await h.store.updateConversation(h.id, { contacted_at: '2020-01-01T00:00:00.000Z' });
  assert.equal((await h.as('viewer', 'GET', '/api/ops/metrics?hours=24')).body.contacted, 0);
  assert.equal((await h.as('viewer', 'GET', '/api/ops/conversations?hours=24')).body.conversations.length, 0);
  assert.equal((await h.as('viewer', 'GET', '/api/ops/metrics')).body.contacted, 1);
});

test('test chats leave the queue after 12 quiet hours, keep their record, and still answer; real cases stay', async () => {
  const h = await boot();
  await h.say('I want to talk to a person');
  const real = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  await h.agent.startFromNdr(real, 'k', 'poller');
  const r = (await h.store.findConversationByNdr(tenantIdOf('k'), real.ndr_id))!;
  await h.store.updateConversation(r.id, { needs_ops: 1, ops_reason: 'no_reply' });
  assert.equal(await h.agent.endOldTests(), 0);
  h.move(13 * 3_600_000);
  assert.equal(await h.agent.endOldTests(), 1);
  assert.equal((await h.conv()).needs_ops, 0);
  assert.equal((await h.store.getConversation(r.id))!.needs_ops, 1);
  assert.ok((await h.store.listMessages(h.id)).length >= 2);
  assert.ok((await h.say('tomorrow evening')).length > 0);
});

test('one parcel, one chat: a silent webhook case closes when the same parcel is opened by a tester', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const hook = await h.agent.enqueue(ndr, 'k', 'webhook');
  await h.agent.contact(hook.id);
  const { conversation } = await h.agent.startByAwb(ndr.awb, 'k', 'eval');
  assert.equal((await h.store.getConversation(hook.id))!.state, 'closed');
  assert.equal(conversation.state, 'awaiting_reply');
});
