"""The ProofSLO flow, step by step. The API in main.py calls these functions."""
import hashlib
import json
import time
import uuid
from datetime import datetime, timezone

from . import baseline, db, reconcile, rules as rules_mod, simulator
from .contract_ai import Rules, check_quotes
from .stripe_billing import catalog, client as stripe_client


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ------------------------------------------------------------------ terms


def current_terms():
    row = db.one("SELECT * FROM terms ORDER BY id DESC LIMIT 1")
    if not row:
        return None
    rules = json.loads(row["rules_json"])
    # Terms locked by an earlier version priced lanes as price_per_1k_usd; read them in today's shape.
    for lane in rules.get("lanes", []):
        if "price_per_1k" not in lane and "price_per_1k_usd" in lane:
            lane["price_per_1k"] = lane["price_per_1k_usd"]
            rules.setdefault("currency", "usd")
    return {"id": row["id"], "rules": rules,
            "baseline": json.loads(row["baseline_json"]), "terms_hash": row["terms_hash"],
            "locked_at": row["locked_at"], "contract_text": row["contract_text"]}


def lock_terms(contract_text: str, rules_dict: dict):
    """A person has reviewed the AI's rules. Check them again, fit the baseline, lock everything."""
    rules = Rules(**rules_dict)
    problems = check_quotes(rules, contract_text)
    if problems:
        raise ValueError("Cannot lock: " + "; ".join(problems))

    history = simulator.history()  # stands in for the provider's last 30 days of logs
    params = baseline.fit(history)
    locked = {"contract_text": contract_text, "rules": rules.model_dump(), "baseline": params}
    terms_hash = hashlib.sha256(json.dumps(locked, sort_keys=True).encode()).hexdigest()

    db.execute("INSERT INTO terms (contract_text, rules_json, baseline_json, terms_hash, locked_at) VALUES (?,?,?,?,?)",
               (contract_text, json.dumps(locked["rules"]), json.dumps(params), terms_hash, now_iso()))
    stripe_client.ensure_catalog(locked["rules"], terms_hash)
    return current_terms()


# ------------------------------------------------------------------ buyer + checkout


def current_buyer():
    return db.one("SELECT * FROM buyers ORDER BY id DESC LIMIT 1")


def start_checkout(email: str):
    terms = current_terms()
    if not terms:
        raise ValueError("Lock the contract terms first.")
    buyer_id = db.execute("INSERT INTO buyers (email, requested_lane, status) VALUES (?,?,?)",
                          (email, terms["rules"]["purchased_lane"], "checkout_started"))
    try:
        return stripe_client.create_checkout(buyer_id, email)
    except Exception:
        # Stripe refused to open Checkout: don't leave the buyer looking "started".
        db.execute("UPDATE buyers SET status='checkout_refused' WHERE id=?", (buyer_id,))
        raise


def _close_previous_subscription_usage():
    """A new subscription starts a new open period. Usage already metered to an earlier
    subscription but never invoiced is not on the new invoice, so take it out of the ledger."""
    db.execute("UPDATE decisions SET invoice_id='previous_subscription' "
               "WHERE settlement_id IS NOT NULL AND invoice_id IS NULL")


def subscribe_direct(email: str):
    """Subscribe the buyer with Stripe's test card through the API, without Checkout."""
    terms = current_terms()
    if not terms:
        raise ValueError("Lock the contract terms first.")
    buyer = current_buyer()
    if not buyer or buyer["status"] == "active":
        buyer_id = db.execute("INSERT INTO buyers (email, requested_lane, status) VALUES (?,?,?)",
                              (email, terms["rules"]["purchased_lane"], "checkout_started"))
    else:
        buyer_id = buyer["id"]
    customer_id, sub_id = stripe_client.subscribe_direct(buyer_id, email)
    _close_previous_subscription_usage()
    db.execute("UPDATE buyers SET stripe_customer_id=?, stripe_subscription_id=?, status='active' WHERE id=?",
               (customer_id, sub_id, buyer_id))
    db.execute("INSERT INTO stripe_events (id, type, received_at, summary) VALUES (?,?,?,?)",
               ("direct_" + sub_id, "subscription.created (API)", now_iso(),
                f"Buyer subscribed with test card via API, no Checkout (customer {customer_id})"))
    return current_buyer()


def handle_stripe_event(event: dict):
    """Webhook handler. Each event is processed once, even if Stripe sends it again."""
    event_id, etype = event["id"], event["type"]
    if db.one("SELECT id FROM stripe_events WHERE id = ?", (event_id,)):
        return "duplicate"
    obj = event["data"]["object"]
    summary = etype

    if etype == "checkout.session.completed":
        buyer_id = int(obj.get("client_reference_id") or 0)
        _close_previous_subscription_usage()
        db.execute("UPDATE buyers SET stripe_customer_id=?, stripe_subscription_id=?, status='active' WHERE id=?",
                   (obj.get("customer"), obj.get("subscription"), buyer_id))
        summary = f"Buyer subscribed (customer {obj.get('customer')})"
    elif etype in ("invoice.finalized", "invoice.paid", "invoice.payment_failed", "invoice.created"):
        summary = f"{etype}: {obj.get('id')} total {obj.get('total')} {obj.get('currency')}"
        if etype == "invoice.payment_failed":
            db.execute("UPDATE buyers SET status='payment_failed' WHERE stripe_customer_id=?", (obj.get("customer"),))
        if etype == "invoice.paid":
            db.execute("UPDATE buyers SET status='active' WHERE stripe_customer_id=?", (obj.get("customer"),))
            last = db.get_setting("last_invoice")
            if last and last.get("id") == obj.get("id"):
                last.update({"status": "paid", "amount_paid_cents": obj.get("amount_paid"), "requires_action": False})
                db.set_setting("last_invoice", last)
    elif etype == "credit_note.created":
        summary = f"Credit note {obj.get('id')} for {obj.get('amount')} on {obj.get('invoice')}"
    elif etype == "customer.subscription.deleted":
        db.execute("UPDATE buyers SET status='cancelled' WHERE stripe_subscription_id=?", (obj.get("id"),))

    db.execute("INSERT INTO stripe_events (id, type, received_at, summary) VALUES (?,?,?,?)",
               (event_id, etype, now_iso(), summary))
    return "ok"


# ------------------------------------------------------------------ traffic + decisions


def run_batch(n=60, buyer_delay_ms=0, provider_delay_ms=0, seed=None, bad_output_rate=0.0):
    terms = current_terms()
    if not terms:
        raise ValueError("Lock the contract terms first.")
    buyer = current_buyer()
    purchased = terms["rules"]["purchased_lane"]

    batch_id, prov, buy, probes = simulator.generate_batch(n, buyer_delay_ms, provider_delay_ms, seed=seed,
                                                                 bad_output_rate=bad_output_rate)
    db.execute_many(
        "INSERT INTO provider_records (request_id, attempt, received_ms, first_token_ms, model, prompt_tokens, cached, rate_limited, batch_id, output_ok) "
        "VALUES (:request_id,:attempt,:received_ms,:first_token_ms,:model,:prompt_tokens,:cached,:rate_limited,:batch_id,:output_ok)", prov)
    db.execute_many("INSERT INTO buyer_records (request_id, attempt, sent_ms, first_token_ms, batch_id, output_ok) "
                    "VALUES (:request_id,:attempt,:sent_ms,:first_token_ms,:batch_id,:output_ok)", buy)
    db.execute_many("INSERT INTO probe_samples (ts_ms, region, ttft_ms, batch_id) VALUES (:ts_ms,:region,:ttft_ms,:batch_id)", probes)

    matched, flags, summary = reconcile.reconcile(prov, buy)
    summary["flags"] = flags[:50]
    db.execute("INSERT OR REPLACE INTO reconciliation (batch_id, summary_json) VALUES (?,?)", (batch_id, json.dumps(summary)))

    rows = []
    for p, b in matched:
        provider_ttft = p["first_token_ms"] - p["received_ms"]
        buyer_ttft = b["first_token_ms"] - b["sent_ms"]
        probe_ttft = simulator.probe_near(probes, p["received_ms"])
        expected = baseline.expected_ms(terms["baseline"], p["model"], p["prompt_tokens"], p["cached"])
        thresholds = baseline.lane_thresholds(terms["rules"], terms["baseline"], p["model"], p["prompt_tokens"], p["cached"])
        decision, delivered, billed, reason = rules_mod.decide(
            terms["rules"], thresholds, purchased, provider_ttft, buyer_ttft, probe_ttft,
            p["received_ms"], bool(p["rate_limited"]),
            provider_output_ok=bool(p.get("output_ok", 1)), buyer_output_ok=bool(b.get("output_ok", 1)))
        rows.append({
            "request_id": p["request_id"], "attempt": p["attempt"], "batch_id": batch_id,
            "model": p["model"], "prompt_tokens": p["prompt_tokens"], "cached": p["cached"],
            "expected_ms": expected, "provider_ttft": provider_ttft, "buyer_ttft": buyer_ttft,
            "probe_ttft": probe_ttft, "network_ms": buyer_ttft - provider_ttft,
            "requested_lane": purchased, "delivered_lane": delivered, "billed_lane": billed,
            "decision": decision, "reason": reason,
        })
    db.execute_many(
        "INSERT OR REPLACE INTO decisions (request_id, attempt, batch_id, model, prompt_tokens, cached, expected_ms, "
        "provider_ttft, buyer_ttft, probe_ttft, network_ms, requested_lane, delivered_lane, billed_lane, decision, reason) "
        "VALUES (:request_id,:attempt,:batch_id,:model,:prompt_tokens,:cached,:expected_ms,:provider_ttft,:buyer_ttft,"
        ":probe_ttft,:network_ms,:requested_lane,:delivered_lane,:billed_lane,:decision,:reason)", rows)

    counts = {}
    for r in rows:
        counts[r["decision"]] = counts.get(r["decision"], 0) + 1
    return {"batch_id": batch_id, "reconciliation": summary, "decision_counts": counts,
            "buyer_active": bool(buyer and buyer["status"] == "active")}


# ------------------------------------------------------------------ billing


def _require_active_buyer():
    buyer = current_buyer()
    if not buyer or not buyer["stripe_subscription_id"]:
        raise ValueError("The buyer has not subscribed through Checkout yet.")
    return buyer


def settle():
    """Send verified, not-yet-billed usage to Stripe: one meter event per lane."""
    buyer = _require_active_buyer()
    pending = db.rows("SELECT billed_lane, COUNT(*) AS n FROM decisions WHERE settlement_id IS NULL AND billed_lane != 'none' GROUP BY billed_lane")
    lane_counts = {r["billed_lane"]: r["n"] for r in pending}
    if not lane_counts:
        return {"settlement_id": None, "lane_counts": {}, "message": "Nothing new to settle."}
    settlement_id = "set_" + uuid.uuid4().hex[:10]
    stripe_client.record_usage(settlement_id, lane_counts, buyer["stripe_customer_id"])
    db.execute("UPDATE decisions SET settlement_id=? WHERE settlement_id IS NULL", (settlement_id,))
    db.execute("INSERT INTO settlements (id, created_at, lane_counts_json) VALUES (?,?,?)",
               (settlement_id, now_iso(), json.dumps(lane_counts)))
    return {"settlement_id": settlement_id, "lane_counts": lane_counts}


def ledger():
    """What ProofSLO expects the open invoice to contain (settled, not yet invoiced)."""
    cat = catalog()
    rows = db.rows("SELECT billed_lane, COUNT(*) AS n FROM decisions WHERE settlement_id IS NOT NULL AND invoice_id IS NULL AND billed_lane != 'none' "
                   "GROUP BY billed_lane")
    lines = [{"lane": r["billed_lane"], "quantity": r["n"],
              "amount_cents": round(r["n"] * cat.get(r["billed_lane"], {}).get("cents", 0), 2)} for r in rows]
    return {"lines": lines, "total_cents": round(sum(l["amount_cents"] for l in lines), 2)}


def invoice_preview():
    buyer = _require_active_buyer()
    return stripe_client.invoice_preview(buyer["stripe_subscription_id"])


def _wait_for_stripe_usage(subscription_id, expected_cents, timeout_s=120):
    """Stripe processes meter events asynchronously. Closing the invoice before they land would
    bill too little, so wait until Stripe's preview equals the ProofSLO ledger."""
    if expected_cents <= 0:
        return
    deadline = time.time() + timeout_s
    total = None
    while time.time() < deadline:
        total = stripe_client.invoice_preview(subscription_id)["total_cents"]
        if total is not None and round(total) == round(expected_cents):
            return
        time.sleep(4)
    raise ValueError(f"Stripe is still processing the usage (it shows {total}, the ledger says {round(expected_cents)}). "
                     "Wait a moment and try again.")


def finalize():
    buyer = _require_active_buyer()
    sub_id = buyer["stripe_subscription_id"]
    invoice = stripe_client.open_invoice(sub_id)  # already invoiced and waiting for approval: adopt it
    if invoice is None:
        _wait_for_stripe_usage(sub_id, ledger()["total_cents"])
        invoice = stripe_client.finalize_and_charge(sub_id)
    db.execute("UPDATE decisions SET invoice_id=? WHERE settlement_id IS NOT NULL AND invoice_id IS NULL", (invoice["id"],))
    db.set_setting("last_invoice", invoice)
    return invoice


def late_correction():
    """Late buyer-SDK and probe data arrive for a request on the final invoice. The same fixed
    rules run again; if the request should have been in a cheaper lane, a credit note settles it."""
    invoice = db.get_setting("last_invoice")
    if not invoice:
        raise ValueError("Finalize an invoice first.")
    terms = current_terms()
    target = db.one("SELECT * FROM decisions WHERE invoice_id=? AND decision='on_time' ORDER BY request_id LIMIT 1",
                    (invoice["id"],))
    if not target:
        raise ValueError("No on-time request on the last invoice to correct.")

    # The corrected logs: the provider's late-flushed log shows a 4.2 s first token,
    # confirmed by the buyer SDK and a probe that ran at the same moment.
    provider_ttft = target["expected_ms"] + 4200
    buyer_ttft = provider_ttft + 90
    probe_ttft = 4400
    thresholds = baseline.lane_thresholds(terms["rules"], terms["baseline"], target["model"],
                                          target["prompt_tokens"], target["cached"])
    decision, delivered, billed, reason = rules_mod.decide(
        terms["rules"], thresholds, target["requested_lane"], provider_ttft, buyer_ttft, probe_ttft, None, False)

    cat = catalog()
    diff = cat[target["billed_lane"]]["cents"] - cat[billed]["cents"]
    if diff <= 0:
        return {"message": "Rules confirm the original lane; no correction needed.", "decision": decision}

    description = f"Speed settlement for {target['request_id']}: {target['billed_lane']} → {billed} (verified late)"
    note = stripe_client.credit_note(invoice["id"], diff, description)
    db.execute("UPDATE decisions SET provider_ttft=?, buyer_ttft=?, probe_ttft=?, network_ms=?, delivered_lane=?, "
               "billed_lane=?, decision=?, reason=? WHERE request_id=?",
               (provider_ttft, buyer_ttft, probe_ttft, buyer_ttft - provider_ttft, delivered, billed, decision,
                "Late correction: " + reason, target["request_id"]))
    db.execute("INSERT INTO corrections (request_id, invoice_id, credit_note_id, amount_cents, reason, created_at) "
               "VALUES (?,?,?,?,?,?)", (target["request_id"], invoice["id"], note["id"], diff, reason, now_iso()))
    return {"request_id": target["request_id"], "from_lane": target["billed_lane"], "to_lane": billed,
            "amount_cents": diff, "credit_note": note, "reason": reason}


# ------------------------------------------------------------------ disputes: a person decides


def disputes():
    """Requests the rules could not decide (sources disagree or one is missing), plus resolved ones."""
    return db.rows("SELECT request_id, batch_id, model, provider_ttft, buyer_ttft, probe_ttft, requested_lane, "
                   "billed_lane, decision, reason, settlement_id, invoice_id FROM decisions "
                   "WHERE decision IN ('disputed', 'resolved') ORDER BY decision, request_id LIMIT 200")


def resolve_dispute(request_id: str, lane: str):
    """A person reviews a disputed request and picks the lane to bill. Money only moves down:
    before settlement the row is simply re-billed; after the invoice, a credit note settles it."""
    row = db.one("SELECT * FROM decisions WHERE request_id=?", (request_id,))
    if not row or row["decision"] != "disputed":
        raise ValueError("That request is not an open dispute.")
    cat = catalog()
    if lane not in cat:
        raise ValueError(f"Unknown lane '{lane}'.")
    diff = cat[row["billed_lane"]]["cents"] - cat[lane]["cents"]
    if diff < 0:
        raise ValueError("A dispute can only lower the price, never raise it.")
    reason = f"Resolved by a person: billed as {lane} (was {row['billed_lane']})"
    note = None
    invoice = db.get_setting("last_invoice")
    if diff > 0 and row["settlement_id"] and not row["invoice_id"]:
        raise ValueError("This request's usage is already on the open Stripe period. Charge the invoice first; "
                         "the resolution then becomes a credit note.")
    if diff > 0 and row["invoice_id"] and invoice and row["invoice_id"] == invoice["id"]:
        note = stripe_client.credit_note(invoice["id"], diff, f"Dispute resolved for {request_id}: "
                                         f"{row['billed_lane']} → {lane}")
        db.execute("INSERT INTO corrections (request_id, invoice_id, credit_note_id, amount_cents, reason, created_at) "
                   "VALUES (?,?,?,?,?,?)", (request_id, invoice["id"], note["id"], diff, reason, now_iso()))
    elif diff > 0 and row["invoice_id"]:
        raise ValueError("That request is on an older invoice; resolve it in Stripe directly.")
    db.execute("UPDATE decisions SET billed_lane=?, decision='resolved', reason=? WHERE request_id=?",
               (lane, reason, request_id))
    return {"request_id": request_id, "billed_lane": lane, "amount_cents": diff, "credit_note": note}


# ------------------------------------------------------------------ failure test (the Stripe guide asks for one)


def simulate_declined_card():
    """Try Stripe's always-declined test card on the buyer. Stripe refuses it for real; the app records
    the failure and keeps the buyer's working card, so the demo carries on."""
    buyer = _require_active_buyer()
    outcome = stripe_client.try_declined_card(buyer["stripe_customer_id"])
    db.execute("INSERT INTO stripe_events (id, type, received_at, summary) VALUES (?,?,?,?)",
               ("decline_" + uuid.uuid4().hex[:10], "payment_failed (test card)", now_iso(), outcome))
    return {"message": outcome}


# ------------------------------------------------------------------ promises (compliance view)


def promises():
    """Each promise in the locked contract, the fixed check that tests it, what happens when it is
    broken, and its status from the decisions so far. Code decides every status; nothing here is AI."""
    terms = current_terms()
    if not terms:
        return {"promises": [], "requests": 0}
    r = terms["rules"]
    counts = {row["decision"]: row["n"] for row in db.rows("SELECT decision, COUNT(*) AS n FROM decisions GROUP BY decision")}
    total = sum(counts.values())

    def status(kept, broken, disputed):
        if kept + broken + disputed == 0:
            return "Not tested yet"
        if broken:
            return "Broken"
        return "Disputed" if disputed else "Kept"

    purchased = next((l for l in r["lanes"] if l["name"] == r["purchased_lane"]), r["lanes"][0])
    limit = "best effort" if purchased.get("max_ttft_ms") is None else f"{purchased['max_ttft_ms']} ms"
    speed = {"kept": counts.get("on_time", 0) + counts.get("buyer_network", 0),
             "broken": counts.get("provider_slow", 0), "disputed": counts.get("disputed", 0)}
    out = [{
        "id": "speed", "promise": f"{purchased['name'].title()} lane: first token within {limit}",
        "quote": purchased["quote"], "check": "latency.first_token@v1",
        "consequence": "Reprice to the lane actually delivered", **speed,
        "status": status(**speed),
    }]
    answer_checks, answer_quotes = [], []
    if r.get("exclude_failed_output"):
        answer_checks.append("output.not_empty_not_cut@v1")
        answer_quotes.append(r.get("quotes", {}).get("exclude_failed_output", ""))
    if r.get("exclude_invalid_json"):
        answer_checks.append("output.valid_json@v1")
        answer_quotes.append(r.get("quotes", {}).get("exclude_invalid_json", ""))
    if answer_checks:
        broken = counts.get("failed_check", 0)
        kept = total - broken - counts.get("excluded", 0)
        ans = {"kept": max(kept, 0), "broken": broken, "disputed": 0}
        out.append({
            "id": "usable-answer", "promise": "Usable answer" + (" (valid JSON when asked)" if r.get("exclude_invalid_json") else ""),
            "quote": " / ".join(q for q in answer_quotes if q), "check": ", ".join(answer_checks),
            "consequence": "Not billed", **ans, "status": status(**ans),
        })
    exclusions = [
        ("maintenance", f"Maintenance window: {w['day']} {w['start_utc']}-{w['end_utc']} UTC", w["quote"])
        for w in r.get("maintenance_windows", [])
    ]
    if r.get("exclude_rate_limited"):
        exclusions.append(("rate-limit", "Customer's rate limit is not the provider's fault", r.get("quotes", {}).get("exclude_rate_limited", "")))
    if r.get("exclude_buyer_network"):
        exclusions.append(("buyer-network", "Customer's own network is not the provider's fault", r.get("quotes", {}).get("exclude_buyer_network", "")))
    by_reason = {"maintenance": "%maintenance%", "rate-limit": "%rate limit%"}
    for key, text, quote in exclusions:
        if key == "buyer-network":
            applied = counts.get("buyer_network", 0)
        else:
            applied = db.rows("SELECT COUNT(*) AS n FROM decisions WHERE decision = 'excluded' AND reason LIKE ?",
                              (by_reason[key],))[0]["n"]
        out.append({"id": key, "promise": text, "quote": quote, "check": "exclusion@v1",
                    "consequence": "Billed in the purchased lane; does not count against the provider",
                    "kept": applied, "broken": 0, "disputed": 0, "status": "Applied" if applied else "Not used yet"})
    return {"promises": out, "requests": total, "terms_hash": terms["terms_hash"],
            "resolved": counts.get("resolved", 0), "open_disputes": counts.get("disputed", 0)}
