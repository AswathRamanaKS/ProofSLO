"""Fixed decision rules. Code, not AI, decides which lane a request is billed in.

Rules, in order:
1. Excluded by contract (maintenance window, customer's rate limit) -> billed in purchased lane.
2. A timing source is missing -> disputed, billed in purchased lane.
3. Clocks disagree (buyer saw the first token before the provider sent it) -> disputed.
4. Provider delivered within the purchased lane:
      buyer saw it slow  -> buyer's network, no change.
      otherwise          -> on time.
0. (after exclusions) Empty or cut-off answer confirmed by BOTH buyer and provider -> not billed;
   confirmed by only one -> disputed.
5. Provider was slower than the purchased lane:
      buyer also slow AND probes also slow -> provider slow, reprice into the delivered lane.
      otherwise                             -> disputed, billed in purchased lane.
Repricing only ever moves a request into a cheaper lane.
"""
from datetime import datetime, timezone

CLOCK_TOLERANCE_MS = 50

DECISIONS = {
    "on_time": "Delivered within the purchased lane",
    "provider_slow": "All three sources agree the provider was slow: repriced",
    "buyer_network": "Only the buyer saw it slow: buyer's network, no change",
    "disputed": "Sources disagree or data is missing: billed in purchased lane, flagged",
    "excluded": "Contract exclusion: billed in purchased lane",
    "failed_check": "Broken answer (empty, cut off or invalid JSON) confirmed by both sides: not billed",
    "resolved": "Disputed request resolved by a person",
}


def lane_for(ttft_ms, thresholds):
    """First lane whose limit the time fits in. The last lane (best effort) catches the rest."""
    for name, limit in thresholds:
        if limit is None or ttft_ms <= limit:
            return name
    return thresholds[-1][0]


def in_maintenance(ts_ms, windows):
    t = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc)
    day = t.strftime("%A").lower()
    hhmm = t.strftime("%H:%M")
    return any(w["day"] == day and w["start_utc"] <= hhmm < w["end_utc"] for w in windows)


def decide(rules, thresholds, purchased_lane, provider_ttft, buyer_ttft, probe_ttft,
           received_ms, rate_limited, provider_output_ok=True, buyer_output_ok=True):
    """Return (decision, delivered_lane, billed_lane, reason)."""
    order = [name for name, _ in thresholds]
    rank = order.index
    limits = dict(thresholds)

    if rate_limited and rules.get("exclude_rate_limited", True):
        return "excluded", None, purchased_lane, "Customer exceeded its rate limit (contract exclusion)"
    if received_ms is not None and in_maintenance(received_ms, rules.get("maintenance_windows", [])):
        return "excluded", None, purchased_lane, "Scheduled maintenance window (contract exclusion)"

    # Correctness checks (mechanical): an empty or cut-off answer, or invalid JSON where JSON was asked
    # for, is not billed, but only when the buyer's own check AND the provider's log both say it failed.
    # One side alone is a dispute, billed normally.
    if rules.get("exclude_failed_output") or rules.get("exclude_invalid_json"):
        if not provider_output_ok and not buyer_output_ok:
            return "failed_check", None, "none", (
                "Broken answer (empty, cut off or invalid JSON), confirmed by the buyer's SDK and the provider's log: "
                "not billed")
        if provider_output_ok != buyer_output_ok:
            return "disputed", None, purchased_lane, (
                "The buyer's check and the provider's log disagree about the answer: billed normally, flagged")

    if provider_ttft is None or buyer_ttft is None or probe_ttft is None:
        missing = [n for n, v in (("provider", provider_ttft), ("buyer", buyer_ttft), ("probe", probe_ttft)) if v is None]
        return "disputed", None, purchased_lane, f"Missing timing from: {', '.join(missing)}"

    if buyer_ttft + CLOCK_TOLERANCE_MS < provider_ttft:
        return "disputed", None, purchased_lane, "Buyer saw the first token before the provider sent it: clocks disagree"

    delivered = lane_for(provider_ttft, thresholds)
    buyer_lane = lane_for(buyer_ttft, thresholds)
    purchased_limit = limits[purchased_lane]

    if rank(delivered) <= rank(purchased_lane):
        if rank(buyer_lane) > rank(purchased_lane):
            return "buyer_network", delivered, purchased_lane, (
                f"Provider sent the first token in {provider_ttft} ms; the extra "
                f"{buyer_ttft - provider_ttft} ms was on the buyer's network")
        return "on_time", delivered, purchased_lane, f"First token in {provider_ttft} ms, within the {purchased_lane} lane"

    probe_slow = purchased_limit is not None and probe_ttft > _probe_limit(rules, purchased_lane)
    if rank(buyer_lane) >= rank(delivered) and probe_slow:
        return "provider_slow", delivered, delivered, (
            f"Provider took {provider_ttft} ms (limit {purchased_limit} ms); buyer and probes "
            f"confirm. Repriced from {purchased_lane} to {delivered}")
    return "disputed", delivered, purchased_lane, (
        "Provider logs show a slow request but the probes or buyer do not confirm it")


def _probe_limit(rules, lane_name):
    """Probes send reference-size prompts, so they are checked against the contract's own number."""
    for lane in rules["lanes"]:
        if lane["name"] == lane_name:
            return lane["max_ttft_ms"]
    raise KeyError(lane_name)
