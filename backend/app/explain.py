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
    if len(parts) == 1:
        parts.append("Every request was delivered within the purchased lane.")
    return " ".join(parts)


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
        if config.LLM_PROVIDER == "openai":
            from openai import OpenAI
            resp = OpenAI(api_key=config.OPENAI_API_KEY).chat.completions.create(
                model=config.LLM_MODEL or "gpt-5-mini", messages=[{"role": "user", "content": prompt}])
            text = resp.choices[0].message.content
        else:
            import anthropic
            resp = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY).messages.create(
                model=config.LLM_MODEL or "claude-sonnet-5-5", max_tokens=400,
                messages=[{"role": "user", "content": prompt}])
            text = resp.content[0].text
        return {"text": text.strip(), "by": config.LLM_PROVIDER, "stats": stats}
    except Exception as exc:  # keep the demo going if the model call fails
        return {"text": _template(stats), "by": f"template (LLM error: {exc.__class__.__name__})", "stats": stats}
