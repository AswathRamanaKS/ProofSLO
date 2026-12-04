// Small helper for calling the FastAPI backend.
export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data as T;
}

// Currency of the locked contract; set from /api/state so every amount shows the right symbol.
let currency = "inr";
export const setCurrency = (c: string | undefined) => { currency = (c || "inr").toLowerCase(); };
export const symbol = () => (currency === "inr" ? "₹" : currency === "usd" ? "$" : currency.toUpperCase() + " ");
export const money = (cents: number | null | undefined) =>
  cents == null ? "—" : `${symbol()}${(cents / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
