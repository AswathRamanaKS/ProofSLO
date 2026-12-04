"""Simulated traffic for the demo: a provider, a buyer and ProofSLO probes.

Everything here stands in for real systems:
- provider records = what the provider's server logs
- buyer records    = what the buyer's SDK logs
- probe samples    = what ProofSLO's independent probes measure
Two switches slow things down: the buyer's network, or the provider itself.
"""
import random
import time
import uuid

# The "true" speed of each model in this simulated world (unknown to the billing code).
TRUE_MODELS = {
    "nimbus-small": {"a": 220, "b": 45, "c": -90},
    "nimbus-large": {"a": 520, "b": 110, "c": -200},
}
PROBE_REGIONS = ["us-east", "eu-west", "ap-south"]


def _true_ttft(model, prompt_tokens, cached, rng):
    m = TRUE_MODELS[model]
    base = m["a"] + m["b"] * prompt_tokens / 1000 + (m["c"] if cached else 0)
    return max(60, base * rng.uniform(0.85, 1.15))


def _prompt_tokens(rng):
    # Mostly short prompts, some very long ones.
    return int(min(60000, max(50, rng.lognormvariate(7.2, 1.1))))


def history(n=600, seed=7):
    """Past normal traffic, used to fit the latency baseline when the contract is locked."""
    rng = random.Random(seed)
    out = []
    for _ in range(n):
        model = rng.choice(list(TRUE_MODELS))
        tokens = _prompt_tokens(rng)
        cached = rng.random() < 0.3
        out.append({"model": model, "prompt_tokens": tokens, "cached": cached,
                    "ttft_ms": round(_true_ttft(model, tokens, cached, rng))})
    return out


def generate_batch(n, buyer_delay_ms=0, provider_delay_ms=0, anomalies=True, seed=None, start_ms=None,
                   bad_output_rate=0.0):
    """Return (batch_id, provider_records, buyer_records, probe_samples)."""
    rng = random.Random(seed)
    batch_id = "b_" + uuid.uuid4().hex[:8]
    now = start_ms or int(time.time() * 1000)
    provider, buyer, probes = [], [], []

    for i in range(n):
        rid = f"req_{batch_id[2:]}_{i:04d}"
        model = rng.choice(list(TRUE_MODELS))
        tokens = _prompt_tokens(rng)
        cached = rng.random() < 0.3
        sent = now + i * 400
        rate_limited = anomalies and rng.random() < 0.02
        # Correctness: some answers come back empty or cut off. Extra random draws happen only when asked,
        # so seeded batches without bad answers stay identical.
        bad = bad_output_rate > 0 and rng.random() < bad_output_rate
        mismatch = bad_output_rate > 0 and not bad and rng.random() < 0.02  # only the buyer's check fails

        attempts = [1]
        if anomalies and rng.random() < 0.04:
            attempts = [1, 2]  # first attempt timed out and the client retried

        for attempt in attempts:
            network_ms = rng.randint(40, 120) + buyer_delay_ms
            ttft = round(_true_ttft(model, tokens, cached, rng) + provider_delay_ms)
            received = sent + network_ms // 2
            prow = {"request_id": rid, "attempt": attempt, "received_ms": received,
                    "first_token_ms": received + ttft, "model": model, "prompt_tokens": tokens,
                    "cached": int(cached), "rate_limited": int(rate_limited), "batch_id": batch_id,
                    "output_ok": 0 if bad else 1}
            brow = {"request_id": rid, "attempt": attempt, "sent_ms": sent,
                    "first_token_ms": received + ttft + network_ms - network_ms // 2,
                    "batch_id": batch_id, "output_ok": 0 if (bad or mismatch) else 1}

            missing_buyer = anomalies and rng.random() < 0.02
            missing_provider = anomalies and rng.random() < 0.01
            if not missing_provider:
                provider.append(prow)
                if anomalies and rng.random() < 0.03:
                    provider.append(dict(prow))  # provider logged it twice
            if not missing_buyer:
                buyer.append(brow)
            sent += 5000

    # Probes: reference-size prompts every few seconds from three regions.
    span = n * 400 + 5000
    for t in range(0, span, 3000):
        for region in PROBE_REGIONS:
            ttft = _true_ttft("nimbus-small", 2000, False, rng) + provider_delay_ms + rng.randint(30, 90)
            probes.append({"ts_ms": now + t, "region": region, "ttft_ms": round(ttft), "batch_id": batch_id})

    return batch_id, provider, buyer, probes


def probe_near(probes, ts_ms, window_ms=3000):
    """Median probe reading within the window around a request. None if no probe ran."""
    values = sorted(p["ttft_ms"] for p in probes if abs(p["ts_ms"] - ts_ms) <= window_ms)
    if not values:
        return None
    return values[len(values) // 2]
