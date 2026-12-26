// People type an address the way they say it: one line per message, in any order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressPiece, joinLine, parseMessage } from '../src/agent/nlu.ts';
import { Store } from '../src/store.ts';
import { Agent } from '../src/agent/engine.ts';
import { WriteExecutor } from '../src/tms/writer.ts';
import { PolicyKb } from '../src/agent/kb.ts';
import { FakeTms } from './support/fakeTms.ts';

async function saved(messages: string[]) {
  const now = () => new Date('2026-12-28T04:30:00Z');
  const store = await Store.open(':memory:', { now });
  const tms = new FakeTms({ now });
  const agent = new Agent({ store, writer: new WriteExecutor(store), tmsFor: () => tms, now, kb: PolicyKb.load(),
    config: { reminderAfterMs: 9e5, handoffAfterMs: 18e5, optOutScope: 'shipment', opsContact: '1800-000-0000' } });
  const ndr = tms.addNdr({ reason_code: 'ADDRESS_ISSUE' });
  const id = (await agent.startByAwb(ndr.awb, tms.apiKey, 'eval')).conversation.id;
  for (const m of messages) await agent.handleCustomerMessage(id, m);
  assert.equal(tms.writeCalls.length, 1, 'saved once');
  return tms.shipments.get(ndr.awb)!.address as { line1: string; pincode: string; landmark?: string | null };
}

for (const [name, messages, line1] of [
  ['door first', ['flat 9', 'Lake View Towers', 'Hill Road', '400050', 'near city mall', 'yes'], 'flat 9, Lake View Towers, Hill Road'],
  ['door last', ['Hill Road', 'Lake View Towers', 'flat 9', '400050', 'near city mall', 'yes'], 'flat 9, Hill Road, Lake View Towers'],
  ['a numbered street does not replace the flat', ['flat 9', '12 Hill Road', 'Bandra West', '400050', 'near city mall', 'yes'], 'flat 9, 12 Hill Road, Bandra West'],
  ['a corrected flat replaces the old one', ['flat 9', 'Hill Road', 'sorry flat 10', '400050', 'near city mall', 'yes'], 'flat 10, Hill Road'],
  ['a line added at the read-back', ['flat 9, Hill Road', '400050', 'near city mall', 'Lake View Towers', 'yes'], 'flat 9, Hill Road, Lake View Towers'],
  ['"ok" does not wipe it', ['flat 9', 'Hill Road', 'ok', '400050', 'near city mall', 'yes'], 'flat 9, Hill Road'],
  ['Hinglish', ['makan no 14', 'Shanti Niwas', 'gali no 3', '400050', 'near city mall', 'haan'], 'makan no 14, Shanti Niwas, gali no 3'],
  ['Hindi', ['मकान 9', 'गांधी नगर', '400050', 'near city mall', 'हाँ'], 'मकान 9, गांधी नगर'],
  ['Tamil', ['வீடு 9', 'காந்தி நகர்', '400050', 'near city mall', 'ஆமா'], 'வீடு 9, காந்தி நகர்'],
] as [string, string[], string][]) {
  test(`an address in pieces is saved whole: ${name}`, async () => {
    const a = await saved(messages);
    assert.equal(a.line1, line1);
    assert.equal(a.pincode, '400050');
  });
}

test('a sentence that mentions a road is not a line of the address', () => {
  for (const m of ['call me on the road', 'is the driver on the road?', 'I am at the office building', 'wrong colony', 'not Hill Road', 'near city mall', '400050', 'thanks', 'tomorrow morning', 'yes'])
    assert.equal(addressPiece(m), undefined, m);
});

test('the whole address sent again replaces what we had', () => {
  assert.equal(joinLine('12 MG Road', 'Flat 302, Shanti Apartments, Sector 21'), 'Flat 302, Shanti Apartments, Sector 21');
  assert.equal(joinLine('flat 9, Hill Road', 'house 4, Park Street, Bandra'), 'house 4, Park Street, Bandra');
  assert.equal(joinLine('flat 9, Hill Road', 'Hill Road'), 'flat 9, Hill Road');
});

test('"nahi kal shaam" is no, tomorrow evening; "kal nahi" still rules tomorrow out', () => {
  for (const t of ['nahi kal shaam', 'nhi kal shaam ko', 'नहीं कल शाम', 'nahi, kal shaam']) {
    const p = parseMessage(t);
    assert.deepEqual([p.dayOffset, p.slot, p.notDay, p.yes], [1, 'evening', undefined, false], t);
  }
  assert.equal(parseMessage('nahi parso subah').dayOffset, 2);
  for (const t of ['kal nahi', 'nahi kal nahi', 'nahi kal shaam ko mat aana']) assert.notEqual(parseMessage(t).dayOffset, 1, t);
});
