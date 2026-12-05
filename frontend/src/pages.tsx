import { useEffect, useState } from "react";
import { api, ensureLocked, money } from "./api";
import { BarList, ChartCard, Columns, DECISIONS, Donut, Kpi, Legend, Lines, Point, Scatter, StackedBars, nf } from "./charts";

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "0%");

function useAnalytics(state: any) {
  const [a, setA] = useState<any>(null);
  useEffect(() => {
    let live = true;
    api("/api/analytics").then((r) => live && setA(r)).catch(() => live && setA({ has_data: false }));
    return () => { live = false; };
  }, [state]);
  return a;
}

/** The one thing to do next, worked out from where the demo is. */
function NextStep({ state, a, go, onSample }: { state: any; a: any; go: (p: string) => void; onSample?: () => void }) {
  const requests = a?.requests ?? 0;
  const settled = (a?.settlements ?? []).length > 0;
  const subscribed = state.buyer?.status === "active";
  let step: { title: string; text: string; cta?: string; page?: string };
  if (!state.terms) step = { title: "Set up the contract", text: "AI reads the speed contract and locks the billing rules. One click.", cta: "Start setup", page: "setup" };
  else if (!subscribed) step = { title: "Subscribe the buyer", text: "Save a test card with Stripe Checkout.", cta: "Subscribe", page: "setup" };
  else if (!requests) step = { title: "Send some traffic", text: "Pick a situation and send requests to see how each is decided.", cta: "Send traffic", page: "traffic" };
  else if (!settled) step = { title: "Bill the verified usage", text: "Send the verified usage to Stripe.", cta: "Go to billing", page: "billing" };
  else if (!state.last_invoice) step = { title: "Charge the invoice", text: "Stripe matches our numbers. Close the period and charge the card.", cta: "Go to billing", page: "billing" };
  else step = { title: "All done", text: "The invoice is paid. Try a late correction, or send more traffic." };
  return (
    <section className="next">
      <div>
        <div className="next-title">Next: {step.title}</div>
        <div className="muted">{step.text}</div>
      </div>
      <div className="row tight">
        {onSample && !requests && <button className="ghost" onClick={onSample}>Load sample data</button>}
        {step.cta && <button onClick={() => go(step.page!)}>{step.cta}</button>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- overview

export function Overview({ state, go, run }: { state: any; go: (p: string) => void; run: (label: string, fn: () => Promise<void>) => Promise<void> }) {
  const data = useAnalytics(state);
  if (!data) return <section><p className="muted">Loading the numbers…</p></section>;
  const hero = (
    <header className="hero">
      <h2>Pay for what your AI actually delivered.</h2>
      <p>AI reads the contract. Every call is traced and checked against what was promised: how fast it was, and whether the answer was usable. Fixed rules decide the bill, and Stripe charges it.</p>
    </header>
  );

  // The charts are always on the page. Before any traffic they show empty, so the layout is visible after a reset.
  const ruleLanes = (state.terms?.rules?.lanes ?? [{ name: "fast", price_per_1k: 0 }, { name: "standard", price_per_1k: 0 }, { name: "slow", price_per_1k: 0 }]);
  const a: any = {
    has_data: false, requests: 0, purchased_lane: state.terms?.rules?.purchased_lane ?? "fast",
    by_decision: { on_time: 0, provider_slow: 0, buyer_network: 0, disputed: 0, excluded: 0 },
    by_billed_lane: Object.fromEntries(ruleLanes.map((l: any) => [l.name, 0])),
    lanes: ruleLanes, billed_minor: 0, purchased_minor: 0, adjustment_minor: 0, held_back: 0, flag_totals: {},
    ratio_standard: 3, points: [], network_ms: [], batches: [], settlements: [], corrections: [],
    ...data,
  };
  const empty = !data.has_data;
  const loadSample = () => run("Loading sample data", async () => {
    await ensureLocked(!!state.terms);
    await api("/api/traffic", { n: 120 });
    await api("/api/traffic", { n: 60, buyer_delay_ms: 3500 });
    await api("/api/traffic", { n: 60, provider_delay_ms: 3500 });
  });

  const n: number = a.requests;
  const d = a.by_decision;
  const decided = DECISIONS.map((x) => ({ ...x, value: d[x.key] ?? 0 }));
  const flagNames: Record<string, string> = {
    duplicate: "Duplicate records",
    retry_superseded: "Superseded retries",
    missing_on_buyer: "Missing on buyer side",
    missing_on_provider: "Missing on provider side",
  };

  // scatter: classes folded to three so colours stay distinguishable
  const classes = [
    { key: "within", label: "Inside its limit", color: "var(--c1)" },
    { key: "over", label: "Over a limit: repriced", color: "var(--c2)" },
    { key: "other", label: "Disputed or excluded", color: "var(--c-other)" },
  ];
  const clsOf = (k: string) => (k === "provider_slow" ? "over" : k === "disputed" || k === "excluded" || k === "failed_check" ? "other" : "within");
  const labelOf = (k: string) => DECISIONS.find((x) => x.key === k)?.label ?? k;
  const points: Point[] = a.points.map((p: any) => ({ tokens: p.tokens, ratio: p.ratio, ttft: p.ttft, limit: p.limit, cls: clsOf(p.decision), label: labelOf(p.decision) }));
  const classCount = (k: string) => points.filter((p) => p.cls === k).length;

  // network delay histogram with uneven buckets (most requests are small, a few are large)
  const edges = [0, 100, 250, 500, 1000, 2000, 4000, Infinity];
  const names = ["< 100 ms", "100–250", "250–500", "0.5–1 s", "1–2 s", "2–4 s", "4 s +"];
  const bins = names.map((label, i) => ({
    label,
    value: (a.network_ms as number[]).filter((v) => v >= edges[i] && v < edges[i + 1]).length,
  }));

  const batches = (a.batches as any[]).slice(-8);
  const laneColors = ["var(--seq1)", "var(--seq2)", "var(--seq3)"];
  const laneRows = a.lanes.map((l: any, i: number) => {
    const count = a.by_billed_lane[l.name] ?? 0;
    return { name: l.name, count, color: laneColors[i] ?? "var(--seq3)", price: l.price_per_1k };
  });

  const notBilledCount = a.by_billed_lane?.none ?? 0;
  const topLane = [...laneRows].sort((p: any, q: any) => q.count - p.count)[0];
  return (
    <>
      {hero}
      <NextStep state={state} a={a} go={go} onSample={loadSample} />
      <section className="savings">
        <div>
          <div className="savings-label">Saved by paying only for what was delivered</div>
          <div className="savings-value">{money(a.adjustment_minor)}</div>
        </div>
        <p>
          {empty ? <>Send some traffic, or load sample data, to see how much the buyer saves.</> : a.adjustment_minor > 0
            ? <>That is {pct(a.adjustment_minor, a.purchased_minor)} less than the {money(a.purchased_minor)} the buyer would have paid with no checks. Billed: <b>{money(a.billed_minor)}</b> for {nf(n)} requests.</>
            : <>Every request arrived inside its lane, so nothing needed repricing. Billed: <b>{money(a.billed_minor)}</b> for {nf(n)} requests.</>}
        </p>
      </section>
      <section className="plain-glass">
        <div className="kpis kpis-flush kpis-4">
          <Kpi label="Requests verified" value={nf(n)} sub="matched on both sides" />
          <Kpi label="Delivered on time" value={pct(d.on_time, n)} sub={`${nf(d.on_time)} of ${nf(n)}`} />
          <Kpi label="Repriced, provider slow" value={nf(d.provider_slow)} sub={`${pct(d.provider_slow, n)} billed in a slower lane`} />
          <Kpi label="Buyer's network" value={nf(d.buyer_network)} sub="no change to the bill" />
        </div>
      </section>

      <div className="chart-grid">
        <ChartCard
          title="Were requests on time?"
          takeaway={empty ? "No requests yet. Send traffic or load sample data." : `${pct(d.on_time, n)} were on time. ${nf(d.provider_slow)} were slow because of the provider, ${nf(d.buyer_network)} because of the buyer's own network.${d.failed_check ? ` ${nf(d.failed_check)} had a bad answer and were not billed.` : ""}`}
          table={{ head: ["Outcome", "Requests", "Share", "Meaning"], rows: decided.map((x) => [x.label, x.value, pct(x.value, n), x.hint]) }}
        >
          <Donut
            centerValue={empty ? "–" : pct(d.on_time, n)} centerLabel={empty ? "no data yet" : "on time"}
            slices={[...decided].sort((p, q) => q.value - p.value).map((x) => ({ label: x.label, value: x.value, color: x.color, tip: x.hint }))}
          />
        </ChartCard>

        <ChartCard
          title="What the buyer pays"
          takeaway={empty ? "Fills in once requests are billed." : a.adjustment_minor > 0
            ? `Billed ${money(a.billed_minor)} instead of ${money(a.purchased_minor)}: ${money(a.adjustment_minor)} less, because slow requests were billed in a cheaper lane.`
            : `Billed ${money(a.billed_minor)}. Nothing needed repricing.`}
          table={{ head: ["", "Amount"], rows: [["If every request were billed in the purchased lane", money(a.purchased_minor)], ["Billed after verification", money(a.billed_minor)], ["Returned through repricing", money(a.adjustment_minor)]] }}
        >
          <BarList max={Math.max(a.purchased_minor, a.billed_minor)} rows={[
            { label: "Without checks", value: a.purchased_minor, color: "var(--c-other)", display: money(a.purchased_minor), tip: "The bill if every request were charged at the purchased lane's price" },
            { label: "With ProofSLO", value: a.billed_minor, color: "var(--c1)", display: money(a.billed_minor), tip: "Each request in the lane it really delivered" },
          ]} />
        </ChartCard>

        <ChartCard
          title="Which lane was each request billed in?"
          takeaway={empty ? "Shows where requests land once they are timed." : `${pct(topLane.count, n)} were billed in the ${topLane.name} lane.`}
          table={{ head: ["Lane", "Requests", "Price / 1k"], rows: laneRows.map((l: any) => [l.name, l.count, money(l.price * 100)]) }}
        >
          <Donut
            centerValue={empty ? "–" : pct(topLane.count, n)} centerLabel={empty ? "no data yet" : `in ${topLane.name}`}
            slices={[
              ...laneRows.map((l: any) => ({ label: `${l.name} (${money(l.price * 100)} per 1k)`, value: l.count, color: l.color, tip: `Billed in the ${l.name} lane` })),
              ...(notBilledCount > 0 ? [{ label: "Not billed (bad answer)", value: notBilledCount, color: "var(--c5)", tip: "Empty or cut-off answers confirmed by both sides" }] : []),
            ]}
          />
        </ChartCard>

        <ChartCard
          title="Each batch you sent"
          takeaway={empty ? "One row per batch you send will appear here." : "One row per batch. The colours show how its requests turned out."}
          table={{ head: ["Batch", "Requests", ...DECISIONS.map((x) => x.label), "Held back"], rows: batches.map((b, i) => [`Batch ${a.batches.length - batches.length + i + 1}`, b.n, ...DECISIONS.map((x) => b.counts[x.key] ?? 0), b.held_back]) }}
          legend={<Legend items={DECISIONS.map((x) => ({ label: x.label, color: x.color, value: nf(d[x.key] ?? 0) }))} />}
        >
          <StackedBars rows={batches.map((b, i) => ({
            label: b.batch_id === "live" ? "Live request" : `Batch ${a.batches.length - batches.length + i + 1}`,
            total: b.n,
            parts: DECISIONS.map((x) => ({ key: x.key, label: x.label, color: x.color, value: b.counts[x.key] ?? 0 })),
          }))} />
        </ChartCard>
      </div>

      <details className="more">
        <summary>More detail <span className="muted-inline">timing, delays, removed records, latest decisions</span></summary>
        <div className="chart-grid">
          <ChartCard
            wide
            title="How long each request waited"
            subtitle="One dot per request. Dots above the dashed Fast limit waited longer than the Fast lane allows for that prompt size (long prompts are allowed more time). 1× means exactly at the limit."
            table={{ head: ["Prompt tokens", "First token (ms)", "Its Fast limit (ms)", "× limit", "Outcome"], rows: a.points.slice(-60).map((p: any) => [nf(p.tokens), nf(p.ttft), nf(p.limit), p.ratio.toFixed(2), labelOf(p.decision)]) }}
            legend={<Legend items={classes.map((c) => ({ label: c.label, color: c.color, value: nf(classCount(c.key)) }))} />}
          >
            <Scatter points={points} classes={classes} standardRatio={a.ratio_standard} />
          </ChartCard>

          <ChartCard
            title="Delay on the buyer's side"
            subtitle="Large delays are the buyer's own network, which the contract excludes."
            table={{ head: ["Extra delay", "Requests"], rows: bins.map((b) => [b.label, b.value]) }}
          >
            <Columns bins={bins} unit="extra delay between the provider and the buyer" />
          </ChartCard>

          <ChartCard
            title="Records removed before billing"
            subtitle="So nothing is billed twice or on one side's word."
            table={{ head: ["Reason", "Records"], rows: Object.entries(a.flag_totals).map(([k, v]) => [flagNames[k] ?? k, v as number]) }}
          >
            {Object.keys(a.flag_totals).length === 0
              ? <p className="muted">Nothing removed yet.</p>
              : <BarList rows={Object.entries(a.flag_totals).sort((p: any, q: any) => q[1] - p[1]).map(([k, v]: any) => ({
                  label: flagNames[k] ?? k, value: v, color: "var(--seq2)", tip: `${v} records`,
                }))} />}
          </ChartCard>

          <LatestDecisions state={state} />
        </div>
      </details>
    </>
  );
}

function LatestDecisions({ state }: { state: any }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { api("/api/decisions?limit=8").then(setRows).catch(() => setRows([])); }, [state]);
  return (
    <figure className="chart-card">
      <figcaption>
        <div>
          <h3>Latest decisions</h3>
          <p className="chart-sub">The newest requests and the reason each landed where it did.</p>
        </div>
      </figcaption>
      <div className="scroll small">
        <table>
          <thead><tr><th>Request</th><th>Outcome</th><th>Billed</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.request_id} title={r.reason}>
                <td className="mono">{String(r.request_id).slice(-8)}</td>
                <td><span className={`chip d-${r.decision}`}>{DECISIONS.find((x) => x.key === r.decision)?.label ?? r.decision}</span></td>
                <td>{r.billed_lane}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- latency baseline chart (used on the Contract page)

export function BaselineChart({ baseline }: { baseline: Record<string, { a: number; b: number; c: number; n: number }> }) {
  const colors = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)"];
  const xMax = 20000;
  const entries = Object.entries(baseline);
  const series = entries.map(([model, p], i) => ({
    label: model, color: colors[i % colors.length],
    points: [0, xMax].map((x) => ({ x, y: p.a + (p.b * x) / 1000 })),
  }));
  return (
    <ChartCard
      title="What “fast” means for each prompt size"
      subtitle="Expected time to first token learned from past traffic. Lane limits stretch with this line, so long prompts are judged fairly."
      table={{ head: ["Model", "Base (ms)", "Per 1k tokens (ms)", "At 2,000 tokens", "At 20,000 tokens"], rows: entries.map(([m, p]) => [m, p.a, p.b, Math.round(p.a + p.b * 2), Math.round(p.a + p.b * 20)]) }}
      legend={<Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />}
    >
      <Lines series={series} xMax={xMax} xTitle="Prompt size (tokens)" yTitle="Expected first token (ms)" />
    </ChartCard>
  );
}

// ---------------------------------------------------------------- how it works

const FLOW = [
  { t: "Contract", d: "AI reads the signed speed addendum into lanes, limits and prices. Every value quotes its clause." },
  { t: "Baseline", d: "A per-model baseline is learned from past traffic, so long prompts get fair limits." },
  { t: "Three clocks", d: "The buyer's SDK, the provider's server and ProofSLO's own probe each time every request." },
  { t: "ProofMeter", d: "Both sides' records are matched. Duplicates, retries and one-sided records are held back." },
  { t: "Rules", d: "Fixed code, not AI, decides the lane each matched request is billed in." },
  { t: "Stripe", d: "Verified usage becomes meter events. Stripe invoices it, charges the card and issues credit notes." },
];

export function HowItWorks({ go }: { go: (p: string) => void }) {
  return (
    <>
      <section>
        <h2>How ProofSLO works</h2>
        <p className="hint">
          An AI API can answer “200 OK” and still take seconds to send its first token. Most contracts promise uptime, not
          speed. ProofSLO lets a provider sell speed lanes (Fast, Standard, Slow) and bills each request in the lane it
          really delivered, checked from three independent sources and billed through Stripe.
        </p>
        <ol className="flow">
          {FLOW.map((s, i) => (
            <li key={s.t}>
              <span className="flow-n">{i + 1}</span>
              <div><b>{s.t}</b><p>{s.d}</p></div>
            </li>
          ))}
        </ol>
        <div className="row">
          <button onClick={() => go("setup")}>Try it: read the contract</button>
          <button className="ghost" onClick={() => go("overview")}>See the numbers</button>
        </div>
      </section>

      <section>
        <h2>Who decides the money</h2>
        <p className="hint">AI sets things up and explains them. The amount on every invoice comes from these fixed rules.</p>
        <table>
          <thead><tr><th>What the three sources show</th><th>Outcome</th><th>Billed in</th></tr></thead>
          <tbody>
            <tr><td>All three agree the provider was slow</td><td>Slow at provider</td><td>The lane it actually delivered</td></tr>
            <tr><td>Only the buyer saw it slow</td><td>Buyer's network</td><td>The purchased lane, no change</td></tr>
            <tr><td>Sources disagree, or one is missing</td><td>Disputed, flagged</td><td>The purchased lane</td></tr>
            <tr><td>Maintenance window or customer rate limit</td><td>Excluded</td><td>The purchased lane</td></tr>
            <tr><td>Empty, cut-off or invalid-JSON answer, confirmed by both sides</td><td>Bad answer</td><td>Not billed</td></tr>
            <tr><td>A disputed request a person has reviewed</td><td>Resolved</td><td>The lane the person chose (only ever lower)</td></tr>
            <tr><td>Inside the lane limit</td><td>On time</td><td>The purchased lane</td></tr>
          </tbody>
        </table>
      </section>

      <div className="chart-grid">
        <section className="plain">
          <h2>Why it can be trusted</h2>
          <ul className="points">
            <li><b>No quote, no rule.</b> Each rule AI extracts must quote the contract, and code checks the quote is really there.</li>
            <li><b>Locked terms.</b> Rules and the learned baseline are sealed with a SHA-256 hash, so neither side can change them later.</li>
            <li><b>Three sources must agree</b> before a request is repriced.</li>
            <li><b>ProofMeter first.</b> Only requests matched on both sides can be billed.</li>
            <li><b>AI never moves money.</b> It explains; it cannot change a lane or an amount.</li>
          </ul>
        </section>
        <section className="plain">
          <h2>What Stripe does</h2>
          <table>
            <thead><tr><th>Stripe</th><th>Used for</th></tr></thead>
            <tbody>
              <tr><td>Products and metered Prices</td><td>One per speed lane</td></tr>
              <tr><td>Billing Meters</td><td>Verified request counts</td></tr>
              <tr><td>Checkout (subscription)</td><td>Buyer signs up, saves a card</td></tr>
              <tr><td>Invoice preview</td><td>Live bill, compared with our ledger</td></tr>
              <tr><td>Finalize and pay</td><td>Close the period, charge the card</td></tr>
              <tr><td>Credit notes</td><td>Corrections after finalization</td></tr>
              <tr><td>Webhooks</td><td>Keep this app in step with Stripe</td></tr>
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- activity

export function Activity({ state, run }: { state: any; run: (label: string, fn: () => Promise<void>) => Promise<void> }) {
  const a = useAnalytics(state);
  const events: any[] = state.events ?? [];
  return (
    <>
      <Disputes state={state} run={run} />
      <section>
        <h2>Stripe webhooks received</h2>
        <p className="hint">Events Stripe sent to this app. Each is signature-checked and handled once.</p>
        {events.length === 0
          ? <p className="muted">None yet. Events appear after checkout and when an invoice is finalized.</p>
          : events.map((e) => (
              <div key={e.id} className="event"><span className="mono">{e.received_at}</span> <b>{e.type}</b> — {e.summary}</div>
            ))}
      </section>

      <section>
        <h2>Settlements</h2>
        <p className="hint">Each settlement sends one meter event per lane to Stripe.</p>
        {!a?.settlements?.length
          ? <p className="muted">Nothing settled yet.</p>
          : (
            <table>
              <thead><tr><th>Settlement</th><th>When</th><th>Requests by lane</th></tr></thead>
              <tbody>{a.settlements.map((s: any) => (
                <tr key={s.id}><td className="mono">{s.id}</td><td>{s.created_at}</td>
                  <td>{Object.entries(s.lane_counts).map(([k, v]: any) => `${k}: ${nf(v)}`).join(" · ")}</td></tr>
              ))}</tbody>
            </table>
          )}
      </section>

      <section>
        <h2>Corrections after finalization</h2>
        <p className="hint">Late data that changed a request already on a final invoice, settled by credit note.</p>
        {!a?.corrections?.length
          ? <p className="muted">No corrections.</p>
          : (
            <table>
              <thead><tr><th>Request</th><th>Credit</th><th>Reason</th></tr></thead>
              <tbody>{a.corrections.map((c: any) => (
                <tr key={c.request_id}><td className="mono">{c.request_id}</td><td>{money(c.amount_minor)}</td><td>{c.reason}</td></tr>
              ))}</tbody>
            </table>
          )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- disputes: a person decides

function Disputes({ state, run }: { state: any; run: (label: string, fn: () => Promise<void>) => Promise<void> }) {
  const [rows, setRows] = useState<any[]>([]);
  const lanes: { name: string }[] = state.terms?.rules?.lanes ?? [];
  const load = () => api("/api/disputes").then(setRows).catch(() => setRows([]));
  useEffect(() => { load(); }, [state]);
  const resolve = (id: string, lane: string) =>
    run("Resolving the dispute", async () => { await api(`/api/disputes/${encodeURIComponent(id)}/resolve`, { lane }); await load(); });
  const open = rows.filter((r) => r.decision === "disputed");
  return (
    <section>
      <h2>Disputes <span className="tag">a person decides</span></h2>
      <p className="hint">
        Requests the rules could not decide: the sources disagree or one is missing. They are billed in the purchased lane
        until a person picks a lane. A resolution can only lower the price; after the invoice it becomes a credit note.
      </p>
      {rows.length === 0 ? <p className="muted">No disputes. Send traffic to see some.</p> : (
        <table>
          <thead><tr><th>Request</th><th>Provider · buyer · probe</th><th>Why</th><th>Billed</th><th>Resolve as</th></tr></thead>
          <tbody>{rows.slice(0, 25).map((r) => (
            <tr key={r.request_id}>
              <td className="mono">{r.request_id}</td>
              <td>{[r.provider_ttft, r.buyer_ttft, r.probe_ttft].map((v) => (v == null ? "missing" : `${v} ms`)).join(" · ")}</td>
              <td>{r.reason}</td>
              <td><b>{r.billed_lane}</b></td>
              <td>{r.decision === "resolved" ? <span className="status ok">resolved</span> : lanes.map((l) => (
                <button key={l.name} className="ghost" onClick={() => resolve(r.request_id, l.name)}>{l.name}</button>
              ))}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {open.length > 25 && <p className="muted">Showing 25 of {open.length} open disputes.</p>}
    </section>
  );
}

// ---------------------------------------------------------------- promises (compliance view)

const STATUS_CLASS: Record<string, string> = { Kept: "ok", Applied: "ok", Broken: "bad", Disputed: "warn" };

export function Promises({ state, go }: { state: any; go: (p: string) => void }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => { api("/api/promises").then(setData).catch(() => setData(null)); }, [state]);
  return (
    <>
      <section>
        <h2>Promises in this contract</h2>
        <p className="hint">
          Every promise AI read from the contract, the fixed check that tests it, and what happens when it is broken.
          Each quote was checked against the contract text; the statuses come from verified traffic, decided by code.
        </p>
        {!data || data.promises.length === 0 ? (
          <div className="row"><span className="muted-inline">No contract locked yet.</span><button className="ghost" onClick={() => go("setup")}>Go to Setup</button></div>
        ) : (
          <>
            <table>
              <thead><tr><th>Promise</th><th>Check</th><th>If broken</th><th>Kept</th><th>Broken</th><th>Disputed</th><th>Status</th></tr></thead>
              <tbody>{data.promises.map((p: any) => (
                <tr key={p.id}>
                  <td><b>{p.promise}</b><div className="quote">“{p.quote}”</div></td>
                  <td className="mono">{p.check}</td>
                  <td>{p.consequence}</td>
                  <td>{nf(p.kept)}</td><td>{nf(p.broken)}</td><td>{nf(p.disputed)}</td>
                  <td><span className={`status ${STATUS_CLASS[p.status] ?? ""}`}>{p.status}</span></td>
                </tr>
              ))}</tbody>
            </table>
            <p className="muted">
              {nf(data.requests)} verified requests · terms hash <span className="mono">{String(data.terms_hash).slice(0, 12)}…</span>
              {data.open_disputes > 0 && <> · {nf(data.open_disputes)} open disputes (<a href="#/activity">review them</a>)</>}
              {data.resolved > 0 && <> · {nf(data.resolved)} resolved by a person</>}
            </p>
          </>
        )}
      </section>
      <section className="plain">
        <h2>Speed and usable answers are the first promises</h2>
        <p className="hint">
          The same engine checks any promise an AI app can measure: AI reads the promise and quotes it, fixed code checks it
          against evidence from several sources, and the buyer pays only for the promises that were kept.
          Next on the roadmap: token counts that match, AI disclosure, personal-data scans, and SDKs for TypeScript and Python
          (see COMPLIANCE_PLAN.md).
        </p>
      </section>
    </>
  );
}
