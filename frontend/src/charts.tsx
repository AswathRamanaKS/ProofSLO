// Small, dependency-free charts drawn as SVG/HTML. They read their colours from CSS variables
// (--c1..--c4, --c-other, --seq*, --grid, --axis), so light and dark themes need no extra code.
// Every chart has a tooltip, a legend that names its series, and a "table" view of the same numbers.
import { ReactNode, useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------- shared

export const DECISIONS: { key: string; label: string; color: string; hint: string }[] = [
  { key: "on_time", label: "On time", color: "var(--c1)", hint: "Delivered inside the purchased lane" },
  { key: "provider_slow", label: "Slow at provider", color: "var(--c2)", hint: "All three sources agree: repriced to the lane delivered" },
  { key: "buyer_network", label: "Slow on buyer's network", color: "var(--c3)", hint: "Only the buyer saw it slow: no change to the bill" },
  { key: "disputed", label: "Disputed", color: "var(--c4)", hint: "Sources disagree or are missing: billed in the purchased lane" },
  { key: "excluded", label: "Excluded", color: "var(--c-other)", hint: "Maintenance window or customer rate limit: billed in the purchased lane" },
  { key: "failed_check", label: "Bad answer, not billed", color: "var(--c5)", hint: "Empty or cut-off answer confirmed by both sides: not billed" },
];

export const nf = (n: number) => Math.round(n).toLocaleString("en-IN");
export const ms = (n: number) => `${nf(n)} ms`;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.max(280, Math.floor(el.clientWidth || 640)));
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

type Tip = { x: number; y: number; body: ReactNode } | null;

function useTip() {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip>(null);
  const show = (clientX: number, clientY: number, body: ReactNode) => {
    const r = wrap.current?.getBoundingClientRect();
    if (r) setTip({ x: clientX - r.left, y: clientY - r.top, body });
  };
  const hide = () => setTip(null);
  const view = tip && (
    <div className="tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.body}</div>
  );
  return { wrap, show, hide, view };
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function ticks(max: number, n = 4) {
  return Array.from({ length: n + 1 }, (_, i) => (max / n) * i);
}

export function Swatch({ color, shape = "square" }: { color: string; shape?: "square" | "line" | "dot" }) {
  return <span className={`swatch ${shape}`} style={{ background: color }} aria-hidden="true" />;
}

export function Legend({ items }: { items: { label: string; color: string; value?: string }[] }) {
  return (
    <ul className="legend">
      {items.map((i) => (
        <li key={i.label}><Swatch color={i.color} /> {i.label}{i.value != null && <b>{i.value}</b>}</li>
      ))}
    </ul>
  );
}

export type TableData = { head: string[]; rows: (string | number)[][] };

/** A titled chart with a Chart / Table switch. The table holds exactly what the chart draws. */
export function ChartCard({ title, takeaway, subtitle, table, legend, children, wide }: {
  title: string; takeaway?: string; subtitle?: string; table: TableData; legend?: ReactNode; children: ReactNode; wide?: boolean;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <figure className={`chart-card${wide ? " wide" : ""}`}>
      <figcaption>
        <div>
          <h3>{title}</h3>
          {takeaway && <p className="takeaway">{takeaway}</p>}
          {subtitle && <p className="chart-sub">{subtitle}</p>}
        </div>
        <div className="seg" role="group" aria-label={`${title}: view`}>
          <button className={view === "chart" ? "on" : ""} aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart</button>
          <button className={view === "table" ? "on" : ""} aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
        </div>
      </figcaption>
      {view === "chart" ? (
        <>
          {children}
          {legend}
        </>
      ) : (
        <div className="scroll small">
          <table>
            <thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

export function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- ranked horizontal bars

export type BarRow = { label: string; value: number; color: string; display?: string; tip?: string };

/** Ranked bars on one baseline: label, bar, value at the tip. Best for comparing parts exactly. */
export function BarList({ rows, max }: { rows: BarRow[]; max?: number }) {
  const top = max && max > 0 ? max : Math.max(1, ...rows.map((r) => r.value));
  const { wrap, show, hide, view } = useTip();
  return (
    <div className="barlist" ref={wrap} onMouseLeave={hide}>
      {rows.map((r) => (
        <div className="barrow" key={r.label}
             onMouseMove={(e) => r.tip && show(e.clientX, e.clientY, r.tip)}>
          <span className="barlabel">{r.label}</span>
          <span className="bartrack">
            <span className="barfill" style={{ width: `${Math.max(r.value > 0 ? 1.5 : 0, (r.value / top) * 100)}%`, background: r.color }} />
          </span>
          <span className="barvalue">{r.display ?? nf(r.value)}</span>
        </div>
      ))}
      {view}
    </div>
  );
}

// ---------------------------------------------------------------- donut (ring) chart

export type Slice = { label: string; value: number; color: string; tip?: string };

/** A ring split into parts, with the headline figure in the middle and a legend that carries the numbers. */
export function Donut({ slices, centerValue, centerLabel }: { slices: Slice[]; centerValue: string; centerLabel: string }) {
  const total = slices.reduce((t, x) => t + x.value, 0) || 1;
  const size = 200, stroke = 30, r = (size - stroke) / 2, C = 2 * Math.PI * r;
  const live = slices.filter((x) => x.value > 0);
  const gap = live.length > 1 ? 3 : 0;
  const { wrap, show, hide, view } = useTip();
  const [hot, setHot] = useState<string | null>(null);
  let offset = 0;
  return (
    <div className="donut" ref={wrap} onMouseLeave={() => { hide(); setHot(null); }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
           aria-label={`${centerValue} ${centerLabel}. ` + slices.map((x) => `${x.label} ${Math.round((x.value / total) * 100)} percent`).join(", ")}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--grid)" strokeWidth={stroke} />
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {live.map((x) => {
            const len = (x.value / total) * C;
            const seg = (
              <circle key={x.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={x.color}
                      strokeWidth={hot === x.label ? stroke + 4 : stroke}
                      strokeDasharray={`${Math.max(0, len - gap)} ${C - Math.max(0, len - gap)}`} strokeDashoffset={-offset}
                      opacity={hot === null || hot === x.label ? 1 : 0.45}
                      style={{ transition: "stroke-width 120ms ease-out, opacity 120ms ease-out" }}
                      onMouseMove={(e) => { setHot(x.label); show(e.clientX, e.clientY, <><b>{x.label}</b><br />{nf(x.value)} · {Math.round((x.value / total) * 100)}%{x.tip && <><br />{x.tip}</>}</>); }} />
            );
            offset += len;
            return seg;
          })}
        </g>
        <text x={size / 2} y={size / 2 + 2} textAnchor="middle" className="donut-value">{centerValue}</text>
        <text x={size / 2} y={size / 2 + 26} textAnchor="middle" className="donut-label">{centerLabel}</text>
      </svg>
      <ul className="donut-legend">
        {slices.map((x) => (
          <li key={x.label} onMouseEnter={() => setHot(x.label)} onMouseLeave={() => setHot(null)}>
            <Swatch color={x.color} />
            <span className="donut-name">{x.label}</span>
            <b>{Math.round((x.value / total) * 100)}%</b>
            <span className="donut-count">({nf(x.value)})</span>
          </li>
        ))}
      </ul>
      {view}
    </div>
  );
}

// ---------------------------------------------------------------- stacked bars (one row per batch)

export function StackedBars({ rows }: { rows: { label: string; total: number; parts: { key: string; label: string; color: string; value: number }[] }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  const { wrap, show, hide, view } = useTip();
  return (
    <div className="stack" ref={wrap} onMouseLeave={hide}>
      {rows.map((r) => (
        <div className="stackrow" key={r.label}>
          <span className="barlabel">{r.label}</span>
          <span className="stacktrack" style={{ width: `${(r.total / max) * 100}%` }}>
            {r.parts.filter((p) => p.value > 0).map((p) => {
              const pct = (p.value / r.total) * 100;
              return (
                <span key={p.key} className="seg-block" style={{ flexGrow: p.value, background: p.color }}
                      onMouseMove={(e) => show(e.clientX, e.clientY, <><b>{p.label}</b><br />{nf(p.value)} of {nf(r.total)} · {pct.toFixed(0)}%</>)}>
                  {pct >= 12 ? <span className="seg-label">{nf(p.value)}</span> : null}
                </span>
              );
            })}
          </span>
          <span className="barvalue">{nf(r.total)}</span>
        </div>
      ))}
      {view}
    </div>
  );
}

// ---------------------------------------------------------------- scatter: time vs prompt size

export type Point = { tokens: number; ratio: number; ttft: number; limit: number; cls: string; label: string };

/** Each dot is one request. y is time-to-first-token as a multiple of that request's own Fast limit,
 *  so long prompts (which are allowed more time) sit on the same scale as short ones. */
export function Scatter({ points, classes, standardRatio }: {
  points: Point[]; classes: { key: string; label: string; color: string }[]; standardRatio: number | null;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const { wrap, show, hide, view } = useTip();
  const [hot, setHot] = useState<number | null>(null);
  const H = 320, m = { l: 48, r: 96, t: 14, b: 40 };
  // Prompt sizes span ~50 to 60,000 tokens, so x is a log scale (100 → 100,000).
  const xMinL = 2, xMaxL = 5;
  const maxRatio = Math.max(1.5, ...points.map((p) => p.ratio));
  const yMax = Math.min(Math.ceil(maxRatio), Math.ceil((standardRatio ?? 3) + 2));
  const X = (v: number) => m.l + ((Math.log10(Math.max(100, v)) - xMinL) / (xMaxL - xMinL)) * (w - m.l - m.r);
  const Y = (v: number) => m.t + (1 - Math.min(v, yMax) / yMax) * (H - m.t - m.b);
  const colorOf = (k: string) => classes.find((c) => c.key === k)?.color ?? "var(--c-other)";
  const yTicks = Array.from({ length: Math.floor(yMax) + 1 }, (_, i) => i);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = -1, bestD = 18 * 18;
    points.forEach((p, i) => {
      const d = (X(p.tokens) - mx) ** 2 + (Y(p.ratio) - my) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    setHot(best >= 0 ? best : null);
    if (best >= 0) {
      const p = points[best];
      show(e.clientX, e.clientY, <><b>{p.label}</b><br />{nf(p.tokens)} prompt tokens<br />{ms(p.ttft)} to first token<br />{p.ratio.toFixed(2)}× its Fast limit ({ms(p.limit)})</>);
    } else hide();
  };

  return (
    <div ref={ref}>
      <div className="plot" ref={wrap}>
        <svg width={w} height={H} role="img" aria-label="Scatter of time to first token against prompt size, one dot per request"
             onMouseMove={onMove} onMouseLeave={() => { setHot(null); hide(); }}>
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={w - m.r} y1={Y(t)} y2={Y(t)} className="grid" />
              <text x={m.l - 8} y={Y(t) + 4} textAnchor="end" className="axis-text">{t}×</text>
            </g>
          ))}
          <line x1={m.l} x2={w - m.r} y1={Y(0)} y2={Y(0)} className="axis" />
          {[100, 1000, 10000, 100000].map((t) => (
            <g key={t}>
              <line x1={X(t)} x2={X(t)} y1={m.t} y2={H - m.b} className="grid" />
              <text x={X(t)} y={H - m.b + 18} textAnchor="middle" className="axis-text">{nf(t)}</text>
            </g>
          ))}
          <text x={(m.l + w - m.r) / 2} y={H - 6} textAnchor="middle" className="axis-title">Prompt size (tokens, log scale)</text>
          <text transform={`translate(12 ${(m.t + H - m.b) / 2}) rotate(-90)`} textAnchor="middle" className="axis-title">Wait compared with the Fast limit</text>

          <line x1={m.l} x2={w - m.r} y1={Y(1)} y2={Y(1)} className="limit" />
          <text x={w - m.r + 8} y={Y(1) + 4} className="limit-text">Fast limit</text>
          {standardRatio && standardRatio <= yMax && (
            <>
              <line x1={m.l} x2={w - m.r} y1={Y(standardRatio)} y2={Y(standardRatio)} className="limit" />
              <text x={w - m.r + 8} y={Y(standardRatio) + 4} className="limit-text">Standard limit</text>
            </>
          )}
          {points.map((p, i) => (
            <circle key={i} cx={X(p.tokens)} cy={Y(p.ratio)} r={hot === i ? 6 : 4.5}
                    fill={colorOf(p.cls)} stroke="var(--surface)" strokeWidth={2} opacity={hot === null || hot === i ? 0.95 : 0.55} />
          ))}
        </svg>
        {view}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- columns (histogram)

export function Columns({ bins, unit }: { bins: { label: string; value: number }[]; unit: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const { wrap, show, hide, view } = useTip();
  const H = 260, m = { l: 44, r: 12, t: 14, b: 44 };
  const yMax = niceMax(Math.max(1, ...bins.map((b) => b.value)));
  const slot = (w - m.l - m.r) / bins.length;
  const bw = Math.min(24, slot * 0.62);
  const Y = (v: number) => m.t + (1 - v / yMax) * (H - m.t - m.b);
  return (
    <div ref={ref}>
      <div className="plot" ref={wrap}>
        <svg width={w} height={H} role="img" aria-label={`Column chart of ${unit}`} onMouseLeave={hide}>
          {ticks(yMax, 4).map((t) => (
            <g key={t}>
              <line x1={m.l} x2={w - m.r} y1={Y(t)} y2={Y(t)} className="grid" />
              <text x={m.l - 8} y={Y(t) + 4} textAnchor="end" className="axis-text">{nf(t)}</text>
            </g>
          ))}
          <line x1={m.l} x2={w - m.r} y1={Y(0)} y2={Y(0)} className="axis" />
          {bins.map((b, i) => {
            const cx = m.l + slot * i + slot / 2;
            const h = Y(0) - Y(b.value);
            return (
              <g key={b.label}>
                <rect x={cx - slot / 2} y={m.t} width={slot} height={H - m.t - m.b} fill="transparent"
                      onMouseMove={(e) => show(e.clientX, e.clientY, <><b>{b.label}</b><br />{nf(b.value)} requests</>)} />
                {b.value > 0 && (
                  <path d={`M${cx - bw / 2} ${Y(0)} V${Y(b.value) + 4} a4 4 0 0 1 4 -4 h${bw - 8} a4 4 0 0 1 4 4 V${Y(0)} Z`}
                        fill="var(--c1)" pointerEvents="none" style={{ opacity: h > 0 ? 1 : 0 }} />
                )}
                <text x={cx} y={H - m.b + 18} textAnchor="middle" className="axis-text">{b.label}</text>
              </g>
            );
          })}
          <text x={(m.l + w - m.r) / 2} y={H - 6} textAnchor="middle" className="axis-title">Extra delay between the provider and the buyer</text>
        </svg>
        {view}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- lines (latency baseline per model)

export function Lines({ series, xMax, xTitle, yTitle }: {
  series: { label: string; color: string; points: { x: number; y: number }[] }[]; xMax: number; xTitle: string; yTitle: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const { wrap, show, hide, view } = useTip();
  const H = 280, m = { l: 72, r: 110, t: 14, b: 42 };
  const yMax = niceMax(Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.y))));
  const X = (v: number) => m.l + (v / xMax) * (w - m.l - m.r);
  const Y = (v: number) => m.t + (1 - v / yMax) * (H - m.t - m.b);
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.min(xMax, Math.max(0, ((e.clientX - r.left - m.l) / (w - m.l - m.r)) * xMax));
    show(e.clientX, e.clientY, <><b>{nf(x)} prompt tokens</b>{series.map((s) => {
      const a = s.points[0], b = s.points[s.points.length - 1];
      const y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
      return <div key={s.label}><Swatch color={s.color} shape="line" /> {s.label}: {ms(y)}</div>;
    })}</>);
  };
  return (
    <div ref={ref}>
      <div className="plot" ref={wrap}>
        <svg width={w} height={H} role="img" aria-label={yTitle + " against " + xTitle} onMouseMove={onMove} onMouseLeave={hide}>
          {ticks(yMax, 4).map((t) => (
            <g key={t}>
              <line x1={m.l} x2={w - m.r} y1={Y(t)} y2={Y(t)} className="grid" />
              <text x={m.l - 8} y={Y(t) + 4} textAnchor="end" className="axis-text">{nf(t)}</text>
            </g>
          ))}
          <line x1={m.l} x2={w - m.r} y1={Y(0)} y2={Y(0)} className="axis" />
          {ticks(xMax, 4).map((t) => (
            <text key={t} x={X(t)} y={H - m.b + 18} textAnchor="middle" className="axis-text">{nf(t)}</text>
          ))}
          <text x={(m.l + w - m.r) / 2} y={H - 6} textAnchor="middle" className="axis-title">{xTitle}</text>
          <text transform={`translate(14 ${(m.t + H - m.b) / 2}) rotate(-90)`} textAnchor="middle" className="axis-title">{yTitle}</text>
          {series.map((s) => {
            const last = s.points[s.points.length - 1];
            return (
              <g key={s.label}>
                <polyline points={s.points.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                <circle cx={X(last.x)} cy={Y(last.y)} r={4.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
                <text x={X(last.x) + 10} y={Y(last.y) + 4} className="direct-label">{s.label}</text>
              </g>
            );
          })}
        </svg>
        {view}
      </div>
    </div>
  );
}
