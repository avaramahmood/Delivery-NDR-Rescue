import { randomUUID } from 'node:crypto';
import { validReattemptDates } from '../agent/dates.ts';
import { WRITE_PAYLOADS, type Ndr, type Shipment } from '../schemas.ts';
import type { Conversation, Store } from '../store.ts';
import { TmsError, type ShipmentApi } from './client.ts';

export function sampleNdr(reason: string, language: string, now: Date): Ndr {
  const id = randomUUID();
  return {
    awb: 'SIM-' + id, ndr_id: 'SIM-NDR-' + id, brand: 'Demo Store', reason_code: reason,
    attempt_no: 1, attempted_at: now.toISOString(), payment_mode: 'COD', cod_amount: 499,
    customer: { name: 'Guest', phone: 'sample-' + id, preferred_language: language },
    address: { line1: '12 Sample Road', city: 'Mumbai', pincode: '400013' },
    items: [{ sku: 'DEMO', name: 'Notebook', qty: 1 }],
  };
}

// A simulation has no remote client. Its last successful ledger entry is its shipment,
// so refreshes and server restarts cannot move a sample booking onto the sandbox.
export function simulation(c: Conversation, store: Store, now: () => Date): ShipmentApi {
  if (c.source !== 'simulation') throw new Error('Expected a simulated conversation');
  const getShipment = async (awb: string): Promise<Shipment> => {
    if (awb !== c.awb) throw new Error('Wrong sample shipment');
    const last = (await store.writesForNdr(awb, c.ndr_id)).findLast(w => w.status === 'succeeded');
    if (last?.response) return last.response as Shipment;
    return { awb, status: 'NDR', payment_mode: 'COD', next_attempt: null, opted_out: false,
      address: (c.ndr as Ndr).address, timeline: [{ at: c.created_at, event: 'SIMULATED_ATTEMPT', detail: c.reason_code }] };
  };
  return {
    getShipment,
    async checkPincode(pincode) {
      const valid = /^[1-9]\d{5}$/.test(pincode);
      return { pincode, valid, serviceable: valid && pincode !== '999999' };
    },
    async write(action, awb, payload) {
      const s = await getShipment(awb);
      const p = WRITE_PAYLOADS[action].parse(payload) as Record<string, string>;
      if (s.opted_out && action !== 'opt_out') throw new TmsError('Stopped', { status: 409, code: 'OPTED_OUT', transient: false });
      switch (action) {
        case 'reattempt':
          if (!validReattemptDates(now()).includes(p.date)) throw new TmsError('Invalid day', { status: 400, code: 'BAD_DATE', transient: false });
          s.status = 'REATTEMPT_SCHEDULED';
          s.next_attempt = { date: p.date, slot: p.slot };
          break;
        case 'address':
          if (!(await this.checkPincode(p.pincode)).serviceable) throw new TmsError('Unavailable', { status: 400, code: 'NOT_SERVICEABLE', transient: false });
          s.address = { ...p, line1: p.line1, city: p.city, pincode: p.pincode };
          break;
        case 'payment_mode': s.payment_mode = 'PREPAID_PENDING'; break;
        case 'rto': s.status = 'RTO_CONFIRMED'; break;
        case 'opt_out': s.opted_out = true; break;
      }
      s.timeline?.push({ at: now().toISOString(), event: 'SIMULATED_' + action.toUpperCase(), detail: p.note ?? null });
      return s;
    },
  };
}
