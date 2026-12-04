"""AI step 2: learn what "fast" fairly means for each request.

Time to first token grows with prompt size, and differs by model and by whether the
prompt was cached. A flat "under 1 second" rule punishes providers for long prompts.
So we fit a small model on the provider's past traffic:

    expected_ms = a[model] + b[model] * prompt_kilotokens + c[model] * cached

The fitted numbers are rounded and locked into the terms hash, so the same request
always gets the same expected time, and neither side can change it later.
"""


def _solve3(m, v):
    """Solve a 3x3 linear system with Gaussian elimination."""
    a = [row[:] + [v[i]] for i, row in enumerate(m)]
    for col in range(3):
        pivot = max(range(col, 3), key=lambda r: abs(a[r][col]))
        a[col], a[pivot] = a[pivot], a[col]
        if abs(a[col][col]) < 1e-12:
            raise ValueError("not enough variety in the data to fit the baseline")
        for r in range(3):
            if r != col:
                f = a[r][col] / a[col][col]
                for k in range(col, 4):
                    a[r][k] -= f * a[col][k]
    return [a[i][3] / a[i][i] for i in range(3)]


def fit(samples):
    """samples: list of dicts with model, prompt_tokens, cached, ttft_ms (normal traffic).
    Returns {model: {"a": ms, "b": ms per 1k tokens, "c": ms when cached, "n": count}}."""
    by_model = {}
    for s in samples:
        by_model.setdefault(s["model"], []).append(s)

    params = {}
    for model, items in by_model.items():
        xtx = [[0.0] * 3 for _ in range(3)]
        xty = [0.0] * 3
        for s in items:
            x = [1.0, s["prompt_tokens"] / 1000.0, 1.0 if s["cached"] else 0.0]
            for i in range(3):
                xty[i] += x[i] * s["ttft_ms"]
                for j in range(3):
                    xtx[i][j] += x[i] * x[j]
        a, b, c = _solve3(xtx, xty)
        params[model] = {"a": round(a), "b": round(b), "c": round(c), "n": len(items)}
    return params


def expected_ms(params, model, prompt_tokens, cached):
    p = params.get(model)
    if p is None:
        # Unknown model: use the slowest known model so the provider is never punished.
        p = max(params.values(), key=lambda q: q["a"] + q["b"] * 2)
    value = p["a"] + p["b"] * prompt_tokens / 1000.0 + (p["c"] if cached else 0)
    return max(50, round(value))


def lane_thresholds(rules, params, model, prompt_tokens, cached):
    """Each lane's TTFT limit for this request, scaled from the contract's reference size.
    Returns list of (lane_name, limit_ms or None)."""
    reference = expected_ms(params, model, rules["reference_prompt_tokens"], False)
    this_request = expected_ms(params, model, prompt_tokens, cached)
    scale = max(1.0, this_request / reference)  # never tighter than the contract's own numbers
    return [
        (lane["name"], None if lane["max_ttft_ms"] is None else round(lane["max_ttft_ms"] * scale))
        for lane in rules["lanes"]
    ]
