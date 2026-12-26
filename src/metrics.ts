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
  return round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}

const countBy = (xs: Conversation[], key: (c: Conversation) => string | null) =>
  xs.reduce<Record<string, number>>((acc, c) => {
    const k = key(c) ?? 'none';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});

export async function computeMetrics(store: Store, filter: { source?: string } = {}) {
  const convs = (await store.allConversations()).filter((c) => filter.source ? c.source === filter.source : c.source !== 'simulation');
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
  const waiting = convs.filter((c) => c.needs_ops).map((c) => (Date.now() - new Date(c.updated_at).getTime()) / 60_000);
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
    disputesByCity: Object.entries(Object.groupBy(contacted, (c) => c.city || 'Unknown'))
      .map(([city, cs]) => ({ city, contacted: cs!.length, disputed: cs!.filter((c) => disputes.has(c.id)).length }))
      .filter((x) => x.disputed > 0).sort((a, b) => b.disputed - a.disputed).slice(0, 8),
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
    needsOps: convs.filter((c) => c.needs_ops).length,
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
