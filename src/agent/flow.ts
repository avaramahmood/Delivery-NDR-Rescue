// Notices a chat that is going wrong while every single message still looks fine: going in circles, the reader
// unsure again and again, or a customer who keeps changing the choice. It only asks a person to look: the bot
// keeps helping, so someone about to say yes is not cut off.
// Silent failure: flagging healthy chats until the desk ignores the flag. An address sent in pieces is progress, not a circle.
export type Concern = 'going_in_circles' | 'low_confidence' | 'keeps_changing';
export const CONCERNS: ReadonlySet<string> = new Set<Concern>(['going_in_circles', 'low_confidence', 'keeps_changing']);

export const LIMITS = { still: 5, unsure: 3, choices: 4, unsureBelow: 0.55 };

export type Flow = {
  /** messages in a row that settled nothing new */
  still: number;
  /** messages in a row the reader was unsure about */
  unsure: number;
  /** what has been settled so far, by type: a second date is a change, not progress */
  facts: string[];
  /** different choices read back so far, in order */
  choices: string[];
  flagged?: boolean;
};

type Settled = { kind?: string; date?: string; weekday?: number; dayOffset?: number; slot?: string; line1?: string; landmark?: string; noLandmark?: boolean; pincode?: string };

const factsOf = (p: Settled) =>
  [
    p.kind && `kind:${p.kind}`,
    (p.date || p.weekday !== undefined || p.dayOffset !== undefined) && 'day',
    p.slot && 'slot', p.line1 && 'line1', (p.landmark || p.noLandmark) && 'landmark', p.pincode && 'pincode',
  ].filter((x): x is string => !!x);

/** One customer message later. `confidence` is undefined for messages the rules read exactly ("yes", a pincode). */
export function step(prev: Flow | undefined, now: { settled: Settled; confirming: boolean; confidence?: number }): { flow: Flow; concern: Concern | null } {
  const before = prev ?? { still: 0, unsure: 0, facts: [], choices: [] };
  const fresh = factsOf(now.settled).filter((f) => !before.facts.includes(f));
  const s = now.settled;
  const choice = now.confirming ? JSON.stringify([s.kind, s.date, s.slot, s.line1, s.landmark, s.pincode]) : undefined;
  const flow: Flow = {
    ...before,
    still: fresh.length ? 0 : before.still + 1,
    unsure: !fresh.length && now.confidence !== undefined && now.confidence < LIMITS.unsureBelow ? before.unsure + 1 : 0,
    facts: [...before.facts, ...fresh],
    choices: choice && choice !== before.choices.at(-1) ? [...before.choices, choice].slice(-LIMITS.choices) : before.choices,
  };
  if (flow.flagged) return { flow, concern: null };
  const concern: Concern | null =
    flow.unsure >= LIMITS.unsure ? 'low_confidence' : flow.choices.length >= LIMITS.choices ? 'keeps_changing' : flow.still >= LIMITS.still ? 'going_in_circles' : null;
  return { flow: concern ? { ...flow, flagged: true } : flow, concern };
}
