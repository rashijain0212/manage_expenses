// Shadow comparison: two copies of the finance data, set side by side.
// Read-only. It changes neither copy and has no way to.
//
//   baseline    the existing spreadsheet, as downloaded (.xlsx)
//   candidate   what the engine produced (its own spreadsheet, downloaded
//               the same way). Left out, the baseline is compared with
//               itself: that still sets the hand-kept summary against the
//               records and looks for repeats inside the one file.
//
// No financial rule is written here. Both copies are read by the app's own
// decoder and turned into figures by the engine's own `derive`; what counts
// as spending is the app's own test. This file only lines the results up.
//
// Money is whole cents as the decoder gives it. Nothing is converted from
// one currency to another: a record that is not in US dollars is reported.
//
// Every difference gets an identifier, the records behind it, and a class.
// A difference is "unresolved" until the data itself proves a reason (a
// different snapshot time) or the owner records one in the decisions file.
// The baseline is not assumed to be right: a difference can be recorded as
// an error in the existing data, and the engine is never bent to match it.

import { fromSheet, toByKey } from "../src/datastore.mjs";
import { decode, TABS } from "../src/schema.mjs";
import { addDays } from "../src/dates.mjs";
import { DEFAULT_BUFFER_DAYS } from "../src/calc.mjs";
import { isSpending, signed, section } from "../src/ledger.mjs";
import { derive } from "./derive.mjs";

export const CLASSES = ["timing or freshness", "provider coverage", "pending versus posted", "deliberate manual adjustment", "existing database error", "engine defect", "unresolved"];
const TIMING = CLASSES[0], DEFECT = CLASSES[5], OPEN = CLASSES[6];

// Tabs whose contents are compared, and tabs that are only watched for change.
const COMPARED = ["accounts", "spending", "deadlines", "transfers", "transactions"];
const groupOf = (tab) => (!tab ? "not read by the app" : COMPARED.includes(tab.key) ? "compared" : tab.inr ? "India" : tab.key === "household" ? "household" : tab.key === "benefits" || tab.key === "offers" ? "rewards" : "reference");
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const debt = (a) => a.type === "credit" || a.type === "loan" || a.type === "liability";

// One copy, read once: its tabs, the app's model of it, and the engine's figures.
function read(book, today, config, hash) {
  const byKey = {}, inventory = [];
  for (const sheet of book.sheets) {
    const tab = TABS.find((t) => norm(t.name) === norm(sheet.name));
    const filled = sheet.rows.filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
    if (tab) byKey[tab.key] = sheet.rows;
    inventory.push({ tab: sheet.name, group: groupOf(tab), rows: Math.max(0, filled.length - 1), columns: (sheet.rows[0] ?? []).filter((c) => String(c ?? "").trim() !== "").length, mark: hash(JSON.stringify(filled)) });
  }
  const doc = fromSheet(byKey, { updatedAt: `${today}T00:00:00Z`, source: "shadow comparison" });
  const model = decode(toByKey(doc).byKey);
  return { inventory, doc, model, figures: derive(doc, today, config), warnings: model.warnings.length };
}

// What one transaction adds to spending, by month and category, by the app's own test.
const adds = (r) => (r && r.date && r.amount !== null && isSpending(r) ? { key: `${r.date.slice(0, 7)}|${r.category || "Uncategorised"}`, cents: signed(r) } : null);
const contentKey = (r) => [r.account, r.date, r.amount, norm(r.description)].join("|");

export function compare({ baseline, candidate = null, today, config = {}, decisions = {}, hash }) {
  const single = candidate === null;
  const A = read(baseline, today, config, hash), B = single ? A : read(candidate, today, config, hash);
  const differences = [], look = [];
  // area: what was compared. key: where. records: the identifiers behind it.
  const differ = (area, key, records, was, now, extra = {}) => {
    const d = { id: hash(JSON.stringify([area, key, was, now])).slice(0, 12), area, key, records: records.filter(Boolean).slice(0, 50), baseline: was, candidate: now, class: OPEN, reason: "", disposition: "", ...extra };
    differences.push(d); return d;
  };

  // ---- Accounts: who they are, and what they hold at the same moment.
  const named = (list) => { const m = new Map(); for (const a of list) m.set(a.name, [...(m.get(a.name) ?? []), a]); return m; };
  const accA = named(A.model.accounts), accB = named(B.model.accounts);
  for (const [side, map] of single ? [["baseline", accA]] : [["baseline", accA], ["candidate", accB]]) for (const [name, list] of map) if (list.length > 1) differ("account listed more than once", `${side}: ${name}`, [name], side === "baseline" ? list.length : null, side === "candidate" ? list.length : null);
  const moved = new Map(); // account -> the difference in its balance, when the two copies are from different times
  for (const name of new Set([...accA.keys(), ...accB.keys()])) {
    const a = accA.get(name)?.[0], b = accB.get(name)?.[0];
    if (!a || !b) { differ(a ? "account missing from the candidate" : "account only in the candidate", name, [name], a ? a.typeLabel : null, b ? b.typeLabel : null); continue; }
    for (const field of ["type", "institution", "id"]) if (a[field] !== b[field]) differ("account identity", `${name}: ${field}`, [name], a[field], b[field]);
    if (a.limit !== b.limit) differ("credit limit", name, [name], a.limit, b.limit);
    if (a.balance !== b.balance) {
      const apart = a.snapshot !== b.snapshot;
      moved.set(name, differ("account balance", name, [name], { cents: a.balance, snapshot: a.snapshot }, { cents: b.balance, snapshot: b.snapshot }, apart ? { class: TIMING, reason: "The two balances are from different snapshot times.", disposition: "Compare again with copies taken at the same time.", proven: true } : {}));
    }
  }

  // ---- Transactions, one by one.
  const index = (rows) => { const byId = new Map(), bare = new Map(); for (const r of rows) { if (r.id) byId.set(r.id, [...(byId.get(r.id) ?? []), r]); else bare.set(contentKey(r), [...(bare.get(contentKey(r)) ?? []), r]); } return { byId, bare }; };
  const txA = index(A.model.transactions), txB = index(B.model.transactions);
  const effects = []; // { difference, delta: Map<month|category, cents> } for the spending totals below
  const effect = (d, a, b) => { const delta = new Map(), x = adds(a), y = adds(b); if (x) delta.set(x.key, (delta.get(x.key) ?? 0) - x.cents); if (y) delta.set(y.key, (delta.get(y.key) ?? 0) + y.cents); effects.push({ d, delta, months: new Set([a?.date, b?.date].filter(Boolean).map((v) => v.slice(0, 7))) }); };
  let duplicateIds = 0;
  // Counted in the rows as they sit in the tab: the decoder may already have set a repeat aside.
  const idOf = (record) => String(Object.entries(record).find(([k]) => /transaction id|^(txn|tx) id$|^id$/i.test(k.trim()))?.[1] ?? "").trim();
  const repeats = (copy) => { const m = new Map(); for (const r of copy.doc.tables.transactions ?? []) { const id = idOf(r); if (id) m.set(id, (m.get(id) ?? 0) + 1); } return [...m].filter(([, n]) => n > 1); };
  for (const [side, copy] of single ? [["baseline", A]] : [["baseline", A], ["candidate", B]]) for (const [id, n] of repeats(copy)) { if (side === "candidate" || single) duplicateIds += 1; differ("transaction identifier used more than once", `${side}: ${id}`, [id], side === "baseline" ? n : null, side === "candidate" ? n : null); }
  // The last day each copy has anything for an account: a record after it cannot be expected there yet.
  const reach = (model) => { const m = new Map(); for (const r of model.transactions) if (r.date && r.date > (m.get(r.account) ?? "")) m.set(r.account, r.date); return m; };
  const reachA = reach(A.model), reachB = reach(B.model);
  const later = (r, there) => (r.date && r.date > (there.get(r.account) ?? "") && there.has(r.account) ? { class: TIMING, reason: "Dated after the last record the other copy holds for this account.", disposition: "Expected to appear at the next comparison.", proven: true } : {});
  const FIELDS = ["date", "amount", "account", "category", "type", "status", "kind"];
  if (!single) {
    for (const id of new Set([...txA.byId.keys(), ...txB.byId.keys()])) {
      const a = txA.byId.get(id)?.[0], b = txB.byId.get(id)?.[0];
      if (!a) { effect(differ("transaction only in the candidate", id, [id], null, { date: b.date, cents: b.amount, account: b.account }, later(b, reachA)), null, b); continue; }
      if (!b) { effect(differ("transaction missing from the candidate", id, [id], { date: a.date, cents: a.amount, account: a.account }, null, later(a, reachB)), a, null); continue; }
      const changed = FIELDS.filter((f) => a[f] !== b[f]);
      if (changed.length) effect(differ("transaction differs", `${id}: ${changed.join(", ")}`, [id], Object.fromEntries(changed.map((f) => [f, a[f]])), Object.fromEntries(changed.map((f) => [f, b[f]]))), a, b);
    }
    // Records with no identifier are matched by what they say, count for count.
    for (const key of new Set([...txA.bare.keys(), ...txB.bare.keys()])) {
      const a = txA.bare.get(key) ?? [], b = txB.bare.get(key) ?? [];
      for (let i = Math.min(a.length, b.length); i < Math.max(a.length, b.length); i += 1) effect(differ(a.length > b.length ? "transaction missing from the candidate" : "transaction only in the candidate", `no identifier: ${key}`, [], a[i] ? { date: a[i].date, cents: a[i].amount, account: a[i].account } : null, b[i] ? { date: b[i].date, cents: b[i].amount, account: b[i].account } : null), a[i] ?? null, b[i] ?? null);
    }
  }
  // The same account, day, amount and wording under different identifiers:
  // more often in the candidate than in the baseline is a possible repeat.
  const twins = (model) => { const m = new Map(); for (const r of model.transactions) if (r.date && r.amount !== null) m.set(contentKey(r), [...(m.get(contentKey(r)) ?? []), r.id || "(no identifier)"]); return m; };
  const twinA = twins(A.model), twinB = twins(B.model);
  for (const [key, ids] of twinB) {
    if (ids.length < 2) continue;
    if (single) look.push({ what: "same account, day, amount and wording more than once", key, records: ids });
    else if (ids.length > (twinA.get(key)?.length ?? 0)) differ("possible repeated transaction", key, ids, twinA.get(key)?.length ?? 0, ids.length);
  }
  // A record that names a currency other than US dollars is reported, not converted.
  for (const [side, copy] of single ? [["baseline", A]] : [["baseline", A], ["candidate", B]]) for (const r of copy.doc.tables.transactions ?? []) { const c = String(r.Currency ?? "").trim().toUpperCase(); if (c && c !== "USD") differ("record not in US dollars", `${side}: ${idOf(r)}`, [idOf(r)], side === "baseline" ? c : null, side === "candidate" ? c : null); }

  // A total follows from the record differences when their effects add up
  // to it exactly. Then it is as explained as they are, and no more.
  const follows = (d, cited, closes) => { d.follows = cited.map((e) => e.d.id); d.closes = closes; };

  // ---- Spending by month and category, from the records.
  const monthsA = A.figures.months, monthsB = B.figures.months;
  for (const month of new Set([...Object.keys(monthsA), ...Object.keys(monthsB)])) {
    const ca = monthsA[month]?.categories ?? {}, cb = monthsB[month]?.categories ?? {};
    for (const category of new Set([...Object.keys(ca), ...Object.keys(cb)])) {
      const was = ca[category] ?? 0, now = cb[category] ?? 0;
      if (was === now) continue;
      const key = `${month}|${category}`, cited = effects.filter((e) => e.delta.has(key));
      follows(differ("spending by category", key, [], was, now), cited, cited.reduce((sum, e) => sum + e.delta.get(key), 0) === now - was);
    }
    const was = monthsA[month]?.netCents ?? 0, now = monthsB[month]?.netCents ?? 0;
    if (was !== now) { const cited = effects.filter((e) => [...e.delta.keys()].some((k) => k.startsWith(`${month}|`))); follows(differ("spending for the month", month, [], was, now), cited, cited.reduce((sum, e) => sum + [...e.delta].filter(([k]) => k.startsWith(`${month}|`)).reduce((s, [, c]) => s + c, 0), 0) === now - was); }
  }
  // ---- How each month's records were sorted: spending, review, repayments, income, transfers, left out.
  for (const month of new Set([...Object.keys(A.figures.sections), ...Object.keys(B.figures.sections)])) {
    const sa = A.figures.sections[month] ?? {}, sb = B.figures.sections[month] ?? {};
    const cited = effects.filter((e) => e.months.has(month));
    for (const where of new Set([...Object.keys(sa), ...Object.keys(sb)])) if ((sa[where] ?? 0) !== (sb[where] ?? 0)) follows(differ("records counted as", `${month}: ${where}`, [], sa[where] ?? 0, sb[where] ?? 0), cited, null);
    const ma = A.figures.moved[month] ?? {}, mb = B.figures.moved[month] ?? {};
    for (const label of ["repayments", "transfers"]) for (const f of ["pairs", "matchedCents", "unpairedOut", "unpairedIn"]) if ((ma[label]?.[f] ?? 0) !== (mb[label]?.[f] ?? 0)) follows(differ("money moved between own accounts", `${month}: ${label} ${f}`, [], ma[label]?.[f] ?? 0, mb[label]?.[f] ?? 0), cited, null);
  }
  // ---- The hand-kept summary against the records of the same copy. Neither is assumed right.
  for (const [side, copy] of single ? [["baseline", A]] : [["baseline", A], ["candidate", B]]) for (const g of copy.figures.disagreements) differ("summary tab against the records", `${side}: ${g.month}|${g.category}`, [], side === "baseline" ? { summaryCents: g.summaryCents, recordsCents: g.recordsCents } : null, side === "candidate" ? { summaryCents: g.summaryCents, recordsCents: g.recordsCents } : null);

  // ---- Statements and payment dates.
  const dueKey = (d) => `${d.account}|${d.due ?? ""}`;
  const dueA = new Map(A.model.deadlines.map((d) => [dueKey(d), d])), dueB = new Map(B.model.deadlines.map((d) => [dueKey(d), d]));
  for (const key of new Set([...dueA.keys(), ...dueB.keys()])) {
    const a = dueA.get(key), b = dueB.get(key);
    if (!a || !b) { differ(a ? "payment deadline missing from the candidate" : "payment deadline only in the candidate", key, [key], a ? { statement: a.statement, minimum: a.minimum } : null, b ? { statement: b.statement, minimum: b.minimum } : null); continue; }
    for (const [field, label] of [["statement", "statement balance"], ["minimum", "minimum payment"], ["payBy", "pay-by date in the tab"]]) if (a[field] !== b[field]) differ(label, key, [key], a[field], b[field]);
  }
  const targetA = new Map(A.figures.deadlines.map((d) => [dueKey(d), d.payBy])), targetB = new Map(B.figures.deadlines.map((d) => [dueKey(d), d.payBy]));
  for (const [key, payBy] of targetB) {
    if (targetA.has(key) && targetA.get(key) !== payBy) differ("payment reminder date", key, [key], targetA.get(key), payBy);
    // The engine's target is the issuer's due date less two calendar days.
    const due = key.split("|")[1];
    if (due && payBy !== addDays(due, -DEFAULT_BUFFER_DAYS)) differ("payment reminder is not two days before the due date", key, [key], single ? payBy : targetA.get(key) ?? null, single ? null : payBy);
  }

  // ---- Totals. Each follows from the account balances above.
  if (!single) for (const f of ["cashCents", "investmentsCents", "debtCents", "loansCents", "netWorthCents"]) {
    const was = A.figures.totals[f], now = B.figures.totals[f];
    if (was === now) continue;
    const cited = [...moved.values()].map((d) => ({ d }));
    const net = [...moved].reduce((sum, [name, d]) => { const a = accA.get(name)[0], sign = debt(a) ? -1 : 1; return sum + sign * ((d.candidate.cents ?? 0) - (d.baseline.cents ?? 0)); }, 0);
    follows(differ("total", f, [], was, now), cited, f === "netWorthCents" && !differences.some((x) => x.area.startsWith("account missing") || x.area.startsWith("account only")) ? net === now - was : null);
  }
  for (const name of B.figures.repeatedAccounts) look.push({ what: "account listed more than once, so it counts more than once", key: name, records: [name] });
  if (B.figures.totals.balancesMissing) look.push({ what: "accounts with no balance: totals are partial", key: String(B.figures.totals.balancesMissing), records: [] });

  // ---- Tabs that must not change: India, household, rewards, reference, and any the app does not read.
  const marksA = new Map(A.inventory.map((t) => [norm(t.tab), t]));
  let untouched = 0, touched = 0;
  if (!single) for (const t of B.inventory) {
    if (t.group === "compared") continue;
    const was = marksA.get(norm(t.tab));
    if (was && was.mark === t.mark) { untouched += 1; continue; }
    touched += 1;
    differ("protected tab is not the same", `${t.tab} (${t.group})`, [], was ? { rows: was.rows } : null, { rows: t.rows });
  }
  if (!single) for (const t of A.inventory) if (t.group !== "compared" && !B.inventory.some((x) => norm(x.tab) === norm(t.tab))) look.push({ what: "tab not in the candidate copy", key: `${t.tab} (${t.group})`, records: [] });

  // ---- The owner's recorded reasons, then what follows from them.
  let ignored = 0;
  const byId = new Map(differences.map((d) => [d.id, d]));
  for (const [id, say] of Object.entries(decisions ?? {})) {
    const d = byId.get(id);
    const good = d && CLASSES.includes(say?.class) && say.class !== OPEN && typeof say.reason === "string" && say.reason.trim() && typeof say.disposition === "string" && say.disposition.trim();
    if (!good) { ignored += 1; continue; }
    Object.assign(d, { class: say.class, reason: say.reason.trim(), disposition: say.disposition.trim(), decided: true });
  }
  for (const d of differences) {
    if (d.class !== OPEN || !d.follows?.length || d.closes === false) continue;
    const from = d.follows.map((id) => byId.get(id));
    if (from.some((x) => x.class === OPEN)) continue;
    const worst = from.some((x) => x.class === DEFECT) ? DEFECT : from[0].class;
    Object.assign(d, { class: worst, reason: d.closes === true ? "Follows to the cent from the record differences named." : "Follows from the record differences named.", disposition: "Settled with those records." });
  }

  const count = (test) => differences.filter(test).length;
  const byClass = Object.fromEntries(CLASSES.map((c) => [c, count((d) => d.class === c)]));
  const blockers = [];
  if (byClass[OPEN]) blockers.push(`${byClass[OPEN]} difference(s) have no recorded reason.`);
  if (byClass[DEFECT]) blockers.push(`${byClass[DEFECT]} difference(s) are engine defects, to be fixed and compared again.`);
  if (duplicateIds) blockers.push(`${duplicateIds} transaction identifier(s) are used more than once.`);
  if (touched) blockers.push(`${touched} protected tab(s) are not the same in both copies.`);
  return {
    mode: single ? "one copy: hand-kept summary against its own records" : "two copies: baseline against candidate", today,
    inventory: { baseline: A.inventory.map(({ mark, ...t }) => t), candidate: single ? null : B.inventory.map(({ mark, ...t }) => t) },
    counts: { accounts: [A.model.accounts.length, B.model.accounts.length], transactions: [A.model.transactions.length, B.model.transactions.length], deadlines: [A.model.deadlines.length, B.model.deadlines.length], decoderWarnings: [A.warnings, B.warnings], differences: differences.length, byClass, duplicateIdentifiers: duplicateIds, protectedTabsSame: untouched, protectedTabsChanged: touched, decisionsIgnored: ignored, toLookAt: look.length },
    differences, toLookAt: look, blockers, accepted: blockers.length === 0,
  };
}

// What may be shown on screen or pasted anywhere: states and counts, no figure, no name.
export const outline = (report) => ({ mode: report.mode, accepted: report.accepted, blockers: report.blockers, counts: report.counts, areas: report.differences.reduce((m, d) => ({ ...m, [d.area]: (m[d.area] ?? 0) + 1 }), {}) });
