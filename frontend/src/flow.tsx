// The three working pages: Setup, Traffic, Billing. Each is built so the main job takes one or two clicks.
import { useEffect, useRef, useState } from "react";
import { api, ensureLocked, money, symbol } from "./api";
import { BaselineChart } from "./pages";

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
  exclude_failed_output?: boolean;
  exclude_invalid_json?: boolean;
  extracted_by: string;
};
type InvoiceLine = { lane: string; quantity: number; amount_cents: number };
type Invoice = { id: string; status: string; total_cents: number; amount_paid_cents?: number; hosted_invoice_url?: string; lines: InvoiceLine[] };
type Run = (label: string, fn: () => Promise<void>) => Promise<void>;

export const DECISION_LABEL: Record<string, string> = {
  on_time: "On time",
  provider_slow: "Slow at provider",
  buyer_network: "Buyer's network",
  disputed: "Disputed",
  excluded: "Excluded",
  failed_check: "Bad answer, not billed",
  resolved: "Resolved by a person",
};

// ================================================================ Setup: contract + subscribe

export function SetupPage({ state, run, refresh }: { state: any; run: Run; refresh: () => void }) {
  return (
    <>
      <ContractPanel state={state} run={run} />
      <SubscribePanel state={state} run={run} refresh={refresh} />
    </>
  );
}

function ContractPanel({ state, run }: { state: any; run: Run }) {
  const [text, setText] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [draft, setDraft] = useState<Rules | null>(null);
  const [needsApproval, setNeedsApproval] = useState(true);
  const [presets, setPresets] = useState<{ key: string; label: string }[]>([]);
  const terms = state.terms;

  useEffect(() => {
    if (!text) api("/api/contract/sample").then((r) => setText(r.text));
  }, [text]);
  useEffect(() => { api("/api/contract/presets").then(setPresets).catch(() => setPresets([])); }, []);

  const loadPreset = (key: string) =>
    run("Loading the contract", async () => {
      const r = await api(`/api/contract/sample?preset=${encodeURIComponent(key)}`);
      setText(r.text); setDraft(null); setProblems([]);
    });

  const lock = (rules: Rules) =>
    run("Locking the terms", async () => {
      await api("/api/contract/lock", { text, rules });
      setProblems([]); setDraft(null);
    });

  // AI reads the contract and the code checks every quote. With approval on, a person reviews the
  // rules and locks them; with it off, clean terms lock right away.
  const read = () =>
    run("Reading the contract", async () => {
      const d = await api("/api/contract/extract", { text });
      setProblems(d.problems); setDraft(d.rules);
      if (d.problems.length === 0 && !needsApproval) {
        await api("/api/contract/lock", { text, rules: d.rules });
        setDraft(null);
      }
    });

  return (
    <section id="contract">
      <h2>Contract <span className="tag">AI</span></h2>
      <p className="hint">AI reads the signed contract into billing rules. Every rule must quote its clause, and the quote is checked against the contract. A person approves before anything is locked.</p>
      <div className="row">
        <button className={terms && !draft ? "ghost" : ""} onClick={read}>{terms ? "Read again" : "Read contract"}</button>
        {draft && problems.length === 0 && needsApproval && (
          <button onClick={() => lock(draft)}>Approve &amp; lock</button>
        )}
        <label className="muted-inline">
          <input type="checkbox" checked={needsApproval} onChange={(e) => setNeedsApproval(e.target.checked)} /> A person approves before locking
        </label>
        {terms && !draft && <span className="status ok">Locked · <span className="mono">{terms.terms_hash.slice(0, 10)}…</span></span>}
        {draft && problems.length === 0 && needsApproval && <span className="status warn">Read, not locked yet: review the rules</span>}
      </div>
      {presets.length > 1 && (
        <div className="row">
          <span className="muted-inline">Contract:</span>
          {presets.map((p) => <button key={p.key} className="ghost" onClick={() => loadPreset(p.key)}>{p.label}</button>)}
        </div>
      )}

      {draft && <RulesView rules={draft} problems={problems} />}
      {!draft && terms && <RulesView rules={terms.rules} problems={[]} />}

      <details>
        <summary>Contract text <span className="muted-inline">edit it to try your own numbers</span></summary>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={14} />
      </details>
      {terms && (
        <details>
          <summary>How "fast" is judged <span className="muted-inline">learned from past traffic</span></summary>
          <BaselineChart baseline={terms.baseline} />
        </details>
      )}
    </section>
  );
}

function RulesView({ rules, problems }: { rules: Rules; problems: string[] }) {
  return (
    <div className="rules">
      <div className="muted">
        {rules.provider} → {rules.customer} · buyer purchased the <b>{rules.purchased_lane}</b> lane
      </div>
      <table>
        <thead><tr><th>Lane</th><th>First-token limit</th><th>Price / 1k requests</th><th>Clause it came from</th></tr></thead>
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
        Not counted against the provider: {[
          ...rules.maintenance_windows.map((w) => `${w.day} ${w.start_utc}–${w.end_utc} UTC maintenance`),
          rules.exclude_rate_limited && "the customer's rate limit",
          rules.exclude_buyer_network && "the customer's own network",
        ].filter(Boolean).join(", ") || "nothing"}
        {(rules.exclude_failed_output || rules.exclude_invalid_json) && <> · Not billed: {[
          rules.exclude_failed_output && "empty or cut-off answers",
          rules.exclude_invalid_json && "invalid JSON when JSON was asked for",
        ].filter(Boolean).join(", ")} (both sides must agree)</>}
      </div>
      {problems.length > 0 && <div className="error">Not locked: {problems.join("; ")}</div>}
    </div>
  );
}

function SubscribePanel({ state, run, refresh }: { state: any; run: Run; refresh: () => void }) {
  const [email, setEmail] = useState("eng@atlas-health.example");
  const buyer = state.buyer;
  const active = buyer?.status === "active";
  const params = new URLSearchParams(window.location.search);
  const mockSession = params.get("mock_checkout");
  const returned = params.get("checkout");

  // After a real Checkout, the webhook activates the buyer; poll until it does.
  useEffect(() => {
    if (returned !== "success" || active) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [returned, active, refresh]);

  return (
    <section id="buyer">
      <h2>Subscribe the buyer <span className="tag stripe">Stripe</span></h2>
      <p className="hint">The buyer saves a card with Stripe Checkout. Nothing is charged until you bill usage.</p>
      {mockSession && !active && (
        <div className="mock">
          Offline mock of Stripe Checkout (no Stripe key set).{" "}
          <button onClick={() => run("Completing mock checkout", async () => {
            await api(`/api/mock/complete-checkout/${mockSession}`, {});
            window.history.replaceState({}, "", "/#/setup");
          })}>Pay with test card 4242</button>
        </div>
      )}
      {active ? (
        <div className="row"><span className="status ok">Subscribed · {buyer.email}</span></div>
      ) : (
        <div className="row">
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="buyer email" aria-label="Buyer email" />
          <button
            onClick={() => run("Opening Checkout", async () => {
              await ensureLocked(!!state.terms);   // a fresh reset has no terms yet: lock them first
              const r = await api("/api/checkout", { email });
              window.location.href = r.url;
            })}
          >
            Subscribe with Stripe
          </button>
          <button
            className="ghost"
            title="No card is saved now: the buyer pays the invoice on Stripe's own page when it is charged."
            onClick={() => run("Subscribing without Checkout", async () => {
              await ensureLocked(!!state.terms);
              await api("/api/subscribe-direct", { email });
            })}
          >
            Subscribe without Checkout
          </button>
          {returned === "success" && <span className="status warn">Waiting for Stripe to confirm…</span>}
        </div>
      )}
    </section>
  );
}

// ================================================================ Traffic: send requests + one real request

const SCENARIOS = [
  { key: "normal", label: "Normal", buyer: 0, provider: 0, bad: 0 },
  { key: "buyer", label: "Slow buyer network", buyer: 3500, provider: 0, bad: 0 },
  { key: "provider", label: "Slow provider", buyer: 0, provider: 3500, bad: 0 },
  { key: "broken", label: "Broken answers", buyer: 0, provider: 0, bad: 0.3 },
];

export function TrafficPage({ state, run }: { state: any; run: Run }) {
  return (
    <>
      <TrafficPanel state={state} run={run} />
      <LivePanel state={state} />
    </>
  );
}

function TrafficPanel({ state, run }: { state: any; run: Run }) {
  const [scenario, setScenario] = useState("normal");
  const [batch, setBatch] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [story, setStory] = useState<any>(null);
  const N = 60;

  // One click sends the batch and brings back the plain-language summary with it.
  const send = () =>
    run("Sending traffic", async () => {
      const sc = SCENARIOS.find((s) => s.key === scenario)!;
      const result = await api("/api/traffic", { n: N, buyer_delay_ms: sc.buyer, provider_delay_ms: sc.provider, bad_output_rate: sc.bad });
      setBatch(result);
      setStory(null);
      setRows(await api(`/api/decisions?batch_id=${result.batch_id}&limit=300`));
      try { setStory(await api(`/api/explain/${result.batch_id}`)); } catch { /* the numbers above still stand */ }
    });

  return (
    <section id="traffic">
      <h2>Send traffic</h2>
      <p className="hint">Each request is timed by the buyer, the provider and a ProofSLO probe. Pick a situation and send {N} requests.</p>
      <div className="row">
        <div className="seg" role="group" aria-label="Situation">
          {SCENARIOS.map((s) => (
            <button key={s.key} className={scenario === s.key ? "on" : ""} aria-pressed={scenario === s.key} onClick={() => setScenario(s.key)}>{s.label}</button>
          ))}
        </div>
        <button disabled={!state.terms} onClick={send}>Send {N} requests</button>
        {!state.terms && <span className="muted-inline">Lock the contract first.</span>}
      </div>

      {batch && (
        <>
          <div className="chips">
            {Object.entries(batch.decision_counts).map(([k, v]: any) => (
              <span key={k} className={`chip d-${k}`}>{DECISION_LABEL[k] ?? k}: {v}</span>
            ))}
          </div>
          <p className="muted">
            {batch.reconciliation.matched} requests matched on both sides and can be billed ·{" "}
            {batch.reconciliation.held_back} held back (duplicates, retries, missing records).
          </p>
          {story && <p className="story">{story.text}</p>}
          <details>
            <summary>See every request <span className="muted-inline">hover a row for the rule that decided it</span></summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr><th>Request</th><th>Prompt tokens</th><th>Provider</th><th>Buyer</th><th>Probe</th><th>Outcome</th><th>Billed in</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.request_id} title={r.reason}>
                      <td className="mono">{r.request_id.slice(-6)}</td>
                      <td>{r.prompt_tokens.toLocaleString()}</td>
                      <td>{r.provider_ttft} ms</td>
                      <td>{r.buyer_ttft} ms</td>
                      <td>{r.probe_ttft != null ? `${r.probe_ttft} ms` : "—"}</td>
                      <td><span className={`chip d-${r.decision}`}>{DECISION_LABEL[r.decision] ?? r.decision}</span></td>
                      <td><b>{r.billed_lane}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

// When the request asked for JSON, the buyer's SDK checks the reply parses (a ```json fence is allowed).
const isValidJson = (text: string) => {
  let t = text.trim();
  if (t.startsWith("```")) t = t.slice(t.indexOf("\n") + 1, t.lastIndexOf("```"));
  try { JSON.parse(t); return true; } catch { return false; }
};

// The buyer's own mechanical check of what arrived: something came back, it is not an error, and it was not cut off mid-sentence.
const isGoodAnswer = (text: string) => {
  const t = text.trim();
  return t.length > 0 && !t.includes("[model error") && /[.!?)\"'\]*\u2026]$/.test(t);
};

function LivePanel({ state }: { state: any }) {
  const [prompt, setPrompt] = useState("In two sentences, why do interactive AI products care about time to first token?");
  const [slow, setSlow] = useState(false);
  const [cut, setCut] = useState(false);
  const [asJson, setAsJson] = useState(false);
  const [answer, setAnswer] = useState("");
  const [result, setResult] = useState<any>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  // This browser acts as the buyer's SDK: it stamps when it sends and when the first token arrives.
  const send = async () => {
    setAnswer(""); setResult(null); setError(""); setStatus("Waiting for the first token…");
    const requestId = `live_${Date.now().toString(36)}`;
    const sent = Date.now();
    let first: number | null = null;
    let full = "";
    try {
      const res = await fetch("/api/live/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_id: requestId,
          prompt: asJson ? `${prompt}\n\nReply with only a JSON object with the keys "answer" and "confidence". No other text.` : prompt,
          provider_delay_ms: slow ? 3500 : 0, break_output: cut, json_required: asJson,
        }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).detail || "Request failed");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (first === null && chunk.trim()) { first = Date.now(); setStatus("Streaming…"); }
        full += chunk;
        setAnswer((a) => a + chunk);
      }
      setStatus("Checking all three clocks…");
      setResult(await api("/api/live/report", { request_id: requestId, sent_ms: sent, first_token_ms: first, output_ok: asJson ? !full.includes("[model error") && isValidJson(full) : isGoodAnswer(full) }));
      setStatus("");
    } catch (e: any) {
      setError(e.message);
      setStatus("");
    }
  };

  return (
    <section id="live">
      <h2>Try one real AI request <span className="tag">live</span></h2>
      <p className="hint">
        {state.llm ? `A real ${state.llm} model answers` : "A simulated model answers (no AI key set)"}. It is timed by the provider, by this browser and by a probe, then billed by the same rules.
      </p>
      <div className="row">
        <input className="grow" value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="Prompt" />
        <label className="check"><input type="checkbox" checked={slow} onChange={(e) => setSlow(e.target.checked)} /> Slow provider</label>
        <label className="check"><input type="checkbox" checked={cut} onChange={(e) => setCut(e.target.checked)} /> Cut the answer off</label>
        <label className="check" title="Both sides check the reply is valid JSON; a contract with a JSON clause does not bill invalid replies">
          <input type="checkbox" checked={asJson} onChange={(e) => setAsJson(e.target.checked)} /> Ask for JSON
        </label>
        <button disabled={!state.terms || !!status} onClick={send}>Send</button>
      </div>
      {status && <p className="muted"><span className="pulse inline" /> {status}</p>}
      {error && <div className="error">{error}</div>}
      {answer && <div className="card answer">{answer}</div>}
      {result && (
        <div className="card">
          <div className="row tight">
            <span className={`chip d-${result.decision}`}>{DECISION_LABEL[result.decision] ?? result.decision}</span>
            <span>billed in the <b>{result.billed_lane}</b> lane</span>
          </div>
          <p className="muted">
            Provider {result.provider_ttft ?? "missing"} ms · Buyer {result.buyer_ttft ?? "missing"} ms · Probe {result.probe_ttft ?? "missing"} ms
          </p>
          <p className="muted">{result.reason}</p>
        </div>
      )}
    </section>
  );
}

// ================================================================ Billing: bill usage, then charge

export function BillingPage({ state, run, go, refresh }: { state: any; run: Run; go: (p: string) => void; refresh: () => void }) {
  const [billing, setBilling] = useState<{ ledger: any; preview: Invoice | null; preview_error: string | null } | null>(null);
  const [why, setWhy] = useState<any>(null);
  const [waiting, setWaiting] = useState(false);
  const tries = useRef(0);
  const active = state.buyer?.status === "active";
  const invoice: Invoice | null = state.last_invoice;

  const load = async () => setBilling(await api("/api/billing"));
  const explain = async (scope: string) => { try { setWhy(await api(`/api/invoice/explain?scope=${scope}`)); } catch { /* optional */ } };

  // While an invoice waits for the cardholder to approve it in Stripe, watch for the invoice.paid webhook.
  useEffect(() => {
    if (invoice?.status !== "open") return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [invoice?.status, refresh]);

  const matches = !!billing?.preview && Math.round(billing.preview.total_cents) === Math.round(billing.ledger.total_cents);

  // Stripe counts usage a little after it is sent. Watch until its total equals ours.
  useEffect(() => {
    if (!waiting) return;
    if (matches || tries.current > 30) { setWaiting(false); return; }
    const t = setTimeout(async () => { tries.current += 1; try { await load(); } catch { /* retry */ } }, 3000);
    return () => clearTimeout(t);
  }, [waiting, billing, matches]);

  const billUsage = () =>
    run("Billing usage", async () => {
      await api("/api/settle", {});
      await load();
      tries.current = 0;
      setWaiting(true);
      explain("open");
    });

  const charge = () =>
    run("Charging the invoice", async () => {
      await api("/api/finalize", {});
      await load();
      setWaiting(false);
      explain("last");
    });

  const lateCorrection = () => run("Applying a late correction", async () => { await api("/api/late-correction", {}); });
  const [declined, setDeclined] = useState("");
  const declinedCard = () => run("Trying a declined card", async () => { setDeclined((await api("/api/test-declined-card", {})).message); });

  const hasOpen = !!billing && billing.ledger.lines.length > 0;

  return (
    <section id="billing">
      <h2>Bill usage <span className="tag stripe">Stripe</span></h2>
      <p className="hint">Send the verified usage to Stripe, check it matches, then charge the invoice.</p>
      {!active ? (
        <div className="row">
          <span className="muted-inline">The buyer has not subscribed yet.</span>
          <button className="ghost" onClick={() => go("setup")}>Go to Setup</button>
        </div>
      ) : (
        <div className="row">
          <button onClick={billUsage}>Bill usage</button>
          <button disabled={!hasOpen || !matches} onClick={charge}>Charge invoice</button>
          {waiting && <span className="status warn">Waiting for Stripe to count the usage…</span>}
          {matches && !invoice && <span className="status ok">Stripe matches our numbers</span>}
          <button className="ghost" title="Stripe's always-declined test card: Stripe refuses it for real, the app records the failure" onClick={declinedCard}>
            Test a declined card
          </button>
        </div>
      )}
      {declined && <div className="notice"><p><b>Payment failure test:</b> {declined}. The buyer's subscription and working card are unchanged.</p></div>}

      {billing && hasOpen && (
        <div className="two">
          <div className="card">
            <h3>Our ledger</h3>
            <InvoiceTable lines={billing.ledger.lines} total={billing.ledger.total_cents} />
          </div>
          <div className="card">
            <h3>Stripe's preview {matches && <span className="status ok">matches</span>}</h3>
            {billing.preview ? <InvoiceTable lines={billing.preview.lines} total={billing.preview.total_cents} />
              : <div className="error">{billing.preview_error}</div>}
          </div>
        </div>
      )}

      {invoice && (
        <div className="card">
          <h3>Invoice {invoice.status === "paid" && <span className="status ok">paid</span>}{invoice.status === "open" && <span className="status warn">waiting for approval</span>}</h3>
          {invoice.status === "open" && (
            <div className="notice">
              <p>
                The buyer approves this payment on Stripe's invoice page (Indian bank rules need the cardholder to
                approve recurring charges; use test card 4000 0035 6000 0008 and complete the test 3D Secure step).
                This page updates by itself when Stripe confirms.
              </p>
              {invoice.hosted_invoice_url && (
                <a className="btn" href={invoice.hosted_invoice_url} target="_blank" rel="noreferrer">Approve payment in Stripe</a>
              )}
            </div>
          )}
          <p className="muted">
            Total {money(invoice.total_cents)}
            {invoice.amount_paid_cents != null && <> · paid {money(invoice.amount_paid_cents)}</>}
            {invoice.hosted_invoice_url && <> · <a href={invoice.hosted_invoice_url} target="_blank" rel="noreferrer">open in Stripe</a></>}
          </p>
          <InvoiceTable lines={invoice.lines} total={invoice.total_cents} />
          <div className="row"><button className="ghost" onClick={lateCorrection}>Test a late correction</button></div>
        </div>
      )}

      {why && why.lines.length > 0 && (
        <div className="card">
          <h3>Why this amount <span className="tag">AI</span></h3>
          {why.lines.map((l: any) => <p key={l.lane}><b>{l.lane}:</b> {l.text}</p>)}
        </div>
      )}

      {state.corrections?.length > 0 && (
        <div className="card">
          <h3>Corrections after the invoice</h3>
          {state.corrections.map((c: any) => (
            <p key={c.id} className="muted"><span className="mono">{c.credit_note_id}</span> · {money(c.amount_cents)} credited for {c.request_id.slice(-6)} — {c.reason}</p>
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
