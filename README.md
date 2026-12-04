# ProofSLO

**Bill every AI request at the speed it actually delivered.**

An AI inference API can answer with HTTP 200 and still take seconds to send its first token. Most SLAs only promise uptime. ProofSLO lets an AI provider sell speed lanes (Fast, Standard, Slow) and bills each request in the lane it really delivered, verified from three sources, through Stripe.

Built for *Make it Count* (Stripe × The Product Folks), Usage-Based track.

## How it works

1. **AI reads the contract.** The provider uploads its signed speed addendum. An LLM extracts lanes, first-token limits, prices and exclusions. Every value must quote its clause, and the code checks the quote really is in the contract ("no quote, no rule"). A person confirms, then the terms are locked with a SHA-256 hash.
2. **AI learns what "fast" fairly means.** First-token time grows with prompt size. A baseline (`a + b × prompt k-tokens + c if cached`, per model) is fitted on the provider's past traffic and locked into the hash. Long prompts get proportionally longer lane limits.
3. **Three timing sources.** The buyer's SDK, the provider's server and ProofSLO probes each time every request.
4. **ProofMeter reconciles** both sides' records first: duplicates, superseded retries and records missing on one side are held back. Only matched requests can be billed.
5. **Fixed rules decide the lane** (`backend/app/rules.py`). Code decides the money, never the AI:
   - all sources agree the provider was slow → repriced into the lane it delivered
   - only the buyer saw it slow → buyer's network, no change
   - sources disagree or data missing → disputed, billed in the purchased lane
   - contract exclusion (maintenance window, customer rate limit) → billed in the purchased lane
6. **Stripe bills verified usage.** One Billing Meter and metered Price per lane. Checkout (subscription mode) for signup, meter events for verified usage only, Stripe's invoice preview next to ProofSLO's ledger, finalize and charge the test card, and a credit note for corrections found after the invoice is final. Webhooks update the app.
7. **AI explains each batch** in plain words for both sides. It suggests causes only; it never changes a lane or an amount.

## Stripe pieces used

| Stripe | Used for |
|---|---|
| Products, Prices (metered, one per lane) | Speed lanes from the contract |
| Billing Meters (one per lane) | Verified request counts, idempotent identifiers |
| Checkout, subscription mode | Buyer signs up and saves a card |
| Invoice preview (`create_preview`) | Live bill by lane, compared with the ProofSLO ledger |
| Invoice finalize + pay | Close the period and charge the test card |
| Credit notes | Corrections after finalization |
| Webhooks | `checkout.session.completed`, `invoice.*`, `credit_note.created` |

## Run it

Requirements: Python 3.11+, Node 20+, the Stripe CLI, the hackathon Stripe **test** account.

```bash
# backend
cd backend
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env        # fill in STRIPE_SECRET_KEY (sk_test_...) and an LLM key
uvicorn app.main:app --reload --port 8000

# webhooks (second terminal): copy the whsec_... it prints into backend/.env, restart the backend
stripe listen --forward-to localhost:8000/api/stripe/webhook

# frontend (third terminal)
cd frontend
npm install
npm run dev                 # http://localhost:5173
```

No Stripe key? The backend runs against an in-memory mock so you can click through offline. No LLM key? A simple parser handles the sample contract. The dashboard shows which mode is active. **Use the real sandbox and a real LLM key for the demo.**

Tests: `cd backend && python -m pytest -q`

## Demo script (about 4 minutes, no slides)

1. **Contract → rules (AI).** Click *Extract rules with AI*. Show the lanes with the clause each came from. Click *Confirm & lock*: terms hash and the learned baseline appear.
2. **Subscribe.** *Subscribe with Stripe Checkout*, pay with `4242 4242 4242 4242`, any future date, any CVC, a non-India address. The `checkout.session.completed` webhook turns the buyer *active*.
3. **Normal traffic.** *Send traffic*: everything on time. Point at a long-prompt request with a 3–4 s first token that still counts as Fast, because the baseline expected it.
4. **Slow buyer network.** Set *Buyer network* to slow, send: "Buyer's network, no change". The bill does not move.
5. **Slow provider.** Set *Provider* to very slow, send: requests repriced into slower lanes. Show ProofMeter's held-back duplicates/retries. Click *Explain this batch*.
6. **One real AI request (step 3b).** *Send a real request*: the backend streams a real model's answer as the provider, the browser times it as the buyer SDK, a probe hits the same model, and the rules decide the lane. Switch *Provider* to very slow and send again: repriced, with all three timings shown.
7. **Bill.** *Settle verified usage to Stripe*, then *Refresh invoice preview*: the ledger and Stripe's preview match, lane by lane. Click *Explain the open bill*: AI tells the buyer why each lane was charged.
8. **Charge.** *Finalize & charge invoice*: the test card is charged; open it in Stripe.
9. **Late correction.** *Late correction → credit note*: late logs prove one Fast request was slow, the same rules reprice it, and a credit note appears on the final invoice.

## Project layout

```
backend/app/
  contract_ai.py    AI: contract → rules, with quote checking
  baseline.py       AI: learned expected first-token time per request
  rules.py          fixed lane decision rules
  reconcile.py      ProofMeter record matching
  simulator.py      simulated provider, buyer and probe traffic
  stripe_billing.py Stripe calls (sandbox) and the offline mock
  explain.py        AI: batch explanations and "Why was I charged this?"
  live.py           one real AI request: provider proxy, probe, buyer report
  service.py        the flow, step by step
  main.py           FastAPI routes
backend/sample_contracts/  sample speed addendum
frontend/src/App.tsx       the dashboard
```

## Known limits

- Currency is INR in the sample contract: a Stripe account registered in India cannot take USD from non-Indian customers, even in test mode. Pay Checkout with the Indian test card `4000 0035 6000 0008` and complete the 3DS prompt. Other currencies work if the account can accept them.
- Stripe processes meter events asynchronously (can take a minute or more); *Finalize* waits until Stripe's preview matches the ledger before closing the invoice.

- Batch traffic, delays and probes are simulated; step 3b sends one real model request (with an AI key set); the Stripe side is real.
- Meter events are sent once per lane per settlement (not per request) to keep the demo fast; each request in the ledger records its settlement id.
- *Finalize* resets the subscription's billing cycle to invoice usage immediately, which is a demo shortcut.
- Meter event cancellation for corrections before finalization is not built yet.
