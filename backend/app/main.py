"""ProofSLO API. Run with: uvicorn app.main:app --reload --port 8000"""
import json
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import analytics, config, db, explain, live, service
from .contract_ai import extract_rules
from .stripe_billing import catalog, client as stripe_client

app = FastAPI(title="ProofSLO")
app.add_middleware(CORSMiddleware, allow_origins=[config.FRONTEND_URL], allow_methods=["*"], allow_headers=["*"])
db.init()

SAMPLE_CONTRACT = Path(__file__).resolve().parent.parent / "sample_contracts" / "nimbus_inference_msa.md"


def fail(exc: Exception):
    raise HTTPException(status_code=400, detail=str(exc))


# ------------------------------------------------------------------ state


@app.get("/api/state")
def state():
    buyer = service.current_buyer()
    terms = service.current_terms()
    return {
        "stripe_mode": stripe_client.mode,
        "llm": config.LLM_PROVIDER if config.llm_key() else None,
        "terms": terms and {k: terms[k] for k in ("rules", "baseline", "terms_hash", "locked_at")},
        "catalog": catalog(),
        "buyer": buyer,
        "last_invoice": db.get_setting("last_invoice"),
        "events": db.rows("SELECT * FROM stripe_events ORDER BY received_at DESC LIMIT 20"),
        "corrections": db.rows("SELECT * FROM corrections ORDER BY id DESC"),
    }


@app.post("/api/reset")
def reset():
    db.reset_demo_data()
    return {"ok": True}


# ------------------------------------------------------------------ 1. contract → rules (AI)


CONTRACT_PRESETS = {
    "chat": ("Chat API (speed lanes)", "nimbus_inference_msa.md"),
    "voice": ("Voice agent (time to first audio)", "voice_agent_msa.md"),
    "documents": ("Document extraction (JSON output)", "document_extraction_msa.md"),
}


@app.get("/api/contract/presets")
def contract_presets():
    return [{"key": k, "label": label} for k, (label, _) in CONTRACT_PRESETS.items()]


@app.get("/api/contract/sample")
def sample_contract(preset: str = "chat"):
    _, filename = CONTRACT_PRESETS.get(preset, CONTRACT_PRESETS["chat"])
    return {"text": (SAMPLE_CONTRACT.parent / filename).read_text(encoding="utf-8")}


class ContractIn(BaseModel):
    text: str


@app.post("/api/contract/extract")
def contract_extract(body: ContractIn):
    try:
        rules, problems = extract_rules(body.text)
    except Exception as exc:
        fail(exc)
    return {"rules": rules.model_dump(), "problems": problems}


class LockIn(BaseModel):
    text: str
    rules: dict


@app.post("/api/contract/lock")
def contract_lock(body: LockIn):
    try:
        return service.lock_terms(body.text, body.rules)
    except Exception as exc:
        fail(exc)


# ------------------------------------------------------------------ 2. buyer subscribes (Checkout)


class CheckoutIn(BaseModel):
    email: str = ""


@app.post("/api/checkout")
def checkout(body: CheckoutIn):
    try:
        return {"url": service.start_checkout(body.email)}
    except Exception as exc:
        fail(exc)


@app.post("/api/subscribe-direct")
def subscribe_direct(body: CheckoutIn):
    """Fallback when Stripe Checkout is unavailable for this account."""
    try:
        return service.subscribe_direct(body.email)
    except Exception as exc:
        fail(exc)


@app.post("/api/mock/complete-checkout/{session_id}")
def mock_complete_checkout(session_id: str):
    """Mock mode only: pretend Stripe sent checkout.session.completed."""
    if stripe_client.mode != "mock":
        raise HTTPException(404)
    return {"result": service.handle_stripe_event(stripe_client.complete_checkout(session_id))}


@app.post("/api/stripe/webhook")
async def stripe_webhook(request: Request):
    payload = await request.body()
    try:
        event = stripe_client.parse_webhook(payload, request.headers.get("stripe-signature", ""))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid webhook: {exc}")
    return {"result": service.handle_stripe_event(event.to_dict() if hasattr(event, "to_dict") else event)}


# ------------------------------------------------------------------ 3. traffic → decisions


class BatchIn(BaseModel):
    n: int = 60
    buyer_delay_ms: int = 0
    provider_delay_ms: int = 0
    bad_output_rate: float = 0.0


@app.post("/api/traffic")
def traffic(body: BatchIn):
    try:
        return service.run_batch(max(1, min(body.n, 300)), body.buyer_delay_ms, body.provider_delay_ms,
                                 bad_output_rate=max(0.0, min(body.bad_output_rate, 0.9)))
    except Exception as exc:
        fail(exc)


@app.get("/api/analytics")
def get_analytics():
    """Everything the Overview and chart panels draw. Read-only."""
    return analytics.build()


@app.get("/api/decisions")
def decisions(batch_id: str | None = None, limit: int = 100):
    if batch_id:
        return db.rows("SELECT * FROM decisions WHERE batch_id=? ORDER BY request_id LIMIT ?", (batch_id, limit))
    return db.rows("SELECT * FROM decisions ORDER BY rowid DESC LIMIT ?", (limit,))


@app.get("/api/reconciliation/{batch_id}")
def reconciliation(batch_id: str):
    row = db.one("SELECT summary_json FROM reconciliation WHERE batch_id=?", (batch_id,))
    if not row:
        raise HTTPException(404)
    return json.loads(row["summary_json"])


@app.get("/api/explain/{batch_id}")
def explain_batch(batch_id: str):
    return explain.explain_batch(db.rows("SELECT * FROM decisions WHERE batch_id=?", (batch_id,)))


# ------------------------------------------------------------------ 3b. one real AI request


class LiveIn(BaseModel):
    request_id: str
    prompt: str
    provider_delay_ms: int = 0
    break_output: bool = False
    json_required: bool = False


@app.post("/api/live/request")
def live_request(body: LiveIn):
    """The provider: streams a real model's answer and logs its own timestamps."""
    if not service.current_terms():
        raise HTTPException(400, "Lock the contract terms first.")
    return StreamingResponse(
        live.provider_stream(body.request_id, body.prompt[:4000], max(0, min(body.provider_delay_ms, 10000)),
                             body.break_output, body.json_required),
        media_type="text/plain; charset=utf-8",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class LiveReportIn(BaseModel):
    request_id: str
    sent_ms: int
    first_token_ms: int | None = None
    output_ok: bool = True


@app.post("/api/live/report")
def live_report(body: LiveReportIn):
    """The buyer SDK's timing report. The fixed rules decide the lane."""
    try:
        return live.buyer_report(service.current_terms(), body.request_id, body.sent_ms, body.first_token_ms, body.output_ok)
    except Exception as exc:
        fail(exc)


# ------------------------------------------------------------------ 4. billing


# ------------------------------------------------------------------ disputes (a person decides)


@app.get("/api/promises")
def get_promises():
    return service.promises()


@app.get("/api/disputes")
def disputes():
    return service.disputes()


class ResolveIn(BaseModel):
    lane: str


@app.post("/api/disputes/{request_id}/resolve")
def resolve_dispute(request_id: str, body: ResolveIn):
    try:
        return service.resolve_dispute(request_id, body.lane)
    except Exception as exc:
        fail(exc)


@app.post("/api/test-declined-card")
def test_declined_card():
    try:
        return service.simulate_declined_card()
    except Exception as exc:
        fail(exc)


@app.post("/api/settle")
def settle():
    try:
        return service.settle()
    except Exception as exc:
        fail(exc)


@app.get("/api/billing")
def billing():
    result = {"ledger": service.ledger(), "preview": None, "preview_error": None}
    try:
        result["preview"] = service.invoice_preview()
    except Exception as exc:
        result["preview_error"] = str(exc)
    return result


@app.post("/api/finalize")
def finalize():
    try:
        return service.finalize()
    except Exception as exc:
        fail(exc)


@app.get("/api/invoice/explain")
def invoice_explain(scope: str = "open"):
    """'Why was I charged this?' for the open period (settled usage) or the last final invoice."""
    if scope == "last":
        inv = db.get_setting("last_invoice")
        rows = db.rows("SELECT * FROM decisions WHERE invoice_id=?", (inv["id"],)) if inv else []
    else:
        rows = db.rows("SELECT * FROM decisions WHERE settlement_id IS NOT NULL AND invoice_id IS NULL")
    return explain.explain_invoice(rows, catalog())


@app.post("/api/late-correction")
def late_correction():
    try:
        return service.late_correction()
    except Exception as exc:
        fail(exc)


# ------------------------------------------------------------------ built frontend (optional)

DIST = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/")
    def index():
        return FileResponse(DIST / "index.html")
