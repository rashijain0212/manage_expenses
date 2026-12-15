// Spending analytics from individual transactions: merchants, categories and
// what the detail covers. Totals for the month still come from the Spending
// tab; nothing here is added to them, and nothing is made up where the sheet
// holds only monthly totals.

import { storeName } from "./benefits.mjs";
import { freshness, housingTest, monthSpending } from "./calc.mjs";
import { accountFinder } from "./accountnames.mjs";
import { isSpending, signed, section } from "./ledger.mjs";
import { displayLabel } from "./labels.mjs";
import { previousMonth } from "./dates.mjs";

const SUBCATEGORIES = [
  [/uber\s*\*?\s*eats|doordash|grubhub|postmates|instacart|swiggy|zomato|deliveroo/i, "Food delivery"],
  [/^(uber|lyft|ola|rapido)\b/i, "Rides"],
  [/\b(gas|fuel|petrol|shell|exxon|chevron|mobil)\b/i, "Gas"],
  [/parking|toll/i, "Parking and tolls"],
];
export { isSpending, signed, section, isMinor } from "./ledger.mjs";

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
  const named = inPeriod.map((r) => { const name = (r.named ? r.merchant : storeName(r.merchant, favourites)) || r.merchant || "No description"; return { ...r, name, where: section(r), sub: displayLabel(r.subcategory || SUBCATEGORIES.find(([p]) => p.test(r.merchant) || p.test(name))?.[1] || "") }; });
  const term = merchant.trim().toLowerCase();
  // Which rows a type filter keeps. With no type, every row; "spending" is
  // purchases, fees and refunds; every other group is asked for by name.
  const GROUPS = { income: "income", transfer: "transfers", repayment: "repayments", review: "review", ignored: "ignored" };
  const ofType = (r) => (!type || type === "all" ? true : GROUPS[type] ? r.where === GROUPS[type] : type === "moved" ? !isSpending(r) && r.where !== "review" && r.where !== "ignored"
    : isSpending(r) && (type === "refund" ? signed(r) < 0 : type === "fee" ? r.kind === "fee" : type === "purchase" ? signed(r) > 0 : true));
  const rows = named.filter((r) => (!account || r.account === account || (r.accountId && r.accountId === account)) && (!category || r.category === category) && (!subcategory || r.sub === displayLabel(subcategory)) && (!term || r.name.toLowerCase() === term)
    && ofType(r) && !(noHousing && housing(r.category)))
    .sort((a, b) => b.date.localeCompare(a.date));
  const spend = rows.filter(isSpending);
  // Everything in the period that is not spending, each row in one group.
  const sections = { repayments: [], transfers: [], income: [], review: [], ignored: [] };
  for (const r of named) if (r.where !== "spending") sections[r.where].push(r);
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
  const filtered = Boolean(account || category || subcategory || term || (type && type !== "spending"));
  const uniq = (list) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const choices = named.filter(isSpending);
  const recorded = filtered || !months ? null : months.reduce((sum, m) => { const s = monthSpending(model, m); return sum + (noHousing ? s.excludingHousing : s.total); }, 0);
  return {
    rows, spend, sections, months: list, total, count: purchases.length, filtered, review: rows.filter((r) => r.where === "review").length,
    // Purchases before refunds, so gross, refunds and net can be told apart.
    gross: spend.filter((r) => signed(r) > 0).reduce((sum, r) => sum + signed(r), 0), refundCount: spend.filter((r) => signed(r) < 0).length,
    // What each filter can be set to, from the whole period, so choosing
    // one filter never empties the others.
    // An account is chosen by its stable ID where the records carry one, so
    // two accounts with the same product name are separate choices.
    options: { accounts: uniq(named.map((r) => r.account)), accountChoices: [...new Map(named.filter((r) => r.account).map((r) => [r.accountId || r.account, { value: r.accountId || r.account, account: r.account, accountId: r.accountId || "" }])).values()], categories: uniq(choices.map((r) => r.category)), subcategories: uniq(choices.map((r) => r.sub)), merchants: uniq(choices.map((r) => r.name)) },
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
      const ended = Boolean(cutoff && last < cutoff);
      // A next date only for a charge billed once a month that is still
      // running: the same day of the month after the last charge.
      const next = monthly && !ended ? nextCharge(last) : null;
      // `first` and `rows` are for whoever has to show what the line rests on.
      found.push({ name: m.name, kind, typical: Math.abs(g[Math.floor(g.length / 2)].amount), months: monthsSeen.size, last, next, monthly, category: m.category, ended, first: g.map((r) => r.date).sort()[0], rows: [...g].sort((x, y) => x.date.localeCompare(y.date)) });
    }
    for (const item of found) out.push({ ...item, several: found.length > 1 });
  }
  const rank = (r) => (r.ended ? 2 : r.kind === "confirmed" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || b.typical - a.typical);
}

// The same day one month on, kept inside the month (the 31st becomes the
// last day of a shorter month).
function nextCharge(last) {
  const month = addMonths(last.slice(0, 7), 1), [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(Number(last.slice(8, 10)), days)).padStart(2, "0")}`;
}

// A month still in progress against the same days of the month before.
// Offered only when the records show the two stretches are comparable:
// - both months come wholly from dated transactions;
// - the days compared end at the data's own cutoff (its refresh date, or
//   failing that its latest record), not at today's date, so a stale copy
//   is never read as a quiet month;
// - every record in both stretches says which account it belongs to;
// - each of those accounts has records starting on or before the first day
//   of the earlier month, so an account added since does not pose as new
//   spending;
// - an account with nothing recorded this month has a refresh date at or
//   after the cutoff, so its silence is known and not a gap.
// When any of these fails there is no comparison, and `reason` says why.
export function samePeriod(model, month, today, { noHousing = false } = {}) {
  if (!today || month !== today.slice(0, 7)) return { available: false };
  const previous = previousMonth(month), no = (reason) => ({ available: false, previous, reason });
  const whole = (m) => { const b = model.spendingBasis?.get(m); return Boolean(b && b.basis === "ledger" && !b.kept && b.count > 0); };
  if (!whole(month) || !whole(previous)) return no("one of the two months is not recorded as dated transactions throughout");
  const dated = (model.transactions ?? []).filter((r) => r.date && r.date <= today);
  const latest = dated.reduce((d, r) => (r.date > d ? r.date : d), "");
  const refreshed = freshness(model, today).snapshot;
  const asOf = [today, refreshed && refreshed <= today ? refreshed : latest || today].sort()[0];
  if (asOf.slice(0, 7) !== month) return no("the data was last refreshed before this month began");
  const day = asOf.slice(8, 10), start = `${previous}-01`;
  const inWindow = (r, m) => r.date.startsWith(m) && r.date.slice(8, 10) <= day;
  const key = (r) => String(r.accountId || r.account || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const now = dated.filter((r) => inWindow(r, month)), before = dated.filter((r) => inWindow(r, previous));
  if ([...now, ...before].some((r) => isSpending(r) && !key(r))) return no("some records do not say which account they belong to");
  const first = new Map();
  for (const r of dated) { const k = key(r); if (k && (!first.has(k) || r.date < first.get(k))) first.set(k, r.date); }
  const current = new Set(now.map(key).filter(Boolean)), earlier = new Set(before.map(key).filter(Boolean));
  for (const k of new Set([...current, ...earlier])) if (first.get(k) > start) return no("an account's records begin after the earlier month started");
  const find = accountFinder(model);
  for (const k of earlier) {
    if (current.has(k)) continue;
    const sample = before.find((r) => key(r) === k), account = find(sample.account, sample.accountId);
    if (!account?.snapshot || account.snapshot < asOf) return no("an account recorded in the earlier month has no records or refresh date this month");
  }
  const housing = housingTest(model);
  const sum = (list) => list.filter((r) => isSpending(r) && !(noHousing && housing(r.category))).reduce((t, r) => t + signed(r), 0);
  const total = sum(now), prior = sum(before);
  return { available: true, previous, asOf, stale: asOf < today, through: `${previous}-${day}`, accounts: new Set([...current, ...earlier]).size, current: total, prior, delta: total - prior };
}

// What stands out in one month of spending, as plain facts for the Insights
// view. Every figure is worked out from the rows; nothing is estimated.
export function observations(model, month, today, { noHousing = false } = {}) {
  const a = analyze(model, { months: [month], noHousing, type: "spending" });
  const housing = housingTest(model);
  const everyday = a.spend.filter((r) => !housing(r.category)).reduce((t, r) => t + signed(r), 0);
  const ranked = a.merchants.filter((m) => m.total > 0 && !housing(m.category));
  const zeroNet = a.merchants.filter((m) => m.total === 0 && m.refundCount > 0);
  const cats = a.categories.filter((c) => c.total > 0 && !housing(c.category));
  const fees = a.spend.filter((r) => r.kind === "fee");
  const prior = analyze(model, { months: [previousMonth(month)], noHousing });
  const whole = (m) => model.spendingBasis?.get(m)?.basis === "ledger";
  const partial = Boolean(today) && month >= today.slice(0, 7);
  // Category changes only between two complete months of transactions.
  const movers = partial || !whole(month) || !whole(previousMonth(month)) ? [] : a.categories.map((c) => ({ category: c.category, now: c.total, before: prior.categories.find((p) => p.category === c.category)?.total ?? 0 })).map((c) => ({ ...c, delta: c.now - c.before })).filter((c) => c.delta !== 0).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 3);
  const subs = recurring(model).filter((r) => r.kind === "confirmed" && !r.ended);
  return {
    a, everyday, movers, zeroNet,
    topCategory: cats[0] ? { category: cats[0].category, total: cats[0].total, share: everyday > 0 ? cats[0].total / everyday : null } : null,
    topMerchant: ranked[0] ? { name: ranked[0].name, total: ranked[0].total, share: everyday > 0 ? ranked[0].total / everyday : null } : null,
    topThree: ranked.length >= 3 && everyday > 0 ? ranked.slice(0, 3).reduce((t, m) => t + m.total, 0) / everyday : null,
    merchants: ranked,
    fees: { count: fees.length, total: fees.reduce((t, r) => t + signed(r), 0) },
    refunds: { count: a.refundCount, total: a.refunds },
    subscriptions: { count: subs.length, total: subs.reduce((t, r) => t + r.typical, 0) },
  };
}
