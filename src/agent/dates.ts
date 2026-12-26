// Re-attempt date rules from the client brief: today to 3 days ahead (IST), never Sunday.
// All date maths happens here, in code. The LLM never decides a date.

const IST_OFFSET_MS = 330 * 60 * 1000;
export const MAX_DAYS_AHEAD = 3;

export type DateRequest = { dayOffset?: number; weekday?: number; nextWeek?: boolean };
export type DateResolution =
  | { ok: true; date: string }
  | { ok: false; reason: 'SUNDAY'; suggestion: string | null }
  | { ok: false; reason: 'OUT_OF_WINDOW'; window: string[] }
  | { ok: false; reason: 'MISSING' };

export function istToday(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday */
export function dayOfWeek(isoDate: string): number {
  return new Date(`${isoDate}T00:00:00Z`).getUTCDay();
}

export function validReattemptDates(now: Date, maxAhead = MAX_DAYS_AHEAD): string[] {
  const today = istToday(now);
  const dates: string[] = [];
  for (let i = 0; i <= maxAhead; i++) {
    const d = addDays(today, i);
    if (dayOfWeek(d) !== 0) dates.push(d);
  }
  return dates;
}

export function resolveReattemptDate(now: Date, req: DateRequest, maxAhead = MAX_DAYS_AHEAD): DateResolution {
  const today = istToday(now);
  const window = validReattemptDates(now, maxAhead);
  let date: string;
  if (req.dayOffset !== undefined) {
    date = addDays(today, req.dayOffset);
  } else if (req.weekday !== undefined) {
    // next occurrence of that weekday, today included
    let delta = (req.weekday - dayOfWeek(today) + 7) % 7;
    if (delta === 0 && req.nextWeek) delta = 7; // "next friday" said on a friday
    date = addDays(today, delta);
  } else {
    return { ok: false, reason: 'MISSING' };
  }
  if (date < today || date > addDays(today, maxAhead)) {
    return { ok: false, reason: 'OUT_OF_WINDOW', window };
  }
  if (dayOfWeek(date) === 0) {
    return { ok: false, reason: 'SUNDAY', suggestion: window.find((d) => d > date) ?? null };
  }
  return { ok: true, date };
}
