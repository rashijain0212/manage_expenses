// Spending analytics from individual transactions: merchants, categories and
// what the detail covers. Totals for the month still come from the Spending
// tab; nothing here is added to them, and nothing is made up where the sheet
// holds only monthly totals.

import { storeName } from "./benefits.mjs";
import { housingTest, monthSpending } from "./calc.mjs";

const SUBCATEGORIES = [
  [/uber\s*\*?\s*eats|doordash|grubhub|postmates|instacart|swiggy|zomato|deliveroo/i, "Food delivery"],
  [/^(uber|lyft|ola|rapido)\b/i, "Rides"],
  [/\b(gas|fuel|petrol|shell|exxon|chevron|mobil)\b/i, "Gas"],
  [/parking|toll/i, "Parking and tolls"],
];
const NOT_SPENDING = /invest|transfer|card payment|repay|remittance/i;

// Purchases and their refunds are spending. Repayments, transfers, deposits
// and investment purchases are not, whatever store they name.
// A row the sheet marks Excluded or Review is never spending; one it marks
// Included is, if it is a purchase or a refund.
export const isSpending = (row) => (row.type === "purchase" || row.type === "refund") && (row.status ? row.status === "included" : !NOT_SPENDING.test(row.category));

// Purchases count up, refunds count down, whatever sign the sheet used.
export const signed = (row) => (row.amount === null ? 0 : row.type === "refund" ? -Math.abs(row.amount) : Math.abs(row.amount));

const addMonths = (month, n) => { const [y, m] = month.split("-").map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };

// The months a period covers, ending at `month`. "" is that month alone.
export function periodOf(month, period, all, from = null, to = null) {
  if (period === "all") return [...all].sort();
  if (period === "custom") { const lo = from && to && from > to ? to : from, hi = from && to && from > to ? from : to; return all.filter((m) => (!lo || m >= lo) && (!hi || m <= hi)).sort(); }
  if (period === "year") return all.filter((m) => m.slice(0, 4) === month.slice(0, 4) && m <= month).sort();
  const n = period === "3" ? 3 : period === "6" ? 6 : 1;
  return Array.from({ length: n }, (_, i) => addMonths(month, i - n + 1));
}

export function analyze(model, { months, account = "", category = "", subcategory = "", merchant = "", type = "", noHousing = false } = {}) {
  const favourites = String(Object.entries(model.settings ?? {}).find(([k]) => /^favou?rite (stores|merchants)/i.test(k))?.[1] ?? "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const housing = housingTest(model);
  const inPeriod = (model.transactions ?? []).filter((r) => r.date && (!months || months.includes(r.date.slice(0, 7))));
  const named = inPeriod.map((r) => { const name = (r.named ? r.merchant : storeName(r.merchant, favourites)) || r.merchant || "No description"; return { ...r, name, sub: r.subcategory || SUBCATEGORIES.find(([p]) => p.test(r.merchant) || p.test(name))?.[1] || "" }; });
  const term = merchant.trim().toLowerCase();
  const rows = named.filter((r) => (!account || r.account === account) && (!category || r.category === category) && (!subcategory || r.sub === subcategory) && (!term || r.name.toLowerCase() === term)
    && (!type || (type === "review" ? r.status === "review" : type === "moved" ? !isSpending(r) && r.status !== "review" : isSpending(r) && r.type === type)) && !(noHousing && housing(r.category)))
    .sort((a, b) => b.date.localeCompare(a.date));
  const spend = rows.filter(isSpending);
  const list = months ?? [...new Set(spend.map((r) => r.date.slice(0, 7)))].sort();

  const merchants = new Map(), categories = new Map(), accounts = new Map();
  for (const r of spend) {
    const amount = signed(r), buy = r.type === "purchase";
    const m = merchants.get(r.name) ?? { name: r.name, total: 0, count: 0, bought: 0, refunds: 0, refundCount: 0, accounts: new Set(), categories: new Map(), byMonth: list.map(() => 0), rows: [] };
    m.total += amount; m.rows.push(r);
    if (buy) { m.count += 1; m.bought += amount; } else { m.refunds += -amount; m.refundCount += 1; }
    if (r.account) m.accounts.add(r.account);
    const label = r.category || "Needs review";
    m.categories.set(label, (m.categories.get(label) ?? 0) + amount);
    const i = list.indexOf(r.date.slice(0, 7));
    if (i >= 0) m.byMonth[i] += amount;
    merchants.set(r.name, m);

    const c = categories.get(label) ?? { category: label, total: 0, count: 0, subs: new Map(), merchants: new Map(), rows: [] };
    c.total += amount; c.rows.push(r);
    if (buy) c.count += 1;
    if (r.sub) c.subs.set(r.sub, (c.subs.get(r.sub) ?? 0) + amount);
    c.merchants.set(r.name, (c.merchants.get(r.name) ?? 0) + amount);
    categories.set(label, c);

    if (r.account) { const a = accounts.get(r.account) ?? { account: r.account, total: 0, count: 0 }; a.total += amount; if (buy) a.count += 1; accounts.set(r.account, a); }
  }
  const total = spend.reduce((sum, r) => sum + signed(r), 0);
  const purchases = spend.filter((r) => r.type === "purchase");
  const share = (value) => (total > 0 ? value / total : null);
  const byTotal = (a, b) => b.total - a.total;
  // What the detail covers: transaction-level spending against the totals
  // recorded for the same months. Only meaningful with no filter applied.
  const filtered = Boolean(account || category || subcategory || term || type);
  const uniq = (list) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const choices = named.filter(isSpending);
  const recorded = filtered || !months ? null : months.reduce((sum, m) => { const s = monthSpending(model, m); return sum + (noHousing ? s.excludingHousing : s.total); }, 0);
  return {
    rows, months: list, total, count: purchases.length, filtered, review: rows.filter((r) => r.status === "review").length,
    // What each filter can be set to, from the whole period, so choosing
    // one filter never empties the others.
    options: { accounts: uniq(named.map((r) => r.account)), categories: uniq(choices.map((r) => r.category)), subcategories: uniq(choices.map((r) => r.sub)), merchants: uniq(choices.map((r) => r.name)) },
    average: purchases.length ? Math.round(purchases.reduce((s, r) => s + signed(r), 0) / purchases.length) : null,
    refunds: spend.filter((r) => r.type === "refund").reduce((s, r) => s + Math.abs(r.amount ?? 0), 0),
    merchants: [...merchants.values()].map((m) => ({ ...m, share: share(m.total), average: m.count ? Math.round(m.bought / m.count) : null, accounts: [...m.accounts], categories: new Map([...m.categories].sort((a, b) => b[1] - a[1])), category: [...m.categories].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "", mixed: m.categories.size > 1 })).sort(byTotal),
    categories: [...categories.values()].map((c) => ({ ...c, share: share(c.total), subs: [...c.subs].sort((a, b) => b[1] - a[1]), merchants: [...c.merchants].sort((a, b) => b[1] - a[1]) })).sort(byTotal),
    accounts: [...accounts.values()].sort((a, b) => b.count - a.count),
    coverage: recorded === null ? null : { recorded, detailed: total, ratio: recorded > 0 ? Math.min(1, total / recorded) : null, sources: [...new Set(spend.map((r) => r.account).filter(Boolean))] },
  };
}

// Charges that come back month after month: the same store in at least two
// different months for about the same amount.
export function recurring(model) {
  const all = analyze(model, {});
  return all.merchants.map((m) => {
    const buys = m.rows.filter((r) => r.type === "purchase" && r.amount !== null);
    const monthsSeen = new Set(buys.map((r) => r.date.slice(0, 7)));
    if (monthsSeen.size < 2) return null;
    const amounts = buys.map((r) => Math.abs(r.amount)).sort((a, b) => a - b);
    const typical = amounts[Math.floor(amounts.length / 2)];
    const steady = amounts[amounts.length - 1] <= typical * 1.25 && amounts[0] >= typical * 0.75;
    const once = buys.length <= monthsSeen.size + 1;
    if (!(steady && once) && !/subscri|software|stream|member/i.test(m.category)) return null;
    return { name: m.name, typical, months: monthsSeen.size, last: buys.map((r) => r.date).sort().pop(), category: m.category };
  }).filter(Boolean).sort((a, b) => b.typical - a.typical);
}
