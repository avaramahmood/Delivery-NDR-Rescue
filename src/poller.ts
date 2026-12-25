// NDR intake: polls the paginated TMS feed (the webhook "drops events sometimes", per the kick-off call),
// ingests each NDR exactly once, and contacts fresh ones first.
// Pagination over an "open" filter shifts as NDRs close, so a page cursor can skip items. We accept
// that on one sweep and wrap the cursor back to page 1 at the end, so every NDR is seen on the next sweep.
// Contact window: NDRs older than CONTACT_WINDOW_HOURS are ingested but left for the desk. Messaging a
// customer days after the failed attempt mostly annoys them; the brief's target is contact within 30 minutes.
// Silent failure: the cursor stuck on a page that always 500s. The client retries; a failed page is logged
// and the next tick tries again, and the webhook path still brings in new NDRs meanwhile.
import type { Store, Conversation } from './store.ts';
import type { Agent } from './agent/engine.ts';
import { tenantIdOf } from './agent/engine.ts';
import type { TmsApi } from './tms/client.ts';
import type { Ndr } from './schemas.ts';
import { log } from './obs.ts';

export type PollerOptions = {
  store: Store;
  agent: Agent;
  tms: TmsApi;
  now?: () => Date;
  autoContactPerTick: number;
  contactWindowHours: number;
  pagesPerTick: number;
};

export class Poller {
  private readonly o: PollerOptions;
  private readonly now: () => Date;

  constructor(opts: PollerOptions) {
    this.o = opts;
    this.now = opts.now ?? (() => new Date());
  }

  private get tenantId() {
    return tenantIdOf(this.o.tms.apiKey);
  }

  async ingest(ndr: Ndr, source: 'poller' | 'webhook'): Promise<Conversation | null> {
    if (await this.o.store.findConversationByNdr(this.tenantId, ndr.ndr_id)) return null;
    return this.o.agent.enqueue(ndr, this.o.tms.apiKey, source);
  }

  async pollOnce(): Promise<{ ingested: number; contacted: number; pages: number }> {
    let page = Number((await this.o.store.getKv('poll_cursor')) ?? 1) || 1;
    let ingested = 0;
    let pages = 0;
    try {
      for (let i = 0; i < this.o.pagesPerTick; i++) {
        const res = await this.o.tms.listNdrs({ status: 'open', page, perPage: 50 });
        pages++;
        for (const ndr of res.data) if (await this.ingest(ndr, 'poller')) ingested++;
        page = res.next_page ?? 1;
        if (res.next_page === null) break;
      }
    } catch (e) {
      log('warn', 'poll_page_failed', { page, error: (e as Error).message });
    }
    await this.o.store.setKv('poll_cursor', String(page));
    const contacted = await this.contactFresh();
    return { ingested, contacted, pages };
  }

  /** Webhook path: never trust the payload, re-read the NDR from the TMS. */
  async ingestAwb(awb: string): Promise<boolean> {
    const ndr = await this.o.tms.getNdrByAwb(awb);
    if (!ndr) return false;
    await this.ingest(ndr, 'webhook');
    await this.contactFresh();
    return true;
  }

  async contactFresh(): Promise<number> {
    if (this.o.autoContactPerTick <= 0) return 0;
    const cutoff = this.now().getTime() - this.o.contactWindowHours * 3_600_000;
    const queued = (await this.o.store.conversationsInStates(['queued']))
      .filter((c) => c.tenant_id === this.tenantId)
      .map((c) => ({ c, at: new Date(String((c.ndr as { attempted_at?: string }).attempted_at ?? 0)).getTime() }))
      .filter((x) => x.at >= cutoff)
      .sort((a, b) => b.at - a.at)
      .slice(0, this.o.autoContactPerTick);
    for (const { c } of queued) await this.o.agent.contact(c.id);
    return queued.length;
  }
}
