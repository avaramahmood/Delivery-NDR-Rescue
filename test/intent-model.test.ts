import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featurize, IntentModel, trainSoftmax, INTENTS } from '../src/agent/intentModel.ts';

test('featurize is deterministic and script-agnostic (works on Devanagari and Tamil)', () => {
  assert.deepEqual(featurize('Kal shaam aa jao'), featurize('Kal shaam aa jao'));
  assert.ok(featurize('कल शाम आ जाइए').size > 5);
  assert.ok(featurize('நாளை மாலை வாருங்கள்').size > 5);
});

test('SMS spelling variants share most features (character n-grams)', () => {
  const a = featurize('pata nahi');
  const b = featurize('pta nhi');
  const shared = [...a.keys()].filter((k) => b.has(k)).length;
  assert.ok(shared >= 3, `shared ${shared}`);
});

test('a model trained on a toy set separates its classes and reports confidence', () => {
  const data = [
    ...['tomorrow evening', 'kal shaam', 'day after tomorrow morning', 'parso subah', 'tomorrow afternoon please'].map((text) => ({ text, label: 'reschedule' })),
    ...['send me a upi link', 'pay online', 'online payment karunga', 'payment link bhejo', 'can i pay by upi'].map((text) => ({ text, label: 'prepaid' })),
    ...['i am busy', 'baad mein', 'not now', 'later please', 'abhi busy hoon'].map((text) => ({ text, label: 'postpone' })),
  ];
  const model = trainSoftmax(data, { epochs: 30, seed: 1 });
  assert.equal(model.predict('kal shaam ko').intent, 'reschedule');
  assert.equal(model.predict('upi link please').intent, 'prepaid');
  assert.equal(model.predict('busy hoon abhi').intent, 'postpone');
  const p = model.predict('upi link please');
  assert.ok(p.confidence > 0.5 && p.confidence <= 1);
});

test('a model survives a JSON round trip (what ships in the repo)', () => {
  const data = ['tomorrow evening', 'kal shaam', 'pay online', 'upi link'].map((text, i) => ({ text, label: i < 2 ? 'reschedule' : 'prepaid' }));
  const model = trainSoftmax(data, { epochs: 20, seed: 2 });
  const copy = IntentModel.fromJSON(JSON.parse(JSON.stringify(model.toJSON())));
  assert.deepEqual(copy.predict('kal shaam aana'), model.predict('kal shaam aana'));
});

test('the label set covers every intent the engine routes on', () => {
  for (const i of ['reschedule', 'postpone', 'unsure', 'address', 'prepaid', 'refuse', 'discount', 'abuse', 'opt_out', 'off_topic', 'question', 'confirm_yes', 'confirm_no', 'wrong_number', 'callback', 'status']) {
    assert.ok(INTENTS.includes(i as never), i);
  }
});
