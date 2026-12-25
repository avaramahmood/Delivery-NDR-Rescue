import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPii, maskPhone, redactForLog } from '../src/safety/pii.ts';
import { promiseViolation } from '../src/safety/guard.ts';
import { T, render, opening } from '../src/agent/templates.ts';
import { LANGS } from '../src/agent/lang.ts';
import { BrandRegistry } from '../src/brands.ts';

test('maskPii removes phone numbers, pincodes, house numbers, emails and the known name', () => {
  const out = maskPii('Call Kavya Sharma on +91 9167021521 or kavya@x.com, Flat 302, pin 560038', { name: 'Kavya Sharma' });
  assert.doesNotMatch(out, /9167021521|560038|302|kavya@x\.com|Kavya|Sharma/i);
  assert.match(out, /\[PHONE\]/);
  assert.match(out, /\[PINCODE\]/);
  assert.match(out, /\[NAME\]/);
});

test('maskPhone keeps only the last 4 digits', () => {
  assert.equal(maskPhone('9167021521'), '******1521');
});

test('redactForLog masks PII fields and PII inside free text, recursively', () => {
  const r = redactForLog({ customer: { name: 'Kavya', phone: '9167021521' }, text: 'my number is 9167021521', awb: 'DLV1' }) as Record<string, any>;
  assert.equal(r.customer.phone, '[REDACTED]');
  assert.equal(r.customer.name, '[REDACTED]');
  assert.doesNotMatch(r.text, /9167021521/);
  assert.equal(r.awb, 'DLV1');
});

test('promise guard flags refunds, discounts, free delivery and percentages in all scripts', () => {
  for (const t of ['We will give you a refund', 'You get 10% off', 'free delivery for you', 'आपको छूट मिलेगी', 'தள்ளுபடி தருகிறோம்']) {
    assert.ok(promiseViolation(t), t);
  }
  assert.equal(promiseViolation('Your delivery is scheduled for Tue, 29 Dec, evening.'), null);
});

test('no bot template except the explicit refusal mentions refunds or discounts', () => {
  for (const [key, table] of Object.entries(T)) {
    if (key === 'no_promise') continue;
    for (const lang of LANGS) assert.equal(promiseViolation((table as Record<string, string>)[lang]), null, `${key}/${lang}`);
  }
});

test('every template exists in every language', () => {
  for (const [key, table] of Object.entries(T)) {
    for (const lang of LANGS) assert.ok((table as Record<string, string>)[lang]?.length > 0, `${key} missing ${lang}`);
  }
});

test('render fills variables and formal tone drops emoji', () => {
  assert.equal(render('en', 'address_done', {}, 'formal').includes('✅'), false);
  assert.match(render('hi', 'confirm_prepaid', { amount: 499 }), /₹499/);
});

test('opening is reason-specific, in the right script, with the STOP footer', () => {
  const ta = opening('ta', 'ADDRESS_ISSUE', { name: 'Karthik', brand: 'boAt', item: 'Trimmer', amount: 649 });
  assert.match(ta, /[஀-௿]/);
  assert.match(ta, /STOP/);
  assert.match(opening('en', 'COD_NOT_READY', { name: 'A', brand: 'B', item: 'C', amount: 399 }), /₹399/);
});

test('brand registry merges per-brand overrides over the default', () => {
  const reg = BrandRegistry.fromObject({
    default: { tone: 'friendly', allowedActions: ['reattempt', 'address', 'payment_mode', 'rto'], languages: ['en', 'hi', 'hinglish', 'ta'] },
    brands: { Plum: { tone: 'formal', allowedActions: ['reattempt', 'address'] } },
  });
  assert.equal(reg.get('Plum').tone, 'formal');
  assert.deepEqual(reg.get('Plum').allowedActions, ['reattempt', 'address']);
  assert.equal(reg.get('Unknown Brand').tone, 'friendly');
});
