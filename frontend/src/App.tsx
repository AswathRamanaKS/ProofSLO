import { useCallback, useEffect, useState } from "react";
import { api, money } from "./api";

type Lane = { name: string; max_ttft_ms: number | null; price_per_1k_usd: number; quote: string };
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

  const refresh = useCallback(async () => {
    try {
      setState(await api("/api/state"));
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
      <header>
        <div>
          <h1>ProofSLO</h1>
          <p className="sub">Bill every AI request at the speed it actually delivered.</p>
        </div>
        <div className="badges">
          <span className={`badge ${state.stripe_mode === "sandbox" ? "ok" : "warn"}`}>
            Stripe: {state.stripe_mode === "sandbox" ? "sandbox" : "offline mock"}
          </span>
          <span className={`badge ${state.llm ? "ok" : "warn"}`}>AI: {state.llm ?? "no key (fallback parser)"}</span>
          <button className="ghost" onClick={() => run("Resetting", () => api("/api/reset", {}))}>
            Reset demo
          </button>
        </div>
      </header>

      {busy && <div className="busy">{busy}…</div>}
      {error && <div className="error">{error}</div>}

      <ContractStep state={state} run={run} />
      <BuyerStep state={state} run={run} refresh={refresh} />
      <TrafficStep state={state} run={run} />
      <BillingStep state={state} run={run} />
      <EventsPanel state={state} />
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
    <section>
      <h2><span className="step">1</span> Contract → billing rules <span className="tag">AI</span></h2>
      <p className="hint">
        AI reads the signed speed addendum and extracts lanes, prices and exclusions. Every value must quote its
        clause; a quote that isn't in the contract blocks the lock. A person confirms, then the terms are hashed.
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
                <div>🔒 Locked {terms.locked_at}</div>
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
              <td>${l.price_per_1k_usd.toFixed(2)}</td>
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
    <section>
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
    <section>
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

// ------------------------------------------------------------------ 4. billing

function BillingStep({ state, run }: { state: any; run: any }) {
  const [billing, setBilling] = useState<{ ledger: any; preview: Invoice | null; preview_error: string | null } | null>(null);
  const [lastSettle, setLastSettle] = useState<any>(null);
  const [correction, setCorrection] = useState<any>(null);
  const active = state.buyer?.status === "active";
  const invoice: Invoice | null = state.last_invoice;

  const load = () => run("Loading invoice preview", async () => setBilling(await api("/api/billing")));

  return (
    <section>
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

function EventsPanel({ state }: { state: any }) {
  if (!state.events?.length) return null;
  return (
    <section>
      <h2>Stripe webhooks received</h2>
      {state.events.map((e: any) => (
        <div key={e.id} className="event">
          <span className="mono">{e.received_at}</span> <b>{e.type}</b> — {e.summary}
        </div>
      ))}
    </section>
  );
}
