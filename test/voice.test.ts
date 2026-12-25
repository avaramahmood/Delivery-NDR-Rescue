import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { digitsToText, menuTwiml, replyTwiml, TwilioDialer, voiceToken, twilioSignature } from '../src/voice/twilio.ts';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { createApp } from '../src/server.ts';
import { loadConfig } from '../src/config.ts';
import { FakeTms } from './support/fakeTms.ts';

const NOW = new Date('2026-12-28T04:30:00Z'); // Monday 10:00 IST
const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

test('keypad digits become a message in the customer\'s language', () => {
  assert.equal(digitsToText('hinglish', '2', 'awaiting_reply'), 'kal shaam');
  assert.equal(digitsToText('ta', '1', 'awaiting_reply'), 'நாளை காலை');
  assert.equal(digitsToText('hi', '1', 'awaiting_confirm'), 'हाँ');
  assert.equal(digitsToText('en', '9', 'awaiting_reply'), 'STOP');
  assert.equal(digitsToText('en', '7', 'awaiting_reply'), null);
});

test('the call menu speaks the right language and voice, and escapes XML', () => {
  const xml = menuTwiml('ta', { brand: 'Plum & Co' }, 'https://x.test/api/voice/gather?c=1&t=abc');
  assert.match(xml, /<Gather[^>]+language="ta-IN"/);
  assert.match(xml, /Plum &amp; Co/);
  assert.match(xml, /action="https:\/\/x\.test\/api\/voice\/gather\?c=1&amp;t=abc"/);
  const reply = replyTwiml('hi', ['पुष्टि करें: डिलीवरी मंगलवार'], { gatherUrl: 'https://x.test/g', confirm: true });
  assert.match(reply, /<Say[^>]+language="hi-IN"/);
  assert.match(reply, /<Gather/);
});

test('the dialer calls the verified test number in the sandbox, with signed webhook URLs', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const dialer = new TwilioDialer(
    { accountSid: 'AC123', authToken: 'tok', fromNumber: '+15550001111', testNumber: '+919999900000', publicUrl: 'https://api.test', secret: 's3cret' },
    { getPhone: async () => '9876543210', fetchImpl: async (url: string, init?: RequestInit) => (calls.push({ url, init: init! }), new Response('{}', { status: 201 })) },
  );
  const ok = await dialer.call({ id: 'conv-1' } as never, 'en');
  assert.equal(ok, true);
  assert.equal(calls[0].url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Calls.json');
  const body = new URLSearchParams(String(calls[0].init.body));
  assert.equal(body.get('To'), '+919999900000');
  assert.equal(body.get('From'), '+15550001111');
  assert.equal(body.get('Url'), `https://api.test/api/voice/twiml?c=conv-1&t=${voiceToken('s3cret', 'conv-1')}`);
  assert.match(String((calls[0].init.headers as Record<string, string>).authorization), /^Basic /);
});

test('Twilio signature check rejects tampered parameters', () => {
  const sig = twilioSignature('tok', 'https://api.test/api/voice/gather?c=1', { Digits: '1', CallSid: 'CA1' });
  assert.equal(twilioSignature('tok', 'https://api.test/api/voice/gather?c=1', { CallSid: 'CA1', Digits: '1' }), sig);
  assert.notEqual(twilioSignature('tok', 'https://api.test/api/voice/gather?c=1', { Digits: '2', CallSid: 'CA1' }), sig);
});

async function boot() {
  const config = loadConfig({ NODE_ENV: 'test', SESSION_SECRET: 'session-secret', CRON_SECRET: 'c', PUBLIC_URL: 'https://api.test' });
  const store = await Store.open(':memory:', { now: () => NOW });
  const tms = new FakeTms({ now: () => NOW });
  const writer = new WriteExecutor(store);
  const agent = new Agent({ store, writer, tmsFor: () => tms, now: () => NOW, config: config.agent });
  const app = createApp({ config, store, agent, writer, tmsFor: () => tms, now: () => NOW });
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const form = async (path: string, params: Record<string, string>) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    return { status: res.status, text: await res.text() };
  };
  return { store, tms, agent, form };
}

test('a whole booking over the phone keypad: menu, press 2, press 1 to confirm', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { conversation } = await h.agent.startByAwb(ndr.awb, h.tms.apiKey, 'eval');
  const q = `c=${conversation.id}&t=${voiceToken('session-secret', conversation.id)}`;
  const menu = await h.form(`/api/voice/twiml?${q}`, {});
  assert.equal(menu.status, 200);
  assert.match(menu.text, /<Gather/);
  const step1 = await h.form(`/api/voice/gather?${q}`, { Digits: '2' });
  assert.match(step1.text, /<Gather/, 'asks to confirm');
  await h.form(`/api/voice/gather?${q}`, { Digits: '1' });
  assert.deepEqual(h.tms.shipments.get(ndr.awb)!.next_attempt, { date: '2026-12-29', slot: 'evening' });
});

test('voice webhooks reject a bad token', async () => {
  const h = await boot();
  const ndr = h.tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { conversation } = await h.agent.startByAwb(ndr.awb, h.tms.apiKey, 'eval');
  assert.equal((await h.form(`/api/voice/gather?c=${conversation.id}&t=forged`, { Digits: '1' })).status, 403);
});

test('no reply after the reminder: the agent places one call before handing off', async () => {
  let clock = NOW;
  const store = await Store.open(':memory:', { now: () => clock });
  const tms = new FakeTms({ now: () => clock });
  const placed: string[] = [];
  const agent = new Agent({
    store,
    writer: new WriteExecutor(store),
    tmsFor: () => tms,
    now: () => clock,
    voice: { call: async (c) => (placed.push(c.id), true) },
    config: { reminderAfterMs: 15 * 60_000, handoffAfterMs: 30 * 60_000, optOutScope: 'shipment', opsContact: 'x' },
  });
  const ndr = tms.addNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { conversation } = await agent.startByAwb(ndr.awb, tms.apiKey, 'eval');
  const advance = (min: number) => (clock = new Date(clock.getTime() + min * 60_000));
  advance(16);
  await agent.sweepReminders(); // reminder
  advance(31);
  await agent.sweepReminders(); // call
  assert.deepEqual(placed, [conversation.id]);
  assert.equal((await store.getConversation(conversation.id))!.state, 'awaiting_reply');
  advance(31);
  await agent.sweepReminders(); // hand-off
  assert.equal((await store.getConversation(conversation.id))!.state, 'handed_off');
  assert.equal(placed.length, 1, 'only one call');
});
