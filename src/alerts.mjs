// What needs a look, worked out from the records and the reward rules in
// the sheet. Every alert is a fixed rule over recorded data and names the
// records or rules it rests on. Nothing here changes, removes or hides a
// record, nothing is estimated by a model, and nothing leaves the device.
//
// A possible duplicate is only ever "possible". A price change is reported
// only for a charge there is reason to call recurring, and it is "possible"
// until the new price has been charged a second month. Recency is counted
// from today, never from the newest record, so an old copy of the data does
// not make old findings look new.

import { analyze, recurring, signed } from "./analytics.mjs";
import { benefitActions, formatRate, isConfirmed, ruleState } from "./benefits.mjs";
import { daysBetween, formatDate, parseDate } from "./dates.mjs";

// How far back from today a finding is still worth raising.
export const RECENT_DAYS = 100;
export const DUPLICATE_DAYS = 90;
// Identical small purchases on one day (fares, coffee) are usually real:
// under this amount it takes three or more of them, and never under a dollar.
export const DUPLICATE_MIN_CENTS = 500, DUPLICATE_SMALL_COUNT = 3, DUPLICATE_FLOOR_CENTS = 100;
// Records that end this long before today cannot say what happened since.
export const LEDGER_STALE_DAYS = 14;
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
// What identifies a record: its transaction ID, or failing that its day and amount.
const idOf = (row) => row.id || `${row.date}|${row.amount}`;
const brief = (row) => ({ date: row.date, name: row.name || row.merchant || row.description, amount: signed(row), account: row.account, id: row.id });

// How far the individual transactions reach. With nothing newer than
// LEDGER_STALE_DAYS, the alerts say nothing about the days since.
export function ledgerAge(model, today) {
  const newest = newestOf((model?.transactions ?? []).filter((r) => r.date));
  if (!newest) return { newest: null, days: null, stale: false };
  const days = daysBetween(newest, today);
  return { newest, days, stale: days > LEDGER_STALE_DAYS };
}

// How many of the last rows are in months that follow one another.
const run = (rows) => { let n = 1; for (let i = rows.length - 1; i > 0 && monthOf(rows[i].date) === nextMonth(monthOf(rows[i - 1].date)); i -= 1) n += 1; return n; };

// A recurring charge whose price changed.
// Evidence that the charge is recurring, one of:
//   - the sheet files the store under subscriptions or memberships, and one
//     exact price was charged once a month for two months running;
//   - nothing says so, but one exact price was charged once a month for
//     three months running.
// Two equal purchases at an ordinary store are not evidence.
// Then the next month has exactly one charge on the same account at an
// amount the store was not charging before:
//   change  between half and double the old price
//   period  six times the old price or more (or a sixth or less): monthly
//           billing may have become yearly, or the other way round
// `confirmed` is true once the new price has been charged a second month
// running. Until then it is one different charge, which can also be an
// add-on, a change of plan or a one-off.
export function priceChanges(model, today) {
  const all = analyze(model, {});
  const out = [];
  for (const m of all.merchants) {
    const filed = m.rows.some((r) => /subscri|membership|streaming/i.test(`${r.category} ${r.sub}`));
    const buys = m.rows.filter((r) => r.amount !== null && signed(r) > 0).sort((a, b) => a.date.localeCompare(b.date));
    const groups = new Map();
    for (const r of buys) { const k = `${accountOf(r)}|${cents(r)}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
    const groupOf = (r) => groups.get(`${accountOf(r)}|${cents(r)}`);
    const monthly = (rows) => new Set(rows.map((r) => monthOf(r.date))).size === rows.length;
    for (const rows of groups.values()) {
      if (!monthly(rows)) continue;
      const held = run(rows);
      if (held < (filed ? 2 : 3)) continue;
      const last = rows[rows.length - 1];
      const after = nextMonth(monthOf(last.date));
      // The single charge of the next month, on the same account, that is
      // not a price this store was already charging.
      const candidates = buys.filter((r) => monthOf(r.date) === after && accountOf(r) === accountOf(last) && groupOf(r)[0].date > last.date);
      if (candidates.length !== 1) continue;
      const next = candidates[0];
      const gap = Math.abs(Number(next.date.slice(8)) - Number(last.date.slice(8)));
      if (gap > 6 && gap < 24) continue;
      if (daysBetween(next.date, today) > RECENT_DAYS) continue;
      const from = cents(last), to = cents(next), ratio = to / from;
      const kind = ratio >= 6 || ratio <= 1 / 6 ? "period" : ratio >= 0.5 && ratio <= 2 && Math.abs(to - from) >= Math.max(PRICE_MIN_CENTS, from * PRICE_MIN_SHARE) ? "change" : null;
      if (!kind) continue;
      const since = groupOf(next);
      const confirmed = kind === "change" && monthly(since) && since.length >= 2 && run(since) === since.length;
      const refund = m.rows.filter((r) => signed(r) < 0 && r.date >= next.date).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
      out.push({ name: m.name, kind, confirmed, filed, from, to, since: next.date, account: next.account, accountKey: accountOf(next), held,
        // A year's difference only for a monthly price that has repeated, on
        // a charge the sheet itself files as a subscription. A pattern in
        // the amounts is not enough to project a year.
        yearly: confirmed && filed ? (to - from) * 12 : null, refund, before: last, first: next, rows: [...rows.slice(-Math.min(held, 3)), ...since] });
    }
  }
  return out;
}

// A recurring charge whose first charge is recent. Only where the records
// of that account start at least a month earlier: otherwise every charge in
// a short history would look new.
export function newRecurring(model, today) {
  const dated = (model.transactions ?? []).filter((r) => r.date);
  const changed = new Set(priceChanges(model, today).map((c) => c.name));
  return recurring(model).filter((item) => {
    if (item.ended || !item.first || changed.has(item.name)) return false;
    if (daysBetween(item.first, today) > RECENT_DAYS) return false;
    const account = accountOf(item.rows[0]);
    const earliest = dated.filter((r) => accountOf(r) === account).reduce((d, r) => (r.date < d ? r.date : d), "9999");
    return daysBetween(earliest, item.first) >= 31;
  });
}

// The same account, day, amount and wording more than once. The decoder has
// already merged rows that share a transaction ID, so these are separate
// records. Two real purchases can look like this: it is a question, never
// a finding.
export function possibleDuplicates(model, today) {
  const all = analyze(model, {});
  const groups = new Map();
  for (const r of all.spend) {
    if (r.amount === null || signed(r) < DUPLICATE_FLOOR_CENTS || daysBetween(r.date, today) > DUPLICATE_DAYS) continue;
    const k = `${accountOf(r)}|${r.date}|${cents(r)}|${flat(r.description || r.merchant)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].filter((rows) => rows.length >= (cents(rows[0]) >= DUPLICATE_MIN_CENTS ? 2 : DUPLICATE_SMALL_COUNT)).map((rows) => {
    const times = rows.map((r) => r.time).filter(Boolean);
    return { name: rows[0].name, account: rows[0].account, accountKey: accountOf(rows[0]), date: rows[0].date, amount: cents(rows[0]), count: rows.length, differentTimes: times.length === rows.length && new Set(times).size === rows.length, rows };
  }).sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date));
}

// Whether two rules of one card are the same benefit, so one can be the
// next period of the other: the same wording once a period label ("Q4",
// a year, "promotional") is set aside, the same cap group, or both part of
// a rotating quarterly series, where the category changes by design.
const PERIOD = /\(.*?\)|\bq[1-4]\b|\b20\d\d\b|\b(first|second|third|fourth|this|next|current) quarter\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|promotional|promo|standard|bonus/gi;
const benefitKey = (rule) => flat(String(rule.category ?? "").replace(PERIOD, " "));
const rotating = (rule) => /\bq[1-4]\b|quarter|rotating/i.test(`${rule.category} ${rule.cap} ${rule.notes}`);
export const sameBenefit = (a, b) => Boolean((benefitKey(a) && benefitKey(a) === benefitKey(b)) || (a.capGroup && a.capGroup === b.capGroup) || (rotating(a) && rotating(b)));

// What is missing or out of date in the reward rules, one entry per card.
// Activation is left to the existing reminders, so it is not said twice.
// Cards of someone else in the household are left out unless asked for:
// they are compared for rewards on the card guide and appear nowhere else.
export function ruleHealth(model, today, { household = false, masked = false } = {}) {
  const cards = new Map();
  const all = [...(model.benefits ?? []), ...(household ? model.householdBenefits ?? [] : [])];
  for (const rule of all) {
    const card = rule.owner ? `${rule.owner}’s ${rule.card}` : rule.card;
    // A rate is a figure: with figures hidden, the rule is named by what it covers.
    const label = (masked ? rule.category : `${formatRate(rule)} ${rule.category}`).trim();
    const issues = [];
    const state = ruleState(rule, today);
    if (state === "expired") {
      // An ended rule with no later period of the same benefit on the same
      // card is either missing its next period or should be taken out. A
      // different benefit that happens to start later does not count.
      const followed = all.some((r) => r !== rule && r.card === rule.card && r.owner === rule.owner && r.start && r.start > rule.end && sameBenefit(rule, r));
      if (!followed && daysBetween(rule.end, today) <= RECENT_DAYS) issues.push(["ended", `ended ${formatDate(rule.end, { year: true })} and no later period of it is recorded`]);
    } else {
      const checked = parseDate(rule.checked);
      if (!rule.source) issues.push(["source", "no source recorded"]);
      // A review date in the sheet comes first, however recent the last check.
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
    entry.rules.push({ label, id: rule.ruleId || `${formatRate(rule)} ${rule.category}`.trim(), issues });
    cards.set(card, entry);
  }
  return [...cards.values()];
}

// Every alert, most pressing first. `money` formats cents for display and
// `masked` says figures are hidden: then no amount, rate or free text from
// the sheet that may hold one is put into an alert.
//
// A fingerprint is made from what the alert rests on: the account, the
// records' own identities and, for a price, whether it is confirmed. New
// evidence (another identical record, the new price repeating, another
// rule on the card) gives a new fingerprint, so an alert that was dismissed
// comes back when what it said has changed.
export function alerts(model, today, { money = (c) => `$${(c / 100).toFixed(2)}`, masked = false } = {}) {
  const out = [];
  const on = (date) => formatDate(date, { year: true });
  const rowsOf = (rows) => rows.map(brief);
  if (!model) return out;

  for (const c of priceChanges(model, today)) {
    const up = c.to > c.from;
    const note = c.refund ? [`A refund from ${c.name} is recorded on ${on(c.refund.date)}. Check it before acting.`] : [];
    const why = c.filed ? "Filed under subscriptions or memberships in your sheet." : "Not filed as a subscription: taken as recurring from the same amount charged each month.";
    // What the alert rests on: the old-price charges shown, the first charge
    // at the new price, the charge that confirmed it, and any refund since.
    // Further months at a price already confirmed say nothing new, so they
    // do not bring a dismissed alert back.
    const id = alertId(c.kind === "period" ? "period" : "price", c.confirmed ? "confirmed" : "possible", c.filed ? "filed" : "pattern", c.name, c.accountKey, c.from, c.to,
      c.rows.filter((r) => r.date < c.since).map(idOf), c.rows.filter((r) => r.date >= c.since).slice(0, 2).map(idOf), c.refund ? idOf(c.refund) : "");
    if (c.kind === "period") {
      out.push({ id, kind: "period", rank: 35, tone: "", title: "Billing period may have changed",
        text: `${c.name}: ${money(c.from)} a month, then ${money(c.to)} on ${on(c.since)}.`, impact: "Check whether this is now billed yearly, or is a different product",
        facts: [`${c.held} monthly charges of ${money(c.from)} before it.`, why, ...note], rows: rowsOf(c.rows), merchant: c.name, month: monthOf(c.since) });
      continue;
    }
    const diff = money(Math.abs(c.to - c.from));
    out.push({ id, kind: "price", confirmed: c.confirmed, rank: up ? (c.confirmed ? 10 : 12) : 60, tone: up ? "warn" : "",
      title: c.confirmed ? (c.filed ? (up ? "Subscription price increased" : "Subscription price went down") : up ? "Recurring charge increased" : "Recurring charge went down") : up ? "Possible subscription price increase" : "Possible subscription price decrease",
      text: c.confirmed ? `${c.name}: monthly charge went from ${money(c.from)} to ${money(c.to)}.` : `${c.name}: ${money(c.to)} on ${on(c.since)}, after ${money(c.from)} a month.`,
      impact: c.yearly !== null ? `${money(Math.abs(c.yearly))} ${up ? "more" : "less"} a year if the price stays`
        : c.confirmed ? `${diff} ${up ? "more" : "less"} each time. Not filed as a subscription, so no yearly figure is given`
        : `${diff} ${up ? "more" : "less"} on this charge. Not a confirmed price change until it repeats`,
      facts: [`Charged ${money(c.from)} for ${c.held} months running, then ${money(c.to)} from ${on(c.since)}.`, why,
        c.confirmed ? "The new amount has been charged more than one month running." : "One different charge can also be an add-on, a change of plan or a one-off. No yearly figure is given until the new amount is charged again.", ...note],
      rows: rowsOf(c.rows), merchant: c.name, month: monthOf(c.since) });
  }

  for (const d of possibleDuplicates(model, today)) {
    out.push({ id: alertId("duplicate", d.accountKey, d.date, d.amount, flat(d.name), d.rows.map(idOf).sort()), kind: "duplicate", rank: 20, tone: "warn", title: "Possible duplicate charge",
      text: `${d.count === 2 ? "Two" : d.count} identical ${money(d.amount)} purchases at ${d.name} on ${on(d.date)}.`, impact: "Review required. Not a confirmed duplicate",
      facts: [`Same account${d.account ? ` (${d.account})` : ""}, day, amount and wording.`, d.differentTimes ? "The records carry different times, which fits two separate purchases." : "If one is an error, the card issuer can remove it. Nothing is changed here."],
      rows: rowsOf(d.rows), merchant: d.name, month: monthOf(d.date) });
  }

  for (const r of newRecurring(model, today)) {
    // A year's cost only for a monthly charge the sheet itself files as a subscription.
    const sure = r.kind === "confirmed" && r.monthly;
    // The first charges it rests on (up to the three that make a pattern) and whether the sheet files it.
    out.push({ id: alertId("recurring", r.kind, r.monthly, r.name, accountOf(r.rows[0]), r.rows.slice(0, 3).map(idOf)), kind: "recurring", rank: 30, tone: "", title: sure ? "New recurring charge" : "Possible new recurring charge",
      text: `${r.name}: about ${money(r.typical)}${r.monthly ? " a month" : ""} since ${on(r.first)}.`,
      impact: sure ? `${money(r.typical * 12)} a year if it continues` : "",
      facts: [r.kind === "confirmed" ? "Filed under subscriptions or memberships in your sheet." : "Not filed as a subscription: a pattern in the amounts and dates only.", `Seen in ${r.months} months.`],
      rows: rowsOf(r.rows), merchant: r.name, month: monthOf(r.last) });
  }

  // Fees, offers with a deadline and rates that end, start or need
  // activation: the existing rules, listed with everything else. Their text
  // comes from the sheet and may hold figures.
  for (const b of benefitActions(model, today, 20)) {
    out.push({ id: alertId("benefit", b.title, b.text), kind: "benefit", rank: b.tone === "warn" ? 15 : 45, tone: b.tone || "", title: b.title, text: masked ? "Details hidden" : b.text, impact: "", facts: [], rows: [], page: b.page });
  }

  for (const h of ruleHealth(model, today, { masked })) {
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
// amount, store, account or rule is stored. It is kept apart for each
// source of data (each spreadsheet, each Drive account, the sample), under
// a key that holds a fingerprint of the source and not its ID. It is not
// synchronised: what is dismissed on one device is still open on another.
export const scopeKey = (base, ...source) => `${base}.${alertId("scope", ...source)}`;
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
