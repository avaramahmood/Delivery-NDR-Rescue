# Architecture

## System diagram

```mermaid
flowchart LR
  subgraph TMS["Dellivery TMS (sandbox)"]
    NDR[/"GET /v1/ndr (paginated)"/]
    WH(["ndr.created webhook"])
    SHIP[/"GET /v1/shipments/:awb"/]
    PIN[/"GET /v1/pincodes/:pin"/]
    W[/"POST reattempt | address | payment-mode | rto | opt-out<br/>Idempotency-Key"/]
  end

  subgraph Backend["Render (Virginia) — single Node 24 process"]
    POLL["Poller<br/>cursor + wrap, dedupe by ndr_id"]
    AG["Agent engine<br/>state machine per conversation"]
    NLU["Rules: facts<br/>dates, slots, pincodes, STOP"]
    RD["Our reader: meaning<br/>49 situations, runs in-process"]
    KB["Policy KB<br/>BM25 + trigram, abstains"]
    LLM["LLM fallback<br/>Groq → OpenRouter, masked"]
    WR["WriteExecutor<br/>key per intent, ledger, read-back"]
    CL["TMS client<br/>retry, backoff, 28/min/key,<br/>customers first, schemas"]
    API["HTTP: /api/eval, /api/chat, /api/read,<br/>/api/ops, /api/cron/tick"]
    OBS["Observability<br/>trace ids, redacted logs, TMS window"]
  end

  DB[("Turso (libSQL, us-east-1)<br/>conversations, messages, events,<br/>writes ledger, opt_outs")]
  WEB["Vercel: landing, customer chat, ops console<br/>/api/* rewritten to Render"]
  CRON(["cron-job.org every 10 min"])
  GROQ(["Groq / OpenRouter"])

  NDR --> CL --> POLL --> AG
  WH --> API --> POLL
  WEB <--> API
  API --> AG
  AG --> NLU
  AG --> RD
  AG --> KB
  AG -. "≈1% of messages" .-> LLM -.-> GROQ
  AG --> WR --> CL --> W
  CL --> SHIP
  CL --> PIN
  AG <--> DB
  WR <--> DB
  CRON --> API
  API --> OBS
```

**Request path for one customer message**: `POST /api/chat/:id/messages` (or the eval hook) → per-conversation lock → store the message → detect language → rules read the facts, our reader says what it is about → engine route (safety, then confirm, then collect, then KB, then LLM, then abstain) → on "yes", `WriteExecutor.execute` → TMS → write ledger + timeline events → reply returned only after the write is settled.

## Components

| Component | File | Responsibility |
|---|---|---|
| Config | `src/config.ts` | zod-validated env; production refuses to boot without a libsql URL and secrets |
| Schemas | `src/schemas.ts` | Every boundary: TMS reads (loose), TMS writes (strict), LLM output, HTTP bodies, brand config |
| TMS client | `src/tms/client.ts`, `rateLimiter.ts` | Backoff with jitter on 5xx/network, Retry-After on 429, per-key limiter, pagination, schema check on every response |
| Write executor | `src/tms/writer.ts` | The only path that changes the TMS. Key = sha256(awb, ndr_id, action, canonical payload). Ledger row per write. On a lost response: read the shipment back. Guards: no second booking per NDR, nothing after RTO |
| Agent engine | `src/agent/engine.ts` | Conversation state machine, confirmation before every write, reminders, hand-off, takeover, ops actions |
| NLU | `src/agent/nlu.ts`, `lang.ts`, `dates.ts` | Local rules for intents, slots, dates (IST, no Sundays), addresses and pincodes in four languages |
| Reader | `src/agent/reader.ts`, `understand.ts` | Our own MuRIL student (8 layers, 4-bit, 108 MB). `understand.ts` joins it with the rules: it decides only when ≥ 80% sure (≥ 55% if the rules found nothing), facts always come from rules, and a yes needs both to agree. Downloaded at build time and checksum-verified; if it's missing the rules carry on |
| Voice | `src/voice/web.ts`, `twilio.ts` | One call to a customer who ignored the reminder: inside the open chat page, or by phone when a Twilio account is set. Same agent, same confirm-before-write. `web/voice.js` speaks and listens with the browser's own services, in the chat and the call; `spoken.ts` tidies what was heard |
| Control and learning | `src/control.ts`, `story.ts`, `review.ts` | Who decides for each brand (stored in `kv`, checked before every write); one case told in plain words; the weekly random check |
| Desk alerts | `src/alerts.ts` | One line to Slack or Google Chat when a customer needs a person: reason, brand, city, AWB. No customer details. Off until `DESK_ALERT_WEBHOOK` is set |
| Desk replies | `src/agent/suggest.ts` | Ready replies in the customer's language, from the same fixed templates |
| Templates | `src/agent/templates.ts` | Every customer-facing sentence in four languages and scripts; brand tone |
| Policy KB | `src/agent/kb.ts`, `config/policies.json` | Grounded answers only; hybrid lexical + character retrieval; abstains below threshold or margin |
| LLM fallback | `src/agent/llm.ts` | Intent labels only, never customer-facing text, never TMS actions |
| Safety | `src/safety/pii.ts`, `guard.ts` | PII masking for prompts and logs; promise guard |
| Poller | `src/poller.ts` | Ingest once per NDR, contact fresh ones first (6-hour window) |
| Server | `src/server.ts` | Routes, RBAC, rate limits, error mapping, background tick |
| Metrics, observability | `src/metrics.ts`, `src/obs.ts` | Pilot metrics; trace ids; TMS latency, retries and errors |
| UI | `web/` | Static HTML + vanilla JS; same files served by Vercel and by Express as a fallback |

## Conversation state machine

```
queued ──contact──▶ awaiting_reply ◀──────────────┐
                        │  slot / address / prepaid / refuse
                        ▼                         │ "no", or new info
                  awaiting_confirm ───────────────┘
                        │ "yes"
                        ▼
                  WriteExecutor ──ok──▶ resolved
                        │ unconfirmed (TMS down)
                        ▼
                    resolving ──background retry ok──▶ resolved

any state ── STOP ──▶ opted_out (TMS opt-out; never messaged again)
any state ── abuse ──▶ closed (polite, ops contact, no write)
"yes" while the brand is on approval ──▶ handed_off (needs_approval) ── desk approves ──▶ WriteExecutor
new parcel while the brand is paused ──▶ stays queued; a customer who writes is handed to a person
waiting ── 1 reminder, then silence ──▶ handed_off (needs_ops)
resolved (visit) ── day of the visit ──▶ "someone home, cash ready?" ── no, or unclear twice ──▶ needs_ops (visit stays booked)
unclear twice / pincode rejected 3x ──▶ handed_off
5 messages with no progress / 3 unsure readings / 4 different choices ──▶ needs_ops (the bot keeps helping; a finished booking clears it)
new address + a day or "pay online" ──▶ address saved first, then the next step gets its own "yes"
ops takeover: mode = human, bot silent, desk messages and acts through the same writer
```

## Data model (Turso / libSQL)

| Table | Key columns | Notes |
|---|---|---|
| `conversations` | `id`, `tenant_id`, `awb`, `ndr_id`, `reason_code`, `language`, `state`, `mode`, `pending` (JSON), `outcome`, `outcome_detail` (JSON), `needs_ops`, `ops_reason`, `reminder_count`, timestamps (`contacted_at`, `first_reply_at`, `resolved_at`, `last_agent_at`, `last_customer_at`), `llm_calls`, `llm_cost_inr` | `ndr` JSON has the phone masked; only `phone_masked` and `phone_hash` are stored. `tenant_key` is encrypted (AES-256-GCM) before it reaches the database and is never returned by the API |
| `messages` | `id`, `conversation_id`, `sender` (agent / customer / ops / system), `text` | The transcript |
| `events` | `id`, `conversation_id`, `awb`, `type`, `actor`, `detail` JSON, `trace_id` | The per-shipment timeline: NDR received, contacted, confirmed, write sent / ok / unconfirmed / verified / blocked, takeover, reminders, safety events, KB and LLM decisions |
| `writes` | `key` (Idempotency-Key, PK), `awb`, `ndr_id`, `action`, `payload`, `status` (pending / succeeded / rejected / unconfirmed), `attempts`, `verified_by` (response / readback) | The write ledger: what makes double booking impossible from our side |
| `opt_outs` | `scope_key` (`awb:<tenant>:<awb>` and `phone:<hash>`) | Checked before any first contact |
| `kv` | `k`, `v` | Poll cursor, each brand's bot setting |

## Key trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Understanding messages | Rules for facts, our own small model for meaning | An outside LLM for every message | Customer text stays on our server (legal); ₹0 per message; no daily limit; about 0.1 s for a whole reply on the free server. The price: we had to build the training data, and rare phrasings are weaker than a large model's |
| Model size | 8-layer student taught by three larger teachers, vocabulary trimmed to our four languages | The full model | The full one needs more memory than the free server has. The student gives the same total on our locked test within about two points |
| Replies | Fixed templates in 4 languages | LLM-generated replies | No invented promises or dates; native script; zero latency and cost. Cost: less conversational variety |
| Idempotency key | Derived from the intent (awb + ndr + action + payload) | Random UUID per request | Any retry of the same intent, from any code path (bot, ops, background), dedupes at the TMS. A changed slot is a new intent, and the business guard blocks a second booking |
| Lost write responses | Read the shipment back | Retry blindly | Retrying is safe with the key, but read-back gives a confirmed answer to the customer within the same request |
| Sharing 28 calls a minute | Two lanes: calls a customer is waiting for go first, feed reads leave a quarter unused | One queue | A slow feed read must not hold up a booking. Cost: the feed refreshes later when it is busy |
| Hosting | One instance (Render) + Turso | Serverless functions | The rate limiter and per-conversation locks are in memory. One process makes "30 req/min per key" exact. Scaling out would need the limiter in Redis |
| Region | Virginia, next to Turso | Singapore, nearer to customers | ~15 DB queries per message: 5 ms vs ~230 ms each. TMS calls are few |
| Retrieval | BM25 + char-trigram, local | Embedding vector search | No PII leaves for embeddings, works offline, handles Hinglish spelling drift; 5 policy entries don't need dense retrieval |
| A chat that is getting nowhere | Ask the desk to look, and let the bot continue | Hand it over after a fixed number of messages | An address sent in pieces needs many messages and is going fine. Cutting off someone about to say yes would lose the rescue |
| Customer says no to the check before a visit | A person decides, and the visit stays booked until then | Cancel or move it automatically | The TMS has no call to cancel a visit, and a second booking gets the courier penalised. The bot must not say a visit is cancelled when it isn't |
| New address and a day in one message | Read both back together; one yes saves the address, then the visit | A separate yes for each | Customers stop after the first yes and the visit is never booked. The address is still saved first, so no visit goes to the old one. If the TMS is slow, or a brand is on approval, the visit gets its own yes |
| Opt-out scope | Per shipment (configurable to per phone) | Per phone | The sandbox gives every NDR the same phone number; per phone would silence unrelated tests. Production should use `phone` |
| Contact window | NDRs < 6 h old get messaged | Message every open NDR | The brief targets contact within 30 minutes; stale NDRs go to the desk |

### Designs we replaced

The table above is where we ended up. These parts were built differently first. Reasons and commits are in the [decision log](DECISIONS.md).

| Part | Was | Now | What forced the change |
|---|---|---|---|
| Understanding | Rules, then an outside model for about 1% | Rules for facts, our own model for meaning, the outside model as a rare fallback | Daily limits, privacy, everyday spelling |
| TMS limit | One queue | Two lanes, customers first | Feed reads could delay a booking |
| Address, then visit | Two separate confirmations | One read-back, one yes, address saved first | In test chats, people stopped after the first yes |
| Address parts | Expected in one order | Any order, one line at a time | Lines and landmarks were lost |
| Unclear reply | The offer stayed open | The offer closes | A later "yes" could book it |
| Days that don't suit | List the days again | Ask who else can receive it, then the desk | A customer on vacation went round in circles |

## Silent failure modes (one per component)

The failure that would *not* raise an error, how we would notice, and what guards it.

| Component | Primary silent failure | Guard / detection |
|---|---|---|
| TMS client | TMS response shape drifts (e.g. `next_page` renamed) and pagination silently stops early | zod schema on every response → `SCHEMA_MISMATCH` error, visible in the health panel |
| Rate limiter | A second instance doubles the real request rate | Single-instance deployment; default 28/min under the TMS's 30; 429s counted in the health panel |
| Write executor | TMS forgets an idempotency key (TTL) and a late retry double-books | Background retry reads the shipment back first and never re-sends if the write landed; one-booking-per-NDR guard |
| Engine | A conversation stuck waiting forever | Reminder sweep: one reminder, then hand-off with `needs_ops`; every waiting state is covered |
| Stuck-chat check | Every message looks fine but the chat goes nowhere | `flow.ts` counts progress, not messages. If it flagged healthy chats the desk would learn to ignore it, so the reason is shown on each flag |
| NLU | A new phrasing understood as the wrong intent (e.g. "bus stop" as STOP) | Confirmation before every write; adversarial suite; eval on 300 samples on every change |
| Reader | Confidently wrong on a new phrasing | A yes needs the rules to agree, read-back before every write, each reading and its confidence is shown to the desk, and one tap turns a mistake into a training example |
| Language detection | Short replies ("ok") flip the language | Short neutral replies keep the conversation's language; tested |
| Desk alerts | The webhook link dies and nobody notices | Failures are logged and never block a chat; the console list stays the source of truth |
| Voice | A device reads Tamil with an English voice, or the microphone hears nothing | No matching voice means no speech and a clear note; silence, a blocked microphone and no connection each show what to do next |
| Approval | The customer changes their mind while a booking waits | Any new request takes the approval back; if a person was answering, approving is refused until they act on the chat |
| Brand control | A pause everyone forgot | A yellow bar in the console names the brand; each setting shows who made it, when, and when it ends |
| Desk counts | Sample parcels and test chats look like people waiting | Counted only if the customer wrote; test chats leave after 12 quiet hours (`SAMPLE_FEED`) |
| Policy KB | Confident match to the wrong entry | Margin rule between top two entries; answers are fixed and true, so the worst case is irrelevant rather than false |
| LLM fallback | Provider degrades (slow, confidently wrong) | 4 s timeout, schema check, confidence ≥ 0.6, provider fallback; every call logged on the timeline with provider and latency |
| PII masking | A new PII shape passes unmasked | Every 3+ digit run masked; address-like messages never sent to the LLM |
| Poller | Cursor stuck on a failing page | Logged; the next tick retries; the webhook still brings new NDRs |
| Metrics | Eval traffic mixed into pilot numbers | Source filter on every metric (`eval`, `demo`, `poller`, `webhook`) |
| Store | Production on an ephemeral disk loses the ledger | Config refuses to start in production without a `libsql://` URL |
| Cron / hosting | Instance asleep, reminders late | 10-minute external cron; `uptimeSec` on `/healthz` |

## Security and access

- Ops console roles: **viewer** (read and metrics), **agent** (take over, message, record outcomes, create test NDRs), **admin** (also override an existing booking, erase personal details, trigger a poll). HMAC-signed bearer tokens, 12-hour expiry; an empty password disables that role.
- Speech is turned into text by the customer's browser, usually with its maker's online service, or on the device where the browser supports it. The page says this before the call is answered, and keys and typing always work instead. Legal should approve this before a real pilot.
- The customer chat URL is a capability (unguessable UUID); it never exposes the phone number, the TMS key or the address.
- Per-IP rate limits on public endpoints (chat and eval: 600/min, login and demo start: 20/min; the "try the model" box: 40/min, nothing stored).
- Failed logins are also slowed down globally, because a caller's address can be faked.
- Courier-system keys are encrypted in the database; phone-call webhooks must carry a valid signature; security headers and a content policy on every page.
- Exports carry no names or phone numbers, and cells that Excel would run as formulas are neutralised.
- The webhook payload is never trusted: the NDR is re-read from the TMS.
- Secrets only in env; a pre-commit hook blocks key-shaped strings.
