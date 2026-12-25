import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PolicyKb } from '../src/agent/kb.ts';
import { IntentClassifier } from '../src/agent/llm.ts';

const kb = PolicyKb.load();

test('KB answers a grounded policy question, in the asked language', () => {
  const en = kb.answer('Is this message genuine or a scam?', 'en');
  assert.equal(en?.id, 'genuine');
  const hi = kb.answer('क्या यह मैसेज असली है?', 'hi');
  assert.equal(hi?.id, 'genuine');
  assert.match(hi!.text, /[ऀ-ॿ]/);
});

test('KB tolerates Hinglish spelling variants (character-level signal)', () => {
  assert.equal(kb.answer('kitne paise dene honge', 'hinglish')?.id, 'amount');
});

test('KB abstains instead of guessing when nothing is close enough', () => {
  assert.equal(kb.answer('What is the capital of France?', 'en'), null);
  assert.equal(kb.answer('Is there an extra charge for redelivery?', 'en'), null, 'not in policy: must abstain, not invent');
});

type FakeReply = { status: number; body?: unknown } | 'timeout';
function fakeFetch(replies: Record<string, FakeReply[]>, seen: { url: string; body: any }[]) {
  return async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    seen.push({ url, body });
    const host = new URL(url).host;
    const next = replies[host]?.shift() ?? { status: 500 };
    if (next === 'timeout') {
      await new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    }
    const n = next as { status: number; body?: unknown };
    return new Response(JSON.stringify(n.body ?? {}), { status: n.status, headers: { 'content-type': 'application/json' } });
  };
}
const completion = (content: string) => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 200, completion_tokens: 50 },
});

const providers = [
  { name: 'groq', baseUrl: 'https://groq.test/openai/v1', apiKey: 'k1', model: 'm1', priceInPerM: 0.15, priceOutPerM: 0.75 },
  { name: 'openrouter', baseUrl: 'https://or.test/api/v1', apiKey: 'k2', model: 'm2', priceInPerM: 0, priceOutPerM: 0 },
];

test('classifier returns a schema-valid intent with a cost', async () => {
  const seen: { url: string; body: any }[] = [];
  const c = new IntentClassifier({
    providers,
    timeoutMs: 1000,
    usdToInr: 88,
    fetchImpl: fakeFetch({ 'groq.test': [{ status: 200, body: completion('{"intent":"reschedule","day_offset":1,"slot":"afternoon","confidence":0.9}') }] }, seen),
  });
  const r = await c.classify({ text: 'kal office mein dena dopahar ko', lang: 'hinglish', reason: 'CUSTOMER_NOT_REACHABLE', state: 'awaiting_reply' });
  assert.deepEqual(r?.intent, { intent: 'reschedule', day_offset: 1, slot: 'afternoon', confidence: 0.9 });
  assert.equal(r?.provider, 'groq');
  assert.ok(r!.costInr > 0);
});

test('classifier falls back to the next provider on timeout, error or malformed JSON', async () => {
  const seen: { url: string; body: any }[] = [];
  const c = new IntentClassifier({
    providers,
    timeoutMs: 50,
    usdToInr: 88,
    fetchImpl: fakeFetch(
      {
        'groq.test': ['timeout'],
        'or.test': [{ status: 200, body: completion('{"intent":"prepaid","day_offset":null,"slot":null,"confidence":0.8}') }],
      },
      seen,
    ),
  });
  const r = await c.classify({ text: 'link bhejo', lang: 'hinglish', reason: 'COD_NOT_READY', state: 'awaiting_reply' });
  assert.equal(r?.provider, 'openrouter');
  assert.equal(r?.intent.intent, 'prepaid');
});

test('classifier returns null (abstain) when every provider fails or answers off-schema', async () => {
  const seen: { url: string; body: any }[] = [];
  const c = new IntentClassifier({
    providers,
    timeoutMs: 1000,
    usdToInr: 88,
    fetchImpl: fakeFetch({ 'groq.test': [{ status: 200, body: completion('{"intent":"give_discount"}') }], 'or.test': [{ status: 503 }] }, seen),
  });
  assert.equal(await c.classify({ text: 'x', lang: 'en', reason: 'COD_NOT_READY', state: 'awaiting_reply' }), null);
});

test('the prompt sent to the provider carries only masked text', async () => {
  const seen: { url: string; body: any }[] = [];
  const c = new IntentClassifier({
    providers: [providers[0]],
    timeoutMs: 1000,
    usdToInr: 88,
    fetchImpl: fakeFetch({ 'groq.test': [{ status: 200, body: completion('{"intent":"unknown","day_offset":null,"slot":null,"confidence":0.2}') }] }, seen),
  });
  await c.classify({ text: 'call me on 9876543210, pin 560038', lang: 'en', reason: 'ADDRESS_ISSUE', state: 'awaiting_reply', customerName: 'Asha Verma' });
  const sent = JSON.stringify(seen[0].body);
  assert.doesNotMatch(sent, /9876543210|560038|Asha/);
});
