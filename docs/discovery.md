# Discovery note: Dellivery NDR rescue pilot

*Forward deployed engineer, 5-day placement. Sources: client brief (Ritu Malhotra, Head of Last-Mile Ops), kick-off call (Ritu, Karan from TMS, Fatima from the NDR desk), the TMS sandbox, 2,000 NDR events and 300 sample conversations.*

## Users

| Who | What they need from this | What they fear |
|---|---|---|
| **COD customer** after a failed attempt | Fix the delivery in a minute, in their language (Hinglish in the north, Tamil in Tamil Nadu, Hindi script for older customers in UP/Bihar), without a phone call | Being spammed, being argued with, scams |
| **NDR desk agent** (Fatima's 40-person team in Gurugram) | One screen with every conversation, jump into any chat, record an outcome | Bots that make promises the desk then has to walk back |
| **Ops head** (Ritu) | How many shipments were rescued, how fast, at what cost per rescue | Brands leaving over RTO; a story for finance if cost exceeds ₹10 per rescue |
| **TMS team** (Karan) | A well-behaved client: 30 req/min, retries on 5xx, no duplicate writes | A vendor double-booking a reschedule (it happened last quarter; couriers were penalised) |
| **Legal** | No phone numbers or addresses in third-party AI logs; STOP honoured forever | A regulator complaint |

## Today's process

About 18% of COD shipments fail on the first attempt. The desk calls customers from a spreadsheet and reaches about 35% of them, usually after the courier has already marked the shipment for return. Each RTO costs the brand ₹150–200 in two-way freight. Pilot brands' RTO rate is 31%.

From the data: 2,000 open NDRs split across not reachable (38%), address issue (23%), asked to come later (14%), refused (13%) and cash not ready (12%). 31% of NDRs have no preferred language set. Every one is COD.

## Success metrics

| Metric | Baseline | 4-week target | How it is measured here |
|---|---|---|---|
| RTO rate, pilot brands | 31% | < 24% | Needs delivery outcomes from the TMS (week 2+). Leading indicator in the console: **rescued %** = (re-attempt + address fix + prepaid) / contacted |
| Re-attempt success | unknown | > 70% | Delivery result of re-attempts we booked. Needs the TMS delivery feed; the write ledger already holds every booking to join against |
| Median time to resolve | hours to days | < 2 h | `contacted_at` to `resolved_at`, median and p90 in the console |
| Reach | ~35% by phone | > 60% replied | replied / contacted |
| Contact latency | after RTO marking | < 30 min from failed attempt | NDR `attempted_at` to `contacted_at` (poller every minute, webhook when it fires) |
| Cost per rescue | desk time | < ₹10 | LLM spend / rescued. Rules-first design: ₹0.03 across 323 eval conversations (3 model calls) |
| Guardrails | — | 0 | Double bookings, promises made, messages after STOP. The eval harness asserts all three on every run |

## Scope (this pilot)

- Intake: poll the paginated NDR feed (the webhook drops events), plus the webhook as a fast path, re-verified against the TMS.
- One conversation per NDR on a WhatsApp-style web chat, in English, Hindi (Devanagari), Hinglish and Tamil script.
- Outcomes: new slot (today to +3 days, no Sundays), corrected address with house number, landmark and a pincode checked for serviceability, switch to prepaid (TMS sends the link), RTO when the customer insists. Each one is read back and confirmed by the customer before the write.
- One reminder, then hand-off to the desk. Polite close on abuse. STOP opts out in the TMS and locally.
- Ops console: live list and filters, conversation, takeover, manual outcomes through the same idempotent writer, per-shipment timeline, live TMS record, metrics, role-based access.
- Eval harness on the 300 sample conversations plus an adversarial suite; cost per rescued shipment.

## Not in scope, and why

| Not doing | Why |
|---|---|
| Real WhatsApp Business API | Needs Meta business verification and template approval: weeks, not days. The channel is one adapter behind the engine. |
| Voice calls for non-responders | Bonus item. A second channel doubles the surface to test; hand-off to the desk covers non-responders for the pilot. |
| Refunds, discounts, free delivery, order cancellation on the brand side | Explicitly forbidden by the brief. The bot declines and offers re-attempt or return. |
| Changing phone numbers or delivering to a third party | Fraud vector; needs brand policy. Goes to the desk. |
| Messaging NDRs older than 6 hours | The target is reaching customers within 30 minutes. A message days later mostly annoys; stale NDRs stay visible to the desk. |
| Predicting which NDRs will RTO | Useful for prioritisation in week 3+, once we have outcome data. |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Double reschedule** (the TMS retries a write without a key, or loses the response to one that succeeded) | Deterministic Idempotency-Key per intent; write ledger; read-back verification before reporting success or retrying; a guard so no NDR gets a second, different booking unless an admin overrides it. Tested with every write response lost (`npm run eval -- --chaos`): 300/300. |
| TMS is slow and flaky (≈13% random 500s, 30 req/min) | Jittered backoff, Retry-After honoured, per-key sliding-window limiter at 28/min, unconfirmed writes retried in the background. |
| The TMS accepts a reschedule *after* an RTO | Our writer blocks it; the TMS doesn't. |
| Wrong outcome from a misunderstood message | Every outcome is read back in the customer's language and written only after an explicit yes. Unclear twice means hand to a human. |
| PII leaking to a third-party model | Addresses are parsed locally by rules; the model only sees masked text, only for messages the rules can't place (≈1%). Phone numbers are never stored, only a masked form and a hash. |
| Promises (refund, discount) | Fixed templates; the guard blocks promise language in desk messages too. |
| Opt-out scope | The sandbox reuses one phone number for every NDR, so opt-out is per shipment here (`OPT_OUT_SCOPE=shipment`). In production it should be per phone (`phone`); that's one setting. |
| Free-tier hosting sleeps | External cron every 10 minutes keeps it awake and runs reminders, retries and polling. |
