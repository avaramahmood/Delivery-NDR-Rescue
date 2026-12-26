// The only path by which anything (agent or ops) changes the TMS.
// Guarantees: one deterministic Idempotency-Key per intent, a ledger row per write, a timeline trail,
// read-back verification when the response is lost, and business guards the TMS lacks
// (no second reschedule for the same NDR, nothing after an RTO).
// Silent failure: the TMS forgets idempotency keys after some TTL. A late retry could then double-apply,
// so background retries read the shipment back BEFORE re-sending.
import { createHash } from 'node:crypto';
import type { Store, WriteRow } from '../store.ts';
import type { Shipment, WriteAction, WritePayload } from '../schemas.ts';
import { TmsError, type ShipmentApi } from './client.ts';
import { istToday } from '../agent/dates.ts';

/** Hour (IST) after which a slot is certainly over. Our assumption: the brief names slots but not hours. */
const SLOT_OVER_AT: Record<string, number> = { morning: 13, afternoon: 17, evening: 22 };

/** Hour (IST) to ask "will someone be home?". Late enough to be true, early enough to stop a wasted trip. Same assumption. */
const DAY_CHECK_FROM: Record<string, number> = { morning: 8, afternoon: 11, evening: 15 };

/** The three hours in which the check before a visit may go out. A late check helps nobody, so it is skipped. */
export function dayCheckDue(date: string, slot: string, now: Date): boolean {
  const from = DAY_CHECK_FROM[slot];
  if (from === undefined || date !== istToday(now)) return false;
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return hour >= from && hour < from + 3;
}

export function slotHasPassed(payload: Record<string, unknown>, now: Date): boolean {
  const today = istToday(now);
  const date = String(payload.date);
  if (date !== today) return date < today;
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return hour >= (SLOT_OVER_AT[String(payload.slot)] ?? 24);
}

export type WriteContext = { conversationId: string | null; awb: string; ndrId: string; traceId?: string; actor?: 'agent' | 'ops' };

export type WriteResult =
  | { ok: true; key: string; shipment: Shipment | null; replayed: boolean; verifiedBy: 'response' | 'readback' | 'ledger' }
  | { ok: false; key: string; code: string; message: string; retryable: boolean };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Same shipment + NDR + action + payload => same key, so any retry of the same intent is deduped by the TMS. */
export function idempotencyKey(awb: string, ndrId: string, action: WriteAction, payload: unknown): string {
  return `ndr-${createHash('sha256').update(canonical([awb, ndrId, action, payload])).digest('hex').slice(0, 40)}`;
}

/** Does the shipment, as read back from the TMS, show this write applied? */
export function writeApplied(action: WriteAction, payload: Record<string, unknown>, s: Shipment): boolean {
  switch (action) {
    case 'reattempt':
      return s.next_attempt?.date === payload.date && s.next_attempt?.slot === payload.slot;
    case 'address':
      return s.address.pincode === payload.pincode && s.address.line1 === payload.line1;
    case 'payment_mode':
      return s.payment_mode !== 'COD';
    case 'rto':
      return s.status === 'RTO_CONFIRMED';
    case 'opt_out':
      return s.opted_out === true;
  }
}

export class WriteExecutor {
  private readonly store: Store;
  /** writes currently on the wire, so a concurrent duplicate waits for the same result instead of re-sending */
  private readonly running = new Map<string, Promise<WriteResult>>();

  private readonly now: () => Date;

  constructor(store: Store, now: () => Date = () => new Date()) {
    this.store = store;
    this.now = now;
  }

  execute<A extends WriteAction>(
    tms: ShipmentApi,
    ctx: WriteContext,
    action: A,
    payload: WritePayload<A>,
    opts: { supersede?: boolean } = {},
  ): Promise<WriteResult> {
    const key = idempotencyKey(ctx.awb, ctx.ndrId, action, payload);
    // Registered synchronously, before any await, so a concurrent duplicate always finds it.
    const inflight = this.running.get(key);
    if (inflight) return inflight;
    const p = this.executeOnce(tms, ctx, action, payload, key, opts);
    this.running.set(key, p);
    return p.finally(() => this.running.delete(key));
  }

  private async executeOnce(
    tms: ShipmentApi,
    ctx: WriteContext,
    action: WriteAction,
    payload: unknown,
    baseKey: string,
    opts: { supersede?: boolean },
  ): Promise<WriteResult> {
    // Changing A -> B -> A must send three different keys, or the TMS replays its first answer and stays on B.
    // So a change after an earlier success carries a revision; repeating the current choice is still a duplicate.
    const done = (await this.store.writesForNdr(ctx.awb, ctx.ndrId)).filter((w) => w.action === action && w.status === 'succeeded');
    const current = done.at(-1);
    const key =
      current && canonical(current.payload) === canonical(payload)
        ? current.key
        : done.length === 0
          ? baseKey
          : idempotencyKey(ctx.awb, ctx.ndrId, action, { payload, revision: done.length });
    const event = (type: string, detail: Record<string, unknown>) =>
      this.store.addEvent({ conversation_id: ctx.conversationId, awb: ctx.awb, type, actor: ctx.actor ?? 'agent', detail, trace_id: ctx.traceId });

    const existing = await this.store.getWrite(key);
    if (existing?.status === 'succeeded') {
      await event('TMS_WRITE_DEDUPED', { action, key });
      return { ok: true, key, shipment: (existing.response as Shipment | null) ?? null, replayed: true, verifiedBy: 'ledger' };
    }

    if (!opts.supersede) {
      const blocked = await this.conflict(ctx, action, key);
      if (blocked) {
        await event('TMS_WRITE_BLOCKED', { action, key, code: blocked });
        return { ok: false, key, code: blocked, message: `blocked: ${blocked}`, retryable: false };
      }
    }

    const row: Omit<WriteRow, 'created_at' | 'updated_at'> = {
      key,
      conversation_id: ctx.conversationId,
      awb: ctx.awb,
      ndr_id: ctx.ndrId,
      action,
      payload: payload as Record<string, unknown>,
      status: 'pending',
      attempts: (existing?.attempts ?? 0) + 1,
      error_code: null,
      error_message: null,
      response: null,
      verified_by: null,
    };
    await this.store.saveWrite(row);
    await event('TMS_WRITE_REQUESTED', { action, key, payload });
    return this.send(tms, row, event);
  }

  private send(
    tms: ShipmentApi,
    row: Omit<WriteRow, 'created_at' | 'updated_at'>,
    event: (type: string, detail: Record<string, unknown>) => Promise<void>,
  ): Promise<WriteResult> {
    return this.doSend(tms, row, event);
  }

  /** Re-drive writes whose outcome is unknown. Returns the ones now confirmed. */
  async retryUnconfirmed(tmsFor: (w: WriteRow) => ShipmentApi | undefined, onFailed?: (w: WriteRow) => Promise<void>): Promise<WriteRow[]> {
    const recovered: WriteRow[] = [];
    for (const w of await this.store.writesByStatus('unconfirmed')) {
      const tms = tmsFor(w);
      if (!tms || this.running.has(w.key)) continue;
      const event = (type: string, detail: Record<string, unknown>) =>
        this.store.addEvent({ conversation_id: w.conversation_id, awb: w.awb, type, actor: 'system', detail });
      // Read back first: if it already landed, never re-send.
      try {
        const s = await tms.getShipment(w.awb);
        if (writeApplied(w.action, w.payload, s)) {
          await this.store.saveWrite({ ...w, status: 'succeeded', response: s as Record<string, unknown>, verified_by: 'readback' });
          await event('TMS_WRITE_VERIFIED', { action: w.action, key: w.key, via: 'retry-readback' });
          recovered.push((await this.store.getWrite(w.key))!);
          continue;
        }
      } catch {
        // fall through and re-send with the same key
      }
      // It hasn't landed. Never book a slot that has already gone by.
      if (w.action === 'reattempt' && slotHasPassed(w.payload, this.now())) {
        const expired = await this.store.saveWrite({ ...w, status: 'rejected', error_code: 'SLOT_PASSED', error_message: 'slot passed while the TMS was unavailable' });
        await event('TMS_WRITE_REJECTED', { action: w.action, key: w.key, code: 'SLOT_PASSED' });
        await onFailed?.(expired);
        continue;
      }
      const row = { ...w, attempts: w.attempts + 1 };
      const p = this.send(tms, row, event);
      this.running.set(w.key, p);
      const result = await p.finally(() => this.running.delete(w.key));
      if (result.ok) recovered.push((await this.store.getWrite(w.key))!);
      else if (!result.retryable) await onFailed?.((await this.store.getWrite(w.key))!);
    }
    return recovered;
  }

  private async conflict(ctx: WriteContext, action: WriteAction, key: string): Promise<string | null> {
    if (action === 'opt_out') return null;
    const others = (await this.store
      .writesForNdr(ctx.awb, ctx.ndrId))
      .filter((w) => w.key !== key && (w.status === 'succeeded' || w.status === 'unconfirmed' || w.status === 'pending'));
    if (others.some((w) => w.action === 'rto')) return 'RTO_CONFIRMED';
    if (action === 'reattempt' && others.some((w) => w.action === 'reattempt')) return 'ALREADY_SCHEDULED';
    return null;
  }

  private async doSend(
    tms: ShipmentApi,
    row: Omit<WriteRow, 'created_at' | 'updated_at'>,
    event: (type: string, detail: Record<string, unknown>) => Promise<void>,
  ): Promise<WriteResult> {
    const { key, action } = row;
    try {
      const shipment = await tms.write(action, row.awb, row.payload as never, key);
      await this.store.saveWrite({ ...row, status: 'succeeded', response: shipment as Record<string, unknown>, verified_by: 'response' });
      await event('TMS_WRITE_OK', { action, key });
      return { ok: true, key, shipment, replayed: false, verifiedBy: 'response' };
    } catch (e) {
      const err = e instanceof TmsError ? e : new TmsError(String(e), { status: 0, code: 'UNKNOWN', transient: true });
      // A 4xx is a definite "no". A response we could not read (SCHEMA_MISMATCH) may still have been applied.
      if (!err.transient && err.code !== 'SCHEMA_MISMATCH') {
        await this.store.saveWrite({ ...row, status: 'rejected', error_code: err.code, error_message: err.message });
        await event('TMS_WRITE_REJECTED', { action, key, code: err.code, message: err.message });
        return { ok: false, key, code: err.code, message: err.message, retryable: false };
      }
      await this.store.saveWrite({ ...row, status: 'unconfirmed', error_code: err.code, error_message: err.message });
      await event('TMS_WRITE_UNCONFIRMED', { action, key, code: err.code });
      try {
        const s = await tms.getShipment(row.awb);
        if (writeApplied(action, row.payload, s)) {
          await this.store.saveWrite({ ...row, status: 'succeeded', response: s as Record<string, unknown>, verified_by: 'readback' });
          await event('TMS_WRITE_VERIFIED', { action, key, via: 'readback' });
          return { ok: true, key, shipment: s, replayed: false, verifiedBy: 'readback' };
        }
      } catch {
        // read-back failed too; leave it unconfirmed for the background retry
      }
      return { ok: false, key, code: 'TMS_UNAVAILABLE', message: err.message, retryable: true };
    }
  }
}
