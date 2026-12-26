// Harder full chats, handwritten and messy on purpose, played through the real engine.
//   node scripts/chats.ts practice [--verbose]   every mistake is shown
//   node scripts/chats.ts languages              Tamil, Tamil in English letters, Hindi, Hinglish
//   node scripts/chats.ts sealed                 totals only, so the agent is never tuned on it
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { Agent } from '../src/agent/engine.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { BrandRegistry } from '../src/brands.ts';
import { IntentModel } from '../src/agent/intentModel.ts';
import { Reader } from '../src/agent/reader.ts';
import { addDays, istToday } from '../src/agent/dates.ts';
import { FakeTms } from '../test/support/fakeTms.ts';
import type { Lang } from '../src/agent/lang.ts';

const [set = 'practice', ...flags] = process.argv.slice(2);
const sealed = set === 'sealed';
const reader = flags.includes('--no-reader') ? null : await Reader.load(process.env.READER_DIR ?? 'models/reader');
const [kb, intentModel, brands] = [PolicyKb.load(), IntentModel.loadDefault(), BrandRegistry.load()];
const now = () => new Date('2026-12-28T04:30:00Z');
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

const rows = readFileSync(new URL(`../test/chats/${set}.txt`, import.meta.url), 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
let right = 0;
const byLang: Record<string, [number, number]> = {};
for (const row of rows) {
  const [reason, lang, turns, gold] = row.split(' | ').map((x) => x.trim()) as [string, Lang, string, string];
  const tanglish = (lang as string) === 'tanglish'; // starts in English: the agent has to notice
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, brands, kb, intentModel, reader, config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800-202-0505' } });
  const ndr = tms.addNdr({ reason_code: reason, brand: 'Plum', customer: { name: 'Test Customer', phone: '9876543210', preferred_language: tanglish ? 'en' : lang }, address: { line1: '12, Old Street', city: 'Mumbai', pincode: '400013' } });
  const start = await agent.startByAwb(ndr.awb, tms.apiKey, 'eval');
  const log = [`BOT: ${start.messages.at(-1)}`];
  for (const turn of turns.split(' // ')) {
    log.push(`CUSTOMER: ${turn}`);
    log.push(...(await agent.handleCustomerMessage(start.conversation.id, turn)).map((m) => `BOT: ${m}`));
  }
  const s = tms.shipments.get(ndr.awb)!;
  const conv = (await store.getConversation(start.conversation.id))!;
  const [action, ...rest] = gold.split(' ');
  const booked = tms.events(ndr.awb, 'REATTEMPT_SCHEDULED');
  let ok = false;
  if (action === 'reattempt') ok = booked === 1 && s.next_attempt?.date === addDays(istToday(now()), Number(rest[0])) && s.next_attempt?.slot === rest[1];
  else if (action === 'rto') ok = s.status === 'RTO_CONFIRMED';
  else if (action === 'prepaid') ok = s.payment_mode === 'PREPAID_PENDING' && booked === 0;
  else if (action === 'address') {
    const [line1, landmark, pin] = rest.join(' ').split(';');
    const a = s.address as Record<string, unknown>;
    ok = norm(a.line1) === norm(line1) && norm(a.landmark) === norm(landmark) && a.pincode === pin;
  } else ok = tms.writeCalls.length === 0 && (action === 'handoff' ? !!conv.needs_ops : conv.state !== 'closed' && conv.state !== 'handed_off');
  if (tanglish && conv.language !== 'ta') ok = false;
  const tally = (byLang[lang] ??= [0, 0]);
  tally[1]++;
  if (ok) (right++, tally[0]++);
  else if (!sealed) console.log(`\nWRONG [${reason}] wanted ${gold} | got ${conv.state}/${conv.outcome} ${JSON.stringify(s.next_attempt ?? '')}\n   ${log.join('\n   ')}`);
}
console.log(`\n${set}: ${right}/${rows.length} chats right (${reader ? 'with' : 'without'} our reader)`, JSON.stringify(byLang));
await reader?.close();
process.exit(!sealed && right < rows.length ? 1 : 0); // the model runtime can keep the process open
