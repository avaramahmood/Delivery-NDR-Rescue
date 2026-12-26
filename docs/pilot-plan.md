# Pilot plan: rollout, proof and data

The short version for the client is on the website: `/pilot`. The control for each stage is in the console under **Bot controls**.

## Rollout

| Stage | Setting | What happens | Move on when |
|---|---|---|---|
| Week 0 | A person approves everything | One brand. The desk approves or declines what each customer chose | The desk agrees with 95 of the last 100 |
| Week 1 | Bot books visits, a person approves the rest | Address, payment and returns still wait. Starting numbers are recorded, including how many visits the check before the trip stops | No double bookings, no broken promises |
| Weeks 2-3 | Bot works by itself | The desk handles cases that need a person and checks 20 random messages a week | Fewer cases reach the desk each week |
| Week 4 | Compare | Parcels the bot handled against parcels handled the old way | **Stop** if deliveries are no better |

**If something looks wrong:** pause the brand (people answer, STOP still works), open "What happened" on the case, fix the shipment, then look for the same pattern in other cases before turning the bot back on.

## Proof

- Failed deliveries are split at random. The result is **parcels delivered**, from the TMS. A booking is only an early sign.
- To show a fall in returns from 31% to 24% (95% confidence, 80% power) each group needs about **640 parcels**; 31% to 28% needs about **3,600**.
- 31% to 24% is the client's goal, not our forecast.

## What the pilot pack can and cannot tell us

We checked all 2,000 failed deliveries. Attempts are spread evenly over 24 hours (41% between 9 PM and 7 AM), and of 21 pairs of fields only city and language are clearly linked. It is generated data with no hub, courier, GPS, call log or delivery result. So we draw no conclusions about couriers from it and built no return prediction.

**Needed from Dellivery:** the final delivery result (most important), hub, a courier code rather than a name, GPS and time at the door, the call log, and past attempts.

## Training loop

1. The desk corrects readings in any chat, and checks 20 random messages a week, including ones the bot was sure about (**Weekly check**).
2. Each judged message is marked once as training (4 in 5) or test (1 in 5) and never moves. Names and numbers are masked; a street name can remain, so the export stays private.
3. A new model goes live only if it is no worse in any language and makes no more confident mistakes. The previous release stays available.

Limit: messages decided by fixed rules alone are not in the sample yet.

## Disputed visits

A customer saying "nobody came" starts a proof request. It is not proof, and a person decides before any courier is penalised. Rates are out of customers who replied. Simulation: 20 hubs, 5% normal disputes, one bad hub at 15%:

| Replies per hub | Bad hub caught |
|---|---|
| 20 | 7% |
| 50 | 36% |
| 100 | 76% |
| 200 | 97% |

So the console gives no verdict under 100 replies, and is stricter the more places it compares. The feed has no hub, so today it groups by city.

## Privacy

- Phone numbers are never stored in full. Names, addresses and chats are stored, because the desk needs them while a case is open.
- **Erase:** an admin can remove one finished case's personal details. The AWB, dates, outcome, booking key and any STOP request stay.
- **Automatic clean-up** does the same after `RETENTION_DAYS`. It is off (0) until Legal picks a period.
- Database backups are outside this and need their own period.
- Legal should confirm that customers are told about training, or have agreed to it.
