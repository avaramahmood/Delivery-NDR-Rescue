// Outgoing-message guard: nothing the system sends may promise a refund, discount, cashback or free delivery.
// Applied to KB answers and ops-desk messages (bot templates are checked once, in tests).
// Silent failure: a promise phrased in a way the patterns miss ("we'll waive the charge").
// The patterns are deliberately broad; a false block only costs a human a re-phrase.

const PROMISE_PATTERNS: [string, RegExp][] = [
  ['refund', /\brefund/i],
  ['discount', /\bdiscount/i],
  ['cashback', /cash\s*back/i],
  ['free delivery', /free\s+(delivery|shipping)/i],
  ['percentage off', /\d+\s*%/],
  ['money back', /money\s+back/i],
  ['coupon', /\b(coupon|voucher|promo\s*code)\b/i],
  ['waiver', /\bwaive/i],
  ['compensation', /\bcompensat/i],
  ['hindi discount/refund', /(छूट|डिस्काउंट|रिफंड|पैसे वापस)/],
  ['tamil discount/refund', /(தள்ளுபடி|ரீஃபண்ட்|பணம் திருப்பி)/],
];

/** Returns the kind of promise found, or null when the text is safe to send. */
export function promiseViolation(text: string): string | null {
  for (const [name, re] of PROMISE_PATTERNS) if (re.test(text)) return name;
  return null;
}
