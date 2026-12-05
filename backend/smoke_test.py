"""ProofSLO A-Z smoke test against the REAL Stripe sandbox and the REAL AI model.

Run from the backend folder, with your keys in backend/.env:

    python smoke_test.py

It uses its own database file (smoke_test.db), so your demo data is untouched.
It creates test-mode objects in Stripe (a product, prices, a customer, a
subscription, an invoice, a credit note). Nothing here can touch live mode:
the app refuses live keys.

Optional: if the backend is running on port 8000, it also checks the HTTP API
and the webhook endpoint. Pass --no-http to skip that.
"""
import os
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ["DB_PATH"] = str(HERE / "smoke_test.db")  # must be set before importing the app
if (HERE / "smoke_test.db").exists():
    (HERE / "smoke_test.db").unlink()

from app import config, db, explain, live, service  # noqa: E402
from app.contract_ai import extract_rules  # noqa: E402
from app.stripe_billing import catalog, client as stripe_client  # noqa: E402

RESULTS = []


def step(name):
    def wrap(fn):
        def run(*args, **kwargs):
            started = time.time()
            try:
                note = fn(*args, **kwargs)
                RESULTS.append(("PASS", name, note or "", time.time() - started))
                print(f"PASS  {name}  {note or ''}")
                return True
            except SkipStep as skip:
                RESULTS.append(("SKIP", name, str(skip), time.time() - started))
                print(f"SKIP  {name}  {skip}")
                return False
            except Exception as exc:
                RESULTS.append(("FAIL", name, f"{exc.__class__.__name__}: {exc}", time.time() - started))
                print(f"FAIL  {name}  {exc.__class__.__name__}: {exc}")
                traceback.print_exc(limit=3)
                return False
        return run
    return wrap


class SkipStep(Exception):
    pass


def check(condition, message):
    if not condition:
        raise AssertionError(message)


STATE = {}
CONTRACT = (HERE / "sample_contracts" / "nimbus_inference_msa.md").read_text()


# ------------------------------------------------------------------ A. configuration

@step("A1 Stripe key is a sandbox key")
def a1():
    check(config.STRIPE_MODE == "sandbox", "STRIPE_SECRET_KEY is empty, so the app is in offline mock mode")
    check(config.STRIPE_SECRET_KEY.startswith(("sk_test_", "rk_test_")), "key is not a test key")
    return config.STRIPE_SECRET_KEY[:8] + "…"


@step("A2 AI key is set")
def a2():
    check(bool(config.llm_key()), f"no key for LLM_PROVIDER={config.LLM_PROVIDER}")
    via = f" via {config.OPENAI_BASE_URL}" if config.LLM_PROVIDER == "openai" and config.OPENAI_BASE_URL else ""
    return f"{config.LLM_PROVIDER} / {config.LLM_MODEL or 'default model'}{via}"


@step("A3 Webhook secret is set")
def a3():
    check(config.STRIPE_WEBHOOK_SECRET.startswith("whsec_"), "STRIPE_WEBHOOK_SECRET missing (needed for real webhooks)")


@step("A4 Stripe API reachable with this key")
def a4():
    import stripe
    acct = stripe.Account.retrieve()
    return f"account {acct.id}, country {getattr(acct, 'country', '?')}"


# ------------------------------------------------------------------ B. AI contract reading

@step("B1 AI extracts the sample contract with every quote verified")
def b1():
    rules, problems = extract_rules(CONTRACT)
    check(not problems, "problems: " + "; ".join(problems))
    STATE["rules"] = rules.model_dump()
    lanes = ", ".join(f"{l.name}≤{l.max_ttft_ms or '∞'}ms {rules.currency.upper()} {l.price_per_1k}/1k" for l in rules.lanes)
    return f"by {rules.extracted_by}: {lanes}; purchased {rules.purchased_lane}"


@step("B2 AI extraction matches the contract's numbers")
def b2():
    r = STATE["rules"]
    limits = [l["max_ttft_ms"] for l in r["lanes"]]
    prices = [l["price_per_1k"] for l in r["lanes"]]
    check(limits == [1000, 3000, None], f"limits {limits}")
    check(prices == [4000.0, 2400.0, 800.0], f"prices {prices}")
    check(r.get("currency") == "inr", f"currency {r.get('currency')}")
    check(r["purchased_lane"] == "fast", f"purchased {r['purchased_lane']}")
    check(r["reference_prompt_tokens"] == 2000, f"reference {r['reference_prompt_tokens']}")
    check(any(w["day"] == "sunday" for w in r["maintenance_windows"]), "maintenance window missing")


@step("B3 An edited contract is read again (limit 1,000 → 800 ms)")
def b3():
    edited = CONTRACT.replace("1,000 milliseconds", "800 milliseconds")
    rules, problems = extract_rules(edited)
    check(not problems, "problems: " + "; ".join(problems))
    check(rules.lanes[0].max_ttft_ms == 800, f"got {rules.lanes[0].max_ttft_ms}")


@step("B4 An invented quote blocks locking")
def b4():
    bad = dict(STATE["rules"])
    bad["lanes"] = [dict(l) for l in bad["lanes"]]
    bad["lanes"][0]["quote"] = "Fast lane: TTFT of 10 milliseconds or less."
    try:
        service.lock_terms(CONTRACT, bad)
    except ValueError as exc:
        return str(exc)[:80]
    raise AssertionError("lock accepted an invented quote")


# ------------------------------------------------------------------ C. lock + Stripe catalog

@step("C1 Lock terms: baseline fitted, hash created, Stripe product/meters/prices created")
def c1():
    db.init()
    terms = service.lock_terms(CONTRACT, STATE["rules"])
    STATE["terms"] = terms
    cat = catalog()
    check(set(cat) == {"fast", "standard", "slow"}, f"catalog lanes {list(cat)}")
    return f"hash {terms['terms_hash'][:12]}…, baseline models {list(terms['baseline'])}"


@step("C2 Stripe objects exist and are wired correctly")
def c2():
    import stripe
    for lane, item in catalog().items():
        price = stripe.Price.retrieve(item["price_id"])
        meter = stripe.billing.Meter.retrieve(item["meter_id"])
        check(price.recurring.usage_type == "metered", f"{lane} price not metered")
        check(price.recurring.meter == meter.id, f"{lane} price not tied to its meter")
        check(meter.status == "active", f"{lane} meter not active")
        check(meter.event_name == item["event_name"], f"{lane} meter event name")
    return ", ".join(f"{k}={v['price_id']}" for k, v in catalog().items())


@step("C3 Locking the same terms again reuses the Stripe catalog")
def c3():
    before = catalog()
    service.lock_terms(CONTRACT, STATE["rules"])
    check(catalog() == before, "catalog changed on identical terms")


# ------------------------------------------------------------------ D. checkout + subscription

@step("D1 Checkout session created")
def d1():
    try:
        url = service.start_checkout("smoke-test@example.com")
    except Exception as exc:
        if "india" in str(exc).lower():
            raise AssertionError("Stripe blocks Checkout: this account is registered as an individual. Use the "
                                 "organizers' test account or set the business type to sole proprietorship. "
                                 "The dashboard's 'Subscribe with test card (no Checkout)' button works meanwhile.")
        raise
    check(url.startswith("https://checkout.stripe.com/"), f"unexpected URL {url[:60]}")
    STATE["checkout_url"] = url
    return url[:60] + "…"


@step("D2 Buyer subscribes with the test card (app's no-Checkout path)")
def d2():
    buyer = service.subscribe_direct("smoke-test@example.com")
    check(buyer["status"] == "active", f"buyer status {buyer['status']}")
    event = {"id": f"evt_smoke_{int(time.time())}", "type": "invoice.paid",
             "data": {"object": {"id": "in_smoke", "customer": buyer["stripe_customer_id"], "total": 0, "currency": "inr"}}}
    service.handle_stripe_event(event)
    check(service.handle_stripe_event(event) == "duplicate", "webhook event processed twice")
    return f"customer {buyer['stripe_customer_id']}, subscription {buyer['stripe_subscription_id']}"


# ------------------------------------------------------------------ E. traffic + rules

@step("E1 Normal traffic: no repricing")
def e1():
    out = service.run_batch(60, seed=11)
    c = out["decision_counts"]
    check(c.get("provider_slow", 0) == 0, f"unexpected repricing {c}")
    check(c.get("on_time", 0) > 45, f"too few on time {c}")
    STATE["batch_normal"] = out["batch_id"]
    return f"{c}; ProofMeter held back {out['reconciliation']['held_back']}"


@step("E2 Slow buyer network: no change to the bill")
def e2():
    out = service.run_batch(40, buyer_delay_ms=2500, seed=12)
    c = out["decision_counts"]
    check(c.get("buyer_network", 0) > 30 and c.get("provider_slow", 0) == 0, f"{c}")
    return str(c)


@step("E3 Slow provider: repriced into slower lanes")
def e3():
    out = service.run_batch(40, provider_delay_ms=3500, seed=13)
    c = out["decision_counts"]
    check(c.get("provider_slow", 0) > 30, f"{c}")
    STATE["batch_slow"] = out["batch_id"]
    return str(c)


@step("E4 AI explains the slow batch")
def e4():
    out = explain.explain_batch(db.rows("SELECT * FROM decisions WHERE batch_id=?", (STATE["batch_slow"],)))
    check(out["text"] and not out["by"].startswith("template"), f"fell back: {out['by']}")
    return out["text"][:120] + "…"


# ------------------------------------------------------------------ F. live request

def _live(request_id, delay):
    sent = live.now_ms()
    first = None
    text = ""
    for chunk in live.provider_stream(request_id, "In one sentence, what is time to first token?", delay):
        if first is None and chunk.strip():
            first = live.now_ms()
        text += chunk
    return live.buyer_report(STATE["terms"], request_id, sent, first), text


@step("F1 Live request to the real model (normal provider)")
def f1():
    row, text = _live(f"live_smoke_{int(time.time())}_a", 0)
    check(row["model"] != "simulated-model", "simulated model used: AI key not picked up")
    check(text.strip() and "model error" not in text, f"bad answer: {text[:80]}")
    check(row["decision"] in ("on_time", "provider_slow", "disputed"), row["decision"])
    note = (f"{row['decision']} → billed {row['billed_lane']}; provider {row['provider_ttft']} ms, "
            f"buyer {row['buyer_ttft']} ms, probe {row['probe_ttft']} ms")
    if row["billed_lane"] != "fast":
        note += "  [NOTE: the real model missed the 1,000 ms Fast limit; consider raising it for the demo]"
    return note


@step("F2 Live request with the provider slowed by 3.5 s is repriced")
def f2():
    row, _ = _live(f"live_smoke_{int(time.time())}_b", 3500)
    check(row["decision"] == "provider_slow", f"{row['decision']}: {row['reason']}")
    return f"billed {row['billed_lane']}; provider {row['provider_ttft']} ms, probe {row['probe_ttft']} ms"


# ------------------------------------------------------------------ G. billing

@step("G1 Settle verified usage to Stripe meters")
def g1():
    out = service.settle()
    check(out["settlement_id"], "nothing settled")
    STATE["settled"] = out["lane_counts"]
    check(service.settle()["settlement_id"] is None, "second settle sent usage again")
    return str(out["lane_counts"])


@step("G2 Stripe invoice preview matches the ProofSLO ledger (waits up to 90 s)")
def g2():
    ledger = service.ledger()
    want = {l["lane"]: l["quantity"] for l in ledger["lines"]}
    got = {}
    for _ in range(18):
        preview = service.invoice_preview()
        got = {l["lane"]: l["quantity"] for l in preview["lines"] if l["quantity"]}
        if got == want:
            return f"lanes {got}, Stripe total {preview['total_cents']} cents vs ledger {ledger['total_cents']}"
        time.sleep(5)
    raise AssertionError(f"preview {got} != ledger {want} after 90 s")


@step("G3 AI explains the open bill to the buyer")
def g3():
    rows = db.rows("SELECT * FROM decisions WHERE settlement_id IS NOT NULL AND invoice_id IS NULL")
    out = explain.explain_invoice(rows, catalog())
    check(out["lines"] and not out["by"].startswith("template"), f"fell back: {out['by']}")
    return out["lines"][0]["text"][:120] + "…"


@step("G4 Finalize the invoice and charge the test card")
def g4():
    inv = service.finalize()
    STATE["invoice"] = inv
    check(inv["total_cents"] and inv["total_cents"] > 0, f"total {inv['total_cents']}")
    if inv["status"] == "paid":
        return f"{inv['id']} paid {inv['amount_paid_cents']} paise"
    # Indian account, no saved card: finalized and waiting for the buyer on Stripe's hosted page.
    check(inv["status"] == "open" and inv.get("requires_action") and inv.get("hosted_invoice_url"),
          f"invoice status {inv['status']}")
    return f"{inv['id']} finalized, {inv['amount_due_cents']} paise awaiting the buyer's approval on {inv['hosted_invoice_url'][:45]}…"


@step("G5 Late correction issues a credit note on the final invoice")
def g5():
    out = service.late_correction()
    check(out.get("credit_note", {}).get("id", "").startswith("cn_"), f"{out}")
    return f"{out['request_id'][-6:]} {out['from_lane']}→{out['to_lane']}, credit {out['amount_cents']} cents, {out['credit_note']['id']}"


# ------------------------------------------------------------------ H. HTTP API (optional)

@step("H1 Backend HTTP API answers on port 8000")
def h1():
    if "--no-http" in sys.argv:
        raise SkipStep("--no-http")
    import httpx
    try:
        r = httpx.get("http://127.0.0.1:8000/api/state", timeout=5)
    except Exception:
        raise SkipStep("backend not running on 127.0.0.1:8000")
    check(r.status_code == 200, f"status {r.status_code}")
    body = r.json()
    return f"stripe_mode={body['stripe_mode']}, llm={body['llm']}"


@step("H2 Webhook endpoint rejects an unsigned request")
def h2():
    if "--no-http" in sys.argv:
        raise SkipStep("--no-http")
    import httpx
    try:
        r = httpx.post("http://127.0.0.1:8000/api/stripe/webhook", content=b"{}", headers={"stripe-signature": "bad"}, timeout=5)
    except Exception:
        raise SkipStep("backend not running on 127.0.0.1:8000")
    check(r.status_code == 400, f"expected 400, got {r.status_code}")


def main():
    print(f"ProofSLO smoke test · Stripe {config.STRIPE_MODE} · AI {config.LLM_PROVIDER if config.llm_key() else 'none'}\n")
    db.init()
    order = [a1, a2, a3, a4, b1, b2, b3, b4, c1, c2, c3, d1, d2, e1, e2, e3, e4, f1, f2, g1, g2, g3, g4, g5, h1, h2]
    blockers = {a1, a4, b1, c1, d2}
    for fn in order:
        ok = fn()
        if not ok and fn in blockers:
            print("\nStopping: later steps depend on this one.")
            break
    passed = sum(1 for r in RESULTS if r[0] == "PASS")
    failed = [r for r in RESULTS if r[0] == "FAIL"]
    print(f"\n{passed} passed, {len(failed)} failed, {sum(1 for r in RESULTS if r[0] == 'SKIP')} skipped "
          f"of {len(order)} steps")
    for r in failed:
        print(f"  FAIL {r[1]}: {r[2]}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
