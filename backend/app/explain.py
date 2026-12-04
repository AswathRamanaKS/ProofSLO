"""AI step 3: explain disagreements in plain words for both sides.

The AI only suggests a likely cause. It never changes a lane or an amount:
disputed requests stay billed in the purchased lane until a person decides.
"""
import json

from . import config


def _stats(decisions):
    disputed = [d for d in decisions if d["decision"] == "disputed"]
    buyer = [d for d in decisions if d["decision"] == "buyer_network"]
    slow = [d for d in decisions if d["decision"] == "provider_slow"]
    avg = lambda xs, k: round(sum(x[k] or 0 for x in xs) / len(xs)) if xs else 0
    return {
        "total": len(decisions),
        "provider_slow": len(slow),
        "buyer_network": len(buyer),
        "disputed": len(disputed),
        "failed_check": len([d for d in decisions if d["decision"] == "failed_check"]),
        "avg_network_ms_buyer_cases": avg(buyer, "network_ms"),
        "avg_provider_ttft_slow_cases": avg(slow, "provider_ttft"),
        "dispute_reasons": sorted({d["reason"] for d in disputed})[:5],
    }


def _template(stats):
    parts = [f"{stats['total']} requests checked."]
    if stats["provider_slow"]:
        parts.append(f"{stats['provider_slow']} were slow on the provider side, confirmed by the buyer's SDK "
                     f"and the probes (average {stats['avg_provider_ttft_slow_cases']} ms to first token); "
                     "they were repriced into the lane they actually delivered.")
    if stats["buyer_network"]:
        parts.append(f"{stats['buyer_network']} looked slow only to the buyer; on average "
                     f"{stats['avg_network_ms_buyer_cases']} ms was spent on the buyer's network, so the "
                     "provider was not charged for it.")
    if stats["disputed"]:
        parts.append(f"{stats['disputed']} could not be settled because the sources disagreed or data was "
                     "missing; they stay billed in the purchased lane until someone reviews them.")
    if stats.get("failed_check"):
        parts.append(f"{stats['failed_check']} came back empty or cut off, confirmed by both the buyer and the "
                     "provider, so they were not billed.")
    if len(parts) == 1:
        parts.append("Every request was delivered within the purchased lane.")
    return " ".join(parts)


def _llm(prompt, max_tokens=400):
    if config.LLM_PROVIDER == "openai":
        from openai import OpenAI
        resp = OpenAI(api_key=config.OPENAI_API_KEY).chat.completions.create(
            model=config.LLM_MODEL or "gpt-5-mini", messages=[{"role": "user", "content": prompt}])
        return resp.choices[0].message.content.strip()
    import anthropic
    resp = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY).messages.create(
        model=config.LLM_MODEL or "claude-sonnet-5-5", max_tokens=max_tokens,
        messages=[{"role": "user", "content": prompt}])
    return resp.content[0].text.strip()


def _invoice_facts(decisions, catalog):
    """Per billed lane: count, amount, and why requests landed there. Computed by code."""
    lanes = {}
    for d in decisions:
        lane = lanes.setdefault(d["billed_lane"], {"lane": "not billed" if d["billed_lane"] == "none" else d["billed_lane"], "requests": 0, "by_decision": {},
                                                   "examples": []})
        lane["requests"] += 1
        lane["by_decision"][d["decision"]] = lane["by_decision"].get(d["decision"], 0) + 1
        if len(lane["examples"]) < 2 and d["decision"] in ("provider_slow", "disputed", "buyer_network"):
            lane["examples"].append({"request": d["request_id"][-6:], "reason": d["reason"]})
    for lane in lanes.values():
        cents = catalog.get(lane["lane"], {}).get("cents", 0)
        lane["amount"] = round(lane["requests"] * cents / 100, 2)
        lane["price_per_request"] = round(cents / 100, 4)
    order = list(catalog)
    return sorted(lanes.values(), key=lambda l: order.index(l["lane"]) if l["lane"] in order else 99)


def _symbol():
    from . import service
    terms = service.current_terms()
    cur = ((terms or {}).get("rules") or {}).get("currency", "inr").lower()
    return {"inr": "₹", "usd": "$"}.get(cur, cur.upper() + " ")


def _invoice_template(facts):
    def n(count, one, many):
        return f"{count} {one if count == 1 else many}"

    lines = []
    for f in facts:
        why = []
        b = f["by_decision"]
        if b.get("on_time"):
            why.append(f"{n(b['on_time'], 'was', 'were')} delivered within the lane")
        if b.get("provider_slow"):
            why.append(f"{n(b['provider_slow'], 'was', 'were')} slow on the provider side, confirmed by your SDK and "
                       "our probes, so moved down into this cheaper lane")
        if b.get("buyer_network"):
            why.append(f"{n(b['buyer_network'], 'only looked', 'only looked')} slow on your own network, so the lane "
                       "did not change")
        if b.get("disputed"):
            why.append(f"{n(b['disputed'], 'had', 'had')} sources that disagreed or were missing, so stay in the "
                       "purchased lane, flagged for review")
        if b.get("failed_check"):
            why.append(f"{n(b['failed_check'], 'came', 'came')} back empty or cut off, confirmed by both sides, so not billed")
        if b.get("excluded"):
            why.append(f"{n(b['excluded'], 'fell', 'fell')} under a contract exclusion (maintenance or your rate limit)")
        head = f"{n(f['requests'], 'request', 'requests')}, {_symbol()}{f['amount']:.2f}"
        lines.append({"lane": f["lane"], "text": f"{head}: " + "; ".join(why) + "."})
    return lines


def explain_invoice(decisions, catalog):
    """Answer the buyer's 'Why was I charged this?' line by line. Never changes an amount."""
    facts = _invoice_facts(decisions, catalog)
    if not facts:
        return {"lines": [], "by": "nothing billed yet", "facts": facts}
    if not config.llm_key():
        return {"lines": _invoice_template(facts), "by": "template (no LLM key set)", "facts": facts}
    prompt = (
        "You explain an AI speed-billing invoice to the customer who pays it. For each lane below, write ONE "
        "plain sentence (under 45 words) saying how many requests were billed there, the amount, and why, using "
        "only these facts. Write every amount with the currency symbol " + _symbol() + " (never $ unless that is the symbol). Mention evidence from the examples where useful. Do not suggest changing amounts. "
        "Return JSON only: {\"lines\":[{\"lane\":...,\"text\":...}]}. Facts:\n" + json.dumps(facts)
    )
    try:
        import re
        raw = _llm(prompt, max_tokens=600)
        parsed = json.loads(re.search(r"\{.*\}", raw, re.S).group(0))
        return {"lines": parsed["lines"], "by": config.LLM_PROVIDER, "facts": facts}
    except Exception as exc:
        return {"lines": _invoice_template(facts), "by": f"template (LLM error: {exc.__class__.__name__})", "facts": facts}


def explain_batch(decisions):
    stats = _stats(decisions)
    if not config.llm_key():
        return {"text": _template(stats), "by": "template (no LLM key set)", "stats": stats}

    prompt = (
        "You explain speed-billing results to both an AI provider and its customer. In 3-4 plain "
        "sentences, say what happened in this batch and the most likely cause of any slowness or "
        "disagreement. Do not suggest changing any amounts; code decides billing. Stats:\n"
        + json.dumps(stats)
    )
    try:
        return {"text": _llm(prompt), "by": config.LLM_PROVIDER, "stats": stats}
    except Exception as exc:  # keep the demo going if the model call fails
        return {"text": _template(stats), "by": f"template (LLM error: {exc.__class__.__name__})", "stats": stats}
