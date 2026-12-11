// Spending analytics from individual transactions: merchants, categories and
// what the detail covers. Totals for the month still come from the Spending
// tab; nothing here is added to them, and nothing is made up where the sheet
// holds only monthly totals.

import { storeName } from "./benefits.mjs";
import { housingTest, monthSpending } from "./calc.mjs";
import { isSpending, signed, section } from "./ledger.mjs";

const SUBCATEGORIES = [
  [/uber\s*\*?\s*eats|doordash|grubhub|postmates|instacart|swiggy|zomato|deliveroo/i, "Food delivery"],
  [/^(uber|lyft|ola|rapido)\b/i, "Rides"],
  [/\b(gas|fuel|petrol|shell|exxon|chevron|mobil)\b/i, "Gas"],
  [/parking|toll/i, "Parking and tolls"],
];
export { isSpending, signed, section } from "./ledger.mjs";

const addMonths = (month, n) => { const [y, m] = month.split("-").map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };

// The months a period covers, ending at `month`. "" is that month alone.
export function periodOf(month, period, all, from = null, to = null, today = null) {
  if (period === "all") return [...all].sort();
  if (/^y\d{4}$/.test(period)) return all.filter((m) => m.startsWith(period.slice(1))).sort();
  if (period === "custom") { const lo = from && to && from > to ? to : from, hi = from && to && from > to ? from : to; return all.filter((m) => (!lo || m >= lo) && (!hi || m <= hi)).sort(); }
  if (period === "year") return all.filter((m) => m.slice(0, 4) === month.slice(0, 4) && m <= month).sort();
  const n = period === "3" ? 3 : period === "6" ? 6 : 1;
  if (n === 1) return [month];
  // Completed months only: the month still in progress is left out, so a
  // half-finished month never drags an average down.
  const end = today && month >= today.slice(0, 7) ? addMonths(today.slice(0, 7), -1) : month;
  return Array.from({ length: n }, (_, i) => addMonths(end, i - n + 1));
}

export function analyze(model, { months, account = "", category = "", subcategory = "", merchant = "", type = "", noHousing = false } = {}) {
  const favourites = String(Object.entries(model.settings ?? {}).find(([k]) => /^favou?rite (stores|merchants)/i.test(k))?.[1] ?? "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const housing = housingTest(model);
  const inPeriod = (model.transactions ?? []).filter((r) => r.date && (!months || months.includes(r.date.slice(0, 7))));
  const named = inPeriod.map((r) => { const name = (r.named ? r.merchant : storeName(r.merchant, favourites)) || r.merchant || "No description"; return { ...r, name, sub: r.subcategory || SUBCATEGORIES.find(([p]) => p.test(r.merchant) || p.test(name))?.[1] || "" }; });
  const term = merchant.trim().toLowerCase();
  const rows = named.filter((r) => (!account || r.account === account) && (!category || r.category === category) && (!subcategory || r.sub === subcategory) && (!term || r.name.toLowerCase() === term)
    && (!type || (type === "review" ? r.status === "review" : type === "moved" ? !isSpending(r) && r.status !== "review" : isSpending(r) && (type === "refund" ? signed(r) < 0 : type === "fee" ? r.kind === "fee" : signed(r) > 0))) && !(noHousing && housing(r.category)))
    .sort((a, b) => b.date.localeCompare(a.date));
  const spend = rows.filter(isSpending);
  // Everything in the period that is not spending, each row in one group.
  const sections = { repayments: [], transfers: [], income: [], review: [] };
  for (const r of named) { const where = section(r); if (where !== "spending") sections[where].push(r); }
  for (const group of Object.values(sections)) group.sort((a, b) => b.date.localeCompare(a.date));
  const list = months ?? [...new Set(spend.map((r) => r.date.slice(0, 7)))].sort();

  const merchants = new Map(), categories = new Map(), accounts = new Map();
  for (const r of spend) {
    const amount = signed(r), buy = amount > 0;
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
  const purchases = spend.filter((r) => signed(r) > 0);
  const share = (value) => (total > 0 ? value / total : null);
  const byTotal = (a, b) => b.total - a.total;
  // What the detail covers: transaction-level spending against the totals
  // recorded for the same months. Only meaningful with no filter applied.
  const filtered = Boolean(account || category || subcategory || term || type);
  const uniq = (list) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const choices = named.filter(isSpending);
  const recorded = filtered || !months ? null : months.reduce((sum, m) => { const s = monthSpending(model, m); return sum + (noHousing ? s.excludingHousing : s.total); }, 0);
  return {
    rows, spend, sections, months: list, total, count: purchases.length, filtered, review: rows.filter((r) => r.status === "review").length,
    // What each filter can be set to, from the whole period, so choosing
    // one filter never empties the others.
    options: { accounts: uniq(named.map((r) => r.account)), categories: uniq(choices.map((r) => r.category)), subcategories: uniq(choices.map((r) => r.sub)), merchants: uniq(choices.map((r) => r.name)) },
    average: purchases.length ? Math.round(purchases.reduce((s, r) => s + signed(r), 0) / purchases.length) : null,
    refunds: spend.filter((r) => signed(r) < 0).reduce((s, r) => s - signed(r), 0),
    merchants: [...merchants.values()].map((m) => ({ ...m, share: share(m.total), average: m.count ? Math.round(m.bought / m.count) : null, accounts: [...m.accounts], categories: new Map([...m.categories].sort((a, b) => b[1] - a[1])), category: [...m.categories].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "", mixed: m.categories.size > 1 })).sort(byTotal),
    categories: [...categories.values()].map((c) => ({ ...c, share: share(c.total), subs: [...c.subs].sort((a, b) => b[1] - a[1]), merchants: [...c.merchants].sort((a, b) => b[1] - a[1]) })).sort(byTotal),
    accounts: [...accounts.values()].sort((a, b) => b.count - a.count),
    // Never capped: detail larger than the summary is a difference to show.
    coverage: recorded === null ? null : { recorded, detailed: total, ratio: recorded > 0 ? total / recorded : null, sources: [...new Set(spend.map((r) => r.account).filter(Boolean))], ...reconcile(model, months, spend, noHousing, housing) },
    // Months of the range in which the sheet holds any transaction at all.
    present: new Set(inPeriod.map((r) => r.date.slice(0, 7))),
  };
}

// The transaction detail set against the monthly summaries, by month, by
// category and by account. A month or category with no summary row is
// "not summarised" (null), which is different from a summary of zero.
function reconcile(model, months, spend, noHousing, housing) {
  const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const add = (map, key, field, value) => { const row = map.get(key) ?? { key, recorded: null, detailed: null }; row[field] = (row[field] ?? 0) + value; map.set(key, row); };
  const byMonth = new Map(months.map((m) => [m, { key: m, recorded: null, detailed: null }])), byCategory = new Map(), byAccount = new Map();
  // A summary row is tied to an account only by its Account ID. What its
  // Source column says in words is never read as an account.
  const ids = new Map((model.accounts ?? []).filter((a) => a.id).map((a) => [flat(a.id), a.name]));
  for (const r of model.summary ?? model.spending) {
    if (!months.includes(r.month) || (noHousing && housing(r.category))) continue;
    add(byMonth, r.month, "recorded", r.amount);
    add(byCategory, r.category, "recorded", r.amount);
    const account = r.accountId ? ids.get(flat(r.accountId)) : null;
    if (account) add(byAccount, account, "recorded", r.amount);
  }
  for (const r of spend) {
    add(byMonth, r.date.slice(0, 7), "detailed", signed(r));
    add(byCategory, r.category || "Needs review", "detailed", signed(r));
    if (r.account) add(byAccount, r.account, "detailed", signed(r));
  }
  const rows = (map, sort) => [...map.values()].map((r) => ({ ...r, difference: r.recorded === null || r.detailed === null ? null : r.detailed - r.recorded })).sort(sort);
  const size = (a, b) => Math.max(b.recorded ?? 0, b.detailed ?? 0) - Math.max(a.recorded ?? 0, a.detailed ?? 0);
  // Accounts are compared only when the summaries carry Account IDs.
  const tied = [...byAccount.values()].some((r) => r.recorded !== null);
  return { byMonth: rows(byMonth, (a, b) => a.key.localeCompare(b.key)), byCategory: rows(byCategory, size), byAccount: tied ? rows(byAccount, size) : [] };
}

// Charges that come back month after month, one line per charge. A store
// that bills several things (two plans, a plan and a storage add-on) is
// split by amount, so each is its own line.
//   confirmed  the sheet files the store under subscriptions or memberships
//              and the charge appears in at least two months
//   possible   nothing says so, but it was charged once a month, three
//              months or more, for nearly the same amount: a pattern only
//   ended      either of the above whose last charge is over two months
//              older than the newest transaction in the sheet
export function recurring(model) {
  const all = analyze(model, {});
  const newest = all.spend.map((r) => r.date).sort().pop() ?? "";
  const cutoff = newest ? addMonths(newest.slice(0, 7), -2) + newest.slice(7) : "";
  const out = [];
  for (const m of all.merchants) {
    const buys = m.rows.filter((r) => signed(r) > 0).sort((a, b) => Math.abs(a.amount) - Math.abs(b.amount));
    const filed = m.rows.some((r) => /subscri|membership|streaming/i.test(`${r.category} ${r.sub}`));
    // Charges within a tenth of each other are one charge whose price moved.
    // A filed subscription billed once a month is one charge even when its
    // price changes; anything else is split by amount.
    const groups = filed && buys.length === new Set(buys.map((r) => r.date.slice(0, 7))).size ? [buys] : [];
    if (!groups.length) for (const r of buys) { const g = groups[groups.length - 1]; if (g && Math.abs(r.amount) <= Math.abs(g[0].amount) * 1.1) g.push(r); else groups.push([r]); }
    const found = [];
    for (const g of groups) {
      const monthsSeen = new Set(g.map((r) => r.date.slice(0, 7)));
      const monthly = g.length === monthsSeen.size;
      const kind = filed && monthsSeen.size >= 2 ? "confirmed" : monthly && monthsSeen.size >= 3 ? "possible" : null;
      if (!kind) continue;
      const last = g.map((r) => r.date).sort().pop();
      found.push({ name: m.name, kind, typical: Math.abs(g[Math.floor(g.length / 2)].amount), months: monthsSeen.size, last, category: m.category, ended: Boolean(cutoff && last < cutoff) });
    }
    for (const item of found) out.push({ ...item, several: found.length > 1 });
  }
  const rank = (r) => (r.ended ? 2 : r.kind === "confirmed" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || b.typical - a.typical);
}
