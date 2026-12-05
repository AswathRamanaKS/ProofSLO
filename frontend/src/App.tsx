import { useCallback, useEffect, useRef, useState } from "react";
import { api, setCurrency } from "./api";
import { Activity, HowItWorks, Overview, Promises } from "./pages";
import { BillingPage, SetupPage, TrafficPage } from "./flow";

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

      {page === "overview" && <Overview state={state} go={go} run={run} />}
      {page === "setup" && <SetupPage state={state} run={run} refresh={refresh} />}
      {page === "traffic" && <TrafficPage state={state} run={run} />}
      {page === "billing" && <BillingPage state={state} run={run} go={go} refresh={refresh} />}
      {page === "promises" && <Promises state={state} go={go} />}
        {page === "activity" && <Activity state={state} run={run} />}
      {page === "how" && <HowItWorks go={go} />}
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
  { id: "setup", label: "Setup", n: "1", group: 1 },
  { id: "traffic", label: "Traffic", n: "2", group: 1 },
  { id: "billing", label: "Billing", n: "3", group: 1 },
  { id: "promises", label: "Promises", group: 2 },
  { id: "activity", label: "Activity", group: 2 },
  { id: "how", label: "How it works", group: 2 },
];
// Older links (#/contract, #/buyer, #/live) land on the page that now holds them.
const ALIASES: Record<string, string> = { contract: "setup", buyer: "setup", live: "traffic" };

// The page lives in the URL hash (#/billing), so refresh, back and shared links all work.
function usePage(): [string, (p: string) => void] {
  const read = () => {
    const h = window.location.hash.replace(/^#\/?/, "");
    const id = ALIASES[h] ?? h;
    if (PAGES.some((p) => p.id === id)) return id;
    // coming back from Stripe Checkout (or its offline mock) lands on Setup
    const q = new URLSearchParams(window.location.search);
    return q.get("checkout") || q.get("mock_checkout") ? "setup" : "overview";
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
    setup: !!state.terms && state.buyer?.status === "active",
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
      <button ref={btn} className="ghost icon settings-btn" aria-label="Settings" title="Settings" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="M10 2.2v2.1M10 15.7v2.1M2.2 10h2.1M15.7 10h2.1M4.5 4.5L6 6M14 14l1.5 1.5M4.5 15.5L6 14M14 6l1.5-1.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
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
