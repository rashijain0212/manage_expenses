// One refresh run from start to finish, against a store.
//
// The store is whatever holds the data: the spreadsheet in Apps Script, a
// stand-in in the tests. It has two operations:
//
//   read()        -> { doc, state, deliveries, health, audit?, problem? }
//   apply(change) -> writes { doc?, state, health, audit, summary } together, or nothing
//
// In the spreadsheet `apply` is one Sheets API batchUpdate, which Google
// applies as a whole or not at all. That closes the half-written case. It
// does not stop another writer: a change that lands between this run's
// last read and its write is not blocked, only found by the read-back or
// by the next run's check of the mark it left.

import { canonical, emptyState, plan, wholeMark, ENGINE_VERSION } from "./engine.mjs";
import { derive } from "./derive.mjs";

const count = (v) => (Array.isArray(v) ? v.length : 0);

// The record a person or the app reads to know whether the data can be
// trusted. Three different times, never merged: when the engine last
// looked, when a provider last delivered, and when a delivery was last
// taken and verified. Looking and finding nothing moves only the first.
export function healthOf(p, { now, committed, readBack, previous, note }) {
  const outside = p.checks?.outside === true, stopped = p.checks?.stopped === true;
  const failed = p.status === "FAILED" || readBack === "failed";
  return {
    state: outside ? "changed outside the engine" : stopped ? "stopped" : failed ? "failed" : p.status === "SUCCESS" ? "current" : "partial",
    status: failed ? "FAILED" : p.status,
    outcome: failed ? "failed" : p.outcome,
    checkedAt: now,
    lastDeliveryAt: count(p.checks?.accepted) > 0 && p.deliveredAt ? p.deliveredAt : previous?.lastDeliveryAt ?? "",
    lastVerifiedAt: !failed && p.verifiedAt ? p.verifiedAt : previous?.lastVerifiedAt ?? "",
    lastCommitAt: committed ? now : previous?.lastCommitAt ?? "",
    revision: failed ? previous?.revision ?? p.nextState.revision : p.nextState.revision,
    runsAccepted: count(p.checks?.accepted), runsRefused: count(p.checks?.refused),
    accountsNotCovered: count(p.checks?.missing), accountsOutOfDate: count(p.checks?.stale),
    duplicateIds: p.checks?.duplicates ?? 0,
    accountsHeldBack: new Set(p.checks?.blocked ?? []).size,
    balancesVerified: (p.checks?.reconcile ?? []).filter((r) => r.status === "verified" || r.status === "explained").length,
    balancesUnverified: (p.checks?.reconcile ?? []).filter((r) => r.status === "unverified").length,
    reconciliationDifferenceCents: Math.max(0, ...(p.checks?.reconcile ?? []).filter((r) => r.status === "failed").map((r) => Math.abs(r.differenceCents))),
    correctionsApplied: count(p.changes?.corrected), correctionsWaiting: p.checks?.correctionsWaiting ?? 0,
    recordsAdded: count(p.changes?.added), recordsMatched: count(p.changes?.aliased), recordsHeld: p.checks?.held ?? 0,
    classificationsEditedByHand: p.checks?.handEdits === true,
    protectedRecords: stopped ? "failed" : "passed",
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
  const previous = first.health;
  // The engine's own records must be whole before it does anything. A state
  // that cannot be read is not an empty state: starting again from nothing
  // would forget every identifier it has matched.
  const broken = first.problem || trail(first, hash);
  if (broken) {
    const p = { status: "FAILED", outcome: "failed", reasons: [broken], changes: {}, checks: {}, nextState: { revision: previous?.revision ?? 0 }, deliveredAt: "" };
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    if (!dryRun) try { store.apply({ health }); } catch { /* the watchdog reports a health record that stops moving */ }
    return { status: "FAILED", committed: false, health, plan: p };
  }
  const p = plan({ doc: first.doc, state: first.state, deliveries: first.deliveries, config, today, now, hash });
  const report = (health, extra = {}) => ({ status: health.status, committed: false, health, plan: p, ...extra });

  if (dryRun) return report(healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "Dry run: nothing was written." }));

  const stateChanged = canonical(p.nextState) !== canonical({ ...emptyState(), ...(first.state ?? {}) });
  if (!p.changed && !stateChanged) {
    // Nothing to write and nothing learned: only the health record moves.
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  // Look again just before writing: everything that was read, hand-kept
  // columns and every other table included, must be as it was. Not a lock:
  // see the note at the top.
  const second = store.read();
  const kept = (note) => ({ ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note }), state: "failed", status: "FAILED", outcome: "failed", lastDeliveryAt: previous?.lastDeliveryAt ?? "", lastVerifiedAt: previous?.lastVerifiedAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 });
  if (second.problem || wholeMark(second.doc, hash) !== wholeMark(first.doc, hash) || canonical(second.state ?? null) !== canonical(first.state ?? null)) {
    const health = kept("The data changed while the run was working. Nothing was written.");
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  const audit = auditOf(p, { revision: first.state?.revision ?? 0, chain: first.state?.chain ?? "" }, now, hash);
  const state = { ...p.nextState, chain: audit.mark };
  const expected = healthOf(p, { now, committed: p.changed, readBack: "passed", previous });
  // The figures that follow from the records, written with them or not at all.
  const summary = summaryOf(p.proposal ?? first.doc, state, today, config, now);
  // Figures that cannot be worked out mean the records are not committed either.
  if (summary.error) {
    const health = kept(`The figures could not be calculated (${summary.error}). Nothing was written.`);
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  let threw = false;
  try { store.apply({ doc: p.proposal ?? undefined, state, health: expected, audit, summary }); } catch { threw = true; }

  // Read back. The write either landed whole, or not at all, or was altered by someone else.
  const third = store.read();
  const landed = !third.problem && third.state?.chain === audit.mark;
  // Everything the batch wrote is compared, not only the records: the
  // health record, the figures, and the audit line.
  const same = (got, sent) => got === undefined || canonical(JSON.parse(JSON.stringify(got))) === canonical(JSON.parse(JSON.stringify(sent)));
  const exact = landed && wholeMark(third.doc, hash) === wholeMark(p.proposal ?? first.doc, hash) && canonical(third.state) === canonical(state)
    && same(third.health, expected) && same(third.summary, summary) && same(Array.isArray(third.audit) ? third.audit[third.audit.length - 1] : undefined, audit);
  if (exact) return { status: expected.status, committed: p.changed, health: expected, plan: p, recovered: threw, summary };
  if (!landed) {
    // Nothing was written. The deliveries are still waiting; the next run takes them.
    const health = kept("The write did not complete. Nothing was changed; the next run will try again.");
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  const health = healthOf(p, { now, committed: true, readBack: "failed", previous, note: "What was read back is not what was written. Another writer may have changed it." });
  try { store.apply({ health }); } catch { /* as above */ }
  return { status: "FAILED", committed: true, health, plan: p };
}

// The audit lines must be an unbroken chain that ends at the mark the state holds.
function trail(read, hash) {
  if (!Array.isArray(read.audit)) return "";
  const chain = verifyChain(read.audit, hash);
  if (!chain.ok) return `The audit trail was altered at line ${chain.at + 1}. Nothing is written until it is looked at.`;
  const last = read.audit.length ? read.audit[read.audit.length - 1].mark : "";
  if ((read.state?.chain ?? "") !== last) return "The engine's state and its audit trail do not end at the same run. Nothing is written until it is looked at.";
  return "";
}

export function summaryOf(doc, state, today, config, now) {
  try { return { at: now, revision: state.revision, ...derive(doc, today, config, state) }; } catch (e) { return { at: now, revision: state.revision, error: String(e?.message ?? e).slice(0, 200) }; }
}

// The watchdog. It runs on its own timer and needs no delivery to arrive.
// Returns the state to show and whether to tell the owner (only when it changes).
export function watchdog(health, { now, overdueHours = 36, lastNotified = "" }) {
  const age = (t) => (t ? (Date.parse(now) - Date.parse(t)) / 3_600_000 : Infinity);
  let state = "current", message = "The finance data is current.";
  if (!health || !health.lastVerifiedAt) { state = "never verified"; message = "No refresh has been verified yet."; }
  else if (age(health.lastVerifiedAt) > overdueHours) { state = "overdue"; message = `No verified refresh for ${Math.floor(age(health.lastVerifiedAt))} hours. The last verified data is still in place.`; }
  else if (health.state === "stopped") { state = "stopped"; message = "A delivery held a record for an account the engine must not write. The engine has stopped until this is looked at."; }
  else if (health.state === "changed outside the engine") { state = health.state; message = "The verified data was changed by something other than the engine. The engine has stopped until this is looked at."; }
  else if (health.status === "FAILED") { state = "failed"; message = "The last refresh failed. The last verified data is still in place."; }
  else if (health.accountsOutOfDate > 0) { state = "stale"; message = `${health.accountsOutOfDate} accounts are out of date.`; }
  else if (health.status === "PARTIAL") { state = "partial"; message = "The last refresh was partial."; }
  return { state, message, notify: state !== lastNotified && state !== "current" || (state === "current" && lastNotified !== "" && lastNotified !== "current") };
}
