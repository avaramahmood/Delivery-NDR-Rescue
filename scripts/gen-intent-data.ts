// Generates synthetic training messages for the intent model with an LLM (Groq), one request per
// intent x language. Resumable: (intent, language) pairs already in model/train.jsonl are skipped.
// The 300 gold sample conversations are NOT used here; they are held out as the test set.
//   npm run gen-data            (needs GROQ_API_KEY in .env)
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { INTENTS } from '../src/agent/intentModel.ts';

const OUT = new URL('../model/train.jsonl', import.meta.url);
mkdirSync(new URL('../model/', import.meta.url), { recursive: true });
const PER_REQUEST = 30;
const MODELS = [process.env.GROQ_MODEL || 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

const INTENT_DESC: Record<string, string> = {
  reschedule: 'proposes a day and/or time for re-delivery (today, tomorrow, day after, a weekday, morning/afternoon/evening, a clock time)',
  postpone: 'is busy / sleeping / travelling / at work / says later or not now, WITHOUT naming a specific day',
  unsure: "doesn't know when / not sure / can't say yet",
  address: 'gives or corrects a delivery address: house or flat number, street, area, a landmark, a 6-digit pincode (invent fake ones)',
  prepaid: 'wants to pay online / by UPI / card / a payment link instead of cash',
  refuse: "doesn't want the order, never ordered it, wants it cancelled or returned",
  discount: 'asks for a discount, refund, cashback, coupon, free delivery or a lower price',
  abuse: 'is rude or insulting towards the company or agent (mild to moderate insults, no slurs about groups)',
  opt_out: 'asks to stop messages / unsubscribe / never contact again',
  off_topic: 'talks about something unrelated (cricket, weather, movies, jokes, asking for recommendations, chit-chat)',
  question: 'asks a question about the order, payment, company or delivery rules (is this genuine, how much to pay, which days, is the link safe, can I open the box)',
  confirm_yes: "agrees with what was proposed: yes / correct / ok / that's right, short",
  confirm_no: "says no / that's wrong / not correct to what was proposed, short, without new details",
  wrong_number: "says it's a wrong number, not the right person, doesn't know who the customer is",
  callback: 'asks to be phoned / wants a call instead of chat',
  status: 'asks when the order will arrive or where it is',
};
const LANG_DESC: Record<string, string> = {
  en: 'Indian English, casual, often lowercase, occasional typos',
  hinglish: 'Hinglish: Hindi written in Roman script mixed with English, with SMS spellings (nhi, h, pta, kl, plz, bhai, yaar) and typos',
  hi: 'Hindi in Devanagari script, colloquial, sometimes with English words',
  ta: 'Tamil in Tamil script, colloquial spoken style, sometimes with English words',
};

const done = new Set<string>();
if (existsSync(OUT)) {
  for (const line of readFileSync(OUT, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    done.add(`${r.label}|${r.lang}`);
  }
}

async function generate(intent: string, lang: string): Promise<string[]> {
  const prompt = `Context: an Indian courier's chat assistant messaged a customer whose cash-on-delivery parcel could not be delivered. Write ${PER_REQUEST} different realistic replies a customer might send, where the customer ${INTENT_DESC[intent]}.
Language: ${LANG_DESC[lang]}.
Vary length (1 to 25 words), tone and wording; no numbering; no real phone numbers; do not repeat yourself.
Return JSON: {"messages": ["...", "..."]}`;
  for (const model of MODELS) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, temperature: 1, max_completion_tokens: 4000, response_format: { type: 'json_object' }, reasoning_effort: 'low', messages: [{ role: 'user', content: prompt }] }),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') ?? 20);
      console.log(`  rate limited on ${model}, waiting ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) {
      console.log(`  ${model} -> ${res.status}`);
      continue;
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    try {
      const msgs = JSON.parse(body.choices?.[0]?.message?.content ?? '{}').messages;
      if (Array.isArray(msgs)) return msgs.filter((m: unknown) => typeof m === 'string' && m.trim().length > 0 && m.length < 300);
    } catch {
      /* try the next model */
    }
  }
  return [];
}

if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY missing');
let total = 0;
for (const intent of INTENTS) {
  for (const lang of Object.keys(LANG_DESC)) {
    if (done.has(`${intent}|${lang}`)) continue;
    const msgs = [...new Set(await generate(intent, lang))];
    for (const text of msgs) appendFileSync(OUT, JSON.stringify({ text: text.trim(), label: intent, lang, source: 'synthetic-groq' }) + '\n');
    total += msgs.length;
    console.log(`${intent.padEnd(13)} ${lang.padEnd(9)} +${msgs.length}`);
    await new Promise((r) => setTimeout(r, 2500));
  }
}
console.log(`done, ${total} new examples`);
writeFileSync(new URL('../model/.generated', import.meta.url), new Date().toISOString());
