// What needs a look, worked out from the records and the reward rules in
// the sheet. Every alert is a fixed rule over recorded data and names the
// records or rules it rests on. Nothing here changes, removes or hides a
// record, nothing is estimated by a model, and nothing leaves the device.
//
// A possible duplicate is only ever "possible". A price change is reported
// only where a charge held one exact price for two months running and the
// next month's single charge is different: an amount that moves every month
// (usage) or by a few cents (tax) is never called a price change.

import { analyze, recurring, signed } from "./analytics.mjs";
import { benefitActions, formatRate, isConfirmed, ruleState } from "./benefits.mjs";
import { daysBetween, formatDate, parseDate } from "./dates.mjs";

// How far back from the newest record a finding is still worth raising.
export const RECENT_DAYS = 100;
export const DUPLICATE_DAYS = 90;
// Identical small purchases on one day (fares, coffee) are usually real.
export const DUPLICATE_MIN_CENTS = 500;
// A reward rule nobody has checked for this long is shown as due.
export const STALE_DAYS = 90;
// Below this a different amount is as likely tax or rounding as a new price.
export const PRICE_MIN_CENTS = 25, PRICE_MIN_SHARE = 0.02;

// A short fingerprint, so an alert the user has dealt with can be told
// apart later without keeping any of its contents. Not a secret.
function fnv(text, seed) {
  let h = seed;
  for (const ch of text) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).padStart(7, "0");
}
export const alertId = (...parts) => { const t = JSON.stringify(parts); return fnv(t, 0x811c9dc5) + fnv(t, 0x9747b28c); };

const monthOf = (date) => date.slice(0, 7);
const nextMonth = (month) => { const [y, m] = month.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
const cents = (row) => Math.abs(row.amount);
const accountOf = (row) => row.accountId || row.account || "";
const flat = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const newestOf = (rows) => rows.reduce((d, r) => (r.date > d ? r.date : d), "");
const brief = (row) => ({ date: row.date, name: row.name || row.merchant || row.description, amount: signed(row), account: row.account, id: row.id });

// A charge that held one exact price, one charge a month, and then changed.
//   change  the next month's single charge is between half and double
//   period  it is six times the old price or more (or a sixth or less):
//           monthly billing may have become yearly, or the other way round
// Anything else (several candidates, a gap of a month, a tiny difference,
// a store that bills other amounts in between) is left alone.
export function priceChanges(model) {
  const all = analyze(model, {});
  const newest = newestOf(all.spend);
  const out = [];
  for (const m of all.merchants) {
    const buys = m.rows.filter((r) => r.amount !== null && signed(r) > 0).sort((a, b) => a.date.localeCompare(b.date));
    const groups = new Map();
    for (const r of buys) { const k = `${accountOf(r)}|${cents(r)}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
    const groupOf = (r) => groups.get(`${accountOf(r)}|${cents(r)}`);
    for (const rows of groups.values()) {
      if (rows.length < 2 || new Set(rows.map((r) => monthOf(r.date))).size !== rows.length) continue;
      const last = rows[rows.length - 1], before = rows[rows.length - 2];
      if (monthOf(last.date) !== nextMonth(monthOf(before.date))) continue;
      const after = nextMonth(monthOf(last.date));
      // The single charge of the next month, on the same account, that is
      // not a price this store was already charging.
      const candidates = buys.filter((r) => monthOf(r.date) === after && accountOf(r) === accountOf(last) && groupOf(r)[0].date > last.date);
      if (candidates.length !== 1) continue;
      const next = candidates[0];
      const gap = Math.abs(Number(next.date.slice(8)) - Number(last.date.slice(8)));
      if (gap > 6 && gap < 24) continue;
      if (!newest || daysBetween(next.date, newest) > RECENT_DAYS) continue;
      const from = cents(last), to = cents(next), ratio = to / from;
      const kind = ratio >= 6 || ratio <= 1 / 6 ? "period" : ratio >= 0.5 && ratio <= 2 && Math.abs(to - from) >= Math.max(PRICE_MIN_CENTS, from * PRICE_MIN_SHARE) ? "change" : null;
      if (!kind) continue;
      const refund = m.rows.filter((r) => signed(r) < 0 && r.date >= next.date).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
      out.push({ name: m.name, kind, from, to, since: next.date, account: next.account, held: rows.length, yearly: kind === "change" ? (to - from) * 12 : null, refund, rows: [...rows.slice(-2), ...groupOf(next)] });
    }
  }
  return out;
}

// A recurring charge whose first charge is recent. Only where the records
// of that account start at least a month earlier: otherwise every charge in
// a short history would look new.
export function newRecurring(model) {
  const dated = (model.transactions ?? []).filter((r) => r.date);
  const newest = newestOf(dated);
  const changed = new Set(priceChanges(model).map((c) => c.name));
  return recurring(model).filter((item) => {
    if (item.ended || !item.first || changed.has(item.name)) return false;
    if (daysBetween(item.first, newest) > RECENT_DAYS) return false;
    const account = accountOf(item.rows[0]);
    const earliest = dated.filter((r) => accountOf(r) === account).reduce((d, r) => (r.date < d ? r.date : d), "9999");
    return daysBetween(earliest, item.first) >= 31;
  });
}

// The same account, day, amount and wording more than once. The decoder has
// already merged rows that share a transaction ID, so these are separate
// records. Two real purchases can look like this: it is a question, never
// a finding.
export function possibleDuplicates(model) {
  const all = analyze(model, {});
  const newest = newestOf(all.spend);
  const groups = new Map();
  for (const r of all.spend) {
    if (r.amount === null || signed(r) < DUPLICATE_MIN_CENTS || daysBetween(r.date, newest) > DUPLICATE_DAYS) continue;
    const k = `${accountOf(r)}|${r.date}|${cents(r)}|${flat(r.description || r.merchant)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].filter((rows) => rows.length > 1).map((rows) => {
    const times = rows.map((r) => r.time).filter(Boolean);
    return { name: rows[0].name, account: rows[0].account, date: rows[0].date, amount: cents(rows[0]), count: rows.length, differentTimes: times.length === rows.length && new Set(times).size === rows.length, rows };
  }).sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date));
}

// What is missing or out of date in the reward rules, one entry per card.
// Activation is left to the existing reminders, so it is not said twice.
// Cards of someone else in the household are left out unless asked for:
// they are compared for rewards on the card guide and appear nowhere else.
export function ruleHealth(model, today, { household = false } = {}) {
  const cards = new Map();
  const all = [...(model.benefits ?? []), ...(household ? model.householdBenefits ?? [] : [])];
  for (const rule of all) {
    const card = rule.owner ? `${rule.owner}’s ${rule.card}` : rule.card;
    const label = `${formatRate(rule)} ${rule.category}`.trim();
    const issues = [];
    const state = ruleState(rule, today);
    if (state === "expired") {
      // An ended rule with nothing after it on the same card is either
      // missing its next period or should be taken out.
      const followed = all.some((r) => r !== rule && r.card === rule.card && r.owner === rule.owner && r.start && r.start > rule.end);
      if (!followed && daysBetween(rule.end, today) <= RECENT_DAYS) issues.push(["ended", `ended ${formatDate(rule.end, { year: true })} and no later period is recorded`]);
    } else {
      const checked = parseDate(rule.checked);
      if (!rule.source) issues.push(["source", "no source recorded"]);
      if (rule.nextReview && rule.nextReview < today) issues.push(["review", `due for review since ${formatDate(rule.nextReview, { year: true })}`]);
      else if (!checked) issues.push(["unchecked", "no check date recorded"]);
      else if (daysBetween(checked, today) > STALE_DAYS) issues.push(["stale", `last checked ${formatDate(checked, { year: true })}`]);
      if (!isConfirmed(rule)) issues.push(["unverified", "not verified"]);
      if (state === "active" && rule.cap && rule.capRemaining === null) issues.push(["cap", "cap remaining not recorded"]);
      if (rule.eligibility === "unknown") issues.push(["eligibility", "eligibility not established"]);
      if (rule.membership && rule.membershipHeld === null) issues.push(["membership", `${rule.membership}: not recorded whether it is held`]);
    }
    if (!issues.length) continue;
    const entry = cards.get(card) ?? { card, rules: [] };
    entry.rules.push({ label, id: rule.ruleId || label, issues });
    cards.set(card, entry);
  }
  return [...cards.values()];
}

// Every alert, most pressing first. `money` formats cents for display (and
// hides them when figures are hidden).
export function alerts(model, today, { money = (c) => `$${(c / 100).toFixed(2)}` } = {}) {
  const out = [];
  const on = (date) => formatDate(date, { year: true });
  const rowsOf = (rows) => rows.map(brief);
  if (!model) return out;

  for (const c of priceChanges(model)) {
    const up = c.to > c.from;
    const note = c.refund ? [`A refund from ${c.name} is recorded on ${on(c.refund.date)}. Check it before acting.`] : [];
    if (c.kind === "period") {
      out.push({ id: alertId("period", c.name, c.from, c.to, c.since), kind: "period", rank: 35, tone: "", title: "Billing period may have changed",
        text: `${c.name}: ${money(c.from)} a month, then ${money(c.to)} on ${on(c.since)}.`, impact: "Check whether this is now billed yearly, or is a different product",
        facts: [`${c.held} monthly charges of ${money(c.from)} before it.`, ...note], rows: rowsOf(c.rows), merchant: c.name, month: monthOf(c.since) });
      continue;
    }
    out.push({ id: alertId("price", c.name, c.from, c.to, c.since), kind: "price", rank: up ? 10 : 60, tone: up ? "warn" : "", title: up ? "Subscription price increased" : "Subscription price went down",
      text: `${c.name}: monthly charge went from ${money(c.from)} to ${money(c.to)}.`,
      impact: `${money(Math.abs(c.yearly))} ${up ? "more" : "less"} a year if the price stays`,
      facts: [`Charged ${money(c.from)} for ${c.held} months running, then ${money(c.to)} from ${on(c.since)}.`, "A single different charge can also be a one-off add-on or a change of plan.", ...note],
      rows: rowsOf(c.rows), merchant: c.name, month: monthOf(c.since) });
  }

  for (const d of possibleDuplicates(model)) {
    out.push({ id: alertId("duplicate", d.account, d.date, d.amount, flat(d.name), d.count), kind: "duplicate", rank: 20, tone: "warn", title: "Possible duplicate charge",
      text: `${d.count === 2 ? "Two" : d.count} identical ${money(d.amount)} purchases at ${d.name} on ${on(d.date)}.`, impact: "Review required. Not a confirmed duplicate",
      facts: [`Same account${d.account ? ` (${d.account})` : ""}, day, amount and wording.`, d.differentTimes ? "The records carry different times, which fits two separate purchases." : "If one is an error, the card issuer can remove it. Nothing is changed here."],
      rows: rowsOf(d.rows), merchant: d.name, month: monthOf(d.date) });
  }

  for (const r of newRecurring(model)) {
    out.push({ id: alertId("recurring", r.name, r.typical, r.first), kind: "recurring", rank: 30, tone: "", title: "New recurring charge",
      text: `${r.name}: about ${money(r.typical)}${r.monthly ? " a month" : ""} since ${on(r.first)}.`,
      impact: r.monthly ? `${money(r.typical * 12)} a year if it continues` : "",
      facts: [r.kind === "confirmed" ? "Filed under subscriptions or memberships in your sheet." : "Not filed as a subscription: a pattern in the amounts and dates only.", `Seen in ${r.months} months.`],
      rows: rowsOf(r.rows), merchant: r.name, month: monthOf(r.last) });
  }

  // Fees, offers with a deadline and rates that end, start or need
  // activation: the existing rules, listed with everything else.
  for (const b of benefitActions(model, today, 20)) {
    out.push({ id: alertId("benefit", b.title, b.text), kind: "benefit", rank: b.tone === "warn" ? 15 : 45, tone: b.tone || "", title: b.title, text: b.text, impact: "", facts: [], rows: [], page: b.page });
  }

  for (const h of ruleHealth(model, today)) {
    const count = h.rules.length;
    const kinds = [...new Set(h.rules.flatMap((r) => r.issues.map(([k]) => k)))];
    const WORDS = { source: "source", review: "review date passed", unchecked: "check date", stale: "old check date", unverified: "not verified", cap: "cap remaining", eligibility: "eligibility", membership: "membership", ended: "ended" };
    out.push({ id: alertId("rules", h.card, h.rules.map((r) => [r.id, r.issues.map(([k]) => k)])), kind: "rules", rank: kinds.some((k) => k === "review" || k === "ended" || k === "unverified") ? 40 : 50, tone: "",
      title: `${h.card}: ${count} reward ${count === 1 ? "rule needs" : "rules need"} checking`, text: `Missing or out of date: ${kinds.map((k) => WORDS[k]).join(", ")}.`, impact: "Until checked, these rewards are shown as conditional",
      facts: h.rules.map((r) => `${r.label}: ${r.issues.map(([, t]) => t).join("; ")}.`), rows: [], page: "credit" });
  }

  // The same alert once, however many rules raised it.
  const seen = new Set();
  return out.filter((a) => !seen.has(a.id) && seen.add(a.id)).sort((a, b) => a.rank - b.rank);
}

// ---- What the user has done with an alert ------------------------------------
// Kept on the device as { "<fingerprint>": { s: status, d: date } }: no
// amount, store, account or rule is stored.
//   reviewed   looked at, still listed, apart from the open ones
//   resolved   dealt with, no longer listed
//   dismissed  not relevant, no longer listed
export const STATUSES = ["reviewed", "resolved", "dismissed"];
const KEEP_DAYS = 400;

export function readSaved(text, today) {
  let raw; try { raw = JSON.parse(text || "{}"); } catch { raw = {}; }
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!/^[0-9a-z]{14}$/.test(id) || !v || !STATUSES.includes(v.s) || !parseDate(v.d)) continue;
    if (today && daysBetween(v.d, today) > KEEP_DAYS) continue;
    out[id] = { s: v.s, d: v.d };
  }
  return out;
}

export function setAlert(saved, id, status, today) {
  const next = { ...saved };
  if (STATUSES.includes(status)) next[id] = { s: status, d: today }; else delete next[id];
  return next;
}

export function sortAlerts(list, saved = {}) {
  const open = [], reviewed = [], hidden = [];
  for (const a of list) { const s = saved[a.id]?.s; (s === "reviewed" ? reviewed : s ? hidden : open).push(s ? { ...a, status: s } : a); }
  return { open, reviewed, hidden };
}
