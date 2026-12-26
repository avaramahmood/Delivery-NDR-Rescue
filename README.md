# Dellivery NDR Rescue

Rescues failed cash-on-delivery attempts over a WhatsApp-style chat. The agent messages the customer in their language (English, Hindi, Hinglish or Tamil), fixes the problem (new slot, corrected address with a serviceable pincode, switch to prepaid, or a confirmed return), reads it back for a "yes", and writes it to the Dellivery TMS idempotently. The NDR desk watches every conversation live and can take over any of them.

What a message means is decided by **our own trained model, running inside our server**. It is **95% accurate on delivery messages it had never seen**, generalises well across whole conversations, and costs ₹0 per message. An outside model is only a rare fallback, and it sees masked text. **[Try the model](https://dellivery-ndr-three.vercel.app/#inside)** by typing any message on the home page, or read [how we built it](docs/engineering.md).

- **Live app**: https://dellivery-ndr-three.vercel.app (try it as a customer from the home page, no login needed)
- **Ops console**: https://dellivery-ndr-three.vercel.app/ops
- **Backend** (same API, also serves the UI): https://dellivery-ndr-api-erl1.onrender.com/healthz
- Docs: **[decision log](DECISIONS.md)** · [discovery note](docs/discovery.md) · [pilot plan](docs/pilot-plan.md) · [engineering story](docs/engineering.md) · [architecture](ARCHITECTURE.md) · [handoff plan](docs/HANDOFF.md) · [eval results](docs/eval-results.md) · [model card](docs/model-card.md) · [automated checks](https://github.com/avaramahmood/Delivery-NDR-Rescue/actions)

## See it in five minutes

1. **[Type a message into our model](https://dellivery-ndr-three.vercel.app/#inside)**, in English, Hindi, Hinglish or Tamil, and see what it understood.
2. **[Start a chat](https://dellivery-ndr-three.vercel.app)** as the customer. Say "not today", then pick a day, then say yes. It is booked in the TMS sandbox. If the sandbox is down, the page offers a labelled simulation. Then tap **"Skip to delivery day"**: the agent asks if someone is home and the cash is ready, while the trip can still be stopped.
3. **[Open the console](https://dellivery-ndr-three.vercel.app/ops)** with a login below, find your chat, and open "What happened" for the whole case in plain words.
4. Open "Bot controls" to see how a brand is paused or put on approval.
5. Read [how we built it](https://dellivery-ndr-three.vercel.app/engineering) and the [pilot plan](https://dellivery-ndr-three.vercel.app/pilot).

## What we tried, and what we changed

Many of our first answers were wrong. These are the changes that shaped the product; the **[decision log](DECISIONS.md)** has all of them, with commits.

| We started with | What we found | What we changed |
|---|---|---|
| An outside AI service for the hard messages, and a written reason not to train our own | Daily limits, customer details in outside logs, and everyday typing that got past the rules | Our own model inside the server, shrunk from 299 MB to 108 MB |
| "Training is finished" after round four | It got 0 of 23 payment and courier messages right | Round five got all 23, and is slightly weaker in English |
| Our own tests, which were near perfect | Chats written by other people were not. "Next to the bus stop" unsubscribed a customer | We fixed the causes: 87.1% to 91.5% on 410 chats nobody here had read |
| One queue for the TMS | Background reading could hold up a customer who had just said yes | Customers go first. For 25 bookings at once in a local test, the typical wait went from 59 seconds to half a second when chats open from the feed |
| A desk screen showing 120 people waiting | 93 were sample parcels with nobody behind them | Only customers who wrote are counted |
| Repeating the three days we can book | A customer on vacation can't use any of them | It asks who else can receive the parcel, then the desk decides |

## Test logins (ops console)

| Role | Name | Password | Can |
|---|---|---|---|
| Desk agent | any name | `agent-seuWWmzh` | read, take over chats, message customers, record outcomes, create test NDRs |
| Ops head (viewer) | any name | `viewer-6y3uw_X4` | read conversations, timelines and metrics |
| Admin | any name | `admin-8CkucX0d` | agent + override an existing booking, erase personal details, trigger a poll |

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
| M3 | Conversation agent: reason-specific opening, customer's language, structured outcome, read-back, one reminder, polite close | Done | `src/agent/*`; 300/300 sample conversations; 49 kinds of message understood by our own model (`reader.ts`, `understand.ts`) |
| M4 | Write-back + per-shipment timeline | Done | `WriteExecutor`, `events` table, console Timeline + live TMS record |
| M5 | Ops console: live list (longest wait first), filters, conversation view, takeover, metrics, ready replies in the customer's language, correcting the bot, CSV export | Done | `web/ops.html`, `/api/ops/*` |
| M6 | Safety: PII masked in prompts and logs, no promises, STOP | Done | `src/safety/*`, opt-out ledger + TMS opt-out |
| G1 | Eval harness + ₹ cost per rescued shipment | Done | `npm run eval`, [results](docs/eval-results.md) |
| G2 | Per-brand config: tone, allowed actions, languages | Done | `config/brands.json`, `src/brands.ts` |
| Bonus | Pincode serviceability check | Done | checked before every address write |
| Bonus | Replies in Tamil and Hindi script | Done | all templates in Devanagari and Tamil script |
| Bonus | Voice call to customers who don't reply | **Live inside the chat page**: after the one reminder the open chat rings, speaks the question in the customer's language and takes keys or speech | Start a chat, press "Don't reply", then "Still no reply". `src/voice/web.ts`. It speaks only if the browser has a voice for the language (phones and Edge usually do); the words are always shown |
| Bonus | The same call to a real phone | Built and tested in code, **not live**: needs a paid calling account | `src/voice/twilio.ts`; set `TWILIO_*` to switch on |
| Bonus | Voice messages in the chat: speak a reply, hear any message | Done | Mic, speaker and "Listen" in the chat, `web/voice.js`. Uses the browser's own voices and speech recognition: works best in Chrome, Edge and Safari; Firefox can read aloud but not listen; a device without a Tamil or Hindi voice says so. Spoken pincodes are joined in `src/voice/spoken.ts` |
| Extra | Disputed visits and missing deliveries | Done | Desk alert, courier proof request and `COURIER_DISPUTED` metric |
| Extra | Check before the visit: "Will someone be home, with ₹499 ready?" About two hours before the slot, once. Yes keeps the booking, no goes to the desk before the trip, "pay online" switches the order | Done | `sweepDayChecks` in `src/agent/engine.ts`, `test/daycheck.test.ts`. In a demo chat, tap "Skip to delivery day" after booking |
| Extra | The customer is away for every day we can book | Done | Asks once who else could receive it, and notes that person for the courier; if nobody can, the desk decides. `test/away.test.ts`, written from a real test chat |
| Extra | Notices a chat that is getting nowhere: 5 messages with nothing new settled, 3 unsure readings in a row, or 4 different choices. The desk is asked to look while the bot keeps helping; a finished booking clears it | Done | `src/agent/flow.ts`, `test/flow.test.ts`. An address sent in pieces counts as progress |
| Extra | Door word on COD reattempts | Done | Shared through the booking note and customer confirmation. The courier says it first. |
| Extra | Desk alert to Slack or Google Chat when a customer needs a person | Built and tested in code, **off until a link is set** | `src/alerts.ts`, `DESK_ALERT_WEBHOOK`; sends reason, brand, city and AWB, never customer details |
| Extra | Pilot report: results against the 4-week targets, rescued by reason, disputes by city | Done | Console, "Pilot report". No verdict under 30 chats, and on this demo the reply rate and time to resolve say "Needs a real pilot" |
| Extra | Disputed visits by city | Done | `src/metrics.ts`, Pilot report. Shown as a rate out of replies, with no verdict under 100 replies |
| Extra | "What happened": one case explained in order, with checks (yes before write, one visit, confirmed by the TMS) | Done | Console tab, `src/story.ts` |
| Extra | Bot controls per brand: works by itself, books visits only, approval for everything, paused | Done | Console, `src/control.ts`. Eval hooks always see the normal bot. On the shared demo a setting ends after 60 minutes (`BRAND_MODE_RESET_MIN`) |
| Extra | Weekly check: 20 random readings judged by the desk; one in five kept aside for testing | Done | Console, `src/review.ts` |
| Extra | Erase one case's personal details (admin); automatic clean-up | Erase works; clean-up is built and **off until `RETENTION_DAYS` is set** | `Store.erasePersonal` |
| Extra | The console opens on chats people actually tried; the feed's sample parcels, which nobody can answer, are one click away. "Waiting for a person" counts customers who wrote; those who never answered or stopped replying are counted beside it | Done | `SAMPLE_FEED=false` for a real pilot. Test chats leave the queue after 12 quiet hours |
| Extra | Try the model: type any message on the home page and see what it understood | Done | `POST /api/read`; nothing is stored |
| Extra | Pilot plan: rollout stages, comparison group, data and privacy | Done | [docs/pilot-plan.md](docs/pilot-plan.md), `/pilot` |
| Extra | 148 new full chats in five ways of writing | 134 right on the first try with the round 4 reader, 148 after fixing the rules and moving to round 5 | `test/chats/unseen.txt`; `node scripts/chats.ts unseen`. Read since, so now a regression set |
| Extra | Labelled simulated TMS | Done | A separate sample shipment can be booked while the sandbox is unavailable. |
| Extra | Grounded policy answers with abstention, LLM fallback with masking, RBAC, observability panel, public demo | Done | `src/agent/kb.ts`, `llm.ts`, `src/auth.ts`, `src/obs.ts` |

## Results

| Check | Result |
|---|---|
| Unit + integration tests | `npm test` runs 298 tests, including safety, simulation, retry and desk cases |
| 300 sample conversations (TMS state vs. gold) | 300/300, reply in the customer's script 100% |
| Adversarial suite (injection, STOP variants, Sundays, lost writes, TMS down, address in pieces…) | 26/26 |
| Harder full chats, messy on purpose (`npm run chats`) | 32/32 on the practice set |
| Tamil, Tamil in English letters, Hindi and Hinglish chats (`npm run chats:languages`) | 29/29 |
| Full sweep (`npm run sweep`): 3,836 messages x 6 situations = 23,016 chats, each followed by a yes | no booking, payment switch or unsubscribe that wasn't asked for |
| Harder full chats, sealed: only the total is ever looked at | **29/32**; the same agent without our model gets 24/32 |
| Chats written by other people for other agents (410, scored before we read any) | **91.5%** right after this work, 87.1% before it. About 2 in 100 ended in a wrong change, which is why everything is read back. Outside AI off |
| Same 300 samples, with every TMS write response lost (`--chaos`) | 300/300, no double booking |
| AI cost per rescue | ₹0 in the 300 samples: the model runs on our own server |

The sweep uses the messages our model was trained on, so it tests what the agent does with them, not how well the model reads new ones. The sealed chats were written before the model was connected, by the same AI that built the agent, so they are harder than the samples but not independent. No native speaker has reviewed the Hindi or Tamil replies yet.

## Trying a delivery during a sandbox outage

On the home page choose **Try a simulated TMS**. A failed sandbox start also offers this option. The chat and desk label the sample throughout. Use fictional details. Select a delivery day and time, confirm it, then open the desk and filter by **Simulated TMS** to see the booking. Sample shipments have their own records, use local pincode checks, and cannot place phone calls or take payments. The default metrics exclude simulations. Existing sandbox chats keep using the sandbox, including for delayed writes.

For a cash reattempt, compare the door word in the chat with the courier note in the shipment timeline. The customer should wait for the courier to say the word before paying. This is a manual check. The app cannot enforce cash collection at the door. A mismatch, personal UPI request, lost courier or disputed delivery flags the desk. For a disputed visit, the desk can copy a proof request for the courier to send through the internal delivery system. Nothing is sent automatically.

## Concurrent confirmations

`npm run burst` starts 25 chats on one key, then submits all 25 confirmations together through the real client and rate limiter against a local TMS. In a local run, all 25 booked exactly once. Opened with one read each, the reads left three slots for writes, so the other 22 waited about a minute (median 59 s). Opened from one feed page, as the pilot does (`npm run burst -- --feed`), the median wait was 0.5 s. The chat displays a waiting message after three seconds. A live sandbox may also add retries or competing traffic.

## How it works (short)

1. **Intake**: polls the TMS NDR feed (paginated, 28 req/min, retries) and accepts the webhook as a fast path. Fresh NDRs (< 6 h) get messaged.
2. **Conversation**: rules read the facts (dates in IST, slots, addresses, pincodes, STOP). Our trained model says what the message is about ("already paid", "nobody came", "that day doesn't suit"). The model only decides when it is at least 80% sure, and it can never turn a doubt into a yes. Every outcome is read back and written only after "yes". Anything unclear gets a policy answer, then a masked outside-model check, then a human.
3. **Write-back**: one idempotency key per intent; if the TMS loses a response, the shipment is read back before anything is retried. No NDR can get a second, different booking without an admin override.
4. **Desk**: live list, takeover, outcome actions through the same writer, timeline with every event and write, live TMS record, metrics.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model, trade-offs and each component's silent failure mode.

## Run locally

Requires Node 24+ (TypeScript runs natively, no build step).

```bash
npm ci
npm run model            # download our trained reader (108 MB, checksum verified); without it the app runs on rules
cp .env.example .env     # then fill in; see "Configuration"
npm test                 # unit + integration tests (on Windows a file is sometimes marked failed although every test passed: the local SQLite add-on crashes on exit; Linux and the live site are not affected)
npm run eval             # replay the 300 sample conversations + adversarial suite
npm run eval -- --chaos  # same, with every TMS write response lost
npm run chats            # the harder practice chats
npm run burst -- --feed  # 25 customers saying yes at the same moment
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
| `TMS_RATE_LIMIT_PER_MIN` | Our own limit (28), under the TMS's 30 |
| `REMINDER_AFTER_MIN`, `HANDOFF_AFTER_MIN` | One reminder after 15 min, hand-off 30 min later |
| `OPT_OUT_SCOPE` | `shipment` (sandbox) or `phone` (production) |
| `LLM_PROVIDERS`, `GROQ_*`, `OPENROUTER_*` | Outside fallback chain; empty = our model and rules only |
| `READER_DIR`, `READER=off` | Where our model lives (default `models/reader`), or switch it off |
| `TWILIO_*` | Phone calls to customers who don't reply |
| `DESK_ALERT_WEBHOOK` | Slack or Google Chat link for desk alerts; empty = off |
| `BRAND_MODE_RESET_MIN`, `SAMPLE_FEED` | Shared-demo behaviour. For a real pilot set `0` and `false` |
| `RETENTION_DAYS` | Days before finished cases lose their personal details; `0` = off |
| `AUTO_CONTACT_PER_TICK` | New chats started each minute (3) |
| `PUBLIC_URL` | Registers the TMS webhook at startup |

### Deployment

- **Backend**: Render web service (free plan, Virginia, next to the Turso database), build `ONNXRUNTIME_NODE_INSTALL=skip npm ci && npm run model`, start `npm start`, health check `/healthz`. Deploys are started by hand through Render's API after the checks pass.
- **Frontend**: Vercel, root `web/`; `web/vercel.json` rewrites `/api/*` to Render.
- **Database**: Turso (libSQL).
- **Background work**: cron-job.org calls `POST /api/cron/tick` every 10 minutes with `x-cron-secret`, which keeps the free instance awake and runs reminders, write retries and polling. While awake, the server also ticks every minute.

## Repository layout

```
src/
  index.ts            wiring and background tick
  server.ts           HTTP routes, RBAC, rate limits
  config.ts schemas.ts store.ts brands.ts auth.ts metrics.ts obs.ts poller.ts
  control.ts          who decides for each brand: bot, visits only, approval, paused
  story.ts review.ts  one case in plain words; the weekly random check
  alerts.ts           desk alerts to Slack or Google Chat
  tms/                client, rate limiter, idempotent write executor
  agent/              engine, rules, our reader, language, dates, templates, desk replies, KB, LLM fallback
  safety/             PII masking, promise guard
  voice/              call inside the chat page, phone call adapter, tidying what was heard
web/                  home, chat, ops console, pilot plan, engineering pages (static, vanilla JS)
config/               brands.json (G2), policies.json (grounded KB answers)
scripts/              eval harness, harder chats, model download, secret scanner
kaggle/               training and shrinking scripts, examples and tests for our reader
model/                older small backup model and its data
test/                 node:test suites + in-memory fake TMS
DECISIONS.md          what we tried, what failed and what we changed
docs/                 discovery note, engineering story, pilot plan, handoff plan, model card, eval results
pack/                 pilot pack from Dellivery (brief, transcript, NDRs, sample conversations)
```

## AI usage log

Built with Claude Code (Claude Opus) doing most of the implementation, directed by the author. This log records who did what; it does not claim more human review than took place.

**Decided by the author**: the deployment stack (Vercel frontend, Render free backend, Turso database, cron-job.org keep-alive), building our own model instead of paying an AI service for every message, how far to train it, keeping payments and products simulated, the look of the website, the LLM provider for the rare fallback (free Groq tier, OpenRouter as optional backup), account and credential setup in GitHub, Render, Vercel, Turso and Groq, which design and motion skills to bring in, and the instruction to build test-first and complete the full brief.

**Done by the AI (Claude Code), directed by the author**:

| Area | What the AI did |
|---|---|
| Discovery | Read the brief, transcript and datasets; probed the live sandbox and found behaviour the docs don't mention: writes without a key apply twice, a reused key with a different body silently returns the old result, a reschedule is accepted after RTO, ≈13% random 500s, many valid pincodes are unserviceable, every sandbox NDR shares one phone number |
| Architecture | Proposed and implemented rules for facts with an LLM for meaning, later replaced by our own model (the LLM is now a rare fallback), intent-derived idempotency keys with read-back verification, and a single instance co-located with the database |
| Code | Wrote every module test-first (failing test, then implementation), and found and fixed its own bugs along the way: a race between concurrent duplicate writes, a Tamil suffix bug in the NLU, invented slot hours in templates, an opt-out phrasing gap surfaced by the eval |
| Message reader | Wrote the training examples and training code, ran five rounds on free Kaggle GPUs, shrank the model to 108 MB, and measured it by language. The training examples and the tests were both written by the AI; no native speaker has reviewed them |
| Desk and pilot | Built the bot controls, plain-words case account, weekly check, dispute rates and erasing of personal details, and drafted the pilot plan |
| Tests and eval | Wrote the unit and integration tests, the in-memory fake TMS, the eval harness, chaos mode and the adversarial suite |
| UI | Built the console, chat, home, pilot and engineering pages using the `frontend-design` and `design-motion-principles` skills, and checked the flows in a headless browser (Playwright) |
| Docs | Drafted this README, the decision log and every document in `docs/` from the code and the measurements, and the author's notes below from the author's instructions |

**Follow-up by Codex**. Reproduced the reported messages with the local reader, revised confirmation, opt-out, payment and desk handling, added a simulated TMS, door words, courier proof drafts and a concurrent chat check. The author supplied the failure examples and feature priorities.

Skills used (in `.claude/skills/`): test-driven-development, systematic-debugging, verification-before-completion (obra/superpowers), webapp-testing, frontend-design (anthropics/skills), design-motion-principles (kylezantos).

**Third-party material**: Google's MuRIL model (Apache-2.0), Amazon's MASSIVE dataset (CC BY 4.0, used only as examples of messages that are not about a delivery), Three.js (MIT).

### Author's notes

**I wanted to build something a delivery operations team could actually use.** A failed delivery is more than a missed knock. It can mean another courier trip, a frustrated customer and, eventually, a returned order that costs the brand ₹150–200. Yet the reason behind the failure can be as simple as a wrong address, unavailable cash or a customer who was home but never received a visit.

So I built Dellivery around a simple question: **What would it take to turn a failed delivery into a successful one?**

**The customer’s side of the story matters.** If someone says, “I was home, nobody came,” the system can arrange another attempt and prepare a proof request for the operations desk. These complaints can also be tracked by city, giving the team a way to spot patterns that may deserve investigation.

**Trust matters at the doorstep, too.** For cash orders, the customer receives a door word that the courier must say before collecting money. It’s a simple way to help customers identify the expected courier and flag suspicious encounters.

**I chose to train a model for the problem itself.** Our 108 MB model recognises 49 delivery-related meanings across English, Hindi, Hinglish and Tamil, including messages written in English letters. It runs on our own server and achieved 95% accuracy on our held-out test messages. The product has not yet been tested with real customers, and Tamil script remains an area for improvement.

**Understanding a message and making a promise are different things.** The model identifies what the customer means, while the system selects from 96 pre-written replies. That gives the team control over what the product says and prevents it from inventing a refund or a delivery date.

**I also wanted the system to be dependable when things go wrong.** If a courier system saves a booking but its response gets lost, Dellivery checks the shipment before trying again. In our simulated tests, even when every booking response was lost, no parcel was booked twice.

And when an operations team needs an answer, **“What happened” brings the story together**: what the customer said, how the system understood it, who confirmed the action and what was booked. A wrong booking should be something a team can investigate, not guess at.

The product is currently a **demo using simulated orders and payments**. The next step is a pilot with one brand: start with people approving actions, compare the results with the existing process, and use real outcomes to decide where automation earns its place.

**The goal is simple: recover more deliveries, give customers a voice, and give operations teams a clearer picture of what happened.**
