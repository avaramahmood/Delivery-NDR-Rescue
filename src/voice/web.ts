// A voice call inside the customer's open chat page: it rings, speaks the question in their language and takes
// key presses or speech. Same rules as a phone call, no phone company. When the customer speaks, their browser turns the speech
// into text, often with its maker's online service (Google, Apple); the page says so, and keys work without it.
// It can only ring a page that is open right now; otherwise the case goes to the desk as before.
import type { Conversation } from '../store.ts';
import type { VoiceDialer } from '../agent/engine.ts';

const OPEN_MS = 20_000; // the page checks in every 3 seconds
const RING_MS = 45_000;

export class WebDialer implements VoiceDialer {
  readonly kind = 'web' as const;
  private readonly now: () => number;
  private readonly pages = new Map<string, number>();
  private readonly calls = new Map<string, { at: number; answered: boolean }>();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The customer's page is open (called on every refresh of the chat). */
  seen(id: string): void {
    const t = this.now();
    if (this.pages.size > 2000) for (const [k, at] of this.pages) if (t - at > OPEN_MS) this.pages.delete(k);
    this.pages.set(id, t);
  }

  call(conv: Pick<Conversation, 'id'>): Promise<boolean> {
    const t = this.now();
    if (t - (this.pages.get(conv.id) ?? -Infinity) > OPEN_MS) return Promise.resolve(false);
    if (this.calls.size > 2000) for (const [k, c] of this.calls) if (t - c.at > 3_600_000) this.calls.delete(k);
    this.calls.set(conv.id, { at: t, answered: false });
    return Promise.resolve(true);
  }

  ringing(id: string): boolean {
    const c = this.calls.get(id);
    return !!c && !c.answered && this.now() - c.at < RING_MS;
  }

  answer(id: string): boolean {
    if (!this.ringing(id)) return false;
    this.calls.get(id)!.answered = true;
    return true;
  }

  active(id: string): boolean {
    return !!this.calls.get(id)?.answered;
  }

  end(id: string): void {
    this.calls.delete(id);
  }
}
