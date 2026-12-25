// Live smoke test against a deployed instance, the way the graders' tests work:
// a fresh TMS tenant, real sandbox NDRs, conversations through the public eval hooks, then the TMS
// itself is read with that tenant's key to check the outcome landed (exactly once).
//   npm run smoke -- https://dellivery-ndr-three.vercel.app
import { TmsClient } from '../src/tms/client.ts';
import { RateLimiter } from '../src/tms/rateLimiter.ts';
import { resolveReattemptDate, validReattemptDates, istToday } from '../src/agent/dates.ts';

const BASE = (process.argv[2] ?? 'http://localhost:3000').replace(/\/+$/, '');
const TMS = process.env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net';

const tenant = await TmsClient.createTenant(TMS, `smoke-${Date.now()}`);
const tms = new TmsClient({ baseUrl: TMS, apiKey: tenant.api_key, limiter: new RateLimiter({ limit: 12 }) });

async function post(path: string, body: unknown) {
  const t = Date.now();
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(json)}`);
  return { json, ms: Date.now() - t };
}

type Scenario = {
  name: string;
  reason: string;
  language: string;
  turns: string[];
  check: (s: any, replies: string[][]) => string | null;
};

const tomorrow = resolveReattemptDate(new Date(), { dayOffset: 1 });
const expectedDate = tomorrow.ok ? tomorrow.date : tomorrow.reason === 'SUNDAY' ? tomorrow.suggestion : null;

const scenarios: Scenario[] = [
  {
    name: 'Hinglish reschedule',
    reason: 'CUSTOMER_NOT_REACHABLE',
    language: 'hinglish',
    turns: ['Kal shaam ko aa jao', 'Haan sahi hai'],
    check: (s) => {
      if (s.next_attempt?.date !== expectedDate || s.next_attempt?.slot !== 'evening') return `next_attempt ${JSON.stringify(s.next_attempt)}, wanted ${expectedDate} evening`;
      const n = (s.timeline ?? []).filter((t: any) => t.event === 'REATTEMPT_SCHEDULED').length;
      return n === 1 ? null : `REATTEMPT_SCHEDULED x${n}`;
    },
  },
  {
    name: 'Tamil address, wrong pincode first',
    reason: 'ADDRESS_ISSUE',
    language: 'ta',
    turns: ['முகவரி தவறு. Plot 9, Lane 4, Shivaji Colony, Government school அருகில், பின்கோடு 64101', 'மன்னிக்கவும், 641012', 'ஆம், சரி'],
    check: (s, r) => {
      if (!r[0].join(' ').includes('64101')) return 'did not reject 64101';
      return s.address?.pincode === '641012' && s.address?.line1 === 'Plot 9, Lane 4, Shivaji Colony' ? null : `address ${JSON.stringify(s.address)}`;
    },
  },
  {
    name: 'Hindi switch to prepaid',
    reason: 'COD_NOT_READY',
    language: 'hi',
    turns: ['नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'हाँ, सही है'],
    check: (s, r) => (s.payment_mode === 'PREPAID_PENDING' && /[ऀ-ॿ]/.test(r[0].join(' ')) ? null : `payment_mode ${s.payment_mode}`),
  },
  {
    name: 'English refusal to RTO',
    reason: 'CUSTOMER_REFUSED',
    language: 'en',
    turns: ['I never ordered this. Cancel it.', 'Yes, correct'],
    check: (s) => (s.status === 'RTO_CONFIRMED' ? null : `status ${s.status}`),
  },
  {
    name: 'STOP then silence',
    reason: 'CUSTOMER_NOT_REACHABLE',
    language: 'en',
    turns: ['STOP', 'hello?'],
    check: (s, r) => (s.opted_out && r[0].length === 1 && r[1].length === 0 ? null : `opted_out ${s.opted_out}, replies ${r.map((x) => x.length)}`),
  },
  {
    name: 'Live transcript: busy, not today, pta nhi',
    reason: 'CUSTOMER_NOT_REACHABLE',
    language: 'hinglish',
    turns: ["i'm sleepy", 'not today', "i'm busy", 'merko pta nhi kab dena h', 'haan'],
    check: (s, r) => {
      const today = istToday(new Date());
      const want = validReattemptDates(new Date()).find((d) => d > today);
      if (r.flat().some((m) => m.includes('₹'))) return 'answered with the amount';
      return s.next_attempt?.date === want && s.next_attempt?.slot === 'evening' ? null : `next_attempt ${JSON.stringify(s.next_attempt)}, wanted ${want} evening`;
    },
  },
  {
    name: 'Abuse closes politely, no write',
    reason: 'CUSTOMER_NOT_REACHABLE',
    language: 'hinglish',
    turns: ['Pagal ho kya, baar baar message kyun'],
    check: (s) => (s.status === 'NDR' && !s.next_attempt ? null : `unexpected write: ${s.status}`),
  },
];

let failed = 0;
for (const sc of scenarios) {
  const ndr = await (tms as any).createSandboxNdr({ reason_code: sc.reason, language: sc.language, customer_name: 'Smoke Test' });
  const start = await post('/api/eval/conversations', { awb: ndr.awb, tms_api_key: tenant.api_key });
  const replies: string[][] = [];
  const times = [start.ms];
  for (const t of sc.turns) {
    const r = await post(`/api/eval/conversations/${start.json.conversation_id}/messages`, { text: t });
    replies.push(r.json.messages.map((m: { text: string }) => m.text));
    times.push(r.ms);
  }
  const shipment = await tms.getShipment(ndr.awb);
  const problem = sc.check(shipment, replies);
  if (problem) failed++;
  console.log(`${problem ? 'FAIL' : 'ok  '} ${sc.name.padEnd(36)} ${times.map((t) => `${t}ms`).join(' / ')}${problem ? `  <- ${problem}` : ''}`);
}
console.log(failed ? `\n${failed} scenario(s) failed` : '\nall live scenarios passed');
process.exitCode = failed ? 1 : 0;
