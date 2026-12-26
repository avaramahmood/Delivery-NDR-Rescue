# Handoff plan

What stays with Dellivery, what becomes product, and how to run it.

## Reusable core vs. customer-specific glue

| Layer | Reusable core (product) | Dellivery-specific glue |
|---|---|---|
| TMS access | Retry/backoff client, per-key limiter, pagination iterator, schema validation, idempotent write executor with ledger and read-back | Endpoint paths and payload shapes (`client.ts` `WRITE_PATHS`, `schemas.ts` TMS section), `writeApplied()` read-back rules, the "no reattempt after RTO" guard |
| Conversation engine | State machine (collect, confirm, commit, reminder, hand-off, takeover), per-conversation locking, safety-first routing, abstention ladder (KB, then LLM, then human) | The five reason codes and their openings; re-attempt rules (today to +3, no Sundays); COD to prepaid |
| Language | Script and Hinglish detection, digit normalisation, template renderer with tone | The template text itself, Indian date and slot vocabulary, pincode format |
| Understanding | Rules for facts, our own model for meaning, outside LLM as a rare fallback; training and shrinking scripts; KB with hybrid retrieval and abstention | The 49 meanings and their examples; patterns tuned on Dellivery's 300 samples; `config/policies.json` content |
| Safety | PII masking for prompts and logs, promise guard, opt-out ledger | Which promises are forbidden (refund, discount, free delivery); opt-out scope (`shipment` in sandbox, `phone` in production) |
| Ops console | Live list, conversation view, takeover, timeline, RBAC, metrics framework | Metric definitions (rescued = re-attempt + address + prepaid), brand list, the ops contact number |
| Eval | Replay harness, adversarial suite runner, chaos mode, cost accounting | Gold labels and the 300 sample conversations |
| Control | Per-brand modes: works by itself, books visits only, approval, paused; weekly check | Which stage each brand is in |
| Config | Brand registry (tone, allowed actions, languages) | `config/brands.json` values |

Rule of thumb for the next customer: anything in `config/`, the TMS section of `schemas.ts`, `WRITE_PATHS`, and the template text gets rewritten; everything else is configured.

## Runbook

| Situation | What to do |
|---|---|
| Health panel shows many 429s | Another client shares the TMS key, or more than one instance is running. Lower `TMS_RATE_LIMIT_PER_MIN` or confirm a single instance |
| "waiting for confirmation" count grows in the health panel | TMS writes are timing out. They retry each tick (read-back first). If they stay, check TMS status with Karan; conversations sit in "Updating TMS" and the customer has been told |
| A customer complains about a wrong booking | Open the shipment in the console, "What happened" tab (every raw event is in Timeline): the confirmation message the customer replied "yes" to, the write key, and whether it was confirmed by response or read-back. An admin can override with "Override an existing booking" |
| "Waiting for a person" spikes | Customers who went quiet are counted separately and can be called later. Filter "Only chats that need a human"; the reason is shown on each conversation |
| Something looks wrong with one brand | Bot controls, set the brand to Paused. People answer, STOP still works, other brands carry on. Updates already confirmed by the customer still finish |
| Outside LLM down | Nothing to do: it is only a fallback. Our own reader and the rules carry on |
| "Message reader: off" in the health panel | The model didn't download at build. Redeploy; until then the rules answer |
| Teach the reader from desk corrections | Export corrections, add them to `kaggle/gaps.txt`, run `kaggle/train_reader.py` on a free Kaggle GPU, test with `kaggle/tests/run_reader.py`, publish a new release and update `config/reader-model.json` |
| Rotate secrets | Change in Render env (and `.env` locally); `SESSION_SECRET` also encrypts the saved courier-system keys: changing it signs everyone out and open chats started with the old secret can no longer write |

## Before the first real customer

1. Set `SAMPLE_FEED=false` and `BRAND_MODE_RESET_MIN=0`, so real parcels show and a pause stays until someone ends it.
2. Set `OPT_OUT_SCOPE=phone`, so STOP covers the person and not one parcel.
3. Set `ENABLE_EVAL_HOOKS=false`, change every password, and give each person their own login.
4. Agree `RETENTION_DAYS` with Legal, and set `DESK_ALERT_WEBHOOK`.
5. Start each brand on approval. Stages are in the [pilot plan](pilot-plan.md).

## Week 1 of a real rollout: what to measure

1. **Guardrail counters must stay at zero**: duplicate `REATTEMPT_SCHEDULED` per NDR in the TMS timeline, messages after STOP, promise-guard blocks on bot messages. Any non-zero value stops the rollout.
2. **Contact latency** (failed attempt to first message): p50 and p95. Target p95 < 30 min. Tells us whether the poller and webhook keep up.
3. **Reply rate by language and reason**: where the opening message isn't landing (e.g. Tamil "not reachable").
4. **Confirmation-to-correction rate**: how often a customer says "no" to our read-back. A rising rate means the NLU is misreading a new phrasing; pull those transcripts into the eval set.
5. **Hand-off rate and reason**: no reply vs. unclear vs. abuse. Unclear above ~5% means the reader needs new examples: export the desk's corrections (System health, Export corrections) and retrain.
6. **Courier disputed %** by hub and courier: customers who say nobody came. High numbers point at false attempts, which no chat agent can fix.
7. **Re-attempt success** for slots we booked, joined from the TMS delivery feed against the write ledger: the number Ritu's 70% target is about.
8. **Desk time per conversation** for handed-off chats, and takeover frequency: is the desk being helped or interrupted?
9. **Cost per rescue**, including the WhatsApp per-conversation fee once on the real channel (LLM spend is ≈₹0).

Every miss gets added to `scripts/eval.ts` as a case before the fix, so the harness grows from real traffic.

## Explaining a wrong reschedule to the ops head (how the system answers it)

The console's "What happened" tab for that shipment shows, in order and in plain words: the slot the bot read back in the customer's language, the customer's "yes", the write with its idempotency key, and how it was confirmed. That separates the three possible causes:

- **The customer confirmed the wrong slot** (e.g. said "kal" late at night meaning the next morning): the read-back is there, and the fix is a clearer read-back (the date is always shown with weekday and date, never only "tomorrow").
- **We misunderstood and the customer said yes anyway**: an NLU gap. It goes into the eval set with the correct gold, the rule gets fixed, the harness re-runs across all 300 samples.
- **A duplicate or late write**: the ledger shows one key per intent and the TMS timeline shows how many `REATTEMPT_SCHEDULED` events landed. The design makes a second, different booking impossible without an admin override.

Then: rebook through the console (same idempotent path), and report the guardrail counters for the week.
