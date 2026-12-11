// Money is held as integer cents everywhere. null means "unknown", never zero.

export function toCents(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) : null;
  let text = String(value).trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  text = text.replace(/[$,\s]/g, "");
  if (text.startsWith("-")) { negative = !negative; text = text.slice(1); }
  else if (text.startsWith("+")) text = text.slice(1);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const padded = (fraction + "000").slice(0, 3);
  let cents = Number(whole || "0") * 100 + Number(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1;
  return negative ? -cents : cents;
}

export const sumCents = (values) => values.reduce((total, v) => total + (v ?? 0), 0);

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatCents(cents, { masked = false, unknown = "Unknown" } = {}) {
  if (cents === null || cents === undefined) return unknown;
  if (masked) return "••••";
  return usd.format(cents / 100);
}

export function formatPercent(ratio, { masked = false, unknown = "Unknown" } = {}) {
  if (ratio === null || ratio === undefined) return unknown;
  if (masked) return "••%";
  return (ratio * 100).toFixed(1) + "%";
}
