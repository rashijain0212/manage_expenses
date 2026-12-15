// Pure financial calculations over the decoded model. All amounts are integer
// cents; null always means "unknown" and is never silently treated as zero.

import { sumCents } from "./money.mjs";
import { addDays, daysBetween, parseDate, previousMonth, formatMonth } from "./dates.mjs";
import { setting } from "./schema.mjs";

export const DEFAULT_BUFFER_DAYS = 2;
export const DUE_SOON_DAYS = 7;

const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const firstWord = (s) => String(s ?? "").trim().toLowerCase().split(/\s+/)[0] || "";

export function sameAccount(label, account) {
  const a = squash(label), b = squash(account.name);
  if (!a || !b) return false;
  // An Account ID or the exact name is the account. A partial name is only
  // accepted when it is not exactly some other account.
  if (a === b || (account.id && a === squash(account.id))) return true;
  if (account.others?.includes(a)) return false;
  if (a.includes(b) || b.includes(a)) return true;
  // The issuer alone names a card only when it has one card.
  return account.type === "credit" && account.soleIssuer !== false && firstWord(label) === firstWord(account.institution) && firstWord(label).length > 2;
}

// ---- Balances -------------------------------------------------------------

export function totals(model) {
  const of = (type) => model.accounts.filter((a) => a.type === type);
  const known = (list) => list.filter((a) => a.balance !== null);
  const bank = of("bank"), investment = of("investment"), credit = of("credit");
  const missing = model.accounts.filter((a) => a.type !== "other" && a.balance === null);
  const cash = sumCents(known(bank).map((a) => a.balance));
  const investments = sumCents(known(investment).map((a) => a.balance));
  const debt = sumCents(known(credit).map((a) => a.balance));
  const loans = sumCents(known(of("loan")).map((a) => a.balance));
  const liabilities = sumCents(known(of("liability")).map((a) => a.balance));
  // Per group: how many balances are recorded. A group with none recorded has
  // no total to show, which is different from a total of zero.
  const coverage = Object.fromEntries(["bank", "investment", "credit", "loan", "liability"].map((type) => [type, { count: of(type).length, known: known(of(type)).length }]));
  return {
    cash, investments, debt, loans, liabilities, coverage,
    netWorth: cash + investments - debt - loans - liabilities,
    partial: missing.length > 0,
    missing,
    hasAccounts: model.accounts.some((a) => a.type !== "other"),
    counts: { bank: bank.length, investment: investment.length, credit: credit.length, loan: of("loan").length, liability: of("liability").length },
  };
}

// ---- Credit ---------------------------------------------------------------

export function utilization(balance, limit) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance) / limit;
}

// Smallest balance reduction that brings the card to `target` (0.3 = 30%).
export function payToReach(balance, limit, target) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance - Math.floor(limit * target));
}

export function utilizationAfter(balance, limit, payment) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance - Math.max(0, payment)) / limit;
}

export function aggregateUtilization(cards) {
  const included = cards.filter((c) => c.utilization !== null);
  const excluded = cards.filter((c) => c.utilization === null);
  const balance = sumCents(included.map((c) => Math.max(0, c.balance)));
  const limit = sumCents(included.map((c) => c.limit));
  return {
    ratio: included.length && limit > 0 ? balance / limit : null,
    balance, limit, included, excluded,
    complete: excluded.length === 0 && included.length > 0,
  };
}

function isPaid(status) {
  const s = String(status ?? "").toLowerCase();
  // Paid only when the status says so plainly. Any word that qualifies it
  // ("not yet paid", "paid minimum", "prior statement paid", "paid?") means
  // the bill is still open: showing a paid bill costs nothing, hiding an
  // unpaid one costs a late fee.
  return /\bpaid\b/.test(s) && !/\b(not|yet|un|unpaid|minimum|min|prior|previous|last|partial|partly|part|verify|check|confirm|pending|scheduled|due|to be|if|when)\b|\?|un-?paid/.test(s);
}

// Deadlines keep the issuer's due date and the personal target date apart.
export function deadlines(model, today) {
  const list = model.deadlines.map((d) => {
    const payBy = d.payBy ?? (d.due ? addDays(d.due, -DEFAULT_BUFFER_DAYS) : null);
    const paid = isPaid(d.status);
    const daysToDue = d.due ? daysBetween(today, d.due) : null;
    const daysToPayBy = payBy ? daysBetween(today, payBy) : null;
    let state = "upcoming";
    if (paid) state = "paid";
    else if (!d.due) state = "undated";
    else if (daysToDue < 0) state = "overdue";
    else if (daysToPayBy < 0) state = "past-target";
    else if (daysToPayBy <= DUE_SOON_DAYS) state = "due-soon";
    // The sheet says the earlier statement is settled and the next amount is
    // not out yet: nothing is owed on these dates, so they never escalate.
    if (!paid && d.statement === null && /\b(prior|previous|last)\b.*\bpaid\b/i.test(String(d.status ?? "")) && state !== "undated") state = "upcoming";
    return {
      ...d, payBy, paid, daysToDue, daysToPayBy, state,
      bufferSource: d.payBy ? "sheet" : d.due ? "default" : null,
      amountDue: d.statement,
    };
  });
  const rank = (d) => (d.state === "paid" ? 2 : d.payBy ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || String(a.payBy).localeCompare(String(b.payBy)));
}

export const openDeadlines = (list) => list.filter((d) => d.state !== "paid");

export function isCardPayment(transfer) {
  return /card|repay/i.test(transfer.type) || /card payment|repayment/i.test(transfer.description);
}

export function isRemittance(transfer) {
  return /international|remit/i.test(transfer.type) || /crobo/i.test(transfer.description);
}

// Latest dated row in the card's activity tab, when it has one. Activity
// history is separate from the live balance: one can exist without the other.
const ledgerRows = (model, account) => (model.hasLedger ? model.transactions.filter((r) => r.account && (r.account === account.name || (account.id && squash(r.accountId) === squash(account.id)))) : /zolve/i.test(account.name) || /zolve/i.test(account.institution) ? model.zolve : []);

function activityThrough(model, account) {
  const dates = ledgerRows(model, account).map((r) => r.date).filter(Boolean).sort();
  return dates.length ? { date: dates[dates.length - 1], count: dates.length } : null;
}

function lastPayment(model, account) {
  const found = [];
  for (const row of ledgerRows(model, account)) if (row.type === "payment" && row.kind !== "reversal" && row.date) found.push({ date: row.date, amount: row.amount === null ? null : Math.abs(row.amount), source: "Transactions" });
  for (const row of model.transfers) {
    if (row.date && isCardPayment(row) && (sameAccount(row.description, account) || squash(row.description).includes(squash(firstWord(account.institution))))) {
      found.push({ date: row.date, amount: row.amount === null ? null : Math.abs(row.amount), source: "Transfers" });
    }
  }
  found.sort((a, b) => b.date.localeCompare(a.date));
  return found[0] ?? null;
}

// Optional per-card facts can live in Settings, e.g. "Statement closing - Apple Card".
function cardSetting(model, account, pattern) {
  for (const [key, value] of Object.entries(model.settings)) {
    if (pattern.test(key) && squash(key).includes(squash(account.name)) && value) return value;
  }
  return "";
}

export function cards(model, today) {
  const allDeadlines = deadlines(model, today);
  return model.accounts.filter((a) => a.type === "credit").map((account) => {
    const mine = allDeadlines.filter((d) => sameAccount(d.account, account));
    const deadline = mine.find((d) => d.state !== "paid") ?? mine[mine.length - 1] ?? null;
    const missing = [];
    if (account.balance === null) missing.push("current balance");
    if (account.limit === null) missing.push("credit limit");
    if (!deadline || !deadline.due) missing.push("payment due date");
    if (deadline && deadline.statement === null) missing.push("statement balance");
    if (deadline && deadline.minimum === null) missing.push("minimum payment");
    const closing = parseDate(cardSetting(model, account, /clos/i));
    if (!closing) missing.push("statement closing date");
    const apr = cardSetting(model, account, /apr|interest/i);
    return {
      ...account,
      available: account.balance !== null && account.limit !== null ? account.limit - account.balance : null,
      utilization: utilization(account.balance, account.limit),
      deadline, closing, apr,
      lastPayment: lastPayment(model, account),
      activityThrough: activityThrough(model, account),
      missing,
    };
  });
}

// ---- Spending -------------------------------------------------------------

export const isHousing = (category) => /\brent\b|housing|mortgage/i.test(category);

// Housing for one sheet: the usual words, plus any categories the Settings
// row "Housing categories" lists.
const housingTests = new WeakMap();
export function housingTest(model) {
  if (!housingTests.has(model)) {
    const own = setting(model, "Housing categories").split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    housingTests.set(model, (category) => isHousing(category) || own.includes(String(category).trim().toLowerCase()));
  }
  return housingTests.get(model);
}

// A Settings value for the country in view. India reads only keys that start
// with "India", so a note written about US data never appears there.
export function regionSetting(model, ...keys) {
  return model.currency === "INR" ? setting(model, ...keys.map((k) => `India ${k.charAt(0).toLowerCase()}${k.slice(1)}`), ...keys.map((k) => `India ${k}`)) : setting(model, ...keys);
}

// How an account's figures reach the sheet. A statement that arrives by
// email is still a statement: only a live feed counts as connected.
export function sourceKind(source) {
  const s = String(source ?? "").toLowerCase();
  if (/gmail|e-?mail|inbox/.test(s)) return "Email statement";
  if (/statement|upload|pdf|csv|import|export|report|certificate/.test(s)) return "Uploaded statement";
  if (/manual|pasted|entered|typed|screenshot|by hand/.test(s)) return "Manual entry";
  if (/connect|live|sync|plaid|api|linked|feed/.test(s)) return "Live connection";
  return s ? "Manual entry" : "Not recorded";
}

export function months(model) {
  return [...new Set(model.spending.map((r) => r.month))].sort().reverse();
}

export function monthSpending(model, month) {
  const rows = model.spending.filter((r) => r.month === month);
  const map = new Map();
  for (const row of rows) {
    const entry = map.get(row.category) ?? { category: row.category, amount: 0, sources: new Set(), housing: housingTest(model)(row.category) };
    entry.amount += row.amount;
    if (row.source) entry.sources.add(row.source);
    map.set(row.category, entry);
  }
  const categories = [...map.values()].map((c) => ({ ...c, sources: [...c.sources] })).sort((a, b) => b.amount - a.amount);
  const total = sumCents(categories.map((c) => c.amount));
  const housing = sumCents(categories.filter((c) => c.housing).map((c) => c.amount));
  return { month, rows, categories, total, housing, excludingHousing: total - housing, hasData: rows.length > 0, sources: monthSources(rows) };
}

// Institutions a month's rows come from, by the first word of the Source
// column ("Red Card refund" and "Red Card" are one source).
function monthSources(rows) {
  const names = new Map();
  for (const row of rows) {
    const word = (row.source ?? "").trim().split(/\s+/)[0];
    if (word) names.set(word.toLowerCase(), word);
  }
  return [...names.values()].sort();
}

// A month recorded from a single institution, while the sheet has months with
// several, is treated as incomplete: it holds one card's history, not all
// spending. Returns that institution's name, or null.
export function limitedCoverage(model, month) {
  // A month the sheet declares complete is taken at its word, and so is a
  // month whose figures come from the transaction ledger.
  if (completeMonths(model)?.has(month) || model.spendingBasis?.get(month)?.basis === "ledger") return null;
  const own = monthSpending(model, month).sources;
  if (own.length !== 1) return null;
  const widest = Math.max(...months(model).map((m) => monthSpending(model, m).sources.length));
  return widest > 1 ? own[0] : null;
}

// Months the sheet declares as fully recorded, from the Settings row
// "Complete spending months" (for India, "India complete spending months"):
// months as YYYY-MM, separated by commas, with "2026-06 to 2026-11" for a
// range. Null when the row is absent, so nothing is assumed either way.
export function completeMonths(model) {
  const raw = regionSetting(model, "Complete spending months", "Complete months");
  if (!raw.trim()) return null;
  const out = new Set();
  for (const part of raw.split(/[,;]/)) {
    const found = part.match(/\d{4}-\d{2}/g) ?? [];
    if (found.length === 2 && /to|through|\.\.|–|—|-\s*\d{4}/i.test(part.replace(found[0], ""))) {
      for (let m = found[0]; m <= found[1]; m = nextMonth(m)) out.add(m);
    } else found.forEach((m) => out.add(m));
  }
  return out;
}
const nextMonth = (m) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };

// A month is partial while it is still in progress on the snapshot date.
export function isPartialMonth(month, today) {
  return month >= today.slice(0, 7);
}

// Only complete months are compared. A month in progress gets no delta.
export function monthComparison(model, month, today, { noHousing = false } = {}) {
  const amount = (s) => (noHousing ? s.excludingHousing : s.total);
  const previous = previousMonth(month);
  const prior = monthSpending(model, previous);
  const current = monthSpending(model, month);
  const partial = isPartialMonth(month, today);
  if (!prior.hasData) return { available: false, reason: "No earlier month is recorded to compare with.", previous, partial };
  // What the earlier month's total covers, so it is never called a full
  // month when it holds one card's history.
  const priorLimited = limitedCoverage(model, previous);
  if (partial) return { available: false, reason: "This month is still in progress, so it is not compared yet.", previous, partial, priorTotal: amount(prior), priorLimited };
  // Where the sheet says which months are complete, only those are compared.
  const complete = completeMonths(model);
  const open = complete ? [month, previous].filter((m) => !complete.has(m)) : [];
  if (open.length) return { available: false, reason: `${open.map(formatMonth).join(" and ")} ${open.length > 1 ? "are" : "is"} not recorded in full, so the two months are not compared.`, previous, partial };
  // One-institution months are not comparable with months that cover more.
  const limited = [month, previous].filter((m) => limitedCoverage(model, m));
  if (limited.length && current.sources.join() !== prior.sources.join()) {
    const m = limited[0];
    return { available: false, reason: `${formatMonth(m)} has ${limitedCoverage(model, m)} spending only, so the two months are not compared.`, previous, partial };
  }
  return { available: true, previous, partial, priorTotal: amount(prior), delta: amount(current) - amount(prior) };
}

export function categoryAmount(model, month, pattern) {
  return sumCents(model.spending.filter((r) => r.month === month && pattern.test(r.category)).map((r) => r.amount));
}

// ---- Freshness ------------------------------------------------------------

export function freshness(model, today) {
  // Each country has its own date; India never borrows the US one.
  const raw = regionSetting(model, "Data refreshed", "Snapshot", "Snapshot date", "Last updated");
  const snapshots = model.accounts.map((a) => a.snapshot).filter(Boolean).sort();
  const newest = snapshots[snapshots.length - 1] ?? null;
  const snapshot = parseDate(raw) ?? newest;
  // The sheet's date can move while no connected balance does: a refresh
  // that stamped the sheet but updated nothing. Then the age is counted from
  // the newest connected balance, which is what the figures really show.
  const live = model.accounts.filter((a) => a.snapshot && /connect|live|sync|linked|feed/i.test(a.source ?? "")).map((a) => a.snapshot).sort().pop() ?? null;
  const balancesBehind = Boolean(snapshot && live && daysBetween(live, snapshot) >= 2);
  const since = balancesBehind ? live : snapshot;
  const age = since ? daysBetween(since, today) : null;
  // The refresh runs daily: a day old is current, two days means a run was missed.
  const level = age === null ? "unknown" : age <= 1 ? "fresh" : age <= 7 ? "aging" : "stale";
  const lagging = model.accounts.filter((a) => a.type !== "other" && (!a.snapshot || (newest && daysBetween(a.snapshot, newest) >= 3)));
  return { snapshot, age, level, balancesBehind, balancesAsOf: live, label: raw, lagging, source: regionSetting(model, "Source", "Data source") };
}

// ---- Spending over a period -------------------------------------------------

// The months a period covers, oldest first. Calendar months counted back from
// today's month; only months that have rows are returned.
export function periodMonths(model, today, period, from = null, to = null) {
  const all = months(model).slice().reverse();
  if (!all.length) return [];
  const current = today.slice(0, 7);
  if (period === "custom") {
    const lo = from && to && from > to ? to : from, hi = from && to && from > to ? from : to;
    return all.filter((m) => (!lo || m >= lo) && (!hi || m <= hi));
  }
  if (period === "year") return all.filter((m) => m.startsWith(current.slice(0, 4)));
  const count = period === "3" ? 3 : period === "6" ? 6 : 1;
  if (count === 1) return [all.includes(current) ? current : all[all.length - 1]];
  // Completed months only: the month in progress is not one of them.
  const wanted = [previousMonth(current)];
  while (wanted.length < count) wanted.push(previousMonth(wanted[wanted.length - 1]));
  return all.filter((m) => wanted.includes(m));
}

// Totals, monthly figures and category totals for a list of months. Each
// month says whether it is still in progress or holds one institution only,
// so an incomplete month is never read as a complete one.
export function periodSpending(model, list, today) {
  const per = [...list].sort().map((month) => {
    const s = monthSpending(model, month);
    return { month, total: s.total, housing: s.housing, other: s.excludingHousing, categories: s.categories, hasData: s.hasData, limited: limitedCoverage(model, month), partial: isPartialMonth(month, today) };
  }).filter((m) => m.hasData);
  const cats = new Map();
  per.forEach((m, i) => m.categories.forEach((c) => {
    const entry = cats.get(c.category) ?? { category: c.category, amount: 0, housing: c.housing, byMonth: per.map(() => 0) };
    entry.amount += c.amount;
    entry.byMonth[i] += c.amount;
    cats.set(c.category, entry);
  }));
  const total = sumCents(per.map((m) => m.total)), housing = sumCents(per.map((m) => m.housing));
  return { months: per, categories: [...cats.values()].sort((a, b) => b.amount - a.amount), total, housing, other: total - housing };
}
