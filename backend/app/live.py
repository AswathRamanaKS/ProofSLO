"""A real AI request, timed at both ends and billed by the same rules.

ProofSLO's backend plays the provider: it forwards the prompt to a real model
(Anthropic or OpenAI) as a stream and logs when the request arrived and when the
first token came back. The dashboard plays the buyer SDK: it logs when it sent the
request and when the first token reached it. At the same moment a probe sends a
small reference request to the same model. Then the fixed rules decide the lane.

With no LLM key, a simulated model streams fake tokens so the flow still runs.
"""
import json
import threading
import time

from . import baseline, config, db, rules as rules_mod

PROBE_PROMPT = "Reply with the single word: ok"


def now_ms():
    return int(time.time() * 1000)


def model_name():
    if not config.llm_key():
        return "simulated-model"
    if config.LLM_PROVIDER == "openai":
        return config.LIVE_MODEL or config.LLM_MODEL or "gpt-5-mini"
    return config.LIVE_MODEL or config.LLM_MODEL or "claude-sonnet-5-5"


def stream_tokens(prompt, max_tokens=300):
    """Yield text chunks from the configured model."""
    if not config.llm_key():
        time.sleep(0.45)  # simulated first-token wait
        for word in ("This is a simulated answer because no LLM key is set. "
                     "Add ANTHROPIC_API_KEY or OPENAI_API_KEY to time a real model.").split(" "):
            yield word + " "
            time.sleep(0.03)
        return

    if config.LLM_PROVIDER == "openai":
        from openai import OpenAI
        client = OpenAI(api_key=config.OPENAI_API_KEY, base_url=config.OPENAI_BASE_URL or None, max_retries=0)
        # The gateway (OpenRouter) sometimes rejects a call when two arrive together; retry before any
        # token has been sent, so the first-token time still measures the model, not our retries.
        for attempt in range(3):
            try:
                stream = client.chat.completions.create(
                    model=model_name(), stream=True, messages=[{"role": "user", "content": prompt}],
                    **config.openai_limit(max_tokens))
                for chunk in stream:
                    if chunk.choices and chunk.choices[0].delta and chunk.choices[0].delta.content:
                        yield chunk.choices[0].delta.content
                return
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(0.6 * (attempt + 1))
        return

    import anthropic
    with anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY).messages.stream(
            model=model_name(), max_tokens=max_tokens,
            messages=[{"role": "user", "content": prompt}]) as stream:
        for text in stream.text_stream:
            if text:
                yield text


def _probe(request_id, delay_ms):
    """Independent check of the provider at the same moment, with a reference-size prompt."""
    started = now_ms()
    try:
        time.sleep(delay_ms / 1000)
        for _ in stream_tokens(PROBE_PROMPT, max_tokens=16):
            ttft = now_ms() - started
            break
        else:
            return
    except Exception:
        return  # no probe reading -> the rules treat it as missing and dispute
    db.execute("INSERT INTO probe_samples (ts_ms, region, ttft_ms, batch_id) VALUES (?,?,?,?)",
               (started, "live-probe:" + request_id, ttft, "live"))


def valid_json(text):
    """True if the answer parses as JSON (a ```json fence around it is allowed)."""
    body = text.strip()
    if body.startswith("```"):
        body = body.split("\n", 1)[-1].rsplit("```", 1)[0]
    try:
        json.loads(body)
        return True
    except ValueError:
        return False


def provider_stream(request_id, prompt, provider_delay_ms=0, break_output=False, json_required=False):
    """The provider side. Streams the answer and logs its own timestamps. When the request asked for
    JSON, the provider's own log also records whether the answer parsed."""
    received = now_ms()
    threading.Thread(target=_probe, args=(request_id, provider_delay_ms), daemon=True).start()

    time.sleep(provider_delay_ms / 1000)  # demo switch: a slow provider
    first_token = None
    failed = False
    sent_chunks = 0
    text = []
    try:
        for chunk in stream_tokens(prompt):
            if first_token is None:
                first_token = now_ms()
            text.append(chunk)
            yield chunk
            sent_chunks += 1
            if break_output and sent_chunks >= 4:
                break  # demo switch: the answer is cut off part-way
    except Exception as exc:
        failed = True
        status = getattr(exc, "status_code", "")
        yield f"\n[model error: {exc.__class__.__name__} {status}: {str(exc)[:300]}]"
    finally:
        db.execute(
            "INSERT INTO provider_records (request_id, attempt, received_ms, first_token_ms, model, prompt_tokens, "
            "cached, rate_limited, batch_id, output_ok) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (request_id, 1, received, first_token, model_name(), max(1, len(prompt) // 4), 0, 0, "live",
             int(first_token is not None and not failed and not break_output
                 and (not json_required or valid_json("".join(text))))))


def buyer_report(terms, request_id, sent_ms, first_token_ms, output_ok=True):
    """The buyer SDK's report. Matches it with the provider's log and the probe, then decides."""
    prov = None
    for _ in range(40):  # the provider log is written when its stream closes
        prov = db.one("SELECT * FROM provider_records WHERE request_id=? AND batch_id='live'", (request_id,))
        if prov:
            break
        time.sleep(0.1)
    if not prov:
        raise ValueError("No provider log for this request yet; ProofMeter holds it back.")

    probe = None
    for _ in range(150):  # the probe may still be waiting for its own first token (gateway adds latency)
        probe = db.one("SELECT ttft_ms FROM probe_samples WHERE region=?", ("live-probe:" + request_id,))
        if probe:
            break
        time.sleep(0.1)

    provider_ttft = None if prov["first_token_ms"] is None else prov["first_token_ms"] - prov["received_ms"]
    buyer_ttft = first_token_ms - sent_ms if first_token_ms else None
    probe_ttft = probe["ttft_ms"] if probe else None

    purchased = terms["rules"]["purchased_lane"]
    expected = baseline.expected_ms(terms["baseline"], prov["model"], prov["prompt_tokens"], False)
    thresholds = baseline.lane_thresholds(terms["rules"], terms["baseline"], prov["model"], prov["prompt_tokens"], False)
    decision, delivered, billed, reason = rules_mod.decide(
        terms["rules"], thresholds, purchased, provider_ttft, buyer_ttft, probe_ttft, prov["received_ms"], False,
        provider_output_ok=bool(1 if prov.get("output_ok") is None else prov["output_ok"]), buyer_output_ok=bool(output_ok))

    row = {
        "request_id": request_id, "attempt": 1, "batch_id": "live", "model": prov["model"],
        "prompt_tokens": prov["prompt_tokens"], "cached": 0, "expected_ms": expected,
        "provider_ttft": provider_ttft, "buyer_ttft": buyer_ttft, "probe_ttft": probe_ttft,
        "network_ms": None if buyer_ttft is None or provider_ttft is None else buyer_ttft - provider_ttft,
        "requested_lane": purchased, "delivered_lane": delivered, "billed_lane": billed,
        "decision": decision, "reason": reason,
    }
    db.execute_many(
        "INSERT OR REPLACE INTO decisions (request_id, attempt, batch_id, model, prompt_tokens, cached, expected_ms, "
        "provider_ttft, buyer_ttft, probe_ttft, network_ms, requested_lane, delivered_lane, billed_lane, decision, reason) "
        "VALUES (:request_id,:attempt,:batch_id,:model,:prompt_tokens,:cached,:expected_ms,:provider_ttft,:buyer_ttft,"
        ":probe_ttft,:network_ms,:requested_lane,:delivered_lane,:billed_lane,:decision,:reason)", [row])
    row["lane_limits"] = dict(thresholds)
    return row
