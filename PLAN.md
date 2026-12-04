> **Current status and next steps: see [ROADMAP.md](ROADMAP.md).** This file is the original hackathon plan and is partly out of date (it still mentions USD and the old one-page flow).

# ProofSLO build plan (Make it Count, demo Sat 5 Dec, 10:00)

## Scope (Option A: provider side)
Customer: AI inference providers selling to businesses abroad. Demo one service (inference API, time to first token). Pitch line for breadth: "any AI service sold with a measurable promise can bill by what it actually delivered".

## Judging checklist
| Criterion | How ProofSLO meets it |
|---|---|
| AI is core | AI turns the contract into rules (quote-checked); a learned baseline sets fair per-request limits; AI explains batches. Without AI the contract can't be configured and long prompts are judged unfairly. |
| Stripe does real work | Meters + metered price per lane, Checkout subscription, invoice preview, finalize + charge, credit notes, webhooks |
| End to end | Sign up via Checkout → traffic → settle → finalize and charge 4242 → credit note; webhooks update the app |
| Trust mechanism | Quotes verified against the contract; terms + baseline locked by hash; reprice only when all 3 sources agree; ProofMeter before billing; exclusions by rule; AI never decides money |

## Status
- [x] Contract → rules (LLM + fallback parser), quote check, lock with hash
- [x] Learned latency baseline, scaled lane limits
- [x] Fixed decision rules + unit tests
- [x] ProofMeter reconciliation + unit tests
- [x] Simulator with buyer/provider delay switches and anomalies
- [x] Stripe: catalog setup, Checkout, meter events, preview, finalize + pay, credit note, webhooks
- [x] Offline mock of Stripe for development
- [x] AI batch explanation (LLM + template fallback)
- [x] React dashboard covering the whole demo
- [x] One real AI request: backend as provider (streams a real model), browser as buyer SDK, live probe, same rules
- [x] "Why was I charged this?": AI explains each invoice lane to the buyer from the verified decisions
- [x] Hint in step 1 to edit the contract live and re-extract
- [ ] **Before the demo:** run once against the real sandbox (see checklist below)
- [ ] Optional: meter event cancellation before finalization; second contract preset (voice agent or transcription)

## Morning checklist (do this first, ~45 min)
1. Accept the Stripe test account invite; copy the `sk_test_` key into `backend/.env`.
2. Add an LLM key (Anthropic or OpenAI) to `backend/.env`.
3. `stripe login`, then `stripe listen --forward-to localhost:8000/api/stripe/webhook`; copy `whsec_` into `.env`; restart the backend.
4. Click through the demo script in README once. Watch for:
   - Checkout from an India account may require billing address: use a non-India address.
   - Invoice preview can lag a few seconds after settling; click refresh.
   - If *Finalize & charge* errors, check the invoice in the Stripe Dashboard and note the error message.
5. Click *Reset demo* before presenting (keeps Stripe products/meters).
6. Record a 2–3 minute backup video of the full run.

## Pitch (30 s)
AI APIs can answer with HTTP 200 and still be too slow to use, and most SLAs only promise uptime. ProofSLO lets an AI provider sell speed lanes and bills each request in the lane it actually delivered. AI reads the signed contract into billing rules and learns what "fast" fairly means for each request. Three timing sources decide by fixed rules, so a slow buyer connection never counts against the provider. In Stripe, each lane is a meter, the invoice preview matches our ledger, and credit notes fix only what was already final. AI sets up and explains; code decides the money.

## Likely judge questions
- **Who pays?** AI providers selling to enterprises, to close deals with a speed guarantee they can prove. (Untested hypothesis.)
- **Why would a provider accept lower bills?** Verified guarantees win enterprise deals; today they lose them or settle by hand.
- **Slow buyer network?** Only the buyer sees it slow → no change.
- **Sources disagree?** Disputed, billed normally, flagged.
- **Isn't this Datadog/Langfuse?** They measure speed. ProofSLO decides the billed lane from three sources and writes it to Stripe.
- **Is it a refund tool?** No: repricing by lane, and contract settlement by credit note after finalization.
