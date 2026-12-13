// The refresh engine: staged deliveries in, a checked proposal out.
//
// It decides nothing by judgment. Given the verified data, its own state,
// the deliveries waiting and the owner's private lists, it returns the same
// answer every time: what would change, what was held back and why, and
// whether the result may be written. It never writes; commit.mjs does.
//
// What it will not do: remove a record, change a record without a recorded
// and approved correction, write an account that is not on the list, or
// read a source's silence as "nothing happened".
//
// Amounts are whole cents. Money out of an account, or a card purchase, is
// positive; money in, or a card refund, is negative. Whether a record is
// spending is a separate field (Included, Excluded, Review) and never
// follows from the sign.

import { checkStore, regressions } from "../src/datastore.mjs";
import { checkRun, readRecord, toCentsExact } from "./staging.mjs";

export const ENGINE_VERSION = 2;
const T = "transactions", A = "accounts", ID = "Transaction ID";

export const DEFAULTS = {
  accounts: {},        // "<provider>:<account id>" -> { name, reconcile? } or { protected: true }
  rules: [],           // [{ pattern, account?, set: { Category, Type, "Spending status" } }], first match wins
  decisions: {},       // see DECISIONS below
  matchDays: 3,        // how far apart two providers may date the same transaction
  staleDays: 4,
  corrections: "hold", // or "apply": take a source's amendment without asking
  ownerColumns: ["Category", "Subcategory", "Type", "Merchant", "Spending status", "Original category", "Category confidence", "Transfer reference", "Review note"],
};
// DECISIONS, all made by the owner in the private list:
//   "<provider>:<source id>"            -> "new" | an existing Transaction ID   (a held possible duplicate)
//   "reconcile:<provider>:<account id>" -> "accept"                             (a blocked account)
//   "correct:<Transaction ID>:<n>"      -> "apply" | "ignore"                   (a source's correction)

export const emptyState = () => ({ engine: ENGINE_VERSION, revision: 0, digest: "", aliases: {}, consumed: [], rejected: [], balances: {}, held: [], corrections: [], chain: "" });

const copy = (v) => JSON.parse(JSON.stringify(v));
// Keys in a fixed order, so the same data always gives the same text.
export const canonical = (v) => JSON.stringify(v, (_, x) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const dayNumber = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const apart = (a, b) => Math.abs(dayNumber(a) - dayNumber(b));
const dateOf = (record) => String(record.Date ?? "");
// A record's signed cents. Older rows may hold a purchase or refund as its size, with the type giving the direction.
export function signedOf(record) {
  const cents = toCentsExact(record["Amount USD"]);
  if (cents === null) return null;
  const type = String(record.Type ?? "").trim().toLowerCase();
  return type === "refund" ? -Math.abs(cents) : type === "purchase" ? Math.abs(cents) : cents;
}

// Words that say where money went. Generic banking words say nothing.
const STOP = new Set(["purchase", "payment", "debit", "credit", "card", "online", "store", "recurring", "autopay", "transfer", "checkcard", "withdrawal", "deposit", "transaction", "pending", "authorized", "from", "with", "your", "bill", "http", "https"]);
const words = (text) => new Set(String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !STOP.has(w)));
// Evidence that two records are one event, beyond account, amount and date:
// the same reference, or a merchant word in common.
function sameEvent(w, record) {
  const ref = String(record["Transfer reference"] ?? "").trim();
  if (w.reference && ref && w.reference === ref) return true;
  const mine = words(`${w.description} ${w.merchant ?? ""}`), theirs = words(`${record.Description ?? ""} ${record.Merchant ?? ""}`);
  for (const word of mine) if (theirs.has(word)) return true;
  return false;
}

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
export const adopt = (doc, state, config, hash) => ({ ...emptyState(), ...(state ?? {}), digest: digestOf(doc, config, hash) });

function classify(record, rules) {
  const rule = rules.find((r) => (!r.account || r.account === record.Account) && new RegExp(r.pattern, "i").test(record.Description));
  return rule ? { ...record, ...rule.set } : { ...record, "Spending status": "Review" };
}

const emptyChanges = () => ({ added: [], aliased: [], held: [], balances: [], corrected: [], notices: [] });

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
  if (!next.tables[T]) next.tables[T] = [];
  const rows = next.tables[T];
  const oldCount = rows.length;
  const byId = new Map(rows.map((r) => [String(r[ID]), r]));
  if (byId.size !== rows.length) return fail("The verified data already holds a repeated Transaction ID.");
  const aliases = { ...st.aliases };
  const changes = emptyChanges();
  const checks = { refused: [], missing: [], stale: [], reconcile: [], blocked: [], duplicates: 0, pendingSkipped: 0, carried: 0 };
  const balances = { ...st.balances };
  const corrections = copy(st.corrections);
  const consumed = new Set(st.consumed), rejected = new Set(st.rejected);
  const accepted = [];
  const nameOf = (provider, accountId) => cfg.accounts[`${provider}:${accountId}`]?.name;
  const item = (run, r) => ({ provider: run.provider, accountId: r.accountId, sourceId: r.sourceId, date: r.payload.date, outflowCents: r.payload.outflowCents, description: r.payload.description, merchant: r.payload.merchant ?? "", reference: r.payload.reference ?? "", replaces: r.payload.replaces ?? "" });

  // A source's change to a record it already delivered. Recorded with a
  // version number; applied only on the owner's word, or at once if the
  // private list says so. The earlier values stay in the record of it.
  const allowed = new Map(); // Transaction ID -> fields a correction may change
  function correction(id, kind, to, source) {
    const record = byId.get(id);
    if (!record) return 0;
    const from = Object.fromEntries(Object.keys(to).map((k) => [k, record[k] ?? ""]));
    if (canonical(from) === canonical(to)) return 0;
    let entry = corrections.find((c) => c.id === id && canonical(c.to) === canonical(to));
    if (!entry) { entry = { id, version: corrections.filter((c) => c.id === id).length + 1, kind, from, to, source, seenAt: now, state: "held" }; corrections.push(entry); }
    if (entry.state !== "held") return 0;
    const decided = cfg.decisions[`correct:${id}:${entry.version}`];
    if (decided === "ignore") { entry.state = "ignored"; return 0; }
    if (decided !== "apply" && cfg.corrections !== "apply") return 0;
    const delta = "Amount USD" in to ? toCentsExact(to["Amount USD"]) - (signedOf(record) ?? 0) : 0;
    Object.assign(record, to);
    entry.state = "applied"; entry.appliedAt = now;
    allowed.set(id, new Set([...(allowed.get(id) ?? []), ...Object.keys(to)]));
    changes.corrected.push({ id, version: entry.version, kind, months: [...new Set([String(from.Date ?? dateOf(record)).slice(0, 7), dateOf(record).slice(0, 7)])] });
    return delta;
  }

  // Corrections waiting from earlier runs: the owner may have decided since.
  // What an approved one moves is counted when its account is next compared.
  const shifted = {};
  for (const c of [...corrections]) {
    if (c.state !== "held") continue;
    const account = byId.get(c.id)?.Account, delta = correction(c.id, c.kind, c.to, c.source);
    if (delta) shifted[account] = (shifted[account] ?? 0) + delta;
  }

  // Records held earlier come first: the owner may have decided, or a later delivery may explain them.
  const waiting = [];
  const deferred = new Map(); // "<provider>:<account id>" -> transactions blocked with their account
  for (const h of st.held) {
    if (h.reason === "reconciliation") deferred.set(`${h.provider}:${h.accountId}`, [...(deferred.get(`${h.provider}:${h.accountId}`) ?? []), h]);
    else waiting.push(h);
  }
  const stillBlocked = [];
  const todo = deliveries.filter((d) => d?.run && !consumed.has(d.run.runId)).sort((a, b) => (String(a.run.finishedAt) < String(b.run.finishedAt) ? -1 : 1));

  for (const { run, records } of todo) {
    const problems = checkRun(run, records);
    const read = problems.length ? [] : records.map((r) => readRecord(r).value);
    for (const r of read) {
      const entry = cfg.accounts[`${run.provider}:${r.accountId}`];
      if (!entry) { problems.push("The run holds a record for an account that is not on the list."); break; }
      if (entry.protected) { problems.push("The run holds a record for a protected account."); break; }
    }
    if (problems.length) { checks.refused.push({ runId: run.runId, problems: problems.slice(0, 5) }); rejected.add(run.runId); consumed.add(run.runId); continue; }

    accepted.push(run.runId); consumed.add(run.runId);
    checks.pendingSkipped += run.pendingSkipped ?? 0;
    checks.carried += read.filter((r) => !["transaction", "balance"].includes(r.kind)).length;
    for (const id of run.accountsExpected) if (!run.accountsReturned.includes(id)) checks.missing.push(nameOf(run.provider, id) ?? "an account");
    // The source withdrew records: a correction to each, never a deletion.
    for (const sourceId of run.removedBySource ?? []) {
      const id = aliases[`${run.provider}:${sourceId}`];
      if (id) correction(id, "removed", { "Spending status": "Excluded", "Review note": `Withdrawn by ${run.provider}` }, `${run.provider}:${sourceId}`);
    }

    // Account by account: one account that does not add up holds back only itself.
    const finishedDay = String(run.finishedAt).slice(0, 10);
    for (const accountId of new Set(read.map((r) => r.accountId))) {
      const key = `${run.provider}:${accountId}`, name = nameOf(run.provider, accountId);
      const mine = read.filter((r) => r.accountId === accountId);
      const tx = [...(deferred.get(key) ?? []), ...mine.filter((r) => r.kind === "transaction").map((r) => ({ ...item(run, r), runId: run.runId }))];
      deferred.delete(key);
      const b = mine.filter((r) => r.kind === "balance").sort((x, y) => (x.asOf < y.asOf ? 1 : -1))[0];

      // Amendments to records already known, and what each would move.
      let moved = shifted[name] ?? 0;
      delete shifted[name];
      const fresh = [];
      for (const w of tx) {
        const known = aliases[`${w.provider}:${w.sourceId}`], record = known && byId.get(known);
        if (!record) { fresh.push(w); moved += w.outflowCents; continue; }
        if (dateOf(record) !== w.date || signedOf(record) !== w.outflowCents) moved += correction(known, "amended", { Date: w.date, "Amount USD": w.outflowCents / 100 }, `${w.provider}:${w.sourceId}`);
      }

      // Does the balance movement equal what was delivered?
      let verdict = { account: name, status: "no balance" };
      if (b) {
        const prior = balances[name], pend = run.pending?.[accountId]?.outflowCents ?? 0;
        if (cfg.accounts[key].reconcile === false) verdict = { account: name, status: "not applicable" };
        else if (!prior || prior.provider !== run.provider) verdict = { account: name, status: "unverified", why: "first balance from this provider" };
        else if (b.asOf !== finishedDay) verdict = { account: name, status: "unverified", why: "the balance and the transactions are for different dates" };
        else {
          const debt = b.payload.role === "debt";
          const expected = debt ? prior.cents + moved : prior.cents - moved;
          const difference = b.payload.balanceCents - expected;
          if (difference === 0) verdict = { account: name, status: "verified" };
          else if (pend !== 0 && difference === (debt ? pend : -pend)) verdict = { account: name, status: "explained", why: "pending transactions account for the difference", differenceCents: difference };
          else if (cfg.decisions[`reconcile:${key}`] === "accept") verdict = { account: name, status: "accepted by the owner", differenceCents: difference };
          else verdict = { account: name, status: "failed", differenceCents: difference };
        }
      }
      checks.reconcile.push(verdict);
      if (verdict.status === "failed") {
        // Nothing of this account is written. Its transactions wait with it.
        checks.blocked.push(name);
        for (const w of fresh) stillBlocked.push({ ...w, reason: "reconciliation" });
        continue;
      }
      waiting.push(...fresh);
      if (!b) continue;
      const row = (next.tables[A] ?? []).find((a) => a.Account === name);
      if (!row) { changes.notices.push(`A balance arrived for "${name}", which has no row in Accounts. Nothing was written for it.`); continue; }
      balances[name] = { cents: b.payload.balanceCents, asOf: b.asOf, provider: run.provider };
      if (String(row.Snapshot ?? "") > b.asOf) continue; // never step back to an older date
      const value = b.payload.balanceCents / 100;
      if (row["Balance USD"] === value && row.Snapshot === b.asOf) continue;
      row["Balance USD"] = value; row.Snapshot = b.asOf;
      changes.balances.push(name);
    }
  }
  // An account blocked earlier and not delivered again stays blocked, unless the owner accepted it.
  for (const [key, list] of deferred) {
    if (cfg.decisions[`reconcile:${key}`] === "accept") waiting.push(...list);
    else { stillBlocked.push(...list); checks.blocked.push(nameOf(list[0].provider, list[0].accountId)); }
  }

  // Transactions. Known by identifier first; then by the owner's decision;
  // then compared with records another provider may already have delivered.
  const held = [];
  const unknown = [];
  const claimedBy = (provider) => new Set(Object.entries(aliases).filter(([k]) => k.startsWith(`${provider}:`)).map(([, v]) => v));
  const add = (w) => {
    const key = `${w.provider}:${w.sourceId}`, name = nameOf(w.provider, w.accountId);
    const id = byId.has(w.sourceId) ? key : w.sourceId;
    if (!name || byId.has(id)) { held.push(w); changes.notices.push("A new record could not be placed. It was held."); return; }
    const record = classify({ Date: w.date, Description: w.description, "Amount USD": w.outflowCents / 100, Account: name, Source: w.provider, "Account ID": w.accountId, [ID]: id, Currency: "USD" }, cfg.rules);
    rows.push(record); byId.set(id, record); aliases[key] = id;
    changes.added.push(id);
  };
  const alias = (w, id, how) => { aliases[`${w.provider}:${w.sourceId}`] = id; changes.aliased.push({ source: `${w.provider}:${w.sourceId}`, id, how }); };

  for (const w of waiting) {
    const key = `${w.provider}:${w.sourceId}`;
    if (aliases[key]) continue;
    const decided = cfg.decisions[key];
    if (decided === "new") { add(w); continue; }
    if (decided && byId.has(decided)) { alias(w, decided, "decided"); continue; }
    if (w.replaces && aliases[`${w.provider}:${w.replaces}`]) { alias(w, aliases[`${w.provider}:${w.replaces}`], "posted"); continue; }
    const name = nameOf(w.provider, w.accountId), same = byId.get(w.sourceId);
    if (same && same.Account === name && !claimedBy(w.provider).has(w.sourceId)) { alias(w, w.sourceId, "same identifier"); continue; }
    unknown.push({ ...w, name });
  }

  // Another provider may already have delivered this event. Account, amount
  // and date say only that it is possible. It is joined to an existing
  // record when a reference or a merchant word also agrees and the pairing
  // is the only one there is. Possible but not shown: held for the owner.
  // Nothing in reach: new.
  const groups = new Map();
  for (const w of unknown) { const k = `${w.provider}|${w.name}|${w.outflowCents}`; groups.set(k, [...(groups.get(k) ?? []), w]); }
  for (const group of groups.values()) {
    const { provider, name, outflowCents } = group[0];
    const taken = claimedBy(provider);
    const pool = rows.slice(0, oldCount).filter((r) => r.Account === name && signedOf(r) === outflowCents && !taken.has(String(r[ID])));
    const reach = (w) => pool.filter((r) => apart(dateOf(r), w.date) <= cfg.matchDays);
    const shown = (w) => reach(w).filter((r) => sameEvent(w, r));
    const used = new Set();
    // Identical events on one day, equal in number, each agreeing with each: which is which makes no difference.
    const there = [...new Set(group.flatMap(reach))];
    const twins = group.length > 1 && there.length === group.length && group.every((w) => w.date === group[0].date && shown(w).length === there.length) && there.every((r) => dateOf(r) === group[0].date);
    group.forEach((w, n) => {
      if (twins) { alias(w, String(there[n][ID]), "matched"); return; }
      const could = shown(w).filter((r) => !used.has(r));
      const only = could.length === 1 && group.filter((x) => shown(x).includes(could[0])).length === 1;
      if (only) { used.add(could[0]); alias(w, String(could[0][ID]), "matched"); return; }
      if (!reach(w).length) { add(w); return; }
      held.push(w);
      changes.held.push({ source: `${w.provider}:${w.sourceId}`, account: name, date: w.date, candidates: reach(w).map((r) => String(r[ID])) });
    });
  }

  // Freshness, for every account on the list.
  for (const name of new Set(Object.values(cfg.accounts).filter((a) => a.name).map((a) => a.name))) {
    const snapshot = String((next.tables[A] ?? []).find((a) => a.Account === name)?.Snapshot ?? "");
    if (!snapshot || (today && dayNumber(today) - dayNumber(snapshot) > cfg.staleDays)) checks.stale.push(name);
  }

  const changed = changes.added.length > 0 || changes.balances.length > 0 || changes.corrected.length > 0;
  if (changed) { next.revision = doc.revision + 1; next.updatedAt = now; next.source = `MoneySpace refresh engine ${ENGINE_VERSION}`; }

  // The proposal is checked as a stranger's file would be.
  const wrong = [...checkStore(next), ...regressions(doc, next, today), ...guard(doc, next, new Set(changes.balances), allowed)];
  checks.duplicates = rows.length - new Set(rows.map((r) => String(r[ID]))).size;
  if (checks.duplicates) wrong.push("Two records share a Transaction ID.");
  if (wrong.length) return { ...fail(`The proposal did not pass its checks: ${wrong[0]}`, { ...checks, wrong }), before };

  const after = digestOf(next, cfg, hash);
  const strip = ({ name: _, ...h }) => h;
  const nextState = { ...st, revision: next.revision, digest: after, aliases, consumed: [...consumed], rejected: [...rejected], balances, held: [...held.map(strip), ...stillBlocked.map(strip)], corrections };
  const waitingCorrections = corrections.filter((c) => c.state === "held").length;
  const unverified = checks.reconcile.filter((r) => r.status === "unverified").length;
  const reasons = [];
  if (checks.refused.length) reasons.push(`${checks.refused.length} delivery refused.`);
  if (checks.blocked.length) reasons.push(`${new Set(checks.blocked).size} accounts held back: the balance does not match the transactions delivered.`);
  if (held.length) reasons.push(`${held.length} records held for a decision.`);
  if (waitingCorrections) reasons.push(`${waitingCorrections} corrections from a source are waiting for a decision. The records are as they were.`);
  if (checks.missing.length) reasons.push(`${checks.missing.length} accounts not covered.`);
  if (checks.stale.length) reasons.push(`${checks.stale.length} accounts out of date.`);
  if (unverified) reasons.push(`${unverified} balances could not be checked against transactions.`);
  const status = checks.refused.length && !accepted.length ? "FAILED" : reasons.length ? "PARTIAL" : "SUCCESS";
  return { status, reasons, changed, proposal: changed ? next : null, nextState, changes, checks: { ...checks, held: held.length, deferred: stillBlocked.length, correctionsWaiting: waitingCorrections, accepted }, before, after };
}

// What must be true of any proposal, whatever led to it.
function guard(doc, next, balanceChanged, allowed) {
  const out = [];
  for (const key of new Set([...Object.keys(doc.tables), ...Object.keys(next.tables)])) {
    if (key === T || key === A) continue;
    if (canonical(doc.tables[key] ?? null) !== canonical(next.tables[key] ?? null)) out.push(`Table "${key}" is not the engine's to change.`);
  }
  const after = new Map((next.tables[T] ?? []).map((r) => [String(r[ID]), r]));
  for (const r of doc.tables[T] ?? []) {
    const now = after.get(String(r[ID]));
    if (!now) { out.push("An existing transaction was removed."); break; }
    const may = allowed.get(String(r[ID])) ?? new Set();
    const rest = (x) => Object.fromEntries(Object.entries(x).filter(([k]) => !may.has(k)));
    if (canonical(rest(now)) !== canonical(rest(r))) { out.push("An existing transaction was changed without a recorded correction."); break; }
  }
  const was = doc.tables[A] ?? [], now = next.tables[A] ?? [];
  if (was.length !== now.length) out.push("An account was added or removed.");
  else was.forEach((r, i) => {
    const { "Balance USD": b1, Snapshot: s1, ...rest1 } = r, { "Balance USD": b2, Snapshot: s2, ...rest2 } = now[i];
    if (canonical(rest1) !== canonical(rest2)) out.push("An account's details were changed.");
    else if ((b1 !== b2 || s1 !== s2) && !balanceChanged.has(r.Account)) out.push("A balance changed for an account outside this run.");
  });
  return out;
}
