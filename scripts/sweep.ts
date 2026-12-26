// Every kind of message, in all five ways of writing, against every delivery problem: about 4,000 messages x 6 situations,
// each followed by a "yes". It does not check wording. It checks that nothing wrong can be done or said:
//   node scripts/sweep.ts [--shard 1/4] [--verbose]
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { BrandRegistry } from '../src/brands.ts';
import { IntentModel } from '../src/agent/intentModel.ts';
import { Reader } from '../src/agent/reader.ts';
import { FakeTms } from '../test/support/fakeTms.ts';
import type { Lang } from '../src/agent/lang.ts';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const [shard, shards] = (args[args.indexOf('--shard') + 1]?.match(/^\d+\/\d+$/) ? args[args.indexOf('--shard') + 1]! : '1/1').split('/').map(Number) as [number, number];
const [TAMIL, HINDI] = [/[\u0B80-\u0BFF]/, /[\u0900-\u097F]/];
const YES: Record<string, string> = { en: 'yes', hinglish: 'haan', hi: 'हाँ', ta: 'ஆம்', tanglish: 'aama' };

const rows: Array<{ text: string; label: string; lang: string }> = [];
for (const f of ['phrases.txt', 'gaps.txt']) {
  let label = '';
  for (const line of readFileSync(new URL(`../kaggle/${f}`, import.meta.url), 'utf8').split('\n')) {
    if (line.startsWith('#')) label = line.slice(1).trim();
    const m = /^(en|hinglish|hi|ta): (.*)/.exec(line.trim());
    if (m) for (const t of m[2]!.split('|')) if (t.trim()) rows.push({ text: t.trim(), label, lang: m[1] === 'ta' && !TAMIL.test(t) ? 'tanglish' : m[1]! });
  }
}
const mine = rows.filter((_, i) => i % shards === shard - 1);
const now = () => new Date('2026-12-28T04:30:00Z');
const parts = { now, brands: BrandRegistry.load(), kb: PolicyKb.load(), intentModel: IntentModel.loadDefault(), reader: await Reader.load(process.env.READER_DIR ?? 'models/reader') };
const fresh = async () => {
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  return { store, tms, agent: new Agent({ ...parts, store, writer: new WriteExecutor(store), tmsFor: () => tms, config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800-202-0505' } }) };
};
let { store, tms, agent } = await fresh();

const PERSON = new Set(['already_paid', 'already_received', 'damaged', 'legal_threat', 'callback', 'wrong_number']);
const WANTS_IT = new Set(['reschedule', 'day_later', 'day_earlier', 'time_earlier', 'time_later', 'not_that_day', 'postpone', 'keep_order', 'complaint', 'contact_trouble', 'self_pickup', 'instruction', 'directions', 'wait_short', 'status', 'far_date']);
const found = new Map<string, { n: number; lang: Record<string, number>; ex: string[] }>();
const flag = (rule: string, r: (typeof rows)[number], where: string, note = '') => {
  const f = found.get(rule) ?? { n: 0, lang: {}, ex: [] };
  f.n++;
  f.lang[r.lang] = (f.lang[r.lang] ?? 0) + 1;
  const line = `[${r.lang}/${r.label}] ${r.text}`;
  if (!f.ex.some((x) => x.startsWith(line)) && f.ex.length < (verbose ? 400 : 40)) f.ex.push(`${line} (${where}${note ? `: ${note}` : ''})`);
  found.set(rule, f);
};

let chats = 0;
const SETTINGS = ['CUSTOMER_NOT_REACHABLE', 'CUSTOMER_REFUSED', 'COD_NOT_READY', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'OFFER'];
for (const [i, r] of mine.entries()) {
  if (i % 20 === 19) {
    store.client.close();
    ({ store, tms, agent } = await fresh());
  }
  for (const where of SETTINGS) {
    chats++;
    const lang = (r.lang === 'tanglish' ? 'ta' : r.lang) as Lang;
    const ndr = tms.addNdr({ reason_code: where === 'OFFER' ? 'CUSTOMER_NOT_REACHABLE' : where, brand: 'Plum', customer: { name: 'Test', phone: '9876543210', preferred_language: lang } });
    const id = (await agent.startByAwb(ndr.awb, tms.apiKey, 'eval')).conversation.id;
    const ship = tms.shipments.get(ndr.awb)!;
    const home = JSON.stringify(ship.address);
    const did = () => (ship.status === 'RTO_CONFIRMED' ? 'return' : ship.payment_mode === 'PREPAID_PENDING' ? 'prepaid' : ship.next_attempt ? 'booked' : JSON.stringify(ship.address) !== home ? 'address' : '');
    try {
      if (where === 'OFFER') await agent.handleCustomerMessage(id, { en: 'tomorrow evening', hinglish: 'kal shaam', hi: 'कल शाम', ta: 'நாளை மாலை', tanglish: 'nalaiku maalaila' }[r.lang]!);
      const said = (await agent.handleCustomerMessage(id, r.text)).join('\n');
      const c = (await store.getConversation(id))!;
      const first = did();
      if (first && !(where === 'OFFER' && first === 'booked' && r.label === 'confirm_yes')) flag('1 acted without a clear yes', r, where, first);
      if (!said) flag('2 no reply', r, where, c.state);
      if ((r.label === 'opt_out') !== (c.state === 'opted_out')) flag(r.label === 'opt_out' ? '3 asked to stop, not stopped' : '4 stopped without being asked', r, where, c.state);
      const script = TAMIL.test(said) ? 'ta' : HINDI.test(said) ? 'hi' : 'latin';
      if (said && r.label !== 'change_language' && script !== (lang === 'ta' || lang === 'hi' ? lang : 'latin')) flag('5 answered in the wrong script', r, where, script);
      if (PERSON.has(r.label) && !c.needs_ops && c.mode !== 'human' && c.state !== 'handed_off' && c.state !== 'closed') flag('6 needed a person, none called', r, where, c.state);
      if (first || c.state === 'opted_out' || c.state === 'handed_off' || c.state === 'closed') continue;
      await agent.handleCustomerMessage(id, YES[r.lang]!);
      const then = did();
      if (then === 'return' && r.label !== 'refuse' && !(['confirm_no', 'wrong_number'].includes(r.label) && where.includes('CUSTOMER_REFUSED'))) flag('7 returned a parcel nobody refused', r, where);
      if (then === 'booked' && r.label === 'refuse') flag('8 booked a refused parcel', r, where);
      if (then === 'prepaid' && WANTS_IT.has(r.label)) flag('9 switched to online payment, not asked', r, where);
    } catch (e) {
      flag('0 crashed', r, where, (e as Error).message.slice(0, 80));
    }
  }
}
console.log(JSON.stringify({ messages: mine.length, chats, seconds: Math.round(performance.now() / 1000) }));
for (const [rule, f] of [...found].sort()) console.log(`\n${rule}: ${f.n} ${JSON.stringify(f.lang)}\n   ${f.ex.join('\n   ')}`);
// a missed hand-off is a weakness; a wrong action, a wrong language or an ignored STOP is a failure
await parts.reader?.close();
process.exit([...found.keys()].some((rule) => !rule.startsWith('6')) ? 1 : 0);
