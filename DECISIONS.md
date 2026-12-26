# Decision log

What we tried, what we found, and what we changed. We built this in days, and many of our first answers were wrong. Each entry links to the commit, so you can check it. Times are IST, December 2026.

**How we worked:** build it, try to break it, write the failure down as a test, then change the design if the failure showed the design was wrong.

## Decisions we reversed

### 1. An outside AI service, then our own model
- **First (25 Dec):** rules for most messages, and an outside large model for about 1% of them. We also wrote down why we would *not* train a language model: too big for a free 512 MB server, and it needs a GPU. We trained a tiny word-pattern model instead ([`c7a5607`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/c7a5607)).
- **What we found:** real typing got past the rules. Free AI services have daily limits, and Legal does not want customer details in outside logs.
- **Changed to (26 Dec):** our own language model, running inside the server ([`747e659`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/747e659)). Free Kaggle GPUs solved the training. Trimming the vocabulary and storing weights in 4 bits solved the size: 299 MB to 108 MB.
- **What it cost:** we had to build the training data, and rare phrasings are weaker than with a large model. The tiny model and the outside service stayed as backups.

### 2. "Training is finished", then one more round
- **First:** we stopped after round four and wrote down why ([`61399a6`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/61399a6)).
- **What we found:** version 4 did not know six meanings customers need, such as "cash only" and "the payment link never came". It got 0 of 23 such messages right.
- **Changed to:** round five, which got all 23 ([`cca9bab`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/cca9bab)).
- **What it cost:** it is slightly weaker in English (89 of 109, down from 92) and one sealed chat worse (29 of 32, down from 30). We accepted that and wrote it in the [model card](docs/model-card.md).

### 3. Nearly rejecting the better model
- **First:** version 5 looked hardly worth it, 151 of 159 against 150, and too big for the server.
- **What we found:** split by language, Tamil script went from 56 to 63 of 84. The average had hidden it.
- **Changed to:** we compare every version language by language, never on the average alone.

### 4. One queue for the TMS, then two lanes
- **First:** every call shared one queue under the limit of 30 a minute.
- **What we found:** background reading of the feed could hold up a customer who had just said yes.
- **Changed to:** calls a customer is waiting for go first ([`b692ecf`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/b692ecf)). In a local test with 25 customers saying yes together, opening the chats from the feed took 26 calls instead of 50, and the typical wait fell from 59 seconds to half a second.
- **What it cost:** the feed refreshes later when it is busy.

### 5. A separate yes for each change, then one yes for both
- **First:** a new address and a delivery day each needed their own yes.
- **What we found:** in the test chats, people stopped after the first yes, so the visit was never booked.
- **Changed to:** both are read back together, and one yes covers both ([`ea09e4f`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/ea09e4f)). The address is still saved first, so no visit goes to the old one.

## Changes that came from breaking it

| When | What we tried | What went wrong | What we changed |
|---|---|---|---|
| 25 Dec, evening | The author chatted with the live bot, using everyday spelling | "Not today" was offered today. "I don't know when" got the price | Ruled-out days, unsure replies and message spelling are understood; policy answers need a real question ([`e3762cf`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/e3762cf)) |
| 25 Dec, night | We attacked our own build | 18 failures, including a slot that passed while the TMS was down | Past slots are never booked, and changing A to B and back to A works ([`c7a5607`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/c7a5607)) |
| 25 Dec, night | An unclear reply, followed by "yes" | It could book the old offer | An unclear reply closes the offer ([`4ee1f96`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/4ee1f96)) |
| 26 Dec, afternoon | A new address and a visit in one chat | The visit could be booked to the old address | The address is always saved before the visit ([`4bb216c`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/4bb216c)) |
| 26 Dec, afternoon | We looked at the desk's own screen | It said 120 people were waiting. 93 were sample parcels with nobody behind them | It counts only customers who wrote; those who went quiet are a separate call list ([`fd8baed`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/fd8baed), [`364db5c`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/364db5c)) |
| 26 Dec, evening | Public test chats that other people wrote for other agents | Our own tests were near perfect; these were not. "Next to the bus stop" unsubscribed a customer | We fixed the causes, then scored 410 chats nobody here had read: 87.1% before, 91.5% after ([`ea09e4f`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/ea09e4f)) |
| 26 Dec, evening | A check before the visit: "home, and cash ready?" | Our word list understood only 16 of 26 new answers | If the answer isn't clear, ask once more, then a person reads it ([`e771853`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/e771853)) |
| 26 Dec, evening | A chat that goes wrong slowly, with no single bad message | Nothing raised a flag | It counts progress. When a chat stalls, the desk is asked to look while the bot keeps helping ([`569df19`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/569df19)) |
| 26 Dec, night | The author chatted as a customer on vacation | The bot listed the same three days again and again, and asked for a full address when told "give it to my neighbour" | It asks who else can receive the parcel and leaves the courier a note. If nobody can, the desk decides ([`f538db6`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/f538db6)) |
| 26 Dec, night | An address sent one line at a time | Lines were lost, and "12 Hill Road" replaced "flat 9" | Every line is kept, in any order ([`f538db6`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/f538db6)) |
| 26 Dec, night | "Don't give it to my neighbour" | The note to the courier said "give it to my neighbour" | The courier gets the customer's full words ([`f538db6`](https://github.com/avaramahmood/Delivery-NDR-Rescue/commit/f538db6)) |

## What we chose not to do

| Idea | Why not |
|---|---|
| Let a large model write the replies | It can promise a refund or a date we can't keep. We use fixed replies in four languages |
| Hand a chat over after a fixed number of messages | An address sent in pieces takes many messages and is going fine |
| Cancel the visit when a customer says they won't be home | The TMS has no call for it, and saying "cancelled" would be untrue. A person decides |
| Offer dates more than three days ahead | It is the client's rule, and the TMS refuses them |
| A second model, or a GPU server such as vLLM | Our model classifies and writes nothing, so it runs on a normal processor. The TMS limit is reached first |
| A sixth training round | We have no real customer messages to learn from yet. The pilot will give us those, corrected by the desk |
| Vector search for policy answers | Five entries don't need it, and it would send customer text to another service |

## Still open

- **No real customer has used it.** The limits we picked, such as five messages without progress, are starting guesses.
- **Tamil script is the weakest**, at 75% on held-back phrases, and no native speaker has reviewed the replies.
- **Fewer returns are not proven.** That needs the [pilot](docs/pilot-plan.md).
- **A booking caught at the exact moment of a server crash** is not retried automatically. A person has to look.
