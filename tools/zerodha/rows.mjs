// Turns Zerodha's answers into the rows of the India Investments tab. Pure
// functions: no network, no files, so they are tested with invented data.

export const HEADER = ["Source", "Type", "Name", "Exchange", "ISIN", "Quantity", "Average price INR", "Invested INR", "Last price INR", "Current value INR", "Profit/loss INR", "Profit/loss %", "Synced at"];

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

// One row per security. The same security reported twice (two exchanges, or a
// settled and an unsettled part) is merged, with a quantity-weighted average.
export function mergeHoldings(list, type) {
  const map = new Map();
  for (const h of list ?? []) {
    const quantity = num(h.quantity) + num(h.t1_quantity);
    if (quantity === 0) continue;
    const key = h.isin || (type === "Mutual fund" ? h.tradingsymbol : `${h.exchange}:${h.tradingsymbol}`);
    const entry = map.get(key) ?? { type, name: h.fund || h.tradingsymbol || "", exchange: h.exchange || "", isin: h.isin || (type === "Mutual fund" ? h.tradingsymbol : ""), quantity: 0, invested: 0, last: 0 };
    entry.quantity += quantity;
    entry.invested += quantity * num(h.average_price);
    entry.last = num(h.last_price) || entry.last;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function buildRows({ holdings = [], funds = [], margins = null, syncedAt }) {
  const rows = [];
  for (const e of [...mergeHoldings(holdings, "Stock"), ...mergeHoldings(funds, "Mutual fund")]) {
    const value = e.quantity * e.last, gain = value - e.invested;
    rows.push(["Zerodha", e.type, e.name, e.exchange, e.isin, round(e.quantity, 4), e.quantity ? round(e.invested / e.quantity) : "", round(e.invested), e.last ? round(e.last) : "", e.last ? round(value) : "", e.last ? round(gain) : "", e.last && e.invested ? round((100 * gain) / e.invested) : "", syncedAt]);
  }
  // Available funds: one row, the cash that can be used, as Zerodha reports it.
  const cash = margins?.equity?.available?.live_balance ?? margins?.equity?.net ?? null;
  if (cash !== null && cash !== undefined) rows.push(["Zerodha", "Cash", "Available funds", "", "", "", "", "", "", round(num(cash)), "", "", syncedAt]);
  return rows;
}

export function summary(rows) {
  const securities = rows.filter((r) => r[1] !== "Cash");
  const sum = (index) => round(securities.reduce((total, r) => total + num(r[index]), 0));
  return { holdings: securities.length, invested: sum(7), value: sum(9), gain: sum(10), cash: rows.find((r) => r[1] === "Cash")?.[9] ?? null };
}

const cell = (value) => { const s = String(value ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows) => [HEADER, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
