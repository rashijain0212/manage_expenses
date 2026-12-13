// The refresh engine: staged deliveries in, a checked proposal out.
//
// It decides nothing by judgment. Given the verified data, its own state,
// the deliveries waiting and the owner's private lists, it returns the same
// answer every time: what would change, what was held back and why, and
// whether the result may be written. It never writes; commit.mjs does.
//
// What it will not do: remove a record, change a record that already
// exists, write an account that is not on the list, or read a source's
// silence as "nothing happened".

import { checkStore, regressions } from "../src/datastore.mjs";
import { checkRun, readRecord, toCentsExact } from "./staging.mjs";

export const ENGINE_VERSION = 1;
const T = "transactions", A = "accounts", ID = "Transaction ID";

export const DEFAULTS = {
  accounts: {},        // "<provider>:<account id>" -> { name } or { protected: true }
  rules: [],           // [{ pattern, account?, set: { Category, Type, "Spending status" } }], first match wins
  decisions: {},       // "<provider>:<source id>" -> "new" or an existing Transaction ID
  matchDays: 3,        // how far apart two providers may date the same transaction
  autoMatchDays: 0,    // matched without asking only when the dates are this close
  staleDays: 4,
  reconcile: "report", // or "block": refuse a run whose balance movement does not add up
  ownerColumns: ["Category", "Subcategory", "Type", "Merchant", "Spending status", "Original category", "Category confidence", "Transfer reference", "Review note"],
};

export const emptyState = () => ({ engine: ENGINE_VERSION, revision: 0, digest: "", aliases: {}, consumed: [], rejected: [], balances: {}, held: [], chain: "" });

const copy = (v) => JSON.parse(JSON.stringify(v));
// Keys in a fixed order, so the same data always gives the same text.
export const canonical = (v) => JSON.stringify(v, (_, x) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const dayNumber = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const apart = (a, b) => Math.abs(dayNumber(a) - dayNumber(b));
const amountOf = (record) => toCentsExact(record["Amount USD"]);
const dateOf = (record) => String(record.Date ?? "");

// The part of the verified data the engine answers for: every transaction
// without the columns the owner corrects by hand, and each account's
// balance and its date. A change here that the engine did not make is
// somebody else's write.
export function owned(doc, config = {}) {
  const skip = new Set(config.ownerColumns ?? DEFAULTS.ownerColumns);
  const transactions = (doc.tables[T] ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !skip.has(k)))).sort((a, b) => (String(a[ID]) < String(b[ID]) ? -1 : 1));
  const balances = (doc.tables[A] ?? []).map((r) => [r.Account ?? "", r["Balance USD"] ?? null, r.Snapshot ?? null]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return { transactions, balances };
}
export const digestOf = (doc, config, hash) => hash(canonical(owned(doc, config)));

// The owner accepts the verified data as it stands (after a hand edit, or
// the first time the engine is attached). Nothing is written but the mark.
export const adopt = (doc, state, config, hash) => ({ ...(state ?? emptyState()), digest: digestOf(doc, config, hash) });

function classify(record, rules) {
  const rule = rules.find((r) => (!r.account || r.account === record.Account) && new RegExp(r.pattern, "i").test(record.Description));
  if (!rule) return { ...record, "Spending status": "Review" };
  const out = { ...record, ...rule.set };
  // A purchase or a refund is stored as its size; the type carries the direction.
  if (/^(purchase|refund)$/i.test(String(out.Type ?? ""))) out["Amount USD"] = Math.abs(out["Amount USD"]);
  return out;
}

// plan({ doc, state, deliveries, config, today, now, hash })
//   deliveries: [{ run, records }] as staged. hash: text -> hex.
// Returns { status, reasons, changed, proposal, nextState, changes, checks, before, after }.
export function plan({ doc, state, deliveries = [], config = {}, today, now, hash }) {
  const cfg = { ...DEFAULTS, ...config };
  const st = { ...emptyState(), ...copy(state ?? {}) };
  const fail = (reason, extra = {}) => ({ status: "FAILED", reasons: [reason], changed: false, proposal: null, nextState: st, changes: emptyChanges(), checks: { refused: [], ...extra }, before: "", after: "" });

  const unreadable = checkStore(doc);
  if (unreadable.length) return fail(`The verified data cannot be read: ${unreadable[0]}`);
  const before = digestOf(doc, cfg, hash);
  if (st.digest && st.digest !== before) return fail("The verified data was changed by something other than the engine since the last committed run.", { outside: true });

  const next = copy(doc);
  next.tables[T] ??= [];
  const rows = next.tables[T];
  const oldCount = rows.length;
  const byId = new Map(rows.map((r) => [String(r[ID]), r]));
  if (byId.size !== rows.length) return fail("The verified data already holds a repeated Transaction ID.");
  const aliases = { ...st.aliases };
  const changes = emptyChanges();
  const checks = { refused: [], missing: [], stale: [], reconcile: [], duplicates: 0, pendingSkipped: 0, carried: 0, removedBySource: 0, differsAtSource: 0 };
  const balances = { ...st.balances };
  const consumed = new Set(st.consumed), rejected = new Set(st.rejected);
  const accepted = [];

  // Records held earlier are looked at again first: the owner may have decided.
  const waiting = st.held.map((h) => ({ ...h, held: true }));
  const todo = deliveries.filter((d) => d?.run && !consumed.has(d.run.runId)).sort((a, b) => (String(a.run.finishedAt) < String(b.run.finishedAt) ? -1 : 1));

  for (const { run, records } of todo) {
    const problems = checkRun(run, records);
    const read = problems.length ? [] : records.map((r) => readRecord(r).value);
    if (!problems.length) {
      for (const r of read) {
        const entry = cfg.accounts[`${run.provider}:${r.accountId}`];
        if (!entry) { problems.push("The run holds a record for an account that is not on the list."); break; }
        if (entry.protected) { problems.push("The run holds a record for a protected account."); break; }
      }
    }
    const tx = read.filter((r) => r.kind === "transaction");
    const recon = problems.length ? [] : reconcile(run, read, balances, cfg);
    if (cfg.reconcile === "block" && recon.some((r) => r.differenceCents !== 0)) problems.push("The balance movement does not match the transactions delivered.");
    if (problems.length) { checks.refused.push({ runId: run.runId, problems: problems.slice(0, 5) }); rejected.add(run.runId); consumed.add(run.runId); continue; }

    accepted.push(run.runId); consumed.add(run.runId);
    checks.reconcile.push(...recon);
    checks.pendingSkipped += run.pendingSkipped ?? 0;
    checks.removedBySource += (run.removedBySource ?? []).length;
    checks.carried += read.filter((r) => !["transaction", "balance"].includes(r.kind)).length;
    for (const id of run.accountsExpected) if (!run.accountsReturned.includes(id)) checks.missing.push(cfg.accounts[`${run.provider}:${id}`]?.name ?? "an account");
    for (const r of tx) waiting.push({ provider: run.provider, accountId: r.accountId, sourceId: r.sourceId, date: r.payload.date, outflowCents: r.payload.outflowCents, description: r.payload.description, replaces: r.payload.replaces ?? "" });

    // Balances: the newest the run holds for each account. Unknown stays as it was.
    const latest = new Map();
    for (const r of read.filter((x) => x.kind === "balance")) if (!latest.has(r.accountId) || latest.get(r.accountId).asOf < r.asOf) latest.set(r.accountId, r);
    for (const [accountId, r] of latest) {
      const name = cfg.accounts[`${run.provider}:${accountId}`].name;
      const row = (next.tables[A] ?? []).find((a) => a.Account === name);
      if (!row) { changes.notices.push(`A balance arrived for "${name}", which has no row in Accounts. Nothing was written for it.`); continue; }
      balances[name] = { cents: r.payload.balanceCents, asOf: r.asOf, provider: run.provider };
      if (String(row.Snapshot ?? "") > r.asOf) continue; // never step back to an older date
      const value = r.payload.balanceCents / 100;
      if (row["Balance USD"] === value && row.Snapshot === r.asOf) continue;
      row["Balance USD"] = value; row.Snapshot = r.asOf;
      changes.balances.push(name);
    }
  }

  // Transactions. Known by identifier first; then by the owner's decision;
  // then compared with records another provider may already have delivered.
  const held = [];
  const unknown = [];
  const claimedBy = (provider) => new Set(Object.entries(aliases).filter(([k]) => k.startsWith(`${provider}:`)).map(([, v]) => v));
  const add = (w) => {
    const key = `${w.provider}:${w.sourceId}`;
    const name = cfg.accounts[`${w.provider}:${w.accountId}`]?.name;
    if (!name) { held.push(w); return; }
    const id = byId.has(w.sourceId) ? key : w.sourceId;
    if (byId.has(id)) { held.push(w); changes.notices.push("A new record's identifier is already in use. It was held."); return; }
    const record = classify({ Date: w.date, Description: w.description, "Amount USD": w.outflowCents / 100, Account: name, Source: w.provider, "Account ID": w.accountId, [ID]: id, Currency: "USD" }, cfg.rules);
    rows.push(record); byId.set(id, record); aliases[key] = id;
    changes.added.push(id);
  };
  const alias = (w, id, how) => { aliases[`${w.provider}:${w.sourceId}`] = id; changes.aliased.push({ source: `${w.provider}:${w.sourceId}`, id, how }); };

  for (const w of waiting) {
    const key = `${w.provider}:${w.sourceId}`;
    const known = aliases[key];
    if (known) {
      const r = byId.get(known);
      if (r && (dateOf(r) !== w.date || Math.abs(amountOf(r) ?? NaN) !== Math.abs(w.outflowCents))) checks.differsAtSource += 1;
      continue;
    }
    const decided = cfg.decisions[key];
    if (decided === "new") { add(w); continue; }
    if (decided && byId.has(decided)) { alias(w, decided, "decided"); continue; }
    if (w.replaces && aliases[`${w.provider}:${w.replaces}`]) { alias(w, aliases[`${w.provider}:${w.replaces}`], "posted"); continue; }
    const name = cfg.accounts[`${w.provider}:${w.accountId}`]?.name;
    const same = byId.get(w.sourceId);
    if (same && same.Account === name && !claimedBy(w.provider).has(w.sourceId)) { alias(w, w.sourceId, "same identifier"); continue; }
    unknown.push({ ...w, name });
  }

  // Same account, same amount, close in date, from a provider that has not
  // claimed the record: it may be one purchase seen twice. Equal counts with
  // equal dates are joined. Anything less certain is held for the owner,
  // because both wrong answers (counted twice, or lost) are silent ones.
  const groups = new Map();
  for (const w of unknown) { const k = `${w.provider}|${w.name}|${Math.abs(w.outflowCents)}`; groups.set(k, [...(groups.get(k) ?? []), w]); }
  for (const group of groups.values()) {
    const { provider, name } = group[0], size = Math.abs(group[0].outflowCents);
    const taken = claimedBy(provider);
    const existing = rows.slice(0, oldCount).filter((r) => r.Account === name && Math.abs(amountOf(r) ?? NaN) === size && !taken.has(String(r[ID])));
    const items = [...group.map((w) => ({ date: w.date, w })), ...existing.map((r) => ({ date: dateOf(r), r }))].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.w ? -1 : 1));
    let cluster = [];
    const settle = () => {
      const incoming = cluster.filter((i) => i.w), there = cluster.filter((i) => i.r);
      if (!there.length) incoming.forEach((i) => add(i.w));
      else if (incoming.length === there.length && incoming.every((i, n) => apart(i.date, there[n].date) <= cfg.autoMatchDays)) incoming.forEach((i, n) => alias(i.w, String(there[n].r[ID]), "matched"));
      else incoming.forEach((i) => { held.push(i.w); changes.held.push({ source: `${i.w.provider}:${i.w.sourceId}`, account: name, date: i.date, candidates: there.map((t) => String(t.r[ID])) }); });
      cluster = [];
    };
    for (const item of items) {
      if (cluster.length && apart(cluster[cluster.length - 1].date, item.date) > cfg.matchDays) settle();
      cluster.push(item);
    }
    if (cluster.length) settle();
  }

  // Freshness, for every account on the list.
  for (const name of new Set(Object.values(cfg.accounts).filter((a) => a.name).map((a) => a.name))) {
    const snapshot = String((next.tables[A] ?? []).find((a) => a.Account === name)?.Snapshot ?? "");
    if (!snapshot || (today && dayNumber(today) - dayNumber(snapshot) > cfg.staleDays)) checks.stale.push(name);
  }

  const changed = changes.added.length > 0 || changes.balances.length > 0;
  if (changed) { next.revision = doc.revision + 1; next.updatedAt = now; next.source = `MoneySpace refresh engine ${ENGINE_VERSION}`; }

  // The proposal is checked as a stranger's file would be.
  const wrong = [...checkStore(next), ...regressions(doc, next, today), ...guard(doc, next, cfg, new Set(changes.balances))];
  checks.duplicates = rows.length - new Set(rows.map((r) => String(r[ID]))).size;
  if (checks.duplicates) wrong.push("Two records share a Transaction ID.");
  if (wrong.length) return { ...fail(`The proposal did not pass its checks: ${wrong[0]}`, { ...checks, wrong }), before };

  const after = digestOf(next, cfg, hash);
  const nextState = { ...st, revision: next.revision, digest: after, aliases, consumed: [...consumed], rejected: [...rejected], balances, held: held.map(({ held: _, name: __, ...h }) => h) };
  const reasons = [];
  if (checks.refused.length) reasons.push(`${checks.refused.length} delivery refused.`);
  if (held.length) reasons.push(`${held.length} records held for a decision.`);
  if (checks.missing.length) reasons.push(`${checks.missing.length} accounts not covered.`);
  if (checks.stale.length) reasons.push(`${checks.stale.length} accounts out of date.`);
  if (checks.reconcile.some((r) => r.differenceCents !== 0)) reasons.push("A balance movement does not match the transactions delivered.");
  if (checks.differsAtSource) reasons.push(`${checks.differsAtSource} records differ at the source. They were left as they are.`);
  if (checks.removedBySource) reasons.push(`The source withdrew ${checks.removedBySource} records. Nothing was removed.`);
  const status = checks.refused.length && !accepted.length ? "FAILED" : reasons.length ? "PARTIAL" : "SUCCESS";
  return { status, reasons, changed, proposal: changed ? next : null, nextState, changes, checks: { ...checks, held: held.length, accepted }, before, after };
}

const emptyChanges = () => ({ added: [], aliased: [], held: [], balances: [], notices: [] });

// Between the last balance this provider gave for an account and the new
// one, the transactions it delivered should account for the movement.
function reconcile(run, read, balances, cfg) {
  const out = [];
  for (const b of read.filter((r) => r.kind === "balance")) {
    const name = cfg.accounts[`${run.provider}:${b.accountId}`]?.name;
    const prior = balances[name];
    if (!prior || prior.provider !== run.provider || prior.asOf >= b.asOf) continue;
    const moved = read.filter((r) => r.kind === "transaction" && r.accountId === b.accountId && r.payload.date > prior.asOf && r.payload.date <= b.asOf).reduce((sum, r) => sum + r.payload.outflowCents, 0);
    const expected = b.payload.role === "debt" ? prior.cents + moved : prior.cents - moved;
    out.push({ account: name, differenceCents: b.payload.balanceCents - expected });
  }
  return out;
}

// What must be true of any proposal, whatever led to it.
function guard(doc, next, cfg, balanceChanged) {
  const out = [];
  for (const key of new Set([...Object.keys(doc.tables), ...Object.keys(next.tables)])) {
    if (key === T || key === A) continue;
    if (canonical(doc.tables[key] ?? null) !== canonical(next.tables[key] ?? null)) out.push(`Table "${key}" is not the engine's to change.`);
  }
  const after = new Map((next.tables[T] ?? []).map((r) => [String(r[ID]), r]));
  for (const r of doc.tables[T] ?? []) if (canonical(after.get(String(r[ID])) ?? null) !== canonical(r)) { out.push("An existing transaction was changed or removed."); break; }
  const was = doc.tables[A] ?? [], now = next.tables[A] ?? [];
  if (was.length !== now.length) out.push("An account was added or removed.");
  else was.forEach((r, i) => {
    const { "Balance USD": b1, Snapshot: s1, ...rest1 } = r, { "Balance USD": b2, Snapshot: s2, ...rest2 } = now[i];
    if (canonical(rest1) !== canonical(rest2)) out.push("An account's details were changed.");
    else if ((b1 !== b2 || s1 !== s2) && !balanceChanged.has(r.Account)) out.push("A balance changed for an account outside this run.");
    else if (b2 === 0 && b1 !== 0 && !balanceChanged.has(r.Account)) out.push("A balance was set to zero.");
  });
  return out;
}
