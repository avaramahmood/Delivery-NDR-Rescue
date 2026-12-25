// In-memory TMS used by tests and the eval harness. Behaves like the sandbox where it matters:
// dedupes on Idempotency-Key (and applies twice without one), validates dates/pincodes, keeps a timeline,
// and can be told to fail: 'down' = not applied + transient error, 'lost' = applied but the response is lost.
import { TmsError, type TmsApi } from '../../src/tms/client.ts';
import type { Ndr, NdrPage, PincodeResult, Shipment, WriteAction, WritePayload } from '../../src/schemas.ts';
import { istToday, addDays, dayOfWeek } from '../../src/agent/dates.ts';

export type Fault = 'none' | 'down' | 'lost';

type ShipmentState = Shipment & { timeline: { at: string; event: string; detail: string | null }[] };

const UNSERVICEABLE = new Set(['110001', '600001', '999999']);

export class FakeTms implements TmsApi {
  readonly apiKey: string;
  readonly ndrs = new Map<string, Ndr>();
  readonly shipments = new Map<string, ShipmentState>();
  readonly writeCalls: { action: WriteAction; awb: string; key: string }[] = [];
  faults: Fault[] = [];
  readFaults: Fault[] = [];
  now: () => Date;
  private readonly idem = new Map<string, Shipment>();
  private seq = 0;

  constructor(opts: { apiKey?: string; now?: () => Date } = {}) {
    this.apiKey = opts.apiKey ?? 'fake-key';
    this.now = opts.now ?? (() => new Date());
  }

  addNdr(partial: Partial<Ndr> & { reason_code: string }): Ndr {
    this.seq++;
    const ndr: Ndr = {
      ndr_id: `NDRF${this.seq}`,
      awb: `AWBF${this.seq}`,
      brand: 'Wakefit',
      courier_remark: 'remark',
      attempt_no: 1,
      attempted_at: this.now().toISOString(),
      payment_mode: 'COD',
      cod_amount: 499,
      customer: { name: 'Asha Verma', phone: '9876543210', preferred_language: null },
      address: { line1: '12, MG Road', city: 'Mumbai', pincode: '400013' },
      items: [{ sku: 'S1', name: 'Kurta', qty: 1 }],
      status: 'open',
      ...partial,
    };
    this.ndrs.set(ndr.awb, ndr);
    this.shipments.set(ndr.awb, {
      awb: ndr.awb,
      status: 'NDR',
      payment_mode: 'COD',
      address: { ...ndr.address },
      next_attempt: null,
      opted_out: false,
      payment_link: null,
      timeline: [{ at: ndr.attempted_at, event: 'DELIVERY_FAILED', detail: ndr.reason_code }],
    });
    return ndr;
  }

  async createSandboxNdr(body: { reason_code: string; language: string; customer_name: string }): Promise<Ndr> {
    return this.addNdr({ reason_code: body.reason_code, customer: { name: body.customer_name, phone: '9167021521', preferred_language: body.language } });
  }

  events(awb: string, event: string): number {
    return this.shipments.get(awb)?.timeline.filter((t) => t.event === event).length ?? 0;
  }

  async listNdrs(q: { status?: 'open' | 'closed'; page?: number; perPage?: number }): Promise<NdrPage> {
    const all = [...this.ndrs.values()].filter((n) => !q.status || n.status === q.status);
    const per = q.perPage ?? 50;
    const page = q.page ?? 1;
    const data = all.slice((page - 1) * per, page * per);
    return { data, page, per_page: per, total: all.length, next_page: page * per < all.length ? page + 1 : null };
  }

  async *iterateNdrs(q: { status?: 'open' | 'closed'; perPage?: number }): AsyncGenerator<Ndr> {
    let page: number | null = 1;
    while (page !== null) {
      const r: NdrPage = await this.listNdrs({ ...q, page });
      yield* r.data;
      page = r.next_page;
    }
  }

  async getNdrByAwb(awb: string): Promise<Ndr | undefined> {
    return this.ndrs.get(awb);
  }

  async getShipment(awb: string): Promise<Shipment> {
    const f = this.readFaults.shift() ?? 'none';
    if (f !== 'none') throw new TmsError('TMS 500', { status: 500, code: 'HTTP_500', transient: true });
    const s = this.shipments.get(awb);
    if (!s) throw new TmsError('No such shipment', { status: 404, code: 'NOT_FOUND', transient: false });
    return structuredClone(s);
  }

  async checkPincode(pincode: string): Promise<PincodeResult> {
    const valid = /^[1-9]\d{5}$/.test(pincode);
    return { pincode, valid, serviceable: valid && !UNSERVICEABLE.has(pincode) };
  }

  async write<A extends WriteAction>(action: A, awb: string, payload: WritePayload<A>, key: string): Promise<Shipment> {
    this.writeCalls.push({ action, awb, key });
    const fault = this.faults.shift() ?? 'none';
    if (fault === 'down') throw new TmsError('TMS 500', { status: 500, code: 'HTTP_500', transient: true });
    const cached = key ? this.idem.get(`${awb}|${key}`) : undefined;
    const result = cached ?? this.apply(action, awb, payload);
    if (key && !cached) this.idem.set(`${awb}|${key}`, result);
    if (fault === 'lost') throw new TmsError('network error: socket hang up', { status: 0, code: 'NETWORK', transient: true });
    return structuredClone(result);
  }

  private apply(action: WriteAction, awb: string, payload: Record<string, unknown>): Shipment {
    const s = this.shipments.get(awb);
    if (!s) throw new TmsError('No such shipment', { status: 404, code: 'NOT_FOUND', transient: false });
    if (s.opted_out && action !== 'opt_out') throw new TmsError('Customer opted out of messages', { status: 409, code: 'OPTED_OUT', transient: false });
    const at = this.now().toISOString();
    switch (action) {
      case 'reattempt': {
        const date = String(payload.date);
        const today = istToday(this.now());
        if (date < today || date > addDays(today, 3)) throw new TmsError('bad date', { status: 400, code: 'BAD_DATE', transient: false });
        if (dayOfWeek(date) === 0) throw new TmsError('No deliveries on Sunday', { status: 400, code: 'SUNDAY', transient: false });
        s.status = 'REATTEMPT_SCHEDULED';
        s.next_attempt = { date, slot: String(payload.slot) };
        // the real sandbox appends the note: "2026-12-26 evening: <note>"
        s.timeline.push({ at, event: 'REATTEMPT_SCHEDULED', detail: `${date} ${payload.slot}${payload.note ? `: ${payload.note}` : ''}` });
        break;
      }
      case 'address': {
        const pin = String(payload.pincode);
        if (!/^\d{6}$/.test(pin)) throw new TmsError('pincode must be 6 digits', { status: 400, code: 'BAD_PINCODE', transient: false });
        if (UNSERVICEABLE.has(pin)) throw new TmsError('We do not deliver to this pincode', { status: 400, code: 'NOT_SERVICEABLE', transient: false });
        s.address = { line1: String(payload.line1), city: String(payload.city), pincode: pin, landmark: (payload.landmark as string) ?? null };
        s.timeline.push({ at, event: 'ADDRESS_UPDATED', detail: pin });
        break;
      }
      case 'payment_mode':
        s.payment_mode = 'PREPAID_PENDING';
        s.payment_link = `https://pay.example/${awb}`;
        s.timeline.push({ at, event: 'PAYMENT_MODE_CHANGED', detail: 'prepaid' });
        break;
      case 'rto':
        s.status = 'RTO_CONFIRMED';
        s.timeline.push({ at, event: 'RTO_CONFIRMED', detail: String(payload.reason) });
        break;
      case 'opt_out':
        s.opted_out = true;
        s.timeline.push({ at, event: 'OPTED_OUT', detail: null });
        break;
    }
    const ndr = this.ndrs.get(awb);
    if (ndr && action !== 'opt_out') ndr.status = 'closed';
    const { timeline: _t, ...rest } = s;
    return structuredClone(rest);
  }
}
