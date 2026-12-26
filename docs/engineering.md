# Engineering story

How this runs on one free server against a TMS that allows 30 calls a minute, fails at random and sometimes loses its own replies. The short version is on the website: `/engineering`. Numbers were measured on 26 December 2026 unless noted; small samples are marked.

## The model

The easy way was to send every message to a large AI service and let it write the reply. Legal does not want customer details in outside logs, and a bot that writes freely can promise a refund. So we trained our own model for one job: say which of **49 meanings** a message has, in English, Hindi, Hinglish and Tamil.

1. **Collect:** 7,327 example messages (2,653 written one by one, 1,920 for gaps found in testing, 2,754 generated in bulk and checked; all by AI). No real customer messages. An open dataset (MASSIVE) added examples of messages that are not about a delivery.
2. **Teach:** three full copies of Google's open MuRIL model were trained, then one 8-layer model learned from all three. Free Kaggle GPUs.
3. **Repeat:** five rounds, each aimed at what the last one got wrong.
4. **Shrink:** 299 MB to 108 MB.

**One system for every message:** the model finds the meaning, rules read the facts (day, address, pincode, STOP), and the engine picks one of 96 replies written in four languages. Nothing is booked without a yes. The model never writes text and never calls the TMS.

| Same agent, same chats | Without the model | With it |
|---|---|---|
| 32 sealed chats (only the total is ever looked at) | 24 | **29** |
| 29 chats in Tamil, Tanglish, Hindi and Hinglish (used while fixing) | 21 | **29** |
| 148 chats in five ways of writing (used while fixing) | 138 | **148** |

**The hardest test: chats we did not write.** We played public test chats that other people wrote for other agents, with our outside AI switched off. The first look was humbling: our own tests were near perfect, these were not. We fixed the causes, then scored 410 chats nobody here had read: **87.1% before, 91.5% after**. Wrong changes fell from 13 to 10; we then read those ten and fixed most of them, so that later score no longer counts as unseen. The chats are test chats, not real customers.

Try it: the box on the home page, or `POST /api/read {"text":"..."}`. Weak spots are in the [model card](model-card.md).

## Compute

| What | Before | Now | How |
|---|---|---|---|
| Model file | 299 MB | 108 MB | Vocabulary trimmed to our languages, weights stored in 4 bits (`kaggle/shrink_reader.py`). Plain 8-bit lost accuracy |
| Server memory | 512 MB limit | 278 MB peak | One model, one thread, no memory arena (`reader.ts`). From Render's memory metrics over six hours |
| AI cost per message | free service with a daily limit | ₹0, no limit | Runs in our process. The outside fallback is on free plans |
| Training cost | | ₹0 | Free Kaggle and Colab GPUs |

**Why one model and not several.** Rules already handle dates, pincodes and STOP, so one model covers the rest. A second one would use about half of the memory left, for no gain we could measure.

**Decision we nearly got wrong.** The live model looked barely better on average (151 of 159 against 150). Split by language it was much better in Tamil and slightly weaker in English. We chose it with that trade-off written down in the [model card](model-card.md).

## Latency

| Step | Typical | Slowest | Sample |
|---|---|---|---|
| Server understands a message and replies | 114 ms | 595 ms | live, 8 chats |
| The same, seen from India | 386 ms | 874 ms | live, 8 chats |
| "Yes" on the simulated TMS, server only | 236 ms | 1.8 s | live, 8 chats, just after a deploy |
| "Yes" to a booking in the real sandbox, seen from India | 0.7 s | 0.7 s | live, 2 bookings |
| Model alone, one new message | 61 ms | 305 ms (95th percentile) | laptop, busy, 210 messages |

- **The server sits next to the database.** A message needs about 15 queries. At about 230 ms each from Singapore that is over 3 seconds; in Virginia each takes about 5 ms. The customer's own trip is longer, but it happens once.
- The model is loaded and run once before the server takes traffic. Repeated messages come from a small cache.
- The website shows its text first. The 3D library (177 KB compressed) loads afterwards, and not at all with data saver on.

## Throughput

**The TMS is the bottleneck.** We allow ourselves 28 calls a minute, so the useful question is calls per booking.

`npm run burst`: 25 customers say yes at the same moment, using the real client, limiter and engine against a local TMS.

| How the chats were opened | Calls | Typical wait | Booked exactly once |
|---|---|---|---|
| One look-up per parcel (as the automated-test hook does) | 50 | 59 s | 25 of 25 |
| One feed page for all (`-- --feed`, as the pilot does) | 26 | 0.5 s | 25 of 25 |

**Two lanes in the rate limiter.** Reading the feed used to share one queue with customers. Now calls that a person is waiting for go first, and feed reads leave a quarter of the minute unused (`rateLimiter.ts`).

**Our own server:** ten customers writing in the same moment all had replies within 2.9 seconds, about 4 messages a second on the free plan. One TMS key reaches its limit well before that.

**First messages:** 3 new chats a minute (`AUTO_CONTACT_PER_TICK`), about 90 in the 30 minutes the brief allows. Kept low for the demo. Opening a chat from the feed needs no extra TMS call, so this can be raised.

## What broke

Most were found by trying it ourselves. No real customer has used it.

| What happened | Cause | Fix |
|---|---|---|
| "not today" was offered today | It found the day and missed the "not" | Ruled-out days are never offered |
| "merko pta nhi kab dena h" (I don't know when) got the price | A policy answer matched a non-question | Policy answers need a real question; unsure customers get one slot to accept |
| "bus stop pe hoon" could look like STOP | Keyword match | STOP has to be the request itself |
| An unclear reply, then "yes", could book the old offer | The offer stayed open | An unclear reply closes it |
| Hindi and Tamil words matched inside longer words | JavaScript's `\W` treats those letters as punctuation | Unicode-aware word edges everywhere |
| The weekly check exported one message with two opposite labels | Reading and correction were both saved | One row per message, the latest judgement wins |
| "Next to the bus stop" unsubscribed the customer | The word stop | A place is read as a landmark, never as STOP |
| "Okay, but Monday instead of tomorrow" booked tomorrow | It saw "okay" and the old day | A yes that names another day is not a yes |
| "The pin is 500081 not 500085" was saved as the address | Any message with digits looked like an address | A correction changes the pincode and nothing else |
| A landmark sent before the pincode was lost | We expected one order of answers | Address parts are accepted in any order |
| "Stuck at work" could have been answered "your delivery is booked" | Our word list for the check before a visit got only 16 of 26 new answers right | If it isn't clearly yes or no, ask once more, then a person reads it. In 24 more new answers, no "no" was taken as a yes |
| The desk showed 120 people waiting | 93 were sample parcels with nobody behind them; others were test chats that had gone quiet | The console opens on live chats and counts only customers who wrote. Those who went quiet are a separate call list |
| One parcel opened two chats | The webhook and the test hook both opened it | One parcel, one chat; the older one closes |
| A booking was saved but its reply was lost | The TMS does this at times | Same key per intent, a ledger, and a read-back before any retry. 300 of 300 with every reply lost |
| The sandbox refused bookings for hours on 26 December | Outage on their side | Clear message, background retries, and a separate simulated TMS that is labelled on every screen |

## Security

| Threat | What stops it |
|---|---|
| Customer details reach an AI company | Messages are read in our process. The rare fallback gets masked text and never address-like messages |
| Prompt injection | The model returns one of 49 meanings. It cannot write replies or call the TMS; replies are fixed templates |
| Stolen database | TMS keys are encrypted (AES-256-GCM); full phone numbers are never stored. **Names, addresses and chats are readable** |
| Password guessing | Limits per address and overall, signed 12-hour sessions, three roles |
| Forged webhook | The payload is never trusted; the parcel is looked up in the TMS |
| Swapped model file | Checksum verified at build |
| Leaked secrets | Environment variables only; a pre-commit hook blocks key-shaped text |
| Fake courier | A door word in the chat and in the courier's note. People check it; the app cannot enforce it |

**Before real customers:** personal logins instead of one shared password per role, an outside security test, and Legal's decisions on retention and on browser speech services. The pilot passwords are public in the README on purpose, for reviewers.

## What comes next

1. **Before launch:** personal logins, a paid server that never sleeps, native Hindi and Tamil speakers reviewing every reply.
2. **First month:** final delivery results from Dellivery, comparison with the old process, retraining on desk corrections. See the [pilot plan](pilot-plan.md).
3. **After that:** WhatsApp, then real phone calls. Each is an adapter on the same agent.
4. **More brands:** move the rate limiter and the per-chat locks out of memory into a shared store, then add servers. Ask the TMS team for a higher limit, a signed webhook and delivery results in the feed.

## Against the brief

| Asked | Status |
|---|---|
| Contact within 30 minutes | Feed checked every minute, first messages 3 a minute. Not measured with real traffic |
| Chat in their language | English, Hindi, Hinglish, Tamil, in either script. Not yet reviewed by native speakers |
| New slot, corrected address, pay online | Done, saved only after a clear yes. Payment is simulated |
| Outcome in the TMS | Done; checked on 26 December with bookings in the real sandbox, one visit each |
| Desk sees everything and can take over | Done |
| Never double-book | None in 300 samples with every reply lost, nor in the burst runs |
| Under ₹10 per rescue | ₹0 for AI. WhatsApp fees and paid hosting would be added |
| Returns 31% to under 24%, re-attempt success over 70% | **Not proven.** Needs a pilot with real deliveries |
