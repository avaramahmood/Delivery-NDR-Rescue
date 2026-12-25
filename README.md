# Dellivery NDR Rescue

Rescues failed cash-on-delivery attempts over a WhatsApp-style chat. The agent messages the customer in their language (English, Hindi, Hinglish or Tamil), fixes the problem (new slot, corrected address with a serviceable pincode, switch to prepaid, or a confirmed return), reads it back for a "yes", and writes it to the Dellivery TMS idempotently. The NDR desk watches every conversation live and can take over any of them.

- **Live app**: https://dellivery-ndr-three.vercel.app (try it as a customer from the home page, no login needed)
- **Ops console**: https://dellivery-ndr-three.vercel.app/ops
- **Backend** (same API, also serves the UI): https://dellivery-ndr-api-erl1.onrender.com/healthz
- Docs: [discovery note](docs/discovery.md) · [architecture](ARCHITECTURE.md) · [handoff plan](docs/HANDOFF.md) · [eval results](docs/eval-results.md)

## Test logins (ops console)

| Role | Name | Password | Can |
|---|---|---|---|
| Desk agent | any name | `agent-seuWWmzh` | read, take over chats, message customers, record outcomes, create test NDRs |
| Ops head (viewer) | any name | `viewer-6y3uw_X4` | read conversations, timelines and metrics |
| Admin | any name | `admin-8CkucX0d` | agent + override an existing booking, trigger a poll |

These are pilot test credentials for the sandbox. They are set by env vars and are rotated by changing them in Render.

## Automated-test hooks

Enabled with `ENABLE_EVAL_HOOKS=true` (on in the live deployment). Contract kept exactly:

```bash
# start the conversation for a shipment's NDR, read from the TMS with your key
curl -X POST https://dellivery-ndr-three.vercel.app/api/eval/conversations \
  -H 'content-type: application/json' -d '{"awb":"<AWB>","tms_api_key":"<your TMS key>"}'
# -> {"conversation_id":"...","messages":[{"text":"..."}]}

# deliver one customer message; returns after any TMS write-back has settled
curl -X POST https://dellivery-ndr-three.vercel.app/api/eval/conversations/<id>/messages \
  -H 'content-type: application/json' -d '{"text":"Kal shaam ko aa jao"}'
# -> {"messages":[{"text":"..."}]}   (empty list after STOP)
```

Both hooks also work on the Render URL directly.

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Discovery note | Done | [docs/discovery.md](docs/discovery.md) |
| M2 | TMS client: retries + backoff, rate limit, pagination, idempotent writes | Done | `src/tms/client.ts`, `rateLimiter.ts`, `writer.ts`; tests in `test/tms-client.test.ts`, `test/writer.test.ts` |
| M3 | Conversation agent: reason-specific opening, customer's language, structured outcome, read-back, one reminder, polite close | Done | `src/agent/*`; 300/300 sample conversations |
| M4 | Write-back + per-shipment timeline | Done | `WriteExecutor`, `events` table, console Timeline + live TMS record |
| M5 | Ops console: live list, filters, conversation view, takeover, metrics | Done | `web/ops.html`, `/api/ops/*` |
| M6 | Safety: PII masked in prompts and logs, no promises, STOP | Done | `src/safety/*`, opt-out ledger + TMS opt-out |
| G1 | Eval harness + ₹ cost per rescued shipment | Done | `npm run eval`, [results](docs/eval-results.md) |
| G2 | Per-brand config: tone, allowed actions, languages | Done | `config/brands.json`, `src/brands.ts` |
| Bonus | Pincode serviceability check | Done | checked before every address write |
| Bonus | Replies in Tamil and Hindi script | Done | all templates in Devanagari and Tamil script |
| Bonus | Outbound voice call | Not built | out of scope for the pilot (see discovery note) |
| Extra | Grounded policy answers with abstention, LLM fallback with masking, RBAC, observability panel, public demo | Done | `src/agent/kb.ts`, `llm.ts`, `src/auth.ts`, `src/obs.ts` |

## Results

| Check | Result |
|---|---|
| Unit + integration tests | `npm test`: 87 tests |
| 300 sample conversations (TMS state vs. gold) | 300/300, reply in the customer's script 100% |
| Adversarial suite (injection, STOP variants, Sundays, lost writes, TMS down, address in pieces…) | 23/23 |
| Same, with every TMS write response lost (`--chaos`) | 300/300, no double booking |
| Cost | 3 LLM calls in 323 conversations, ₹0.03 total; rules handle the rest |

## How it works (short)

1. **Intake**: polls the TMS NDR feed (paginated, 28 req/min, retries) and accepts the webhook as a fast path. Fresh NDRs (< 6 h) get messaged.
2. **Conversation**: local rules understand the reply (dates in IST, slots, addresses, pincodes, STOP, abuse, discount asks) in four languages. Every outcome is read back and written only after "yes". Unclear messages get a grounded policy answer, then a masked LLM classification, then a human.
3. **Write-back**: one idempotency key per intent; if the TMS loses a response, the shipment is read back before anything is retried. No NDR can get a second, different booking without an admin override.
4. **Desk**: live list, takeover, outcome actions through the same writer, timeline with every event and write, live TMS record, metrics.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model, trade-offs and each component's silent failure mode.

## Run locally

Requires Node 24+ (TypeScript runs natively, no build step).

```bash
npm ci
cp .env.example .env     # then fill in; see "Configuration"
npm test                 # unit + integration tests
npm run eval             # replay the 300 sample conversations + adversarial suite
npm run eval -- --chaos  # same, with every TMS write response lost
npm run eval -- --llm    # also exercise the LLM fallback (needs GROQ_API_KEY)
npm run dev              # http://localhost:3000 (UI + API)
```

Leave `TURSO_DATABASE_URL` empty locally to use a SQLite file in `./data`.

### Configuration

All settings are env vars, validated at startup (`src/config.ts`); see [.env.example](.env.example).

| Variable | Purpose |
|---|---|
| `TMS_BASE_URL`, `TMS_API_KEY` | TMS sandbox and our tenant key (create one with `POST /v1/sandbox/tenants`) |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Database (required in production) |
| `ENABLE_EVAL_HOOKS` | Exposes `/api/eval/*` |
| `OPS_ADMIN_PASSWORD`, `OPS_AGENT_PASSWORD`, `OPS_VIEWER_PASSWORD`, `SESSION_SECRET` | Ops console logins |
| `CRON_SECRET` | Protects `POST /api/cron/tick` (header `x-cron-secret`) |
| `REMINDER_AFTER_MIN`, `HANDOFF_AFTER_MIN` | One reminder after 15 min, hand-off 30 min later |
| `OPT_OUT_SCOPE` | `shipment` (sandbox) or `phone` (production) |
| `LLM_PROVIDERS`, `GROQ_*`, `OPENROUTER_*` | LLM fallback chain; empty = rules only |
| `PUBLIC_URL` | Registers the TMS webhook at startup |

### Deployment

- **Backend**: Render web service (free plan, Virginia, next to the Turso database), `npm ci` / `npm start`, health check `/healthz`, auto-deploys from `main`.
- **Frontend**: Vercel, root `web/`; `web/vercel.json` rewrites `/api/*` to Render.
- **Database**: Turso (libSQL).
- **Background work**: cron-job.org calls `POST /api/cron/tick` every 10 minutes with `x-cron-secret`, which keeps the free instance awake and runs reminders, write retries and polling. While awake, the server also ticks every minute.

## Repository layout

```
src/
  index.ts            wiring and background tick
  server.ts           HTTP routes, RBAC, rate limits
  config.ts schemas.ts store.ts brands.ts auth.ts metrics.ts obs.ts poller.ts
  tms/                client, rate limiter, idempotent write executor
  agent/              engine, NLU, language, dates, templates, KB, LLM fallback
  safety/             PII masking, promise guard
web/                  landing, customer chat, ops console (static, vanilla JS)
config/               brands.json (G2), policies.json (grounded KB answers)
scripts/              eval harness, secret scanner
test/                 node:test suites + in-memory fake TMS
docs/                 discovery note, handoff plan, eval results
pack/                 pilot pack from Dellivery (brief, transcript, NDRs, sample conversations)
```

## AI usage log

Built with Claude Code (Claude Opus) doing most of the implementation, directed by the author. This log records who did what; it does not claim more human review than took place.

**Decided by the author**: the deployment stack (Vercel frontend, Render free backend, Turso database, cron-job.org keep-alive), the LLM provider (free Groq tier, OpenRouter as optional backup), account and credential setup in GitHub, Render, Vercel, Turso and Groq, which design and motion skills to bring in, and the instruction to build test-first and complete the full brief.

**Done by the AI (Claude Code), with the author's approval at each step**:

| Area | What the AI did |
|---|---|
| Discovery | Read the brief, transcript and datasets; probed the live sandbox and found behaviour the docs don't mention: writes without a key apply twice, a reused key with a different body silently returns the old result, a reschedule is accepted after RTO, ≈13% random 500s, many valid pincodes are unserviceable, every sandbox NDR shares one phone number |
| Architecture | Proposed and implemented rules-first understanding with an LLM fallback, intent-derived idempotency keys with read-back verification, and a single instance co-located with the database |
| Code | Wrote every module test-first (failing test, then implementation), and found and fixed its own bugs along the way: a race between concurrent duplicate writes, a Tamil suffix bug in the NLU, invented slot hours in templates, an opt-out phrasing gap surfaced by the eval |
| Tests and eval | Wrote the unit and integration tests, the in-memory fake TMS, the eval harness, chaos mode and the adversarial suite |
| UI | Built the console, chat and landing page using the `frontend-design` and `design-motion-principles` skills, and checked the flows in a headless browser (Playwright) |
| Docs | Drafted this README, the architecture doc, the discovery note and the handoff plan from the code |

**Author's own review notes**: *(to be written by the author after reviewing the code: what was read and understood, what was changed, open questions)*

Skills used (in `.claude/skills/`): test-driven-development, systematic-debugging, verification-before-completion (obra/superpowers), webapp-testing, frontend-design (anthropics/skills), design-motion-principles (kylezantos).
