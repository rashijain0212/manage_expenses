// One refresh run from start to finish, against a store.
//
// The store is whatever holds the data: the spreadsheet in Apps Script, a
// stand-in in the tests. It has two operations:
//
//   read()        -> { doc, state, deliveries, health }
//   apply(change) -> writes { doc?, state, health, audit } together, or nothing
//
// In the spreadsheet `apply` is one Sheets API batchUpdate, which Google
// applies as a whole or not at all. That closes the half-written case. It
// does not stop another writer: a change that lands between this run's
// last read and its write is not blocked, only found by the read-back or
// by the next run's check of the mark it left.

import { canonical, digestOf, emptyState, plan, ENGINE_VERSION } from "./engine.mjs";

const count = (v) => (Array.isArray(v) ? v.length : 0);

// The record a person or the app reads to know whether the data can be trusted. No amounts but the reconciliation difference.
export function healthOf(p, { now, committed, readBack, previous, note }) {
  const good = p.status !== "FAILED" && readBack !== "failed";
  const outside = p.checks?.outside === true;
  return {
    state: outside ? "changed outside the engine" : readBack === "failed" ? "failed" : p.status === "SUCCESS" ? "current" : p.status === "PARTIAL" ? "partial" : "failed",
    status: readBack === "failed" ? "FAILED" : p.status,
    checkedAt: now,
    lastGoodAt: good ? now : previous?.lastGoodAt ?? "",
    lastCommitAt: committed ? now : previous?.lastCommitAt ?? "",
    revision: good ? p.nextState.revision : previous?.revision ?? p.nextState.revision,
    runsAccepted: count(p.checks?.accepted), runsRefused: count(p.checks?.refused),
    accountsNotCovered: count(p.checks?.missing), accountsOutOfDate: count(p.checks?.stale),
    duplicateIds: p.checks?.duplicates ?? 0,
    accountsHeldBack: new Set(p.checks?.blocked ?? []).size,
    balancesVerified: (p.checks?.reconcile ?? []).filter((r) => r.status === "verified" || r.status === "explained").length,
    balancesUnverified: (p.checks?.reconcile ?? []).filter((r) => r.status === "unverified").length,
    reconciliationDifferenceCents: Math.max(0, ...(p.checks?.reconcile ?? []).filter((r) => r.status === "failed").map((r) => Math.abs(r.differenceCents))),
    correctionsApplied: count(p.changes?.corrected), correctionsWaiting: p.checks?.correctionsWaiting ?? 0,
    recordsAdded: count(p.changes?.added), recordsMatched: count(p.changes?.aliased), recordsHeld: p.checks?.held ?? 0,
    protectedRecords: p.status === "FAILED" && !outside && count(p.checks?.refused) === 0 ? "failed" : "passed",
    writeVerification: readBack, committed,
    reasons: [...(note ? [note] : []), ...p.reasons].slice(0, 8),
    engine: ENGINE_VERSION,
  };
}

// One line per committed run. Each line carries the mark of the one before, so a removed or edited line shows.
export function auditOf(p, state, now, hash) {
  const line = { at: now, runs: p.checks.accepted, status: p.status, revisionBefore: state.revision, revisionAfter: p.nextState.revision, before: p.before, after: p.after, added: p.changes.added.length, matched: p.changes.aliased.length, held: p.checks.held, balances: p.changes.balances.length, corrected: p.changes.corrected.map((c) => `${c.id}#${c.version}`), engine: ENGINE_VERSION, previous: state.chain ?? "" };
  return { ...line, mark: hash(canonical(line)) };
}
export function verifyChain(lines, hash) {
  let previous = "";
  for (const [i, line] of lines.entries()) {
    const { mark, ...rest } = line;
    if (rest.previous !== previous || hash(canonical(rest)) !== mark) return { ok: false, at: i };
    previous = mark;
  }
  return { ok: true };
}

// run({ store, config, today, now, hash, dryRun }) -> { status, committed, health, plan }
export function run({ store, config, today, now, hash, dryRun = false }) {
  const first = store.read();
  const p = plan({ doc: first.doc, state: first.state, deliveries: first.deliveries, config, today, now, hash });
  const previous = first.health;
  const report = (health, extra = {}) => ({ status: health.status, committed: false, health, plan: p, ...extra });

  if (dryRun) return report(healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "Dry run: nothing was written." }));

  const stateChanged = canonical(p.nextState) !== canonical({ ...emptyState(), ...(first.state ?? {}) });
  if (p.status === "FAILED" && !stateChanged) {
    // Nothing to keep but the health record itself.
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* the watchdog reports a health record that stops moving */ }
    return report(health);
  }

  // Look again just before writing. Not a lock: see the note at the top.
  const second = store.read();
  if (digestOf(second.doc, config, hash) !== p.before || canonical(second.state ?? null) !== canonical(first.state ?? null)) {
    const health = { ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "The data changed while the run was working. Nothing was written." }), state: "failed", status: "FAILED", lastGoodAt: previous?.lastGoodAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 };
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  // Nothing to write and nothing learned: only the health record moves.
  if (!p.changed && !stateChanged) {
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  const audit = auditOf(p, { revision: first.state?.revision ?? 0, chain: first.state?.chain ?? "" }, now, hash);
  const state = { ...p.nextState, chain: audit.mark };
  const expected = healthOf(p, { now, committed: p.changed, readBack: "passed", previous });
  let threw = false;
  try { store.apply({ doc: p.proposal ?? undefined, state, health: expected, audit }); } catch { threw = true; }

  // Read back. The write either landed whole, or not at all, or was altered by someone else.
  const third = store.read();
  const landed = third.state?.chain === audit.mark;
  const exact = landed && digestOf(third.doc, config, hash) === p.after && canonical(third.state) === canonical(state);
  if (exact) return { status: expected.status, committed: p.changed, health: expected, plan: p, recovered: threw };
  if (!landed) {
    // Nothing was written. The deliveries are still waiting; the next run takes them.
    const health = { ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "The write did not complete. Nothing was changed; the next run will try again." }), state: "failed", status: "FAILED", lastGoodAt: previous?.lastGoodAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 };
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  const health = healthOf(p, { now, committed: true, readBack: "failed", previous, note: "What was read back is not what was written. Another writer may have changed it." });
  try { store.apply({ health }); } catch { /* as above */ }
  return { status: "FAILED", committed: true, health, plan: p };
}

// The watchdog. It runs on its own timer and needs no delivery to arrive.
// Returns the state to show and whether to tell the owner (only when it changes).
export function watchdog(health, { now, overdueHours = 36, lastNotified = "" }) {
  const age = (t) => (t ? (Date.parse(now) - Date.parse(t)) / 3_600_000 : Infinity);
  let state = "current", message = "The finance data is current.";
  if (!health || !health.lastGoodAt) { state = "never verified"; message = "No refresh has been verified yet."; }
  else if (age(health.lastGoodAt) > overdueHours) { state = "overdue"; message = `No verified refresh for ${Math.floor(age(health.lastGoodAt))} hours. The last verified data is still in place.`; }
  else if (health.state === "changed outside the engine") { state = health.state; message = "The verified data was changed by something other than the engine. The engine has stopped until this is looked at."; }
  else if (health.status === "FAILED") { state = "failed"; message = "The last refresh failed. The last verified data is still in place."; }
  else if (health.accountsOutOfDate > 0) { state = "stale"; message = `${health.accountsOutOfDate} accounts are out of date.`; }
  else if (health.status === "PARTIAL") { state = "partial"; message = "The last refresh was partial."; }
  return { state, message, notify: state !== lastNotified && state !== "current" || (state === "current" && lastNotified !== "" && lastNotified !== "current") };
}
