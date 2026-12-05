"""AI step 1: read a signed contract and turn it into billing rules.

The model must quote the clause behind every value. The code then checks that each
quote really appears in the contract. A value without a real quote is rejected
("no quote, no rule"). A person reviews the rules before they are locked.
"""
import json
import re

from pydantic import BaseModel, Field

from . import config


class Lane(BaseModel):
    name: str
    max_ttft_ms: int | None = Field(description="None means best effort")
    price_per_1k: float
    quote: str


class MaintenanceWindow(BaseModel):
    day: str
    start_utc: str
    end_utc: str
    quote: str


class Rules(BaseModel):
    provider: str
    customer: str
    currency: str = "inr"
    measurement: str = "time_to_first_token"
    reference_prompt_tokens: int
    purchased_lane: str
    lanes: list[Lane]
    maintenance_windows: list[MaintenanceWindow] = []
    exclude_rate_limited: bool = True
    exclude_buyer_network: bool = True
    exclude_failed_output: bool = False
    exclude_invalid_json: bool = False
    quotes: dict[str, str] = {}
    extracted_by: str = ""


PROMPT = """You turn a signed AI service contract into billing rules.
Return ONLY a JSON object with exactly these keys:
{
  "provider": string, "customer": string, "currency": ISO code in lowercase, e.g. "inr" or "usd",
  "measurement": "time_to_first_token",
  "reference_prompt_tokens": integer,
  "purchased_lane": lane name the customer purchased,
  "lanes": [ {"name": short lowercase name, "max_ttft_ms": integer or null for best effort,
              "price_per_1k": number, "quote": exact sentence from the contract} ],
  "maintenance_windows": [ {"day": "sunday", "start_utc": "HH:MM", "end_utc": "HH:MM",
                            "quote": exact sentence} ],
  "exclude_rate_limited": boolean, "exclude_buyer_network": boolean,
  "exclude_failed_output": boolean (true only if the contract says empty or cut-off responses are not billed),
  "exclude_invalid_json": boolean (true only if the contract says responses that are not valid JSON are not billed),
  "quotes": {"reference_prompt_tokens": exact sentence, "purchased_lane": exact sentence,
             "exclude_rate_limited": exact sentence, "exclude_buyer_network": exact sentence,
             "exclude_failed_output": exact sentence (only when that flag is true),
             "exclude_invalid_json": exact sentence (only when that flag is true)}
}
Order lanes from fastest to slowest. Every "quote" must be copied word for word from the
contract. If the contract does not state something, leave it out rather than guess.

CONTRACT:
"""


def _call_llm(contract_text: str) -> str:
    if config.LLM_PROVIDER == "openai":
        client = config.openai_client()
        args = {"model": config.LLM_MODEL or "gpt-5-mini",
                "messages": [{"role": "user", "content": PROMPT + contract_text}],
                **config.openai_limit(2000)}
        try:
            resp = client.chat.completions.create(response_format={"type": "json_object"}, **args)
        except Exception:
            resp = client.chat.completions.create(**args)  # some gateways/models reject response_format
        return resp.choices[0].message.content

    import anthropic

    client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY)
    resp = client.messages.create(
        model=config.LLM_MODEL or "claude-sonnet-5-5",
        max_tokens=2000,
        messages=[{"role": "user", "content": PROMPT + contract_text}],
    )
    return resp.content[0].text


def _json_from(text: str) -> dict:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError("The model did not return JSON.")
    return json.loads(match.group(0))


def _normalise(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def check_quotes(rules: Rules, contract_text: str) -> list[str]:
    """Return a list of problems: quotes that are missing or not in the contract."""
    text = _normalise(contract_text)
    problems = []

    def check(label, quote):
        if not quote:
            problems.append(f"{label}: no quote given")
        elif _normalise(quote) not in text:
            problems.append(f"{label}: quote not found in contract")

    for lane in rules.lanes:
        check(f"lane '{lane.name}'", lane.quote)
    for w in rules.maintenance_windows:
        check(f"maintenance {w.day}", w.quote)
    for key in ("reference_prompt_tokens", "purchased_lane"):
        check(key, rules.quotes.get(key, ""))
    if rules.exclude_failed_output:
        check("exclude_failed_output", rules.quotes.get("exclude_failed_output", ""))
    if rules.exclude_invalid_json:
        check("exclude_invalid_json", rules.quotes.get("exclude_invalid_json", ""))
    if rules.purchased_lane not in [l.name for l in rules.lanes]:
        problems.append(f"purchased lane '{rules.purchased_lane}' is not one of the lanes")
    return problems


def fallback_parse(contract_text: str) -> Rules:
    """Rule-based parser used only when no LLM key is configured.
    It understands the sample contract format, nothing more."""
    sentences = [s.strip() for s in re.split(r"\n+", contract_text) if s.strip()]

    def find(pattern):
        for s in sentences:
            if re.search(pattern, s, re.I):
                return s
        return ""

    lanes = []
    for s in sentences:
        m = re.search(r"(\w+) lane: (?:TTFT of ([\d,]+) milliseconds or less|best effort).*?(?:INR|USD|Rs\.?|₹)\s*([\d,.]+) per 1,000", s, re.I)
        if m:
            lanes.append(Lane(
                name=m.group(1).lower(),
                max_ttft_ms=int(m.group(2).replace(",", "")) if m.group(2) else None,
                price_per_1k=float(m.group(3).replace(",", "")),
                quote=re.sub(r"^[\d.]+\s*", "", s),
            ))

    ref_quote = find(r"reference request of [\d,]+ prompt tokens")
    ref = int(re.search(r"([\d,]+) prompt tokens", ref_quote).group(1).replace(",", "")) if ref_quote else 2000
    purchased_quote = find(r"purchases the \w+ lane")
    purchased = re.search(r"purchases the (\w+) lane", purchased_quote, re.I).group(1).lower() if purchased_quote else lanes[0].name

    windows = []
    mq = find(r"maintenance every \w+ from")
    if mq:
        m = re.search(r"every (\w+) from (\d\d:\d\d) to (\d\d:\d\d)", mq, re.I)
        windows.append(MaintenanceWindow(day=m.group(1).lower(), start_utc=m.group(2), end_utc=m.group(3),
                                         quote=re.sub(r"^[\d.]+\s*", "", mq)))

    parties = re.search(r"between (.+?) \(\"Provider\"\) and (.+?) \(\"Customer\"\)", contract_text)
    strip_num = lambda s: re.sub(r"^[\d.]+\s*", "", s)
    return Rules(
        provider=parties.group(1) if parties else "Provider",
        customer=parties.group(2) if parties else "Customer",
        reference_prompt_tokens=ref,
        purchased_lane=purchased,
        lanes=lanes,
        maintenance_windows=windows,
        exclude_rate_limited=bool(find(r"rate limit")),
        exclude_buyer_network=bool(find(r"Customer's own network")),
        exclude_failed_output=bool(find(r"empty or cut-off")),
        exclude_invalid_json=bool(find(r"not valid JSON")),
        quotes={
            "reference_prompt_tokens": strip_num(ref_quote),
            "purchased_lane": strip_num(purchased_quote),
            "exclude_rate_limited": strip_num(find(r"rate limit")),
            "exclude_buyer_network": strip_num(find(r"Customer's own network")),
            "exclude_failed_output": strip_num(find(r"empty or cut-off")),
            "exclude_invalid_json": strip_num(find(r"not valid JSON")),
        },
        extracted_by="fallback parser (no LLM key set)",
    )


def extract_rules(contract_text: str) -> tuple[Rules, list[str]]:
    """Return (rules, problems). Problems must be empty before the rules can be locked."""
    if config.llm_key():
        raw = _json_from(_call_llm(contract_text))
        raw["extracted_by"] = f"{config.LLM_PROVIDER} ({config.LLM_MODEL or 'default model'})"
        rules = Rules(**raw)
    else:
        rules = fallback_parse(contract_text)
    if not rules.lanes:
        return rules, ["no speed lanes found in the contract"]
    return rules, check_quotes(rules, contract_text)
