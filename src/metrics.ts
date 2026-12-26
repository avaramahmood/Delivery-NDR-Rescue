// Pilot metrics for the ops console, computed from the conversation table.
// Definitions (also in docs/discovery.md):
//   contacted      = conversations where the opening message was sent
//   resolved       = conversations that reached a confirmed outcome written to the TMS
//   rescued        = resolved with re-attempt, address update or switch to prepaid (an RTO is resolved, not rescued)
//   rescued %      = rescued / contacted
//   time to resolve = contacted_at -> resolved_at
//   cost / rescued = LLM spend (INR) / rescued
// Silent failure: metrics computed over the wrong population (e.g. eval traffic mixed with real NDRs).
// Every metric can be filtered by source, and the default view breaks it down.
import type { Store, Conversation } from './store.ts';
import { RESCUED_OUTCOMES } from './schemas.ts';

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo), 2);
}

/** below this many replies a dispute rate says more about luck than about couriers (simulated in docs/pilot-plan.md) */
export const ENOUGH_REPLIES = 100;

/** Chance of seeing at least k disputes out of n if this place were no different from the rest. */
export function chanceOf(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let log = n * Math.log1p(-p);
  let below = 0;
  for (let i = 0; i < k; i++) {
    below += Math.exp(log);
    log += Math.log((n - i) / (i + 1)) + Math.log(p / (1 - p));
  }
  return Math.max(0, 1 - below);
}

const countBy = (xs: Conversation[], key: (c: Conversation) => string | null) =>
  xs.reduce<Record<string, number>>((acc, c) => {
    const k = key(c) ?? 'none';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});

/** Only people who replied can dispute a visit, so the rate is out of replies. A place is called unusual only with enough replies. */
export function disputeRates(contacted: Conversation[], disputes: { has(id: string): boolean }) {
  const cities = Object.entries(Object.groupBy(contacted.filter((c) => c.first_reply_at || disputes.has(c.id)), (c) => c.city || 'Unknown'))
    .map(([city, cs]) => ({ city, replied: cs!.length, disputed: cs!.filter((c) => disputes.has(c.id)).length }));
  const total = cities.reduce((s, x) => ({ replied: s.replied + x.replied, disputed: s.disputed + x.disputed }), { replied: 0, disputed: 0 });
  const compared = cities.filter((x) => x.replied >= ENOUGH_REPLIES).length;
  return cities
    .filter((x) => x.disputed > 0)
    .map((x) => {
      const enough = x.replied >= ENOUGH_REPLIES;
      const others = total.replied - x.replied;
      // the more places we compare, the stricter each comparison has to be
      const unusual = enough && others >= ENOUGH_REPLIES && chanceOf(x.disputed, x.replied, (total.disputed - x.disputed) / others) < 0.05 / compared;
      return { ...x, pct: round((x.disputed / x.replied) * 100), enough, unusual };
    })
    .sort((a, b) => Number(b.unusual) - Number(a.unusual) || Number(b.enough) - Number(a.enough) || (a.enough ? b.pct - a.pct : b.disputed - a.disputed))
    .slice(0, 8);
}

/** we are waiting for these customers, not the other way round */
const QUIET = ['no_reply', 'stalled'];

/** The console's first view. The sandbox feed is sample parcels: nobody is behind them to answer, so they would drown the real chats. */
export const mainSources = (sampleFeed: boolean): string[] => (sampleFeed ? ['demo', 'eval'] : ['poller', 'webhook']);

export async function computeMetrics(store: Store, filter: { source?: string; sources?: string[]; since?: string } = {}) {
  const all = await store.allConversations();
  const inTime = (c: Conversation) => !filter.since || (c.contacted_at ?? c.created_at) >= filter.since;
  const convs = all.filter((c) => inTime(c) && (filter.sources ? filter.sources.includes(c.source) : filter.source ? c.source === filter.source : c.source !== 'simulation'));
  const feedLeftOut = filter.sources && !filter.sources.includes('poller') ? all.filter((c) => ['poller', 'webhook'].includes(c.source) && c.contacted_at && !c.first_reply_at).length : 0;
  const contacted = convs.filter((c) => c.contacted_at);
  const resolved = convs.filter((c) => c.state === 'resolved');
  const rescued = resolved.filter((c) => c.outcome && RESCUED_OUTCOMES.includes(c.outcome));
  const ttr = resolved
    .filter((c) => c.contacted_at && c.resolved_at)
    .map((c) => (new Date(c.resolved_at!).getTime() - new Date(c.contacted_at!).getTime()) / 60_000)
    .sort((a, b) => a - b);
  const llmCostInr = convs.reduce((s, c) => s + (c.llm_cost_inr ?? 0), 0);
  const llmCalls = convs.reduce((s, c) => s + (c.llm_calls ?? 0), 0);

  const ids = new Set(contacted.map((c) => c.id));
  const disputes = new Map((await store.eventsOfType('COURIER_DISPUTED')).filter((e) => e.conversation_id && ids.has(e.conversation_id)).map((e) => [e.conversation_id!, e]));
  // somebody who wrote and is waiting is urgent; somebody who never answered, or stopped, is a call list
  const waitingForPerson = convs.filter((c) => c.needs_ops && !QUIET.includes(c.ops_reason ?? ''));
  const waiting = waitingForPerson.map((c) => (Date.now() - new Date(c.updated_at).getTime()) / 60_000);
  const reasons = Object.entries(Object.groupBy(contacted, (c) => c.reason_code)).map(([reason, cs]) => {
    const ok = cs!.filter((c) => c.state === 'resolved' && c.outcome && RESCUED_OUTCOMES.includes(c.outcome)).length;
    return { reason, contacted: cs!.length, rescued: ok, rescuedPct: round((ok / cs!.length) * 100) };
  });
  const byBrand = Object.entries(Object.groupBy(contacted, (c) => c.brand)).map(([brand, cs]) => {
    const ok = cs!.filter((c) => c.state === 'resolved' && c.outcome && RESCUED_OUTCOMES.includes(c.outcome)).length;
    return { brand, contacted: cs!.length, rescued: ok, rescuedPct: round((ok / cs!.length) * 100) };
  });

  return {
    /** customers who say the courier's logged reason is not what happened */
    courierDisputed: disputes.size,
    courierDisputedPct: contacted.length ? round((disputes.size / contacted.length) * 100) : 0,
    /** where customers say the visit never happened: the feed names no hub, so city is the closest we can group by */
    disputesByCity: disputeRates(contacted, disputes),
    longestWaitMin: waiting.length ? round(Math.max(...waiting)) : null,
    readerCorrections: (await store.eventsOfType('READER_CORRECTED')).filter(e => e.conversation_id && ids.has(e.conversation_id)).length,
    rescueByReason: reasons.sort((a, b) => b.contacted - a.contacted),
    doubleBookings: await store.doubleBookings(filter.source),
    byBrand: byBrand.sort((a, b) => b.contacted - a.contacted),
    total: convs.length,
    queued: convs.filter((c) => c.state === 'queued').length,
    contacted: contacted.length,
    replied: convs.filter((c) => c.first_reply_at).length,
    replyRatePct: contacted.length ? round((convs.filter((c) => c.first_reply_at).length / contacted.length) * 100) : 0,
    resolved: resolved.length,
    rescued: rescued.length,
    rescuedPct: contacted.length ? round((rescued.length / contacted.length) * 100) : 0,
    rto: convs.filter((c) => c.outcome === 'rto').length,
    optOuts: convs.filter((c) => c.outcome === 'opt_out').length,
    handedOff: convs.filter((c) => c.state === 'handed_off').length,
    needsOps: waitingForPerson.length,
    wentQuiet: convs.filter((c) => c.needs_ops && QUIET.includes(c.ops_reason ?? '')).length,
    /** contacted parcels from the sample feed that this view leaves out */
    feedLeftOut,
    inHumanMode: convs.filter((c) => c.mode === 'human').length,
    medianTimeToResolveMin: quantile(ttr, 0.5) ?? 0,
    p90TimeToResolveMin: quantile(ttr, 0.9) ?? 0,
    llmCalls,
    llmCostInr: round(llmCostInr, 4),
    costPerRescuedInr: rescued.length ? round(llmCostInr / rescued.length, 4) : 0,
    byOutcome: countBy(convs, (c) => c.outcome),
    byState: countBy(convs, (c) => c.state),
    byReason: countBy(convs, (c) => c.reason_code),
    byLanguage: countBy(convs, (c) => c.language),
    bySource: countBy(convs, (c) => c.source),
    writes: await store.writeStats(filter.source),
    writeEvents: await store.eventCounts(['TMS_WRITE_OK', 'TMS_WRITE_DEDUPED', 'TMS_WRITE_VERIFIED', 'TMS_WRITE_UNCONFIRMED', 'TMS_WRITE_BLOCKED', 'TMS_WRITE_REJECTED'], filter.source),
  };
}
