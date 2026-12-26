# Discovery note: Dellivery NDR rescue pilot

*Sources: client brief (Ritu, Head of Last-Mile Ops), kick-off call (Ritu; Karan, TMS; Fatima, NDR desk), the live TMS sandbox, 2,000 NDR events, 300 sample conversations.*

## Users

| Who | What they need | What they fear |
|---|---|---|
| **COD customer** | Fix the delivery in a minute, in their own language and script | Spam, scams, being argued with |
| **NDR desk** (Fatima, 40 people) | One screen, jump into any chat, record an outcome | A bot that makes promises they must walk back |
| **Ops head** (Ritu) | How many rescued, how fast, at what cost | Brands leaving over returns; more than ₹10 per rescue |
| **TMS team** (Karan) | At most 30 requests a minute, no duplicate writes | Another double booking; couriers were penalised last quarter |
| **Legal** | No phone numbers or addresses in outside AI logs; STOP honoured forever | A regulator complaint |

## Process today

About 18% of COD shipments fail the first attempt. The desk calls from a spreadsheet and reaches about 35%, usually after the courier has already marked the parcel for return. Each return costs the brand ₹150–200. The pilot brands' return rate is 31%.

The 2,000 open NDRs: not reachable 38%, address issue 23%, asked for later 14%, refused 13%, cash not ready 12%. 31% have no preferred language on record. The sandbox also showed us things nobody mentioned: a write without a key applies twice, a reused key with different content quietly returns the old result, and a re-attempt is accepted even after a return is confirmed. Our write path guards against all three.

## Success metrics

| Metric | Today | 4-week target | How we measure it |
|---|---|---|---|
| Return rate, pilot brands | 31% | < 24% | TMS delivery outcomes. Early sign: **rescued %** = (re-attempt + address fix + prepaid) / contacted |
| Re-attempt success | unknown | > 70% | TMS delivery outcome joined to our write ledger |
| Median time to resolve | hours to days | < 2 h | First message to confirmed outcome |
| Customers who reply | ~35% reached by phone | > 60% | Replied / contacted |
| Time to first message | after return marking | < 30 min | Failed attempt to first message |
| Cost per rescue | desk time | < ₹10 | AI spend / rescued. Our own model runs on our server, so ₹0 per message |
| **Courier disputed** | not tracked | baseline in week 1 | Customers who say the logged reason is untrue ("nobody came"). Shows which hubs log false attempts |
| Must stay at zero | not tracked | 0 | Double bookings, promises made, messages after STOP |

## Scope

- **Intake**: poll the paginated NDR feed (the webhook drops events); the webhook is a fast path, always re-checked against the TMS.
- **Chat**: one conversation per NDR, on a WhatsApp-style web page, in English, Hindi, Hinglish and Tamil.
- **Outcomes**: new slot (today to 3 days ahead, never Sunday), corrected address with a checked pincode, switch to prepaid, or return. Each is read back and written only after a clear yes.
- **Before the visit**: "someone home, cash ready?" A no reaches the desk while the trip can still be stopped.
- **Hand-over**: one reminder, then a voice call if the chat is open, then the desk. "Already received", "already paid", damaged items and legal threats go straight to a person and book nothing.
- **Desk console**: live list, filters, takeover, ready replies in the customer's language, timeline, live TMS record, metrics. The desk can correct the bot's reading of a message, and corrections become training data. A brand can be put on approval or paused.

## Not in scope, and why

| Not doing | Why |
|---|---|
| Real WhatsApp | Business verification and template approval take weeks. The channel is one adapter |
| Calls to a real phone | The call works inside the open chat page today. Ringing a real phone is built but off: it needs a calling account, and Legal's approval, because a spoken address would reach a third party |
| Refunds, discounts, item changes | Forbidden by the brief, or belongs to the brand |
| Changing the phone number in chat | Fraud risk. Goes to the desk |
| Messaging NDRs older than 6 hours | The goal is within 30 minutes. A message days later annoys. They stay visible to the desk |
| Predicting which parcels will be returned | Needs real delivery outcomes, from week 3 |

## Risks

| Risk | What we do |
|---|---|
| **Double booking** (the TMS can lose the reply to a write that worked) | Same key for the same intent, a write ledger, read the shipment back before reporting or retrying, one booking per NDR |
| Bot misreads a message | Read-back and explicit yes before every write; a doubt never becomes a yes; twice unclear goes to a person; every reading is visible to the desk |
| Personal data leaks | Messages are read on our own server. An outside model is a rare fallback and sees masked text only. Phone numbers are never stored in full |
| A forbidden promise | Customer replies are fixed templates; desk messages are checked too |
| Opt-out scope | Sandbox shipments share one phone number, so STOP is per shipment here. Production should set it per phone: one setting |
| Free hosting sleeps | An outside timer calls every 10 minutes and runs reminders and retries |
