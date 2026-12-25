import { test } from 'node:test';
import assert from 'node:assert/strict';
import { istToday, addDays, resolveReattemptDate, validReattemptDates } from '../src/agent/dates.ts';

// Fri 25 Dec 2026, 18:00 IST
const FRIDAY_EVENING = new Date('2026-12-25T12:30:00Z');

test('istToday uses India time, not UTC', () => {
  // 20:00 UTC on 25 Dec is already 01:30 on 26 Dec in IST
  assert.equal(istToday(new Date('2026-12-25T20:00:00Z')), '2026-12-26');
  assert.equal(istToday(FRIDAY_EVENING), '2026-12-25');
});

test('addDays crosses month and year boundaries', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('tomorrow from Friday is Saturday and valid', () => {
  assert.deepEqual(resolveReattemptDate(FRIDAY_EVENING, { dayOffset: 1 }), { ok: true, date: '2026-12-26' });
});

test('day after tomorrow from Friday is Sunday: rejected with Monday suggested', () => {
  assert.deepEqual(resolveReattemptDate(FRIDAY_EVENING, { dayOffset: 2 }), {
    ok: false,
    reason: 'SUNDAY',
    suggestion: '2026-12-28',
  });
});

test('more than 3 days ahead is out of window', () => {
  const r = resolveReattemptDate(FRIDAY_EVENING, { dayOffset: 5 });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'OUT_OF_WINDOW');
});

test('weekday name resolves to the next occurrence inside the window', () => {
  // Monday = 1
  assert.deepEqual(resolveReattemptDate(FRIDAY_EVENING, { weekday: 1 }), { ok: true, date: '2026-12-28' });
});

test('valid dates skip Sunday', () => {
  assert.deepEqual(validReattemptDates(FRIDAY_EVENING), ['2026-12-25', '2026-12-26', '2026-12-28']);
});
