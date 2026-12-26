// One line to the desk's own chat tool (Slack, Google Chat, Mattermost: anything that takes {"text": ...}) when a customer
// needs a person. No name, phone, address or message text leaves: only the reason, brand, city and a link to the console.
// Silent failure: a dead link. A failed post is logged and never blocks the chat; the console's own list stays the source of truth.
import type { Conversation } from './store.ts';

export type DeskAlert = (c: Pick<Conversation, 'awb' | 'brand' | 'city' | 'source'>, reason: string) => void;
const MAX_PER_HOUR = 60;

export function deskAlert(url: string | undefined, consoleUrl: string, log: (level: 'warn', msg: string, extra: Record<string, unknown>) => void, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): DeskAlert | null {
  if (!url) return null;
  if (!/^https:\/\//.test(url)) throw new Error('DESK_ALERT_WEBHOOK must be an https link');
  let sent: number[] = [];
  return (c, reason) => {
    if (c.source === 'eval' || c.source === 'simulation') return;
    sent = sent.filter((t) => now() - t < 3_600_000);
    if (sent.length >= MAX_PER_HOUR) return;
    sent.push(now());
    const text = `A customer needs a person: ${reason.replaceAll('_', ' ')}. ${c.brand}, ${c.city ?? 'city unknown'}, shipment ${c.awb}. ${consoleUrl}`;
    void fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) })
      .then((r) => { if (!r.ok) log('warn', 'desk_alert_failed', { status: r.status }); })
      .catch(() => log('warn', 'desk_alert_failed', { status: 0 }));
  };
}
