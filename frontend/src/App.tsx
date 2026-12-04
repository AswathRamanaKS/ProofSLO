import { useCallback, useEffect, useRef, useState } from "react";
import { api, money, setCurrency, symbol } from "./api";
import { Activity, BaselineChart, HowItWorks, Overview } from "./pages";

type Lane = { name: string; max_ttft_ms: number | null; price_per_1k: number; quote: string };
type Rules = {
  provider: string;
  customer: string;
  purchased_lane: string;
  reference_prompt_tokens: number;
  lanes: Lane[];
  maintenance_windows: { day: string; start_utc: string; end_utc: string; quote: string }[];
  exclude_rate_limited: boolean;
  exclude_buyer_network: boolean;
  extracted_by: string;
};
type Decision = {
  request_id: string;
  model: string;
  prompt_tokens: number;
  expected_ms: number;
  provider_ttft: number;
  buyer_ttft: number;
  probe_ttft: number;
  network_ms: number;
  delivered_lane: string | null;
  billed_lane: string;
  decision: string;
  reason: string;
};
type InvoiceLine = { lane: string; quantity: number; amount_cents: number };
type Invoice = { id: string; status: string; total_cents: number; amount_paid_cents?: number; hosted_invoice_url?: string; lines: InvoiceLine[] };

const DECISION_LABEL: Record<string, string> = {
  on_time: "On time",
  provider_slow: "Provider slow → repriced",
  buyer_network: "Buyer's network, no change",
  disputed: "Disputed, billed normally",
  excluded: "Contract exclusion",
};

export default function App() {
  const [state, setState] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [page, go] = usePage();
  const [theme, flipTheme] = useTheme();

  const refresh = useCallback(async () => {
    try {
      const st = await api("/api/state");
      setCurrency(st.terms?.rules?.currency);
      setState(st);
    } catch (e: any) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Wrap every button action: show a busy label, surface errors, refresh state after.
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
      refresh();
    }
  };

  if (!state) return <div className="page">Loading…</div>;

  return (
    <div className="page">
      <div className="bg-layer" aria-hidden="true" />
      <Nav state={state} page={page} theme={theme} flipTheme={flipTheme}
           onReset={() => run("Resetting", () => api("/api/reset", {}))} />

      {busy && <div className="busy" role="status"><span className="pulse" />{busy}…</div>}
      {error && <div className="error" role="alert">{error}</div>}

      {page === "overview" && <Overview state={state} go={go} />}
      {page === "how" && <HowItWorks go={go} />}
      {page === "contract" && <ContractStep state={state} run={run} />}
      {page === "buyer" && <BuyerStep state={state} run={run} refresh={refresh} />}
      {page === "traffic" && <TrafficStep state={state} run={run} />}
      {page === "live" && <LiveStep state={state} />}
      {page === "billing" && <BillingStep state={state} run={run} />}
      {page === "activity" && <Activity state={state} />}
    </div>
  );
}


// ------------------------------------------------------------------ light / dark

function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState<string>(() => document.documentElement.dataset.theme || "light");
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch { /* private mode: the choice just isn't remembered */ }
    setTheme(next);
  };
  return [theme, flip];
}

// ------------------------------------------------------------------ pages + navigation

type NavItem = { id: string; label: string; n?: string; group: number };
const PAGES: NavItem[] = [
  { id: "overview", label: "Overview", group: 0 },
  { id: "how", label: "How it works", group: 0 },
  { id: "contract", label: "Contract", n: "1", group: 1 },
  { id: "buyer", label: "Subscribe", n: "2", group: 1 },
  { id: "traffic", label: "Traffic", n: "3", group: 1 },
  { id: "live", label: "Live request", n: "3b", group: 1 },
  { id: "billing", label: "Billing", n: "4", group: 1 },
  { id: "activity", label: "Activity", group: 2 },
];

// The page lives in the URL hash (#/billing), so refresh, back and shared links all work.
function usePage(): [string, (p: string) => void] {
  const read = () => {
    const h = window.location.hash.replace(/^#\/?/, "");
    return PAGES.some((p) => p.id === h) ? h : "overview";
  };
  const [page, setPage] = useState(read);
  useEffect(() => {
    const onHash = () => { setPage(read()); window.scrollTo({ top: 0 }); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return [page, (p: string) => { window.location.hash = "/" + p; }];
}

function Nav({ state, page, theme, flipTheme, onReset }: {
  state: any; page: string; theme: string; flipTheme: () => void; onReset: () => void;
}) {
  const done: Record<string, boolean> = {
    contract: !!state.terms,
    buyer: state.buyer?.status === "active",
    billing: !!state.last_invoice,
  };
  return (
    <header className="navbar">
      <a className="brand" href="#/overview" aria-label="ProofSLO, home">
        <svg className="mark" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
          <rect x="1" y="1" width="26" height="26" rx="8" fill="var(--accent)" />
          <rect x="6" y="7" width="16" height="3" rx="1.5" fill="var(--on-accent)" />
          <rect x="6" y="12.5" width="11" height="3" rx="1.5" fill="var(--on-accent)" opacity="0.8" />
          <rect x="6" y="18" width="6" height="3" rx="1.5" fill="var(--on-accent)" opacity="0.6" />
        </svg>
        <span>ProofSLO</span>
      </a>
      <nav className="tabs" aria-label="Pages">
        {PAGES.map((p, i) => (
          <span key={p.id} className="tab-cell">
            {i > 0 && PAGES[i - 1].group !== p.group && <span className="tab-sep" aria-hidden="true" />}
            <a href={`#/${p.id}`} className={`tab${page === p.id ? " on" : ""}${done[p.id] ? " done" : ""}`}
               aria-current={page === p.id ? "page" : undefined}>
              {p.n && (
                <span className="tab-n">
                  {done[p.id] ? (
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  ) : p.n}
                </span>
              )}
              {p.label}
            </a>
          </span>
        ))}
      </nav>
      <SettingsMenu state={state} theme={theme} flipTheme={flipTheme} onReset={onReset} />
    </header>
  );
}

/** Everything that is configuration rather than content lives here: environment status, theme, reset. */
function SettingsMenu({ state, theme, flipTheme, onReset }: {
  state: any; theme: string; flipTheme: () => void; onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const sandbox = state.stripe_mode === "sandbox";
  return (
    <div className="settings" ref={box}>
      <button ref={btn} className="ghost settings-btn" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="M10 2.2v2.1M10 15.7v2.1M2.2 10h2.1M15.7 10h2.1M4.5 4.5L6 6M14 14l1.5 1.5M4.5 15.5L6 14M14 6l1.5-1.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        Settings
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" className={`caret${open ? " up" : ""}`}><path d="M2 4.2l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="menu" role="group" aria-label="Settings">
          <div className="menu-title">Environment</div>
          <div className="menu-row">
            <span>Stripe</span>
            <span className={`status ${sandbox ? "ok" : "warn"}`}>{sandbox ? "Sandbox" : "Offline mock"}</span>
          </div>
          <div className="menu-row">
            <span>AI</span>
            <span className={`status ${state.llm ? "ok" : "warn"}`}>{state.llm ?? "No key (fallback parser)"}</span>
          </div>
          <div className="menu-sep" />
          <div className="menu-title">Appearance</div>
          <div className="menu-row">
            <span>Theme</span>
            <div className="seg" role="group" aria-label="Theme">
              <button className={theme === "light" ? "on" : ""} aria-pressed={theme === "light"} onClick={() => theme !== "light" && flipTheme()}>Light</button>
              <button className={theme === "dark" ? "on" : ""} aria-pressed={theme === "dark"} onClick={() => theme !== "dark" && flipTheme()}>Dark</button>
            </div>
          </div>
          <div className="menu-sep" />
          <button className="ghost menu-action" onClick={() => { setOpen(false); onReset(); }}>Reset demo</button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 1. contract → rules

function ContractStep({ state, run }: { state: any; run: any }) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<{ rules: Rules; problems: string[] } | null>(null);
  const terms = state.terms;

  useEffect(() => {
    if (!text) api("/api/contract/sample").then((r) => setText(r.text));
  }, [text]);

  return (
    <section id="contract">
      <h2><span className="step">1</span> Contract → billing rules <span className="tag">AI</span></h2>
      <p className="hint">
        AI reads the signed speed addendum and extracts lanes, prices and exclusions. Every value must quote its
        clause; a quote that isn't in the contract blocks the lock. A person confirms, then the terms are hashed.
      </p>
      <p className="hint">
        Try it live: change a number in the contract (say 1,000 → 800 milliseconds) or add a clause, then extract again.
      </p>
      <div className="two">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={16} />
        <div>
          <div className="row">
            <button onClick={() => run("Reading the contract", async () => setDraft(await api("/api/contract/extract", { text })))}>
              Extract rules with AI
            </button>
            <button
              disabled={!draft || draft.problems.length > 0}
              onClick={() => run("Locking terms", async () => { await api("/api/contract/lock", { text, rules: draft!.rules }); setDraft(null); })}
            >
              Confirm &amp; lock
            </button>
          </div>
          {draft && <RulesView rules={draft.rules} problems={draft.problems} />}
          {!draft && terms && (
            <>
              <RulesView rules={terms.rules} problems={[]} />
              <div className="locked">
                <div>Locked {terms.locked_at}</div>
                <div className="mono">terms hash {terms.terms_hash.slice(0, 24)}…</div>
              </div>
              <h3>Learned latency baseline <span className="tag">AI</span></h3>
              <p className="hint">
                Fitted on the provider's past traffic: expected first-token time = a + b × prompt k-tokens + c if cached.
                Long prompts get proportionally longer lane limits. Locked into the hash.
              </p>
              <table>
                <thead><tr><th>Model</th><th>a (ms)</th><th>b (ms / 1k tokens)</th><th>c cached (ms)</th><th>samples</th></tr></thead>
                <tbody>
                  {Object.entries(terms.baseline).map(([model, p]: any) => (
                    <tr key={model}><td>{model}</td><td>{p.a}</td><td>{p.b}</td><td>{p.c}</td><td>{p.n}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
      {!draft && terms && <BaselineChart baseline={terms.baseline} />}
    </section>
  );
}

function RulesView({ rules, problems }: { rules: Rules; problems: string[] }) {
  return (
    <div className="rules">
      <div className="muted">
        {rules.provider} → {rules.customer} · purchased lane <b>{rules.purchased_lane}</b> · reference prompt{" "}
        {rules.reference_prompt_tokens.toLocaleString()} tokens · extracted by {rules.extracted_by}
      </div>
      <table>
        <thead><tr><th>Lane</th><th>First-token limit</th><th>Price / 1k requests</th><th>Clause</th></tr></thead>
        <tbody>
          {rules.lanes.map((l) => (
            <tr key={l.name}>
              <td><b>{l.name}</b></td>
              <td>{l.max_ttft_ms == null ? "best effort" : `${l.max_ttft_ms} ms`}</td>
              <td>{symbol()}{l.price_per_1k.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td className="quote">“{l.quote}”</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted">
        Exclusions: {rules.maintenance_windows.map((w) => `${w.day} ${w.start_utc}–${w.end_utc} UTC maintenance`).join(", ") || "none"}
        {rules.exclude_rate_limited && " · customer rate-limit"}
        {rules.exclude_buyer_network && " · customer's own network"}
      </div>
      {problems.length > 0 && <div className="error">Can't lock: {problems.join("; ")}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ 2. buyer subscribes

function BuyerStep({ state, run, refresh }: { state: any; run: any; refresh: () => void }) {
  const [email, setEmail] = useState("eng@atlas-health.example");
  const buyer = state.buyer;
  const params = new URLSearchParams(window.location.search);
  const mockSession = params.get("mock_checkout");
  const returned = params.get("checkout");

  // After a real Checkout, the webhook activates the buyer; poll until it does.
  useEffect(() => {
    if (returned !== "success" || buyer?.status === "active") return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [returned, buyer?.status, refresh]);

  return (
    <section id="buyer">
      <h2><span className="step">2</span> Buyer subscribes <span className="tag stripe">Stripe Checkout</span></h2>
      <p className="hint">The buyer subscribes to one metered price per lane and saves a card. No usage is charged yet.</p>
      {mockSession && buyer?.status !== "active" && (
        <div className="mock">
          Offline mock of Stripe Checkout (no Stripe key set).{" "}
          <button onClick={() => run("Completing mock checkout", async () => {
            await api(`/api/mock/complete-checkout/${mockSession}`, {});
            window.history.replaceState({}, "", "/");
          })}>Pay with test card 4242</button>
        </div>
      )}
      <div className="row">
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="buyer email" />
        <button
          disabled={!state.terms}
          onClick={() => run("Opening Checkout", async () => { const r = await api("/api/checkout", { email }); window.location.href = r.url; })}
        >
          Subscribe with Stripe Checkout
        </button>
        {buyer && (
          <span className={`badge ${buyer.status === "active" ? "ok" : "warn"}`}>
            {buyer.email}: {buyer.status}
            {buyer.stripe_customer_id && <span className="mono"> · {buyer.stripe_customer_id}</span>}
          </span>
        )}
      </div>
      {returned === "success" && buyer?.status !== "active" && <div className="muted">Waiting for the checkout.session.completed webhook…</div>}
    </section>
  );
}

// ------------------------------------------------------------------ 3. traffic → decisions

function TrafficStep({ state, run }: { state: any; run: any }) {
  const [buyerDelay, setBuyerDelay] = useState(0);
  const [providerDelay, setProviderDelay] = useState(0);
  const [n, setN] = useState(60);
  const [batch, setBatch] = useState<any>(null);
  const [rows, setRows] = useState<Decision[]>([]);
  const [story, setStory] = useState<any>(null);

  const send = () =>
    run("Sending traffic", async () => {
      const result = await api("/api/traffic", { n, buyer_delay_ms: buyerDelay, provider_delay_ms: providerDelay });
      setBatch(result);
      setRows(await api(`/api/decisions?batch_id=${result.batch_id}&limit=300`));
      setStory(null);
    });

  return (
    <section id="traffic">
      <h2><span className="step">3</span> Traffic → verified decisions</h2>
      <p className="hint">
        Each request is timed by the buyer's SDK, the provider's server and ProofSLO probes. ProofMeter matches both
        sides' records first; then fixed rules decide the lane. Code decides the money.
      </p>
      <div className="row">
        <label>Requests <input type="number" value={n} min={1} max={300} onChange={(e) => setN(+e.target.value)} /></label>
        <label>
          Buyer network
          <select value={buyerDelay} onChange={(e) => setBuyerDelay(+e.target.value)}>
            <option value={0}>normal</option>
            <option value={2500}>+2.5 s (slow)</option>
          </select>
        </label>
        <label>
          Provider
          <select value={providerDelay} onChange={(e) => setProviderDelay(+e.target.value)}>
            <option value={0}>normal</option>
            <option value={1500}>+1.5 s (degraded)</option>
            <option value={3500}>+3.5 s (very slow)</option>
          </select>
        </label>
        <button disabled={!state.terms} onClick={send}>Send traffic</button>
      </div>

      {batch && (
        <>
          <div className="chips">
            {Object.entries(batch.decision_counts).map(([k, v]: any) => (
              <span key={k} className={`chip d-${k}`}>{DECISION_LABEL[k] ?? k}: {v}</span>
            ))}
          </div>
          <div className="two">
            <div className="card">
              <h3>ProofMeter reconciliation</h3>
              <div>Provider records {batch.reconciliation.provider_records} · buyer records {batch.reconciliation.buyer_records}</div>
              <div><b>{batch.reconciliation.matched}</b> matched and billable · <b>{batch.reconciliation.held_back}</b> held back</div>
              <div className="muted">
                {Object.entries(batch.reconciliation.by_flag).map(([k, v]: any) => `${k.replace(/_/g, " ")}: ${v}`).join(" · ") || "no issues"}
              </div>
            </div>
            <div className="card">
              <h3>What happened <span className="tag">AI</span></h3>
              {story ? (
                <>
                  <p>{story.text}</p>
                  <div className="muted">by {story.by} · suggests a cause only; never changes a lane or an amount</div>
                </>
              ) : (
                <button className="ghost" onClick={() => run("Explaining", async () => setStory(await api(`/api/explain/${batch.batch_id}`)))}>
                  Explain this batch
                </button>
              )}
            </div>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Request</th><th>Model</th><th>Prompt</th><th>Expected</th><th>Provider</th><th>Buyer</th>
                  <th>Probe</th><th>Network</th><th>Decision</th><th>Billed lane</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.request_id} title={r.reason}>
                    <td className="mono">{r.request_id.slice(-6)}</td>
                    <td>{r.model}</td>
                    <td>{r.prompt_tokens.toLocaleString()}</td>
                    <td>{r.expected_ms} ms</td>
                    <td>{r.provider_ttft} ms</td>
                    <td>{r.buyer_ttft} ms</td>
                    <td>{r.probe_ttft ?? "—"}</td>
                    <td>{r.network_ms} ms</td>
                    <td><span className={`chip d-${r.decision}`}>{DECISION_LABEL[r.decision] ?? r.decision}</span></td>
                    <td><b>{r.billed_lane}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted">Hover a row to see the rule that decided it.</div>
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ 3b. one real AI request

function LiveStep({ state }: { state: any }) {
  const [prompt, setPrompt] = useState("In two sentences, why do interactive AI products care about time to first token?");
  const [providerDelay, setProviderDelay] = useState(0);
  const [answer, setAnswer] = useState("");
  const [timing, setTiming] = useState<{ sent: number; first: number | null } | null>(null);
  const [result, setResult] = useState<any>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  // The browser is the buyer SDK: it stamps when it sends and when the first token arrives.
  const send = async () => {
    setAnswer(""); setResult(null); setError(""); setStatus("Waiting for the first token…");
    const requestId = `live_${Date.now().toString(36)}`;
    const sent = Date.now();
    let first: number | null = null;
    try {
      const res = await fetch("/api/live/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, prompt, provider_delay_ms: providerDelay }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).detail || "Request failed");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (first === null && text.trim()) {
          first = Date.now();
          setTiming({ sent, first });
          setStatus("Streaming…");
        }
        setAnswer((a) => a + text);
      }
      setTiming({ sent, first });
      setStatus("Checking with the provider log and the probe…");
      setResult(await api("/api/live/report", { request_id: requestId, sent_ms: sent, first_token_ms: first }));
      setStatus("");
    } catch (e: any) {
      setError(e.message);
      setStatus("");
    }
  };

  return (
    <section id="live">
      <h2><span className="step">3b</span> One real AI request <span className="tag">live</span></h2>
      <p className="hint">
        {state.llm ? `Not simulated: the backend forwards this prompt to a real ${state.llm} model` : "No AI key set, so a simulated model answers here; with a key, the backend forwards this prompt to a real model"} as
        the provider and logs its timestamps; this browser is the buyer SDK; a probe hits the same model at the same
        moment. The same fixed rules decide the lane, and the request is billed with the rest at the next settlement.
      </p>
      <div className="row">
        <input style={{ flex: 1, minWidth: 320 }} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <label>
          Provider
          <select value={providerDelay} onChange={(e) => setProviderDelay(+e.target.value)}>
            <option value={0}>normal</option>
            <option value={3500}>+3.5 s (very slow)</option>
          </select>
        </label>
        <button disabled={!state.terms || !!status} onClick={send}>Send a real request</button>
      </div>
      {status && <div className="busy">{status}</div>}
      {error && <div className="error">{error}</div>}
      {answer && <div className="card answer">{answer}</div>}
      {timing?.first && !result && <div className="muted">Buyer SDK saw the first token after {timing.first - timing.sent} ms.</div>}
      {result && (
        <div className="card">
          <div className="row" style={{ margin: 0 }}>
            <span className={`chip d-${result.decision}`}>{DECISION_LABEL[result.decision] ?? result.decision}</span>
            <span>billed as <b>{result.billed_lane}</b></span>
          </div>
          <table>
            <thead><tr><th>Source</th><th>Time to first token</th></tr></thead>
            <tbody>
              <tr><td>Provider server log</td><td>{result.provider_ttft ?? "missing"} ms</td></tr>
              <tr><td>Buyer SDK (this browser)</td><td>{result.buyer_ttft ?? "missing"} ms</td></tr>
              <tr><td>ProofSLO probe</td><td>{result.probe_ttft ?? "missing"} ms</td></tr>
              <tr><td>Lane limits for this request</td><td>{Object.entries(result.lane_limits).map(([k, v]: any) => `${k} ≤ ${v ?? "∞"}`).join(" · ")}</td></tr>
            </tbody>
          </table>
          <div className="muted">{result.reason}</div>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ 4. billing

function BillingStep({ state, run }: { state: any; run: any }) {
  const [billing, setBilling] = useState<{ ledger: any; preview: Invoice | null; preview_error: string | null } | null>(null);
  const [lastSettle, setLastSettle] = useState<any>(null);
  const [correction, setCorrection] = useState<any>(null);
  const [why, setWhy] = useState<any>(null);
  const active = state.buyer?.status === "active";
  const invoice: Invoice | null = state.last_invoice;

  const load = () => run("Loading invoice preview", async () => setBilling(await api("/api/billing")));

  return (
    <section id="billing">
      <h2><span className="step">4</span> Bill verified usage <span className="tag stripe">Stripe Billing</span></h2>
      <p className="hint">
        Only matched, verified requests become meter events (one per lane per settlement, idempotent). Compare
        ProofSLO's ledger with Stripe's own invoice preview; they must match.
      </p>
      <div className="row">
        <button disabled={!active} onClick={() => run("Sending meter events", async () => { setLastSettle(await api("/api/settle", {})); setBilling(await api("/api/billing")); })}>
          Settle verified usage to Stripe
        </button>
        <button className="ghost" disabled={!active} onClick={load}>Refresh invoice preview</button>
        <button disabled={!active} onClick={() => run("Finalizing and charging", async () => { await api("/api/finalize", {}); setBilling(await api("/api/billing")); })}>
          Finalize &amp; charge invoice
        </button>
        <button disabled={!invoice} onClick={() => run("Applying late correction", async () => setCorrection(await api("/api/late-correction", {})))}>
          Late correction → credit note
        </button>
      </div>
      {!active && <div className="muted">Subscribe the buyer in step 2 first.</div>}
      {lastSettle && (
        <div className="muted">
          {lastSettle.settlement_id
            ? `Settlement ${lastSettle.settlement_id}: ${Object.entries(lastSettle.lane_counts).map(([k, v]) => `${v} ${k}`).join(", ")}`
            : lastSettle.message}
        </div>
      )}

      {billing && (
        <div className="two">
          <div className="card">
            <h3>ProofSLO ledger (open period)</h3>
            <InvoiceTable lines={billing.ledger.lines} total={billing.ledger.total_cents} />
          </div>
          <div className="card">
            <h3>Stripe invoice preview</h3>
            {billing.preview ? (
              <InvoiceTable lines={billing.preview.lines} total={billing.preview.total_cents} />
            ) : (
              <div className="error">{billing.preview_error}</div>
            )}
            <div className="muted">Stripe processes meter events asynchronously; refresh if it lags by a few seconds.</div>
          </div>
        </div>
      )}

      {invoice && (
        <div className="card">
          <h3>Last invoice</h3>
          <div>
            <span className="mono">{invoice.id}</span> · <b>{invoice.status}</b> · total {money(invoice.total_cents)}
            {invoice.amount_paid_cents != null && <> · paid {money(invoice.amount_paid_cents)}</>}
            {invoice.hosted_invoice_url && <> · <a href={invoice.hosted_invoice_url} target="_blank">open in Stripe</a></>}
          </div>
          <InvoiceTable lines={invoice.lines} total={invoice.total_cents} />
        </div>
      )}
      {active && (
        <div className="card">
          <h3>Why was I charged this? <span className="tag">AI</span></h3>
          <p className="hint">
            The buyer's view: AI explains each lane on the {invoice ? "last invoice" : "open bill"} from the verified
            decisions behind it. It explains only; the amounts come from the rules.
          </p>
          <button className="ghost" onClick={() => run("Explaining the invoice", async () => setWhy(await api(`/api/invoice/explain?scope=${invoice ? "last" : "open"}`)))}>
            Explain {invoice ? "the last invoice" : "the open bill"}
          </button>
          {why && (
            <>
              {why.lines.length === 0 && <div className="muted">Nothing billed yet: settle usage first.</div>}
              {why.lines.map((l: any) => (
                <p key={l.lane}><b>{l.lane}:</b> {l.text}</p>
              ))}
              <div className="muted">by {why.by}</div>
            </>
          )}
        </div>
      )}
      {(correction || state.corrections?.length > 0) && (
        <div className="card">
          <h3>Corrections after finalization</h3>
          {state.corrections.map((c: any) => (
            <div key={c.id}>
              <span className="mono">{c.credit_note_id}</span> · {money(c.amount_cents)} for {c.request_id.slice(-6)} — {c.reason}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function InvoiceTable({ lines, total }: { lines: InvoiceLine[]; total: number }) {
  return (
    <table>
      <thead><tr><th>Lane</th><th>Requests</th><th>Amount</th></tr></thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}><td>{l.lane}</td><td>{l.quantity ?? "—"}</td><td>{money(l.amount_cents)}</td></tr>
        ))}
        <tr className="total"><td>Total</td><td></td><td>{money(total)}</td></tr>
      </tbody>
    </table>
  );
}
