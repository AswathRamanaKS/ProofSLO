"""ProofMeter: match the provider's and the buyer's request records before anything is billed.

Rules:
- Duplicate: the same (request_id, attempt) appears twice on one side. Keep the first, flag the rest.
- Retry: a request was attempted more than once. Only the latest attempt that both sides
  recorded counts; earlier attempts are flagged as superseded and never billed.
- Missing: a request that only one side recorded is held back, not billed.
Only matched requests are billable.
"""


def reconcile(provider_records, buyer_records):
    flags = []

    def dedupe(records, side):
        seen = {}
        for r in records:
            key = (r["request_id"], r["attempt"])
            if key in seen:
                flags.append({"request_id": r["request_id"], "attempt": r["attempt"],
                              "flag": "duplicate", "side": side})
            else:
                seen[key] = r
        return seen

    prov = dedupe(provider_records, "provider")
    buy = dedupe(buyer_records, "buyer")

    request_ids = sorted({k[0] for k in prov} | {k[0] for k in buy})
    matched = []
    for rid in request_ids:
        p_attempts = {a for (r, a) in prov if r == rid}
        b_attempts = {a for (r, a) in buy if r == rid}
        both = p_attempts & b_attempts
        if not both:
            side = "buyer" if p_attempts else "provider"
            flags.append({"request_id": rid, "attempt": max(p_attempts | b_attempts),
                          "flag": f"missing_on_{side}", "side": side})
            continue
        final = max(both)
        for a in sorted((p_attempts | b_attempts) - {final}):
            if a < final:
                flags.append({"request_id": rid, "attempt": a, "flag": "retry_superseded", "side": "both"})
            else:
                side = "buyer" if a in p_attempts else "provider"
                flags.append({"request_id": rid, "attempt": a, "flag": f"missing_on_{side}", "side": side})
        matched.append((prov[(rid, final)], buy[(rid, final)]))

    counts = {}
    for f in flags:
        counts[f["flag"]] = counts.get(f["flag"], 0) + 1
    summary = {
        "provider_records": len(provider_records),
        "buyer_records": len(buyer_records),
        "matched": len(matched),
        "held_back": len(flags),
        "by_flag": counts,
    }
    return matched, flags, summary
