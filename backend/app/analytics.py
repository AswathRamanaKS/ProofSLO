"""Numbers behind the dashboard charts. Read-only: everything is computed from stored decisions."""
import json

from . import db, service
from .stripe_billing import cents_per_request

DECISIONS = ("on_time", "provider_slow", "buyer_network", "disputed", "excluded", "failed_check")


def _price_minor(rules, catalog, lane):
    """Price of one request in this lane, in the currency's minor unit (paise, cents)."""
    if lane in catalog:
        return catalog[lane]["cents"]
    for item in rules["lanes"]:
        if item["name"] == lane:
            return cents_per_request(item)
    return 0


def build():
    terms = service.current_terms()
    if not terms:
        return {"has_data": False}
    rules = terms["rules"]
    from .stripe_billing import catalog as get_catalog
    catalog = get_catalog()

    rows = db.rows("SELECT rowid AS rid, * FROM decisions ORDER BY rowid")
    lanes = [lane["name"] for lane in rules["lanes"]]
    purchased = rules["purchased_lane"]

    by_decision = {d: 0 for d in DECISIONS}
    by_billed = {name: 0 for name in lanes}
    billed_minor = 0.0
    purchased_minor = 0.0
    purchased_price = _price_minor(rules, catalog, purchased)
    for r in rows:
        by_decision[r["decision"]] = by_decision.get(r["decision"], 0) + 1
        by_billed[r["billed_lane"]] = by_billed.get(r["billed_lane"], 0) + 1
        billed_minor += _price_minor(rules, catalog, r["billed_lane"])
        purchased_minor += purchased_price

    # Fast-lane limit per request, so every request can be drawn on one scale:
    # "time to first token as a multiple of the Fast limit" (1.0 = right at the Fast limit).
    lane_limits = [lane["max_ttft_ms"] for lane in rules["lanes"]]
    ratio_standard = None
    if len(lane_limits) > 1 and lane_limits[0] and lane_limits[1]:
        ratio_standard = lane_limits[1] / lane_limits[0]

    from . import baseline
    points = []
    for r in rows[-600:]:
        if r["provider_ttft"] is None:
            continue
        limits = baseline.lane_thresholds(rules, terms["baseline"], r["model"], r["prompt_tokens"], bool(r["cached"]))
        fast_limit = limits[0][1] if limits and limits[0][1] else None
        if not fast_limit:
            continue
        points.append({
            "tokens": r["prompt_tokens"], "ttft": r["provider_ttft"], "limit": fast_limit,
            "ratio": round(r["provider_ttft"] / fast_limit, 3), "decision": r["decision"], "lane": r["billed_lane"],
        })

    network = [r["network_ms"] for r in rows[-600:] if r["network_ms"] is not None]

    # One entry per batch, in the order the traffic was sent
    batches = []
    seen = {}
    for r in rows:
        b = seen.get(r["batch_id"])
        if b is None:
            b = seen[r["batch_id"]] = {"batch_id": r["batch_id"], "n": 0, "counts": {d: 0 for d in DECISIONS}}
            batches.append(b)
        b["n"] += 1
        b["counts"][r["decision"]] = b["counts"].get(r["decision"], 0) + 1
    for b in batches:
        rec = db.one("SELECT summary_json FROM reconciliation WHERE batch_id=?", (b["batch_id"],))
        s = json.loads(rec["summary_json"]) if rec else {}
        b["held_back"] = s.get("held_back", 0)
        b["flags"] = s.get("by_flag", {})
        b["matched"] = s.get("matched", b["n"])
    held_back = sum(b["held_back"] for b in batches)
    flag_totals = {}
    for b in batches:
        for k, v in b["flags"].items():
            flag_totals[k] = flag_totals.get(k, 0) + v

    settlements = [
        {"id": s["id"], "created_at": s["created_at"], "lane_counts": json.loads(s["lane_counts_json"])}
        for s in db.rows("SELECT * FROM settlements ORDER BY created_at")
    ]
    corrections = db.rows("SELECT * FROM corrections ORDER BY id")

    n = len(rows)
    return {
        "has_data": n > 0,
        "currency": rules.get("currency", "inr"),
        "purchased_lane": purchased,
        "lanes": [{"name": lane["name"], "max_ttft_ms": lane["max_ttft_ms"], "price_per_1k": lane["price_per_1k"]}
                  for lane in rules["lanes"]],
        "requests": n,
        "by_decision": by_decision,
        "by_billed_lane": by_billed,
        "billed_minor": round(billed_minor, 2),
        "purchased_minor": round(purchased_minor, 2),
        "adjustment_minor": round(purchased_minor - billed_minor, 2),
        "held_back": held_back,
        "flag_totals": flag_totals,
        "ratio_standard": ratio_standard,
        "points": points,
        "network_ms": network,
        "batches": batches,
        "settlements": settlements,
        "corrections": [{"request_id": c["request_id"], "amount_minor": c["amount_cents"], "reason": c["reason"]}
                        for c in corrections],
        "terms_hash": terms["terms_hash"],
        "baseline": terms["baseline"],
    }
