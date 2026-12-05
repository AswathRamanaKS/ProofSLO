# ProofSLO

**Pay for what your AI actually delivered.**

An AI inference API can answer with HTTP 200 and still take seconds to send its first token. Most SLAs only promise uptime. ProofSLO lets an AI provider sell speed lanes (Fast, Standard, Slow) and bills each request in the lane it really delivered, verified from three sources, through Stripe.

What is left to do and what comes next: [ROADMAP.md](ROADMAP.md). Hackathon plans: [product](HACKATHON_PRODUCT.md) and [marketing](HACKATHON_MARKETING.md). Where it goes next, a compliance checker for AI apps: [COMPLIANCE_PLAN.md](COMPLIANCE_PLAN.md).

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

## Demo script (about 3 minutes, no slides)

The **Overview** page always shows the next step. The whole demo is about eight clicks:

1. **Setup → Read contract, then Approve & lock.** AI reads the contract, every rule quotes its clause, a person approves, and the terms lock with a hash. Presets: Chat API, Voice agent, Document extraction (JSON).
2. **Setup → Subscribe with Stripe.** Pay with the Indian test card `4000 0035 6000 0008`, any future date and CVC, and complete the 3DS prompt. (*Subscribe without Checkout* creates the buyer by API with no card; the buyer then pays the invoice on Stripe's hosted page.)
3. **Traffic → Normal → Send.** Everything is on time. Then pick *Slow buyer network* and send: "Buyer's network, no change". Then *Slow provider* and send: requests are repriced into slower lanes, with a plain-language summary.
4. **Traffic → Try one real AI request.** A real model is timed by the provider, the browser and a probe, and billed by the same rules.
5. **Billing → Bill usage.** Usage goes to Stripe; the page waits until Stripe's preview matches our ledger.
6. **Billing → Charge invoice.** The test card is charged, or *Approve payment in Stripe* appears (Indian e-mandate rule). *Test a late correction* issues a credit note; *Test a declined card* shows a real Stripe decline.
7. **Promises** lists every promise with its quote, check, consequence and status. **Activity → Disputes** lets a person resolve a disputed request.
8. **Overview.** The bold box shows how much the buyer saved, with charts of how every request was decided.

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
backend/sample_contracts/  chat, voice agent and document extraction addenda
frontend/src/App.tsx       the dashboard
```

## Correctness check

Speed is the first promise ProofSLO proves; the pipeline traces any call (what went in, what came out, the timings) and checks mechanical promises. Today: an **empty or cut-off answer is not billed**, nor **invalid JSON when JSON was asked for** (document contract, *Ask for JSON* on the live request), but only when the buyer's own check and the provider's log both say it failed. One side alone is a dispute, billed normally (same trust rule as speed). Try the *Broken answers* scenario on the Traffic page, or tick *Cut the answer off* on the live request.

Subjective quality ("was the answer good?") is deliberately not decided by AI: it can raise a flag for review, but code decides the money.

## Known limits

- Indian cards need the cardholder to approve recurring charges. If Stripe asks for approval, *Charge invoice* leaves the invoice open and shows an *Approve payment in Stripe* button; the `invoice.paid` webhook then updates the app.
- Currency is INR in the sample contract: a Stripe account registered in India cannot take USD from non-Indian customers, even in test mode. Pay Checkout with the Indian test card `4000 0035 6000 0008` and complete the 3DS prompt. Other currencies work if the account can accept them.
- Stripe processes meter events asynchronously (can take a minute or more); *Finalize* waits until Stripe's preview matches the ledger before closing the invoice.

- Batch traffic, delays and probes are simulated; step 3b sends one real model request (with an AI key set); the Stripe side is real.
- Meter events are sent once per lane per settlement (not per request) to keep the demo fast; each request in the ledger records its settlement id.
- *Finalize* resets the subscription's billing cycle to invoice usage immediately, which is a demo shortcut.
- Meter event cancellation for corrections before finalization is not built yet.
