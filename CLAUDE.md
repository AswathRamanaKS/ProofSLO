# ProofSLO: context for Claude Code

Hackathon project for **Make it Count** (Stripe × The Product Folks), Usage-Based track. Demo day is Saturday 5 Dec 2026 at 10:00 IST, live, no slides. Judged on: AI is core (not an add-on), Stripe does real work in how money is made, and a working end-to-end flow (sign up → use → pay, a test card charged in the sandbox with the app reacting to the payment).

**One line:** bill every AI request at the speed it actually delivered. An AI provider sells speed lanes (Fast/Standard/Slow, by time to first token); AI reads the signed contract into billing rules; three timing sources (provider log, buyer SDK, probe) and fixed rules decide each request's lane; Stripe meters and invoices it.

Full docs: `README.md` (setup + 9-step demo script), `PLAN.md` (status + pitch + judge Q&A).

## Layout

```
backend/app/
  main.py           FastAPI routes (all under /api)
  service.py        the flow: lock terms, checkout, subscribe_direct, run_batch, settle, finalize, late_correction, webhooks
  contract_ai.py    AI: contract → rules; every value must quote its clause (checked in code)
  baseline.py       learned expected TTFT per model/prompt size; lane limits scale for long prompts
  rules.py          fixed lane decision rules (AI never decides money)
  reconcile.py      ProofMeter: duplicates, retries, missing records held back
  simulator.py      simulated provider/buyer/probe traffic for batches
  live.py           one real AI request: backend = provider (streams the model), browser = buyer SDK, probe thread
  explain.py        AI batch explanation + "Why was I charged this?" (template fallbacks)
  stripe_billing.py SandboxStripe (real) and MockStripe (offline, used when STRIPE_SECRET_KEY is empty)
  config.py, db.py  settings from backend/.env; SQLite
backend/tests/test_core.py   8 offline tests (mock mode, no keys)
backend/smoke_test.py        26-step A–Z test against the REAL Stripe sandbox + REAL AI (own DB: smoke_test.db)
frontend/src/App.tsx         React dashboard (Vite, port 5173, proxies /api to 127.0.0.1:8000)
```

## Run

```bat
:: backend (port 8000)
cd backend
python -m uvicorn app.main:app --reload --port 8000
:: webhooks
stripe listen --forward-to localhost:8000/api/stripe/webhook
:: dashboard (port 5173)
cd frontend && npm run dev
:: tests
cd backend && python -m pytest -q
cd backend && python smoke_test.py
```

Environment: Windows, Python 3.14, newer stripe-python (Stripe objects are NOT dicts: use attribute access or `.to_dict()`, never `.get()` on a Stripe object; `stripe_billing._plain()` and `_id()` handle this). AI goes through OpenRouter: `LLM_PROVIDER=openai`, `OPENAI_BASE_URL=https://openrouter.ai/api/v1`, `LLM_MODEL=anthropic/claude-sonnet-4.5`. Every OpenAI-compatible call must pass `config.openai_limit(n)` (without a token cap OpenRouter returns 402).

## Status (smoke test, 5 Dec 08:20 IST): 23 of 26 pass

Passing: config, AI contract extraction (incl. edited contract and invented-quote rejection), lock + Stripe product/meters/prices, subscription via API with `pm_card_visa`, all decision rules, AI batch explanation, live AI request (normal and slowed provider), settle to meters, **Stripe invoice preview equals the ProofSLO ledger**, AI invoice explanation, HTTP API, webhook signature rejection.

Failing, all for ONE reason, which is not a code bug:
- **D1** Checkout session, **G4** finalize invoice, **G5** credit note (depends on G4).
- Stripe error: *"As per Indian regulations, only registered Indian businesses (sole proprietorships, LLPs, companies, not individuals) can accept international payments"* (https://stripe.com/docs/india-exports).
- The key in `backend/.env` belongs to account `acct_1Uj175STk9S1LDUw` (country IN), which Stripe treats as an individual. The billing-cycle reset did create the invoice; Stripe refused at `finalize_invoice`.

Other known facts:
- Real model TTFT via OpenRouter is ~1.3–1.9 s, so a normal live request bills as Standard under the sample contract's 1,000 ms Fast limit. The user may edit the contract live to 2,500 ms in the demo (step 1 "Extract" again); don't change the sample file unless asked.
- Dashboard has a fallback button "Subscribe with test card (no Checkout)" (`POST /api/subscribe-direct`).

## Rules

- Never print, log, commit or copy the contents of `backend/.env`. Never use a live Stripe key (the app refuses `sk_live_`).
- Keep code simple and readable; small, targeted fixes; no new frameworks.
- Keep `python -m pytest -q` green after every change; re-run `python smoke_test.py` after any Stripe/AI change.
- Stripe objects created by tests are test-mode only; that's fine.
- Ask the user before: changing billing currency or customer country, changing the sample contract, deleting data, or pushing.
- Git: work on branch `feature/live-request`; remote is `https://github.com/AswathRamanaKS/ProofSLO.git`. Commit with clear messages; push only when the user says so.
