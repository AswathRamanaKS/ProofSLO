import os
import tempfile

os.environ["STRIPE_SECRET_KEY"] = ""
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["OPENAI_API_KEY"] = ""
os.environ["DB_PATH"] = os.path.join(tempfile.mkdtemp(), "test.db")

from pathlib import Path  # noqa: E402

from app import baseline, reconcile, rules, simulator  # noqa: E402
from app.contract_ai import extract_rules  # noqa: E402

CONTRACT = (Path(__file__).parent.parent / "sample_contracts" / "nimbus_inference_msa.md").read_text()


def locked_rules():
    r, problems = extract_rules(CONTRACT)
    assert problems == []
    return r.model_dump()


def test_contract_extraction_quotes_every_value():
    r = locked_rules()
    assert [l["name"] for l in r["lanes"]] == ["fast", "standard", "slow"]
    assert [l["max_ttft_ms"] for l in r["lanes"]] == [1000, 3000, None]
    assert r["purchased_lane"] == "fast"
    assert r["reference_prompt_tokens"] == 2000
    assert r["maintenance_windows"][0]["day"] == "sunday"


def test_made_up_quote_is_rejected():
    from app.contract_ai import Rules, check_quotes
    r = Rules(**locked_rules())
    r.lanes[0].quote = "Fast lane: TTFT of 200 milliseconds or less."
    assert any("not found" in p for p in check_quotes(r, CONTRACT))


def test_baseline_learns_prompt_size():
    params = baseline.fit(simulator.history())
    short = baseline.expected_ms(params, "nimbus-large", 500, False)
    long = baseline.expected_ms(params, "nimbus-large", 40000, False)
    assert long > short * 3


def test_long_prompt_gets_a_longer_limit():
    r = locked_rules()
    params = baseline.fit(simulator.history())
    short = dict(baseline.lane_thresholds(r, params, "nimbus-small", 500, False))
    long = dict(baseline.lane_thresholds(r, params, "nimbus-small", 30000, False))
    assert short["fast"] == 1000          # never tighter than the contract
    assert long["fast"] > 1000


def decide(provider, buyer, probe, rate_limited=False):
    r = locked_rules()
    thresholds = [("fast", 1000), ("standard", 3000), ("slow", None)]
    return rules.decide(r, thresholds, "fast", provider, buyer, probe, 1_700_000_000_000, rate_limited)


def test_rules():
    assert decide(600, 700, 650)[0] == "on_time"
    assert decide(600, 2500, 650)[0] == "buyer_network"               # only the buyer saw it slow
    d = decide(2000, 2100, 2050)
    assert d[0] == "provider_slow" and d[2] == "standard"             # all agree: repriced
    assert decide(2000, 2100, 600)[0] == "disputed"                   # probes disagree
    assert decide(2000, None, 2000)[0] == "disputed"                  # missing source
    assert decide(2000, 1500, 2000)[0] == "disputed"                  # clocks disagree
    assert decide(5000, 5100, 5000, rate_limited=True)[2] == "fast"   # exclusion
    assert decide(5000, 5100, 5000)[2] == "slow"


def test_reconcile_flags():
    p = [{"request_id": "a", "attempt": 1}, {"request_id": "a", "attempt": 1},   # duplicate
         {"request_id": "b", "attempt": 1}, {"request_id": "b", "attempt": 2},   # retry
         {"request_id": "c", "attempt": 1}]                                       # missing on buyer
    b = [{"request_id": "a", "attempt": 1}, {"request_id": "b", "attempt": 1},
         {"request_id": "b", "attempt": 2}, {"request_id": "d", "attempt": 1}]   # missing on provider
    matched, flags, summary = reconcile.reconcile(p, b)
    assert sorted(x[0]["request_id"] for x in matched) == ["a", "b"]
    assert summary["by_flag"] == {"duplicate": 1, "retry_superseded": 1, "missing_on_buyer": 1, "missing_on_provider": 1}


def test_full_flow_in_mock_mode():
    from app import db, service
    db.init()
    db.reset_demo_data()
    service.lock_terms(CONTRACT, locked_rules())
    url = service.start_checkout("buyer@example.com")
    from app.stripe_billing import client
    session_id = url.split("mock_checkout=")[1]
    service.handle_stripe_event(client.complete_checkout(session_id))
    assert service.current_buyer()["status"] == "active"

    normal = service.run_batch(80, seed=1)
    assert normal["decision_counts"].get("provider_slow", 0) == 0
    slow_buyer = service.run_batch(40, buyer_delay_ms=2500, seed=2)
    assert slow_buyer["decision_counts"].get("buyer_network", 0) > 30
    slow_provider = service.run_batch(40, provider_delay_ms=2500, seed=3)
    assert slow_provider["decision_counts"].get("provider_slow", 0) > 30

    settled = service.settle()
    assert settled["lane_counts"]["standard"] > 0
    assert service.settle()["settlement_id"] is None                    # nothing settled twice
    assert service.invoice_preview()["total_cents"] == round(service.ledger()["total_cents"])

    invoice = service.finalize()
    assert invoice["status"] == "paid"
    correction = service.late_correction()
    assert correction["amount_cents"] > 0 and correction["credit_note"]["id"]


def test_resubscribing_starts_a_new_open_period():
    from app import db, service
    db.init()
    db.reset_demo_data()
    service.lock_terms(CONTRACT, locked_rules())
    service.subscribe_direct("buyer@example.com")
    service.run_batch(30, seed=4)
    service.settle()
    assert service.ledger()["total_cents"] > 0
    service.subscribe_direct("buyer@example.com")      # e.g. after a refused finalize
    assert service.ledger()["total_cents"] == 0           # old usage is not on the new invoice


def test_live_request_and_invoice_explanation():
    from app import db, explain, live, service
    from app.stripe_billing import catalog
    db.init()
    db.reset_demo_data()
    terms = service.lock_terms(CONTRACT, locked_rules())

    # Normal provider: simulated model answers in ~0.45 s -> on time, Fast
    sent = live.now_ms()
    chunks = list(live.provider_stream("live_a", "hello", 0))
    assert "".join(chunks).strip()
    first = sent + 470
    fast = live.buyer_report(terms, "live_a", sent, first)
    assert fast["decision"] == "on_time" and fast["billed_lane"] == "fast"

    # Slow provider: provider, buyer and probe all slow -> repriced
    sent = live.now_ms()
    list(live.provider_stream("live_b", "hello", 3500))
    slow = live.buyer_report(terms, "live_b", sent, live.now_ms())
    assert slow["decision"] == "provider_slow" and slow["billed_lane"] in ("standard", "slow")

    rows = db.rows("SELECT * FROM decisions WHERE batch_id='live'")
    result = explain.explain_invoice(rows, catalog())
    lanes = {l["lane"] for l in result["lines"]}
    assert "fast" in lanes and slow["billed_lane"] in lanes
    assert all(l["text"] for l in result["lines"])


def test_failed_output_is_not_billed_only_when_both_sides_agree():
    r = locked_rules()
    assert r["exclude_failed_output"] is True
    limits = [("fast", 1000), ("standard", 3000), ("slow", None)]

    both = rules.decide(r, limits, "fast", 500, 560, 520, None, False, provider_output_ok=False, buyer_output_ok=False)
    assert both[0] == "failed_check" and both[2] == "none"

    one_side = rules.decide(r, limits, "fast", 500, 560, 520, None, False, provider_output_ok=True, buyer_output_ok=False)
    assert one_side[0] == "disputed" and one_side[2] == "fast"

    off = dict(r, exclude_failed_output=False)
    ignored = rules.decide(off, limits, "fast", 500, 560, 520, None, False, provider_output_ok=False, buyer_output_ok=False)
    assert ignored[0] == "on_time"


def test_broken_answers_in_a_batch_are_left_off_the_bill():
    from app import db, service
    db.init()
    db.reset_demo_data()
    service.lock_terms(CONTRACT, locked_rules())
    result = service.run_batch(80, bad_output_rate=0.4, seed=3)
    failed = result["decision_counts"].get("failed_check", 0)
    assert failed > 0
    rows = db.rows("SELECT billed_lane FROM decisions WHERE decision='failed_check'")
    assert len(rows) == failed and all(r["billed_lane"] == "none" for r in rows)
    # default traffic has no broken answers, so nothing else changes
    clean = service.run_batch(40, seed=5)
    assert "failed_check" not in clean["decision_counts"]


def test_every_contract_preset_locks_with_verified_quotes():
    folder = Path(__file__).parent.parent / "sample_contracts"
    for name in ("nimbus_inference_msa.md", "voice_agent_msa.md", "document_extraction_msa.md"):
        text = (folder / name).read_text(encoding="utf-8")
        r, problems = extract_rules(text)
        assert problems == [], (name, problems)
        assert len(r.lanes) == 3 and r.lanes[-1].max_ttft_ms is None
    doc, _ = extract_rules((folder / "document_extraction_msa.md").read_text(encoding="utf-8"))
    assert doc.exclude_invalid_json and doc.purchased_lane == "priority"


def test_invalid_json_needs_both_sides():
    from app import live
    assert live.valid_json('{"a": 1}') and live.valid_json('```json\n{"a": 1}\n```')
    assert not live.valid_json("Sure! Here is the JSON: {a: 1}")
    r = {"exclude_invalid_json": True, "maintenance_windows": []}
    th = [("fast", 1000), ("standard", 3000), ("slow", None)]
    both = rules.decide(r, th, "fast", 500, 520, 510, None, False, provider_output_ok=False, buyer_output_ok=False)
    one = rules.decide(r, th, "fast", 500, 520, 510, None, False, provider_output_ok=True, buyer_output_ok=False)
    assert both[0] == "failed_check" and both[2] == "none"
    assert one[0] == "disputed" and one[2] == "fast"


def test_dispute_resolution_and_promises_and_declined_card():
    import pytest
    from app import db, service
    db.init()
    db.reset_demo_data()
    service.lock_terms(CONTRACT, locked_rules())
    service.subscribe_direct("buyer@example.com")
    service.run_batch(60, seed=5)
    db.execute("UPDATE decisions SET decision='disputed', billed_lane='fast' WHERE request_id=("
               "SELECT request_id FROM decisions ORDER BY request_id LIMIT 1)")
    target = service.disputes()[0]
    with pytest.raises(ValueError):
        service.resolve_dispute(target["request_id"], "nope")
    out = service.resolve_dispute(target["request_id"], "standard")      # not settled yet: re-billed directly
    assert out["billed_lane"] == "standard" and out["credit_note"] is None
    assert db.one("SELECT decision FROM decisions WHERE request_id=?", (target["request_id"],))["decision"] == "resolved"
    with pytest.raises(ValueError):
        service.resolve_dispute(target["request_id"], "slow")            # already resolved

    p = service.promises()
    ids = [x["id"] for x in p["promises"]]
    assert ids[0] == "speed" and "usable-answer" in ids and p["resolved"] == 1
    assert all(x["quote"] for x in p["promises"])

    assert "declined" in service.simulate_declined_card()["message"]
