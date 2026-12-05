"""Settings, read once from environment variables (and backend/.env if present)."""
import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")

STRIPE_SECRET_KEY = os.getenv("STRIPE_SECRET_KEY", "").strip()
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "").strip()

# "anthropic" or "openai". With no key set, a simple parser handles the sample contract.
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "anthropic").strip().lower()
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "").strip()
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "").strip()
LLM_MODEL = os.getenv("LLM_MODEL", "").strip()
# Model for the one live request (step 3b). Pick a fast one: the Fast lane is judged on its first token.
LIVE_MODEL = os.getenv("LIVE_MODEL", "").strip()
# For OpenAI-compatible gateways such as OpenRouter: https://openrouter.ai/api/v1
OPENAI_BASE_URL = os.getenv("OPENAI_BASE_URL", "").strip()

FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173").rstrip("/")
DB_PATH = os.getenv("DB_PATH", str(BACKEND_DIR / "proofslo.db"))

if STRIPE_SECRET_KEY.startswith(("sk_live_", "rk_live_")):
    raise RuntimeError("Live Stripe keys are not allowed. Use your sandbox key (sk_test_ or rk_test_).")

# Without a Stripe key the app runs against an in-memory fake, so the flow can be
# developed and tested offline. The demo itself should use the real sandbox.
STRIPE_MODE = "sandbox" if STRIPE_SECRET_KEY else "mock"


def openai_client():
    from openai import OpenAI
    return OpenAI(api_key=OPENAI_API_KEY, base_url=OPENAI_BASE_URL or None)


def openai_limit(max_tokens: int) -> dict:
    """OpenRouter and most gateways take max_tokens; OpenAI's newer models take max_completion_tokens.
    Without a limit, OpenRouter reserves credit for the model's whole output and may refuse (HTTP 402)."""
    return {"max_tokens": max_tokens} if OPENAI_BASE_URL else {"max_completion_tokens": max_tokens}


def llm_key() -> str:
    return ANTHROPIC_API_KEY if LLM_PROVIDER == "anthropic" else OPENAI_API_KEY
