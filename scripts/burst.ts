// Exercise the actual client, limiter and conversation engine without consuming the shared sandbox quota.
// Default: each chat is opened by its own read (how the graders' hook works). --feed: one page of the feed opens all of
// them (how the pilot works), so almost the whole minute is left for bookings.
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/engine.ts';
import { Store } from '../src/store.ts';
import { TmsClient } from '../src/tms/client.ts';
import { RateLimiter } from '../src/tms/rateLimiter.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { FakeTms } from '../test/support/fakeTms.ts';

const now = () => new Date('2026-12-28T04:30:00Z');
const store = await Store.open(':memory:', { now });
const sandbox = new FakeTms({ now });
const limit = 28;
const feed = process.argv.includes('--feed');
const calls: number[] = [];
const client = new TmsClient({
  apiKey: sandbox.apiKey, baseUrl: 'https://local.invalid', limiter: new RateLimiter({ limit, reserve: 7 }),
  fetchImpl: async (url, init) => {
    calls.push(Date.now());
    const path = new URL(url);
    if (path.pathname === '/v1/ndr') {
      if (!path.searchParams.has('awb')) return Response.json(await sandbox.listNdrs({ status: 'open', page: 1, perPage: 50 }));
      const ndr = await sandbox.getNdrByAwb(path.searchParams.get('awb')!);
      return Response.json({ data: [ndr], page: 1, per_page: 1, total: 1, next_page: null });
    }
    const awb = path.pathname.match(/^\/v1\/shipments\/([^/]+)\/reattempt$/)?.[1];
    assert.ok(awb);
    const key = new Headers(init?.headers).get('idempotency-key');
    assert.ok(key);
    return Response.json(await sandbox.write('reattempt', awb, JSON.parse(String(init?.body)), key));
  },
});
const agent = new Agent({ store, now, writer: new WriteExecutor(store, now), tmsFor: () => client,
  config: { reminderAfterMs: 900000, handoffAfterMs: 1800000, optOutScope: 'shipment', opsContact: 'desk' } });
const awbs = Array.from({ length: 25 }, () => sandbox.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' }).awb);
const page = feed ? (await client.listNdrs({ status: 'open' })).data : [];
const chats = await Promise.all(awbs.map(async (awb) => {
  let c;
  if (feed) {
    c = (await agent.enqueue(page.find((n) => n.awb === awb)!, client.apiKey, 'poller'))!;
    await agent.contact(c.id);
  } else c = (await agent.startByAwb(awb, client.apiKey, 'eval')).conversation;
  await agent.handleCustomerMessage(c.id, 'tomorrow evening');
  return c;
}));
const start = Date.now();
const ms = await Promise.all(chats.map(async c => {
  await agent.handleCustomerMessage(c.id, 'yes');
  const delay = Date.now() - start;
  assert.equal(sandbox.events(c.awb, 'REATTEMPT_SCHEDULED'), 1);
  assert.equal((await store.getConversation(c.id))?.state, 'resolved');
  return delay;
}));
ms.sort((a,b) => a - b);
assert.equal(calls.length, feed ? 26 : 50);
assert.equal(sandbox.writeCalls.length, 25);
const peak = Math.max(...calls.map(t => calls.filter(v => v > t - 60000 && v <= t).length));
assert.ok(peak <= 30);
console.log({ openedBy: feed ? 'one feed page' : 'one read each', booked: ms.length, peakCallsPerMinute: peak, over10s: ms.filter(t => t > 10000).length,
  medianMs: ms[12], p95Ms: ms[23], maxMs: ms.at(-1) });
store.client.close();
