// Ready-made replies for the desk, in the customer's language and built from the same fixed templates as the bot,
// so a person can answer a Tamil customer without knowing Tamil and cannot promise something we don't offer.
import type { Conversation } from '../store.ts';
import { dateLabel, render, slotLabel, type TemplateKey } from './templates.ts';
import { istToday, validReattemptDates } from './dates.ts';

export type Suggestion = { label: string; english: string; text: string };

const FOR_REASON: Record<string, TemplateKey[]> = {
  customer_says_received: ['received_ack'],
  customer_says_paid: ['paid_ack'],
  damaged_or_wrong_item: ['damaged_ack'],
  pincode_unresolved: ['ask_pincode', 'ask_address'],
  callback_requested: ['callback_ack'],
  price_dispute: ['price_info'],
};

export function suggestedReplies(c: Conversation, opsContact: string, now: Date): Suggestion[] {
  const ndr = c.ndr as { cod_amount?: number; items?: { name: string }[] };
  const dates = validReattemptDates(now);
  const date = dates.find((d) => d > istToday(now)) ?? dates[0];
  const vars = (lang: Conversation['language']) => ({
    name: c.customer_name.split(/\s+/)[0]!, brand: c.brand, item: ndr.items?.[0]?.name ?? '', amount: ndr.cod_amount ?? '', ops: opsContact,
    options: dates.map((d) => dateLabel(lang, d)).join(', '), ...(date ? { date: dateLabel(lang, date), slot: slotLabel(lang, 'evening') } : {}),
  });
  const usual: Array<[TemplateKey, string]> = [
    ...(FOR_REASON[c.ops_reason ?? ''] ?? []).map((k): [TemplateKey, string] => [k, 'Suggested for this case']),
    ['complaint_ack', 'Apologise'],
    ...(date ? [['propose_slot', 'Offer the next slot'] as [TemplateKey, string]] : []),
    ['ask_address', 'Ask for the address'],
    ['q_cod', 'Cash or online?'],
    ['item_fixed', 'Item cannot be changed'],
    ['no_promise', 'Decline a discount'],
  ];
  const seen = new Set<string>();
  return usual.filter(([k]) => !seen.has(k) && seen.add(k)).slice(0, 7).map(([k, label]) => ({ label, english: render('en', k, vars('en')), text: render(c.language, k, vars(c.language)) }));
}
