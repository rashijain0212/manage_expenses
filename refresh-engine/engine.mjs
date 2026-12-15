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

export const ENGINE_VERSION = 3;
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
//   "resume:<run id>"                   -> "resume"                             (after a delivery that stopped the engine)

export const emptyState = () => ({ engine: ENGINE_VERSION, revision: 0, digest: "", classMark: "", aliases: {}, consumed: [], rejected: [], balances: {}, held: [], corrections: [], positions: {}, liabilities: {}, stop: null, chain: "" });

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
// Evidence that two records are one event, beyond account, amount and date.
// One word in common is not enough: two shops can share a word. It takes
// the same reference, or two words in common, or one description's words
// being wholly contained in the other's.
function sameEvent(w, record) {
  const ref = String(record["Transfer reference"] ?? "").trim();
  if (w.reference && ref && w.reference === ref) return true;
  const mine = words(`${w.description} ${w.merchant ?? ""}`), theirs = words(`${record.Description ?? ""} ${record.Merchant ?? ""}`);
  if (!mine.size || !theirs.size) return false;
  let common = 0;
  for (const word of mine) if (theirs.has(word)) common += 1;
  return common >= 2 || (common >= 1 && common === Math.min(mine.size, theirs.size));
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
// Everything that was read, hand-kept columns and every other table included.
// Used inside one run: anything that changes between the read and the write stops the write.
export const wholeMark = (doc, hash) => hash(canonical(doc.tables));
// The hand-kept columns alone. A change between runs is the owner's right, and is reported.
export function classMarkOf(doc, config, hash) {
  const keep = config.ownerColumns ?? DEFAULTS.ownerColumns;
  return hash(canonical((doc.tables[T] ?? []).map((r) => [String(r[ID]), ...keep.map((k) => r[k] ?? "")]).sort((a, b) => (a[0] < b[0] ? -1 : 1))));
}

// The owner accepts the verified data as it stands (after a hand edit, or
// the first time the engine is attached). Nothing is written but the mark.
export const adopt = (doc, state, config, hash) => ({ ...emptyState(), ...(state ?? {}), digest: digestOf(doc, config, hash), classMark: classMarkOf(doc, { ...DEFAULTS, ...config }, hash) });

function classify(record, rules) {
  const rule = rules.find((r) => (!r.account || r.account === record.Account) && new RegExp(r.pattern, "i").test(record.Description));
  return rule ? { ...record, ...rule.set } : { ...record, "Spending status": "Review" };
}

const emptyChanges = () => ({ added: [], aliased: [], held: [], balances: [], corrected: [], notices: [] });

// plan({ doc, state, deliveries, config, today, now, hash })
//   deliveries: [{ run, records }] as staged. hash: text -> hex.
// Returns { status, outcome, reasons, changed, proposal, nextState, changes, checks, before, after, deliveredAt }.
//
// Order of work, for each delivery and within it each account on its own:
//   1. who is this record: known, replaced, already delivered by another provider, held, or new
//   2. what the source now says about records it sent before
//   3. does the balance equal the last one moved by what this provider newly delivered
//   4. only then are the account's changes taken; if 3 fails, none of them are
export function plan({ doc, state, deliveries = [], config = {}, today, now, hash }) {
  const cfg = { ...DEFAULTS, ...config };
  const st = { ...emptyState(), ...copy(state ?? {}) };
  const fail = (reason, extra = {}, nextState = st) => ({ status: "FAILED", outcome: "failed", reasons: [reason], changed: false, proposal: null, nextState, changes: emptyChanges(), checks: { refused: [], accepted: [], ...extra }, before: "", after: "", deliveredAt: "" });

  const unreadable = checkStore(doc);
  if (unreadable.length) return fail(`The verified data cannot be read: ${unreadable[0]}`);
  const before = digestOf(doc, cfg, hash);
  if (st.digest && st.digest !== before) return fail("The verified data was changed by something other than the engine since the last committed run.", { outside: true });
  if (st.stop && cfg.decisions[`resume:${st.stop.runId}`] !== "resume") return fail(`The engine is stopped: ${st.stop.reason} Nothing is written until the owner has looked and resumed it.`, { stopped: true });

  const next = copy(doc);
  if (!next.tables[T]) next.tables[T] = [];
  const rows = next.tables[T];
  const byId = new Map(rows.map((r) => [String(r[ID]), r]));
  if (byId.size !== rows.length) return fail("The verified data already holds a repeated Transaction ID.");
  const startAliases = st.aliases;
  const aliases = { ...st.aliases };
  const changes = emptyChanges();
  const checks = { refused: [], missing: [], stale: [], reconcile: [], blocked: [], duplicates: 0, pendingSkipped: 0 };
  const balances = { ...st.balances }, positions = { ...st.positions }, liabilities = { ...st.liabilities };
  const corrections = copy(st.corrections);
  const consumed = new Set(st.consumed), rejected = new Set(st.rejected);
  const accepted = [];
  const allowed = new Map(); // Transaction ID -> fields an approved correction changed
  const nameOf = (provider, accountId) => cfg.accounts[`${provider}:${accountId}`]?.name;
  const item = (run, r) => ({ provider: run.provider, accountId: r.accountId, sourceId: r.sourceId, date: r.payload.date, outflowCents: r.payload.outflowCents, description: r.payload.description, merchant: r.payload.merchant ?? "", reference: r.payload.reference ?? "", replaces: r.payload.replaces ?? "", runId: run.runId });

  // ---- Deliveries are looked at first, before anything is taken from any of them.
  const todo = deliveries.filter((d) => d?.run && !consumed.has(d.run.runId)).sort((a, b) => (String(a.run.finishedAt) < String(b.run.finishedAt) ? -1 : 1));
  const good = [];
  for (const { run, records } of todo) {
    const problems = checkRun(run, records);
    if (problems.length) { checks.refused.push({ runId: run.runId, problems: problems.slice(0, 5) }); rejected.add(run.runId); consumed.add(run.runId); continue; }
    const read = records.map((r) => readRecord(r).value);
    // A record for an account that is not on the list, or is protected,
    // is not one delivery's problem: nothing is written at all, from any
    // delivery, and the engine stays stopped until the owner resumes it.
    const breach = read.find((r) => !cfg.accounts[`${run.provider}:${r.accountId}`] || cfg.accounts[`${run.provider}:${r.accountId}`].protected);
    if (breach) {
      const reason = cfg.accounts[`${run.provider}:${breach.accountId}`] ? "A delivery held a record for a protected account." : "A delivery held a record for an account that is not on the list.";
      const stopped = { ...st, stop: { runId: run.runId, reason, at: now }, consumed: [...new Set([...st.consumed, run.runId])], rejected: [...new Set([...st.rejected, run.runId])] };
      return { ...fail(`${reason} Nothing was written from any delivery.`, { stopped: true, refused: [{ runId: run.runId, problems: [reason] }] }, stopped), before };
    }
    good.push({ run, read });
  }

  // ---- Helpers that read shared state and write only into a draft.
  const claimedBy = (provider, extra = {}) => new Set(Object.entries({ ...aliases, ...extra }).filter(([k]) => k.startsWith(`${provider}:`)).map(([, v]) => v));
  const newDraft = () => ({ adds: [], aliases: {}, aliased: [], held: [], heldInfo: [], patches: new Map(), applied: [], notices: [] });

  // A source's change to a record it already delivered: numbered, kept with
  // the old and new values, applied only on the owner's word. The entry is
  // kept whatever happens to the account; the change itself goes in the draft.
  function correct(draft, id, kind, to, source) {
    const record = byId.get(id);
    if (!record) return 0;
    const current = { ...record, ...(draft.patches.get(id) ?? {}) };
    const from = Object.fromEntries(Object.keys(to).map((k) => [k, current[k] ?? ""]));
    if (canonical(from) === canonical(to)) return 0;
    let entry = corrections.find((c) => c.id === id && canonical(c.to) === canonical(to) && c.state !== "superseded");
    if (entry && entry.state === "held" && canonical(entry.from) !== canonical(from)) { entry.state = "superseded"; entry = null; } // the record was changed by hand since it was seen
    if (!entry) { entry = { id, version: corrections.filter((c) => c.id === id).length + 1, kind, from, to, source, seenAt: now, state: "held" }; corrections.push(entry); }
    if (entry.state !== "held") return 0;
    const decided = cfg.decisions[`correct:${id}:${entry.version}`];
    if (decided === "ignore") { entry.state = "ignored"; return 0; }
    if (decided !== "apply" && cfg.corrections !== "apply") return 0;
    const delta = "Amount USD" in to ? toCentsExact(to["Amount USD"]) - (signedOf(current) ?? 0) : 0;
    draft.patches.set(id, { ...(draft.patches.get(id) ?? {}), ...to });
    draft.applied.push({ entry, months: [...new Set([dateOf(current).slice(0, 7), String(to.Date ?? dateOf(current)).slice(0, 7)])] });
    return delta;
  }

  // Who is each record. `list` are records this provider has not been seen to deliver before.
  function identify(draft, list) {
    const unknown = [];
    for (const w of list) {
      const key = `${w.provider}:${w.sourceId}`;
      if (aliases[key] || draft.aliases[key]) continue;
      const join = (id, how) => { draft.aliases[key] = id; draft.aliased.push({ source: key, id, how }); };
      const decided = cfg.decisions[key];
      if (decided === "new") { place(draft, w); continue; }
      if (decided && byId.has(decided)) { join(decided, "decided"); continue; }
      if (w.replaces && aliases[`${w.provider}:${w.replaces}`]) { join(aliases[`${w.provider}:${w.replaces}`], "posted"); continue; }
      const name = nameOf(w.provider, w.accountId), same = byId.get(w.sourceId);
      if (same && same.Account === name && !claimedBy(w.provider, draft.aliases).has(w.sourceId)) { join(w.sourceId, "same identifier"); continue; }
      unknown.push({ ...w, name });
    }
    // Another provider may already have delivered this event, before this
    // run or earlier in it. Account, amount and date only make that
    // possible. It is joined when the evidence agrees and there is one
    // candidate; possible but not shown, it is held; nothing in reach, new.
    const groups = new Map();
    for (const w of unknown) { const k = `${w.name}|${w.outflowCents}`; groups.set(k, [...(groups.get(k) ?? []), w]); }
    for (const group of groups.values()) {
      const { provider, name, outflowCents } = group[0];
      const taken = claimedBy(provider, draft.aliases);
      const pool = rows.filter((r) => r.Account === name && signedOf(r) === outflowCents && !taken.has(String(r[ID])));
      const reach = (w) => pool.filter((r) => apart(dateOf(r), w.date) <= cfg.matchDays);
      const shown = (w) => reach(w).filter((r) => sameEvent(w, r));
      const used = new Set();
      const there = [...new Set(group.flatMap(reach))];
      const twins = group.length > 1 && there.length === group.length && group.every((w) => w.date === group[0].date && shown(w).length === there.length) && there.every((r) => dateOf(r) === group[0].date);
      group.forEach((w, n) => {
        const key = `${w.provider}:${w.sourceId}`;
        if (twins) { draft.aliases[key] = String(there[n][ID]); draft.aliased.push({ source: key, id: String(there[n][ID]), how: "matched" }); return; }
        const could = shown(w).filter((r) => !used.has(r));
        if (could.length === 1 && group.filter((x) => shown(x).includes(could[0])).length === 1) { used.add(could[0]); draft.aliases[key] = String(could[0][ID]); draft.aliased.push({ source: key, id: String(could[0][ID]), how: "matched" }); return; }
        if (!reach(w).length) { place(draft, w); return; }
        draft.held.push(w);
        draft.heldInfo.push({ source: key, account: name, date: w.date, candidates: reach(w).map((r) => String(r[ID])) });
      });
    }
  }
  function place(draft, w) {
    const key = `${w.provider}:${w.sourceId}`, name = nameOf(w.provider, w.accountId);
    const inUse = (id) => byId.has(id) || draft.adds.some((r) => r[ID] === id);
    const id = inUse(w.sourceId) ? key : w.sourceId;
    if (!name || inUse(id)) { draft.held.push(w); draft.notices.push("A new record could not be placed. It was held."); return; }
    draft.adds.push(classify({ Date: w.date, Description: w.description, "Amount USD": w.outflowCents / 100, Account: name, Source: w.provider, "Account ID": w.accountId, [ID]: id, Currency: "USD" }, cfg.rules));
    draft.aliases[key] = id;
  }
  // The draft becomes part of the proposal. Called only for an account that passed.
  function take(draft) {
    for (const record of draft.adds) { rows.push(record); byId.set(String(record[ID]), record); changes.added.push(String(record[ID])); }
    Object.assign(aliases, draft.aliases);
    changes.aliased.push(...draft.aliased); changes.held.push(...draft.heldInfo); changes.notices.push(...draft.notices);
    held.push(...draft.held);
    for (const [id, to] of draft.patches) { Object.assign(byId.get(id), to); allowed.set(id, new Set([...(allowed.get(id) ?? []), ...Object.keys(to)])); }
    for (const { entry, months } of draft.applied) { entry.state = "applied"; entry.appliedAt = now; changes.corrected.push({ id: entry.id, version: entry.version, kind: entry.kind, months }); }
  }

  const held = [];
  const stillBlocked = [];
  const verifiedRuns = [];
  // Corrections waiting from earlier runs, by the account of their record.
  // Each goes through its account's comparison, or is taken on its own if
  // the account is not in any delivery this time.
  const waitingCorrections = new Map();
  for (const c of corrections) if (c.state === "held" && byId.get(c.id)) { const a = byId.get(c.id).Account; waitingCorrections.set(a, [...(waitingCorrections.get(a) ?? []), c]); }
  const recheck = (draft, name) => { let delta = 0; for (const c of waitingCorrections.get(name) ?? []) delta += correct(draft, c.id, c.kind, c.to, c.source); waitingCorrections.delete(name); return delta; };

  // Records held earlier: possible duplicates wait for a decision; an
  // account's blocked records wait for its next delivery.
  const deferred = new Map();
  const earlier = [];
  for (const h of st.held) {
    if (h.reason === "reconciliation") deferred.set(`${h.provider}:${h.accountId}`, [...(deferred.get(`${h.provider}:${h.accountId}`) ?? []), h]);
    else earlier.push(h);
  }
  if (earlier.length) { const draft = newDraft(); identify(draft, earlier); take(draft); }

  for (const { run, read } of good) {
    accepted.push(run.runId); consumed.add(run.runId);
    let passed = 0;
    checks.pendingSkipped += run.pendingSkipped ?? 0;
    for (const id of run.accountsExpected) if (!run.accountsReturned.includes(id)) checks.missing.push(nameOf(run.provider, id) ?? "an account");
    const finishedDay = String(run.finishedAt).slice(0, 10);
    // Withdrawn records belong to the account of the record they name.
    const withdrawn = new Map();
    for (const sourceId of run.removedBySource ?? []) {
      const id = aliases[`${run.provider}:${sourceId}`], record = id && byId.get(id);
      if (record) withdrawn.set(record.Account, [...(withdrawn.get(record.Account) ?? []), { id, source: `${run.provider}:${sourceId}` }]);
    }
    const accountIds = [...new Set(read.map((r) => r.accountId))];
    for (const [name] of withdrawn) if (!accountIds.some((a) => nameOf(run.provider, a) === name)) accountIds.push(Object.keys(cfg.accounts).find((k) => k.startsWith(`${run.provider}:`) && cfg.accounts[k].name === name)?.slice(run.provider.length + 1) ?? `?${name}`);

    for (const accountId of accountIds) {
      const key = `${run.provider}:${accountId}`, name = nameOf(run.provider, accountId) ?? accountId.slice(1);
      const mine = read.filter((r) => r.accountId === accountId);
      const draft = newDraft();
      // What this provider is delivering for the first time: its movement since its last balance.
      const delivered = [...(deferred.get(key) ?? []), ...mine.filter((r) => r.kind === "transaction").map((r) => item(run, r))];
      deferred.delete(key);
      const fresh = delivered.filter((w) => !startAliases[`${w.provider}:${w.sourceId}`]);
      // 1. identity, 2. corrections
      identify(draft, fresh);
      let moved = recheck(draft, name);
      for (const w of delivered) {
        const known = startAliases[`${w.provider}:${w.sourceId}`], record = known && byId.get(known);
        if (record && (dateOf(record) !== w.date || signedOf(record) !== w.outflowCents)) moved += correct(draft, known, "amended", { Date: w.date, "Amount USD": w.outflowCents / 100 }, `${w.provider}:${w.sourceId}`);
      }
      for (const w of withdrawn.get(name) ?? []) correct(draft, w.id, "removed", { "Spending status": "Excluded", "Review note": `Withdrawn by ${run.provider}` }, w.source);
      // A record this provider sent before under the same identifier, or a
      // posted record replacing its own pending one, is not a new movement.
      // One that another provider happened to deliver first still is: it
      // moved this provider's balance since this provider's last one.
      const own = new Set(draft.aliased.filter((a) => a.how === "same identifier" || a.how === "posted").map((a) => a.source));
      for (const w of fresh) if (!own.has(`${w.provider}:${w.sourceId}`)) moved += w.outflowCents;

      // 3. the balance
      const b = mine.filter((r) => r.kind === "balance").sort((x, y) => (x.asOf < y.asOf ? 1 : -1))[0];
      let verdict = { account: name, status: "no balance" };
      if (b) {
        const prior = balances[`${name}|${run.provider}`], pend = run.pending?.[accountId]?.outflowCents ?? 0;
        if (cfg.accounts[key].reconcile === false) verdict = { account: name, status: "not applicable" };
        else if (!prior) verdict = { account: name, status: "unverified", why: "first balance from this provider" };
        else if (b.asOf !== finishedDay) verdict = { account: name, status: "unverified", why: "the balance and the transactions are for different dates" };
        else {
          const debt = b.payload.role === "debt";
          const difference = b.payload.balanceCents - (debt ? prior.cents + moved : prior.cents - moved);
          if (difference === 0) verdict = { account: name, status: "verified" };
          else if (pend !== 0 && difference === (debt ? pend : -pend)) verdict = { account: name, status: "explained", why: "pending transactions account for the difference", differenceCents: difference };
          else if (cfg.decisions[`reconcile:${key}`] === "accept") verdict = { account: name, status: "accepted by the owner", differenceCents: difference };
          else verdict = { account: name, status: "failed", differenceCents: difference };
        }
      }
      checks.reconcile.push(verdict);

      // 4. all of the account's changes, or none
      if (verdict.status === "failed") {
        checks.blocked.push(name);
        for (const w of fresh) stillBlocked.push({ ...w, reason: "reconciliation" });
        continue;
      }
      take(draft); passed += 1;
      const things = mine.filter((r) => r.kind === "holding");
      if (things.length) positions[`${name}|${run.provider}`] = { asOf: things[0].asOf, holdings: things.map((r) => r.payload) };
      const owed = mine.filter((r) => r.kind === "liability").sort((x, y) => (x.asOf < y.asOf ? 1 : -1))[0];
      if (owed) liabilities[name] = { asOf: owed.asOf, provider: run.provider, ...owed.payload };
      if (!b) continue;
      balances[`${name}|${run.provider}`] = { cents: b.payload.balanceCents, asOf: b.asOf };
      const row = (next.tables[A] ?? []).find((a) => a.Account === name);
      if (!row) { changes.notices.push(`A balance arrived for "${name}", which has no row in Accounts. Nothing was written for it.`); continue; }
      if (String(row.Snapshot ?? "") > b.asOf) continue; // never step back to an older date
      const value = b.payload.balanceCents / 100;
      if (row["Balance USD"] === value && row.Snapshot === b.asOf) continue;
      row["Balance USD"] = value; row.Snapshot = b.asOf;
      if (!changes.balances.includes(name)) changes.balances.push(name);
    }
    // A delivery in which every account was held back verified nothing.
    if (passed > 0 || accountIds.length === 0) verifiedRuns.push(String(run.finishedAt));
  }
  // An account blocked earlier and not delivered again stays blocked, unless the owner accepted it.
  for (const [key, list] of deferred) {
    if (cfg.decisions[`reconcile:${key}`] !== "accept") { stillBlocked.push(...list); checks.blocked.push(nameOf(list[0].provider, list[0].accountId)); continue; }
    const draft = newDraft(); identify(draft, list); recheck(draft, nameOf(list[0].provider, list[0].accountId)); take(draft);
  }
  // Approved corrections for accounts no delivery touched this time.
  for (const name of [...waitingCorrections.keys()]) { const draft = newDraft(); recheck(draft, name); take(draft); }

  // Freshness, for every account on the list.
  for (const name of new Set(Object.values(cfg.accounts).filter((a) => a.name).map((a) => a.name))) {
    const snapshot = String((next.tables[A] ?? []).find((a) => a.Account === name)?.Snapshot ?? "");
    if (!snapshot || (today && dayNumber(today) - dayNumber(snapshot) > cfg.staleDays)) checks.stale.push(name);
  }

  const changed = changes.added.length > 0 || changes.balances.length > 0 || changes.corrected.length > 0;
  if (changed) { next.revision = doc.revision + 1; next.updatedAt = now; next.source = `MoneySpace refresh engine ${ENGINE_VERSION}`; }

  // The proposal is checked as a stranger's file would be. A record whose
  // date an approved correction moved is left out of the history count on
  // both sides: it was not lost, it was moved, and the correction says so.
  const moved = new Set(changes.corrected.map((c) => c.id));
  const without = (d) => ({ ...d, tables: { ...d.tables, [T]: (d.tables[T] ?? []).filter((r) => !moved.has(String(r[ID]))) } });
  const wrong = [...checkStore(next), ...regressions(without(doc), without(next), today), ...guard(doc, next, new Set(changes.balances), allowed)];
  checks.duplicates = rows.length - new Set(rows.map((r) => String(r[ID]))).size;
  if (checks.duplicates) wrong.push("Two records share a Transaction ID.");
  if (wrong.length) return { ...fail(`The proposal did not pass its checks: ${wrong[0]}`, { ...checks, wrong }), before };

  const after = digestOf(next, cfg, hash);
  const classMark = classMarkOf(next, cfg, hash);
  const strip = ({ name: _, ...h }) => h;
  const nextState = { ...st, revision: next.revision, digest: after, classMark, aliases, consumed: [...consumed], rejected: [...rejected], balances, positions, liabilities, held: [...held.map(strip), ...stillBlocked.map(strip)], corrections, stop: null };
  const correctionsWaiting = corrections.filter((c) => c.state === "held").length;
  const unverified = checks.reconcile.filter((r) => r.status === "unverified").length;
  const reasons = [];
  if (checks.refused.length) reasons.push(`${checks.refused.length} delivery refused.`);
  if (checks.blocked.length) reasons.push(`${new Set(checks.blocked).size} accounts held back: the balance does not match the transactions delivered.`);
  if (held.length) reasons.push(`${held.length} records held for a decision.`);
  if (correctionsWaiting) reasons.push(`${correctionsWaiting} corrections from a source are waiting for a decision. The records are as they were.`);
  if (checks.missing.length) reasons.push(`${checks.missing.length} accounts not covered.`);
  if (checks.stale.length) reasons.push(`${checks.stale.length} accounts out of date.`);
  if (unverified) reasons.push(`${unverified} balances could not be checked against transactions.`);
  const status = checks.refused.length && !accepted.length ? "FAILED" : reasons.length ? "PARTIAL" : "SUCCESS";
  // What kind of run this was. Looking and finding nothing is not a refresh.
  const outcome = status === "FAILED" ? "failed" : !accepted.length ? (changed ? "decisions applied" : "no delivery") : changed ? "refreshed" : "delivery with nothing new";
  const deliveredAt = good.map((g) => String(g.run.finishedAt)).sort().pop() ?? "";
  const handEdits = Boolean(st.classMark) && st.classMark !== classMarkOf(doc, cfg, hash);
  return { status, outcome, reasons, changed, proposal: changed ? next : null, nextState, changes, checks: { ...checks, held: held.length, deferred: stillBlocked.length, correctionsWaiting, accepted, handEdits }, before, after, deliveredAt, verifiedAt: verifiedRuns.sort().pop() ?? "" };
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
