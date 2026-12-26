// The weekly check: 20 random messages for a person to judge, including ones the bot was sure about.
// Corrections alone only show the mistakes someone happened to notice; a random sample shows the real rate.
// Silent failure: testing on what we trained on. Each checked message is marked "train" or "test" once, from its id,
// so the same message can never move between the two.
import { createHash } from 'node:crypto';
import type { Store, EventRow } from './store.ts';
import { maskPii } from './safety/pii.ts';

export const SAMPLE = 20;
const DAY = 86_400_000;
const rank = (s: string) => createHash('sha256').update(s).digest('hex');
/** one in five is kept aside for testing */
export const splitOf = (readingId: unknown) => (parseInt(rank(`split:${readingId}`).slice(0, 8), 16) % 5 === 0 ? 'test' : 'train');
/** Monday of this week in India: the same 20 stay up all week */
export const weekOf = (now: Date) => {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - ((ist.getUTCDay() + 6) % 7))).toISOString().slice(0, 10);
};

export type ReviewItem = { id: number; conversation_id: string; text: string; language: string; intent: string; confidence: number; verdict: 'right' | 'wrong' | null; correct: string | null };

export async function weeklyReview(store: Store, now: Date): Promise<{ week: string; items: ReviewItem[]; checked: number; right: number }> {
  const week = weekOf(now);
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const verdicts = new Map<unknown, EventRow>();
  for (const type of ['READER_CHECKED', 'READER_CORRECTED']) for (const e of (await store.eventsOfType(type)).reverse()) verdicts.set(e.detail?.reading, e);
  const reads = (await store.eventsOfType('READER_READ')).filter((e) => e.conversation_id && e.created_at >= since);
  // messages already judged stay on the list, so it doesn't reshuffle while someone works through it
  const judgedThisWeek = (e: EventRow) => (verdicts.get(e.id)?.detail?.week === week ? 0 : 1);
  reads.sort((a, b) => judgedThisWeek(a) - judgedThisWeek(b) || rank(`${week}:${a.id}`).localeCompare(rank(`${week}:${b.id}`)));
  const items: ReviewItem[] = [];
  for (const e of reads) {
    if (items.length === SAMPLE) break;
    const c = await store.getConversation(e.conversation_id!);
    if (!c || c.source === 'eval' || c.customer_name === 'Erased') continue;
    const said = (await store.listMessages(c.id)).filter((m) => m.sender === 'customer' && m.created_at <= e.created_at).at(-1);
    if (!said) continue;
    const v = verdicts.get(e.id);
    items.push({
      id: e.id, conversation_id: c.id, text: maskPii(said.text, { name: c.customer_name }), language: c.language,
      intent: String(e.detail?.intent), confidence: Number(e.detail?.confidence),
      verdict: v ? (v.type === 'READER_CHECKED' ? 'right' : 'wrong') : null, correct: v?.type === 'READER_CORRECTED' ? String(v.detail?.intent) : null,
    });
  }
  return { week, items, checked: items.filter((i) => i.verdict).length, right: items.filter((i) => i.verdict === 'right').length };
}

/** Every judged message with its personal details masked, ready for training or testing. */
export async function trainingRows(store: Store): Promise<Record<string, unknown>[]> {
  // one row per message: a correction wins over an earlier "right", and a newer correction over an older one
  const byReading = new Map<unknown, EventRow>();
  for (const type of ['READER_CHECKED', 'READER_CORRECTED']) for (const e of (await store.eventsOfType(type)).reverse()) byReading.set(e.detail?.reading, e);
  const rows = [...byReading.values()];
  return rows.filter((e) => e.detail?.text).map((e) => ({ text: e.detail!.text, label: e.detail!.intent, was: e.detail!.was, lang: e.detail!.lang, split: splitOf(e.detail!.reading) }));
}
