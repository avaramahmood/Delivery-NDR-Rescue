// "What happened here?": one case told in order, in plain words, for someone who has to answer for it.
// Built only from what was recorded. Nothing is guessed: a missing record is reported as missing.
// Silent failure: a neat story that hides a problem. The checks compare the customer's yes, our write and the
// TMS answer separately, so a booking without a yes shows up as exactly that.
import type { Conversation, EventRow, Message, WriteRow } from './store.ts';

export type Step = { at: string; title: string; text?: string; quote?: string; tone?: 'good' | 'warn' };
export type Check = { ok: boolean | null; text: string };
export type Story = { summary: string; steps: Step[]; checks: Check[] };

const REASON: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'customer could not be reached', ADDRESS_ISSUE: 'address problem', CUSTOMER_REFUSED: 'customer refused',
  COD_NOT_READY: 'cash not ready', FUTURE_DELIVERY_REQUESTED: 'customer asked for a later day',
};
const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil' };
const KIND: Record<string, string> = { reattempt: 'a new visit', address: 'a new address', prepaid: 'paying online', payment_mode: 'paying online', rto: 'returning the parcel', opt_out: 'stopping messages' };
const day = (iso: unknown) => new Date(`${String(iso)}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function what(action: string, p: Record<string, unknown>): string {
  if (action === 'reattempt' && p.date) return `a visit on ${day(p.date)}, ${p.slot}`;
  if (action === 'address' && p.line1) return `a new address: ${[p.line1, p.landmark, p.city, p.pincode].filter(Boolean).join(', ')}`;
  return KIND[action] ?? action;
}

export function tellStory(c: Conversation, messages: Message[], allEvents: EventRow[], allWrites: WriteRow[]): Story {
  const events = allEvents.filter((e) => e.conversation_id === c.id);
  const writes = allWrites.filter((w) => w.conversation_id === c.id);
  const steps: Step[] = [];
  const add = (at: string, title: string, rest: Omit<Step, 'at' | 'title'> = {}) => steps.push({ at, title, ...rest });
  // the row saved just before (or after) an event: messages and events are separate tables with one clock
  const before = (at: string, sender: Message['sender']) => messages.filter((m) => m.sender === sender && m.created_at <= at).at(-1);
  const corrected = new Set(events.filter((e) => e.type === 'READER_CORRECTED').map((e) => e.detail?.reading));
  const user = (e: EventRow) => String(e.detail?.user ?? 'the desk');

  for (const e of events) {
    const d = e.detail ?? {};
    switch (e.type) {
      case 'NDR_RECEIVED':
        add(e.created_at, 'A delivery failed', { text: `The courier recorded: ${REASON[String(d.reason)] ?? d.reason}${d.attempt_no ? `, attempt ${d.attempt_no}` : ''}.`, ...(d.remark ? { quote: String(d.remark) } : {}) });
        break;
      case 'CUSTOMER_CONTACTED':
        add(e.created_at, `We messaged the customer in ${LANG[String(d.language)] ?? d.language}`);
        break;
      case 'REMINDER_SENT':
        add(e.created_at, 'No answer, so we sent one reminder');
        break;
      case 'DAY_CHECK_SENT':
        add(e.created_at, d.cash ? 'Before the visit, we asked if someone is home and the cash is ready' : 'Before the visit, we asked if someone is home');
        break;
      case 'DAY_CHECK_READY':
        add(e.created_at, 'The customer is ready for the visit', { tone: 'good', quote: before(e.created_at, 'customer')?.text });
        break;
      case 'DAY_CHECK_NOT_READY':
        add(e.created_at, 'The customer is not ready for the visit', { tone: 'warn', quote: before(e.created_at, 'customer')?.text });
        break;
      case 'VOICE_CALL_PLACED':
        add(e.created_at, d.trigger === 'no_reply' ? 'Still no answer, so we called' : 'The desk called the customer');
        break;
      case 'READER_READ':
        if (corrected.has(e.id)) add(e.created_at, 'The bot misread a message', { tone: 'warn', quote: before(e.created_at, 'customer')?.text, text: `It read this as "${String(d.intent).replaceAll('_', ' ')}", ${Math.round(Number(d.confidence) * 100)}% sure. The desk corrected it.` });
        break;
      case 'CUSTOMER_CONFIRMED': {
        const yes = before(e.created_at, 'customer');
        const asked = yes && messages.filter((m) => m.sender === 'agent' && m.id < yes.id).at(-1);
        if (asked) add(asked.created_at, `We read back ${KIND[String(d.kind)] ?? 'the choice'} and asked for a yes`, { quote: asked.text });
        add(e.created_at, 'The customer said yes', { quote: yes?.text, tone: 'good' });
        break;
      }
      case 'APPROVAL_ASKED': add(e.created_at, 'Held for a person to approve', { text: 'This brand is in approval mode, so nothing was sent to the TMS yet.' }); break;
      case 'APPROVAL_WITHDRAWN': add(e.created_at, 'The customer wrote again, so the request was taken back'); break;
      case 'APPROVED': add(e.created_at, `Approved by ${user(e)}`, { tone: 'good' }); break;
      case 'APPROVAL_DECLINED': add(e.created_at, `Declined by ${user(e)}`, { text: 'Nothing was booked. The customer was asked for another choice.' }); break;
      case 'TMS_WRITE_REQUESTED': add(e.created_at, `Sent to the TMS: ${what(String(d.action), (d.payload ?? {}) as Record<string, unknown>)}`); break;
      case 'TMS_WRITE_OK': add(e.created_at, 'The TMS accepted it', { tone: 'good' }); break;
      case 'TMS_WRITE_UNCONFIRMED': add(e.created_at, "The TMS didn't confirm", { tone: 'warn', text: 'We did not assume it worked or book it a second time. It is checked again until we know.' }); break;
      case 'TMS_WRITE_VERIFIED': add(e.created_at, 'Confirmed by reading the shipment back from the TMS', { tone: 'good' }); break;
      case 'TMS_WRITE_DEDUPED': add(e.created_at, 'The same request came again and was skipped', { text: 'It had already been saved, so nothing was booked twice.' }); break;
      case 'TMS_WRITE_BLOCKED': add(e.created_at, 'Stopped by a safety rule', { tone: 'warn', text: `Rule: ${String(d.code).toLowerCase().replaceAll('_', ' ')}.` }); break;
      case 'TMS_WRITE_REJECTED': add(e.created_at, 'The TMS refused it', { tone: 'warn', text: d.code ? `Reason: ${String(d.code).toLowerCase().replaceAll('_', ' ')}.` : undefined }); break;
      case 'COURIER_DISPUTED': add(e.created_at, "The customer disputes the courier's record", { tone: 'warn', quote: before(e.created_at, 'customer')?.text }); break;
      case 'CHANGE_REQUESTED_AFTER_RESOLUTION': add(e.created_at, 'The customer asked for a change after it was booked', { tone: 'warn', quote: before(e.created_at, 'customer')?.text, text: 'The bot never moves a confirmed booking. It asked the desk to help.' }); break;
      case 'HANDED_OFF':
      case 'FLAGGED_FOR_DESK': add(e.created_at, 'Passed to the desk', { text: `Reason: ${String(d.reason).replaceAll('_', ' ')}.` }); break;
      case 'HUMAN_TAKEOVER': add(e.created_at, `${user(e)} took over the chat`); break;
      case 'HUMAN_RELEASED': add(e.created_at, `${user(e)} handed the chat back to the bot`); break;
      case 'OPTED_OUT': add(e.created_at, 'The customer asked us to stop, and we stopped'); break;
      case 'CLOSED_POLITELY': add(e.created_at, 'The bot closed the chat politely'); break;
      case 'PERSONAL_DETAILS_ERASED': add(e.created_at, `Personal details erased by ${user(e)}`); break;
    }
  }
  steps.sort((a, b) => a.at.localeCompare(b.at)); // stable: equal times keep the order above

  const done = writes.filter((w) => w.status === 'succeeded' && w.action !== 'opt_out');
  const open = writes.filter((w) => w.status === 'pending' || w.status === 'unconfirmed');
  const checks: Check[] = [];
  for (const w of done) {
    const sent = events.find((e) => e.type === 'TMS_WRITE_REQUESTED' && e.detail?.key === w.key);
    const yes = sent && events.filter((e) => e.type === 'CUSTOMER_CONFIRMED' && e.id < sent.id && KIND[String(e.detail?.kind)] === KIND[w.action]).at(-1);
    const name = KIND[w.action] ?? w.action;
    if (sent?.actor === 'ops' && !yes) checks.push({ ok: null, text: `The desk recorded ${name}. There is no customer yes in this chat for it.` });
    else checks.push(yes ? { ok: true, text: `The customer said yes to ${name} before it was sent to the TMS.` } : { ok: false, text: `No customer yes is on record for ${name}.` });
  }
  const visits = done.filter((w) => w.action === 'reattempt');
  if (visits.length) checks.push(visits.length === 1 ? { ok: true, text: 'Exactly one visit was booked.' } : { ok: false, text: `${visits.length} visits were booked for this failed delivery.` });
  if (done.length) checks.push({ ok: true, text: done.some((w) => w.verified_by === 'readback') ? 'The TMS lost a reply, so we read the shipment back and found the update there.' : 'The TMS confirmed the update.' });
  if (open.length) checks.push({ ok: null, text: 'An update is not confirmed by the TMS yet. It is being checked again.' });
  if (!writes.length) checks.push({ ok: null, text: 'Nothing has been written to the TMS from this chat.' });
  if (corrected.size) checks.push({ ok: false, text: `The bot misread ${corrected.size === 1 ? 'one message' : `${corrected.size} messages`}, according to the desk.` });

  const last = done.at(-1);
  const summary = [
    `The courier recorded: ${REASON[c.reason_code] ?? c.reason_code}.`,
    !c.contacted_at ? 'The customer has not been messaged yet.' : c.first_reply_at ? 'The customer replied.' : 'The customer has not replied.',
    last ? `The TMS now has ${what(last.action, last.payload)}.` : open.length ? 'An update is waiting for the TMS to confirm it.' : 'Nothing has been booked.',
    c.ops_reason === 'needs_approval' ? 'A person needs to approve the customer’s choice.' : c.needs_ops ? 'A person needs to look at this case.' : '',
  ].filter(Boolean).join(' ');
  return { summary, steps, checks };
}
