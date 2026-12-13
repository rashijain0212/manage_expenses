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
// A difference is "unresolved" until the owner records a reason for it in
// the decisions file. Dates alone prove nothing: a record missing from one
// copy is classed as a matter of time only when coverage evidence (the day
// each copy is known to reach, per account) says it could not be there yet,
// and then it is carried to the next comparison, where it must be present.
// The baseline is not assumed to be right: a difference can be recorded as
// an error in the existing data, and the engine is never bent to match it.

import { fromSheet, toByKey, unstored } from "../src/datastore.mjs";
import { decode, TABS } from "../src/schema.mjs";
import { addDays } from "../src/dates.mjs";
import { DEFAULT_BUFFER_DAYS } from "../src/calc.mjs";
import { isSpending, signed, section } from "../src/ledger.mjs";
import { derive } from "./derive.mjs";

export const CLASSES = ["timing or freshness", "provider coverage", "pending versus posted", "deliberate manual adjustment", "existing database error", "engine defect", "unresolved"];
const TIMING = CLASSES[0], DEFECT = CLASSES[5], OPEN = CLASSES[6];

// Tabs whose contents are compared, and tabs that are only watched for change.
const COMPARED = ["accounts", "spending", "deadlines", "transfers", "transactions"];
// The engine's own tabs, which only its own file has. They are not the owner's data.
const ENGINE = ["engine state", "engine config", "refresh health", "refresh runs", "engine summary", "staging runs", "staging records"];
const groupOf = (tab, name) => (ENGINE.includes(norm(name)) ? "engine's own" : !tab ? "not read by the app" : COMPARED.includes(tab.key) ? "compared" : tab.inr ? "India" : tab.key === "household" ? "household" : tab.key === "benefits" || tab.key === "offers" ? "rewards" : "reference");
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const debt = (a) => a.type === "credit" || a.type === "loan" || a.type === "liability";

// One copy, read once: its tabs, the app's model of it, and the engine's figures.
function read(book, today, config, hash) {
  const byKey = {}, inventory = [];
  for (const sheet of book.sheets) {
    const tab = TABS.find((t) => norm(t.name) === norm(sheet.name));
    const filled = sheet.rows.filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
    if (tab) byKey[tab.key] = sheet.rows;
    inventory.push({ tab: sheet.name, group: groupOf(tab, sheet.name), rows: Math.max(0, filled.length - 1), columns: (sheet.rows[0] ?? []).filter((c) => String(c ?? "").trim() !== "").length, mark: hash(JSON.stringify(filled)) });
  }
  const doc = fromSheet(byKey, { updatedAt: `${today}T00:00:00Z`, source: "shadow comparison" });
  const model = decode(toByKey(doc).byKey);
  // What providers last delivered (holdings, statements), when the copy is the engine's own file.
  const kept = book.sheets.find((x) => norm(x.name) === "engine state");
  let state = {};
  if (kept) { try { state = JSON.parse(kept.rows.map((r) => String(r[0] ?? "")).join("")) ?? {}; } catch { state = { unreadable: true }; } }
  // Filled cells the file format cannot hold, so this comparison cannot see them either.
  const lost = unstored(byKey).map((u) => ({ ...u, tab: TABS.find((t) => t.key === u.key).name }));
  return { inventory, doc, model, state, figures: derive(doc, today, config, state.unreadable ? {} : state), warnings: [...model.warnings], lost };
}

// What one transaction adds to spending, by month and category, by the app's own test.
const adds = (r) => (r && r.date && r.amount !== null && isSpending(r) ? { key: `${r.date.slice(0, 7)}|${r.category || "Uncategorized"}`, cents: signed(r) } : null);
const contentKey = (r) => [r.account, r.date, r.amount, norm(r.description)].join("|");

// What the hand-kept summary and the records each cover, month by month, in
// counts alone. Every category of every month is in exactly one of: equal,
// different, summaryOnly, recordsOnly, or zeroOnOneSide (one side has it at
// zero and the other not at all: counted, and no difference in money).
function coverageOf(copy, listed) {
  const { sections, months: spent } = copy.figures;
  const inSummary = new Set([...listed.keys()].map((k) => k.slice(0, 7)));
  const all = [...new Set([...inSummary, ...Object.keys(sections)])].sort();
  const months = all.map((month) => {
    const found = spent[month]?.categories ?? {}, named = [...listed].filter(([k]) => k.startsWith(`${month}|`)).map(([k, cents]) => [k.slice(8), cents]);
    const n = { equal: 0, different: 0, summaryOnly: 0, recordsOnly: 0, zeroOnOneSide: 0 };
    for (const [category, cents] of named) n[found[category] === undefined ? (cents === 0 ? "zeroOnOneSide" : "summaryOnly") : found[category] === cents ? "equal" : "different"] += 1;
    for (const [category, cents] of Object.entries(found)) if (!listed.has(`${month}|${category}`)) n[cents === 0 ? "zeroOnOneSide" : "recordsOnly"] += 1;
    return { month, inSummary: inSummary.has(month), inRecords: sections[month] !== undefined, records: Object.values(sections[month] ?? {}).reduce((a, b) => a + b, 0), spendingRecords: spent[month]?.records ?? 0, categories: n };
  });
  // Calendar months inside the span that neither side has.
  const absent = [];
  if (all.length) for (let [y, m] = all[0].split("-").map(Number); ;) { const label = `${y}-${String(m).padStart(2, "0")}`; if (label > all.at(-1)) break; if (!all.includes(label)) absent.push(label); m += 1; if (m > 12) { y += 1; m = 1; } }
  const how = (test) => months.filter(test).length;
  return {
    summaryMonths: inSummary.size, recordMonths: Object.keys(sections).length, inBoth: how((m) => m.inSummary && m.inRecords), summaryOnlyMonths: how((m) => !m.inRecords), recordsOnlyMonths: how((m) => !m.inSummary),
    monthsInNeither: absent, recordsWithNoDateOrAmount: copy.model.transactions.filter((r) => !r.date || r.amount === null).length,
    categories: Object.fromEntries(["equal", "different", "summaryOnly", "recordsOnly", "zeroOnOneSide"].map((k) => [k, months.reduce((t, m) => t + m.categories[k], 0)])),
    months,
  };
}

// coverage: { baseline: { "<account>": "YYYY-MM-DD" }, candidate: { ... } }, the last day each
//   copy is known to reach for an account, from collection or a statement. Not inferred here.
// previous: the report of the comparison before this one, so what was waiting is followed up.
export function compare({ baseline, candidate = null, today, config = {}, decisions = {}, coverage = {}, previous = null, hash }) {
  const single = candidate === null;
  const A = read(baseline, today, config, hash), B = single ? A : read(candidate, today, config, hash);
  const differences = [], look = [];
  // Something to be looked at and marked as reviewed. Not a difference between the copies.
  const review = (what, key, records = []) => look.push({ id: hash(JSON.stringify(["review", what, key])).slice(0, 12), what, key, records: records.slice(0, 50), reviewed: false, note: "" });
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
    // Every column of the row as it sits in the tab, so owner, source and any
    // other column are compared too. A column that holds a number or a link
    // to a password manager is reported as changed, without its contents.
    const rawA = A.doc.tables.accounts.find((r) => String(r.Account ?? "").trim() === name) ?? {}, rawB = B.doc.tables.accounts.find((r) => String(r.Account ?? "").trim() === name) ?? {};
    for (const column of new Set([...Object.keys(rawA), ...Object.keys(rawB)])) {
      if (/^balance|^snapshot$|credit limit/i.test(column.trim()) || String(rawA[column] ?? "") === String(rawB[column] ?? "")) continue;
      const hidden = /number|no\.?$|routing|aba|ifsc|vault|card ref|last ?(4|four)/i.test(column);
      differ("account identity", `${name}: ${column}`, [name], hidden ? "(not shown)" : rawA[column] ?? "", hidden ? "(changed, not shown)" : rawB[column] ?? "");
    }
    if (a.type !== b.type) differ("account identity", `${name}: type as the app reads it`, [name], a.type, b.type);
    if (a.limit !== b.limit) differ("credit limit", name, [name], a.limit, b.limit);
    // Different snapshot times are shown, and settle nothing by themselves.
    if (a.balance !== b.balance) moved.set(name, differ("account balance", name, [name], { cents: a.balance, snapshot: a.snapshot }, { cents: b.balance, snapshot: b.snapshot }));
    else if (a.snapshot !== b.snapshot) differ("account snapshot time", name, [name], a.snapshot, b.snapshot);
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
  // A record one copy lacks is a matter of time only on evidence: the day
  // that copy is known to reach for the account, given from outside. It is
  // then waiting, and has to be there at a later comparison.
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const reachA = coverage?.baseline ?? {}, reachB = coverage?.candidate ?? {};
  const later = (r, there, who) => (r.date && DAY.test(String(there[r.account] ?? "")) && r.date > there[r.account] ? { class: TIMING, reason: `Dated after ${there[r.account]}, the last day the ${who} is known to cover for this account.`, disposition: "Waiting: it must be present at a later comparison.", awaiting: true } : {});
  const FIELDS = ["date", "amount", "account", "accountId", "source", "description", "category", "subcategory", "type", "status", "kind", "reference"];
  if (!single) {
    for (const id of new Set([...txA.byId.keys(), ...txB.byId.keys()])) {
      const a = txA.byId.get(id)?.[0], b = txB.byId.get(id)?.[0];
      if (!a) { effect(differ("transaction only in the candidate", id, [id], null, { date: b.date, cents: b.amount, account: b.account }, later(b, reachA, "baseline")), null, b); continue; }
      if (!b) { effect(differ("transaction missing from the candidate", id, [id], { date: a.date, cents: a.amount, account: a.account }, null, later(a, reachB, "candidate")), a, null); continue; }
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
  for (const key of new Set([...twinA.keys(), ...twinB.keys()])) {
    const a = twinA.get(key) ?? [], b = twinB.get(key) ?? [];
    if (Math.max(a.length, b.length) < 2) continue;
    if (!single && b.length > a.length) differ("possible repeated transaction", key, b, a.length, b.length);
    else review("same account, day, amount and wording more than once", key, b.length >= 2 ? b : a);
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
  const sides = single ? [["baseline", A]] : [["baseline", A], ["candidate", B]];
  const summaryCoverage = { baseline: null, candidate: null };
  const summed = (copy) => { const m = new Map(); for (const r of copy.model.summary ?? []) if (r.month && r.amount !== null) m.set(`${r.month}|${r.category}`, (m.get(`${r.month}|${r.category}`) ?? 0) + r.amount); return m; };
  for (const [side, copy] of sides) {
    const gap = (key, summaryCents, recordsCents) => differ("summary tab against the records", `${side}: ${key}`, [], side === "baseline" ? { summaryCents, recordsCents } : null, side === "candidate" ? { summaryCents, recordsCents } : null);
    for (const g of copy.figures.disagreements) gap(`${g.month}|${g.category}`, g.summaryCents, g.recordsCents);
    const listed = summed(copy), cover = coverageOf(copy, listed);
    summaryCoverage[side] = cover;
    // An empty summary has nothing to set against the records. Said once,
    // not once per category, and never passed over when it is the whole task.
    if (!listed.size) { if (single) review("the summary tab is empty, so nothing was compared with the records", side); continue; }
    for (const m of cover.months) {
      if (!m.inRecords) { review("summary month the records do not cover", `${side}: ${m.month}`); continue; }
      const found = copy.figures.months[m.month]?.categories ?? {};
      // A category the summary lists and the records of that month do not have at all.
      for (const [key, cents] of listed) if (key.startsWith(`${m.month}|`) && cents !== 0 && found[key.slice(8)] === undefined) gap(key, cents, 0);
      // A category the records have and the summary does not list: null, because
      // "not listed" is not the same as a listed zero. Also when the whole month is absent.
      for (const [category, cents] of Object.entries(found)) if (cents !== 0 && !listed.has(`${m.month}|${category}`)) gap(`${m.month}|${category}`, null, cents);
    }
  }
  // The hand-kept tabs themselves, copy against copy.
  if (!single) {
    const sa = summed(A), sb = summed(B);
    for (const key of new Set([...sa.keys(), ...sb.keys()])) if ((sa.get(key) ?? null) !== (sb.get(key) ?? null)) differ("summary tab entry", key, [], sa.get(key) ?? null, sb.get(key) ?? null);
    const moves = (copy) => { const m = new Map(); for (const t of copy.model.transfers ?? []) { const k = [t.date, norm(t.description), t.amount, norm(t.type)].join("|"); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
    const ta = moves(A), tb = moves(B);
    for (const key of new Set([...ta.keys(), ...tb.keys()])) if ((ta.get(key) ?? 0) !== (tb.get(key) ?? 0)) differ("transfers tab row", key, [], ta.get(key) ?? 0, tb.get(key) ?? 0);
  }

  // ---- Holdings, brokerage cash and statements as providers delivered them (the engine's own file only).
  for (const [side, copy] of sides) if (copy.state.unreadable) differ("engine state cannot be read", side, [], null, null);
  const held = (copy) => { const m = new Map(); for (const [key, p] of Object.entries(copy.state.positions ?? {})) for (const h of p.holdings ?? []) m.set(`${key}|${h.symbol}`, { asOf: p.asOf, quantity: String(h.quantity ?? ""), valueCents: h.valueCents, cash: h.cash === true }); return m; };
  const holdA = held(A), holdB = held(B);
  if (!single && holdA.size && holdB.size) for (const key of new Set([...holdA.keys(), ...holdB.keys()])) {
    const a = holdA.get(key), b = holdB.get(key);
    if (!a || !b) { differ(a ? "holding missing from the candidate" : "holding only in the candidate", key, [key], a ?? null, b ?? null); continue; }
    const changed = ["asOf", "quantity", "valueCents", "cash"].filter((f) => a[f] !== b[f]);
    if (changed.length) differ("holding differs", `${key}: ${changed.join(", ")}`, [key], Object.fromEntries(changed.map((f) => [f, a[f]])), Object.fromEntries(changed.map((f) => [f, b[f]])));
  }
  for (const [side, copy] of sides) {
    const at = (was, now) => [side === "baseline" ? was : null, side === "candidate" ? was : null, now];
    const accounts = new Map(copy.model.accounts.map((a) => [a.name, a]));
    for (const [key, p] of Object.entries(copy.state.positions ?? {})) {
      const name = key.split("|")[0], account = accounts.get(name), total = (p.holdings ?? []).reduce((t, h) => t + h.valueCents, 0), cash = (p.holdings ?? []).filter((h) => h.cash === true).reduce((t, h) => t + h.valueCents, 0);
      if (!account) { differ("holdings for an account that is not listed", `${side}: ${key}`, [key], ...at({ valueCents: total }).slice(0, 2)); continue; }
      // The same day on both: the holdings have to add up to the balance shown.
      if (account.snapshot === p.asOf && account.balance !== total) differ("holdings against the account balance", `${side}: ${key}`, [key, name], ...at({ holdingsCents: total, balanceCents: account.balance, asOf: p.asOf }).slice(0, 2));
      // Cash inside a brokerage account that is also listed as an account of its own: one figure, counted once.
      for (const [own, parent] of Object.entries(config.countedIn ?? {})) {
        if (parent !== name || !accounts.has(own)) continue;
        const listed = accounts.get(own);
        if (listed.snapshot === p.asOf && listed.balance !== cash) differ("brokerage cash against its own account", `${side}: ${own} in ${name}`, [key, own], ...at({ cashInHoldingsCents: cash, listedCents: listed.balance, asOf: p.asOf }).slice(0, 2));
        if (!copy.figures.totals.countedOnce.includes(own)) differ("brokerage cash counted twice", `${side}: ${own}`, [key, own], ...at({ cashCents: cash }).slice(0, 2));
      }
    }
    // A statement a provider delivered, against the deadlines tab of the baseline.
    for (const [name, l] of Object.entries(copy.state.liabilities ?? {})) {
      const rows = A.model.deadlines.filter((d) => d.account === name), match = rows.find((d) => d.due === (l.dueDate ?? null));
      if (!match) { differ("provider statement with no matching deadline", `${side}: ${name}|${l.dueDate ?? ""}`, [name], rows.map((d) => d.due), l.dueDate ?? null); continue; }
      if (l.statementCents !== undefined && l.statementCents !== null && l.statementCents !== match.statement) differ("provider statement balance against the deadlines tab", `${side}: ${name}|${l.dueDate}`, [name], match.statement, l.statementCents);
      if (l.minimumCents !== undefined && l.minimumCents !== null && l.minimumCents !== match.minimum) differ("provider minimum payment against the deadlines tab", `${side}: ${name}|${l.dueDate}`, [name], match.minimum, l.minimumCents);
    }
  }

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
  if (B.figures.totals.balancesMissing) review("accounts with no balance: totals are partial", String(B.figures.totals.balancesMissing));
  // What the app's decoder warned about while reading each copy: each is looked at, none is skipped.
  for (const [side, copy] of sides) for (const text of new Set(copy.warnings)) review("decoder warning", `${side}: ${text}`);
  for (const [side, copy] of sides) for (const u of copy.lost) review("cells left out: their column has no heading, or repeats one", `${side}: ${u.tab}, column ${u.column}${u.heading ? ` (${u.heading})` : ""}, ${u.cells} filled`);

  // ---- Tabs that must not change: India, household, rewards, reference, and any the app does not read.
  const marksA = new Map(A.inventory.map((t) => [norm(t.tab), t]));
  let untouched = 0, touched = 0;
  if (!single) for (const t of B.inventory) {
    if (t.group === "compared" || t.group === "engine's own") continue;
    const was = marksA.get(norm(t.tab));
    if (was && was.mark === t.mark) { untouched += 1; continue; }
    touched += 1;
    differ("protected tab is not the same", `${t.tab} (${t.group})`, [], was ? { rows: was.rows } : null, { rows: t.rows });
  }
  // A protected tab the baseline has and the candidate does not: the same as a changed one.
  if (!single) for (const t of A.inventory) if (t.group !== "compared" && t.group !== "engine's own" && !B.inventory.some((x) => norm(x.tab) === norm(t.tab))) { touched += 1; differ("protected tab missing from the candidate", `${t.tab} (${t.group})`, [], { rows: t.rows }, null); }

  // ---- The owner's recorded reasons, then what follows from them.
  let ignored = 0;
  const byId = new Map(differences.map((d) => [d.id, d]));
  const lookById = new Map(look.map((x) => [x.id, x]));
  // Waiting items from the comparison before this one: present now, still waiting, or overdue.
  let confirmed = 0;
  const now = new Map(differences.map((d) => [`${d.area}|${d.key}`, d]));
  for (const was of (previous?.differences ?? []).filter((d) => d.awaiting === true)) {
    const d = now.get(`${was.area}|${was.key}`);
    if (!d) { confirmed += 1; continue; }
    if (d.awaiting) { d.comparisonsWaiting = (was.comparisonsWaiting ?? 1) + 1; continue; }
    Object.assign(d, { class: OPEN, reason: "", disposition: "", overdue: true });
  }
  for (const [id, say] of Object.entries(decisions ?? {})) {
    const item = lookById.get(id);
    if (item) { if (say?.reviewed === true && typeof say.note === "string" && say.note.trim()) Object.assign(item, { reviewed: true, note: say.note.trim() }); else ignored += 1; continue; }
    const d = byId.get(id);
    const good = d && CLASSES.includes(say?.class) && say.class !== OPEN && typeof say.reason === "string" && say.reason.trim() && typeof say.disposition === "string" && say.disposition.trim();
    if (!good) { ignored += 1; continue; }
    Object.assign(d, { class: say.class, reason: say.reason.trim(), disposition: say.disposition.trim(), decided: true, awaiting: false });
  }
  for (const d of differences) {
    // Only a total that the record differences explain exactly, to the cent,
    // is settled with them. Any other needs a reason of its own.
    if (d.class !== OPEN || !d.follows?.length || d.closes !== true) continue;
    const from = d.follows.map((id) => byId.get(id));
    if (from.some((x) => x.class === OPEN)) continue;
    const worst = from.some((x) => x.class === DEFECT) ? DEFECT : from.some((x) => x.awaiting) ? TIMING : from[0].class;
    Object.assign(d, { class: worst, reason: "Follows to the cent from the record differences named.", disposition: "Settled with those records.", awaiting: from.some((x) => x.awaiting) });
  }

  const count = (test) => differences.filter(test).length;
  const byClass = Object.fromEntries(CLASSES.map((c) => [c, count((d) => d.class === c)]));
  const blockers = [];
  if (byClass[OPEN]) blockers.push(`${byClass[OPEN]} difference(s) have no recorded reason.`);
  if (byClass[DEFECT]) blockers.push(`${byClass[DEFECT]} difference(s) are engine defects, to be fixed and compared again.`);
  if (duplicateIds) blockers.push(`${duplicateIds} transaction identifier(s) are used more than once.`);
  if (touched) blockers.push(`${touched} protected tab(s) are changed or missing in the candidate.`);
  const unreviewed = look.filter((x) => !x.reviewed).length, waiting = count((d) => d.awaiting === true);
  if (unreviewed) blockers.push(`${unreviewed} item(s) to look at have not been marked as reviewed.`);
  return {
    mode: single ? "one copy: hand-kept summary against its own records" : "two copies: baseline against candidate", today,
    inventory: { baseline: A.inventory.map(({ mark, ...t }) => t), candidate: single ? null : B.inventory.map(({ mark, ...t }) => t) },
    counts: { accounts: [A.model.accounts.length, B.model.accounts.length], transactions: [A.model.transactions.length, B.model.transactions.length], deadlines: [A.model.deadlines.length, B.model.deadlines.length], decoderWarnings: [A.warnings.length, B.warnings.length], differences: differences.length, byClass, duplicateIdentifiers: duplicateIds, protectedTabsSame: untouched, protectedTabsChanged: touched, decisionsIgnored: ignored, toLookAt: look.length, notReviewed: unreviewed, waitingForALaterComparison: waiting, confirmedSinceLastComparison: confirmed },
    summaryCoverage, differences, toLookAt: look, blockers,
    // accepted: nothing is left without a reason or a review. settled: and nothing is still waiting to be seen at a later comparison.
    accepted: blockers.length === 0, settled: blockers.length === 0 && waiting === 0,
  };
}

// What may be shown on screen or pasted anywhere: states and counts, no figure, no name.
export const outline = (report) => ({ mode: report.mode, accepted: report.accepted, settled: report.settled, blockers: report.blockers, counts: report.counts, summaryCoverage: report.summaryCoverage, areas: report.differences.reduce((m, d) => ({ ...m, [d.area]: (m[d.area] ?? 0) + 1 }), {}) });
