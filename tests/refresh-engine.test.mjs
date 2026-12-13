// The refresh engine, on invented records only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkRun, manifest, stage, toCentsExact, runToRow, runFromRow, recordToRow, recordFromRow } from "../refresh-engine/staging.mjs";
import { plan, adopt, digestOf, emptyState } from "../refresh-engine/engine.mjs";
import { run, watchdog, verifyChain } from "../refresh-engine/commit.mjs";
import { fromPlaid, linkGuard } from "../refresh-engine/adapters/plaid.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const copy = (v) => JSON.parse(JSON.stringify(v));
const TODAY = "2026-12-13", NOW = "2026-12-13T15:00:00Z";

const config = {
  accounts: { "alpha:red": { name: "Red Card" }, "alpha:chk": { name: "Meridian Checking" }, "beta:red-b": { name: "Red Card" }, "beta:chk-b": { name: "Meridian Checking" }, "alpha:partner": { protected: true } },
  rules: [{ pattern: "corner grocer", set: { Category: "Groceries", Type: "Purchase", "Spending status": "Included" } }],
};
const baseDoc = () => ({
  format: "moneyspace-finance", schema: 1, revision: 7, updatedAt: "2026-12-12T15:00:00Z", source: "test",
  tables: {
    accounts: [
      { Account: "Red Card", Institution: "Alpha Bank", Type: "Credit", "Balance USD": 120.5, Snapshot: "2026-12-10" },
      { Account: "Meridian Checking", Institution: "Meridian Bank", Type: "Bank", "Balance USD": 900, Snapshot: "2026-12-10" },
      { Account: "Partner Card", Institution: "Alpha Bank", Type: "Credit", "Balance USD": 40, Snapshot: "2026-12-01" },
    ],
    spending: [{ Month: "2026-11", Category: "Groceries", "Net USD": 210 }],
    deadlines: [], transfers: [], settings: [{ Key: "currency", Value: "USD" }],
    household: [{ Card: "Slate Card", Rate: 2, Owner: "Partner" }],
    transactions: [
      { Date: "2026-11-20", Description: "CORNER GROCER 12", "Amount USD": 31.4, Category: "Groceries", Type: "Purchase", Account: "Red Card", Source: "alpha", "Transaction ID": "a-1", "Spending status": "Included" },
      { Date: "2026-12-05", Description: "QUIET CORNER BOOKS", "Amount USD": 18, Category: "Health & Wellness", Type: "Purchase", Account: "Red Card", Source: "alpha", "Transaction ID": "a-2", "Spending status": "Included", "Review note": "moved by hand" },
    ],
  },
});
const tx = (runId, account, id, date, outflowCents, description = "CORNER GROCER 12") => stage(runId, "transaction", account, id, date, { date, outflowCents, description });
const bal = (runId, account, asOf, balanceCents, role = "debt") => stage(runId, "balance", account, `b:${account}:${asOf}`, asOf, { balanceCents, role });
function delivery(runId, provider, records, over = {}) {
  const accounts = [...new Set(records.map((r) => r.accountId))];
  return { run: { ...manifest({ runId, provider, source: "test", startedAt: NOW, finishedAt: NOW, accountsExpected: accounts, accountsReturned: accounts, pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records), ...over }, records };
}
const go = (doc, deliveries, state = null, cfg = config) => plan({ doc, state, deliveries, config: cfg, today: TODAY, now: NOW, hash });
const ids = (doc) => doc.tables.transactions.map((r) => r["Transaction ID"]);

function memory(doc, deliveries = [], state = null) {
  const s = { doc: copy(doc), state, deliveries, health: null, audit: [], fail: "", applied: 0, between: null };
  return { s,
    read() { const out = copy({ doc: s.doc, state: s.state, deliveries: s.deliveries, health: s.health }); if (s.between) { const f = s.between; s.between = null; f(s); } return out; },
    apply(change) {
      if (s.fail === "before") { s.fail = ""; throw new Error("stopped"); }
      if (change.doc) s.doc = copy(change.doc);
      if (change.state) s.state = copy(change.state);
      if (change.health) s.health = copy(change.health);
      if (change.audit) s.audit.push(copy(change.audit));
      s.applied += 1;
      if (s.fail === "after") { s.fail = ""; throw new Error("answer lost"); }
    } };
}
const exec = (store, over = {}) => run({ store, config, today: TODAY, now: NOW, hash, ...over });

test("amounts are read to the cent or not at all", () => {
  assert.equal(toCentsExact(12.34), 1234); assert.equal(toCentsExact("0.10"), 10); assert.equal(toCentsExact(-5), -500);
  assert.equal(toCentsExact(0.1 + 0.2), 30); assert.equal(toCentsExact("1.005"), null); assert.equal(toCentsExact("abc"), null); assert.equal(toCentsExact(NaN), null);
});

test("a delivery that is cut off, miscounted or not fully paged is refused", () => {
  const d = delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 500)]);
  assert.deepEqual(checkRun(d.run, d.records), []);
  assert.match(checkRun({ ...d.run, complete: false }, d.records).join(" "), /cut off/);
  assert.match(checkRun({ ...d.run, declared: { transaction: 2 } }, d.records).join(" "), /declared 2/);
  assert.match(checkRun({ ...d.run, pages: [{ pages: 3, reachedEnd: false }] }, d.records).join(" "), /last page/);
  assert.match(checkRun(d.run, [{ ...d.records[0], payload: "{oops" }]).join(" "), /not JSON/);
  assert.match(checkRun(d.run, [...d.records, d.records[0]]).join(" "), /repeats/);
  const pending = stage("r1", "transaction", "red", "p", "2026-12-11", { date: "2026-12-11", outflowCents: 1, description: "x", pending: true });
  assert.match(checkRun(d.run, [pending]).join(" "), /pending/);
});

test("staging rows survive the trip through text cells", () => {
  const d = delivery("r1", "alpha", [stage("r1", "transaction", "0012", "000123456789012345678", "2026-12-11", { date: "2026-12-11", outflowCents: 500, description: "2026-01-02 1E5 007" })]);
  const back = { run: runFromRow(runToRow(d.run).map(String)), records: d.records.map((r) => recordFromRow(recordToRow(r).map(String))) };
  assert.deepEqual(checkRun(back.run, back.records), []);
  assert.equal(back.records[0].sourceId, "000123456789012345678"); assert.equal(back.records[0].accountId, "0012");
  assert.equal(JSON.parse(back.records[0].payload).description, "2026-01-02 1E5 007");
});

test("a new transaction is added once, and a second pass changes nothing", () => {
  const doc = baseDoc(), d = [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599), bal("r1", "red", "2026-12-12", 14649)])];
  const p = go(doc, d);
  assert.equal(p.status, "SUCCESS");
  assert.deepEqual(p.changes.added, ["n-1"]);
  const added = p.proposal.tables.transactions.at(-1);
  assert.equal(added["Amount USD"], 25.99); assert.equal(added.Category, "Groceries"); assert.equal(added.Account, "Red Card");
  assert.equal(p.proposal.revision, 8);
  assert.equal(p.proposal.tables.accounts[0]["Balance USD"], 146.49); assert.equal(p.proposal.tables.accounts[0].Snapshot, "2026-12-12");
  // The same delivery again, and the same records under a new run identifier.
  const again = go(p.proposal, d, p.nextState);
  assert.equal(again.changed, false);
  const replay = go(p.proposal, [delivery("r2", "alpha", d[0].records.map((r) => ({ ...r, runId: "r2" })))], p.nextState);
  assert.equal(replay.changed, false); assert.deepEqual(ids(p.proposal), ["a-1", "a-2", "n-1"]);
});

test("a source that returns nothing changes nothing and is not read as zero", () => {
  const doc = baseDoc(), p = go(doc, [delivery("r1", "alpha", [], { accountsExpected: ["red"], accountsReturned: ["red"] })]);
  assert.equal(p.changed, false); assert.equal(p.proposal, null);
  const partial = go(doc, [delivery("r1", "alpha", [], { accountsExpected: ["red", "chk"], accountsReturned: ["red"] })]);
  assert.deepEqual(partial.checks.missing, ["Meridian Checking"]); assert.equal(partial.status, "PARTIAL");
});

test("a missing balance keeps the last one, and an older balance never replaces a newer one", () => {
  const doc = baseDoc();
  const p = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)])]);
  assert.equal(p.proposal.tables.accounts[0]["Balance USD"], 120.5);
  const old = go(doc, [delivery("r1", "alpha", [bal("r1", "red", "2026-12-01", 0)])]);
  assert.equal(old.changed, false);
  const zero = go(doc, [delivery("r1", "alpha", [bal("r1", "red", "2026-12-12", 0)])]);
  assert.equal(zero.proposal.tables.accounts[0]["Balance USD"], 0, "a real zero from the source is written as zero");
});

test("existing records, hand corrections and other tables are never altered", () => {
  const doc = baseDoc(), p = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-2", "2026-12-06", 1900, "CHANGED AT SOURCE"), tx("r1", "red", "n-1", "2026-12-11", 100)])]);
  assert.deepEqual(p.proposal.tables.transactions.slice(0, 2), doc.tables.transactions);
  assert.equal(p.checks.differsAtSource, 0, "first sight of an identifier only links it");
  const again = go(p.proposal, [delivery("r2", "alpha", [tx("r2", "red", "a-2", "2026-12-06", 1900)])], p.nextState);
  assert.equal(again.checks.differsAtSource, 1); assert.equal(again.changed, false);
  assert.deepEqual(p.proposal.tables.household, doc.tables.household); assert.deepEqual(p.proposal.tables.spending, doc.tables.spending);
  assert.deepEqual(p.proposal.tables.accounts[2], doc.tables.accounts[2]);
});

test("a record for an unlisted or protected account refuses the whole run", () => {
  for (const account of ["partner", "stranger"]) {
    const p = go(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100), tx("r1", account, "n-2", "2026-12-11", 100)])]);
    assert.equal(p.status, "FAILED"); assert.equal(p.changed, false); assert.equal(p.checks.refused.length, 1);
  }
});

test("the source withdrawing a record removes nothing", () => {
  const p = go(baseDoc(), [delivery("r1", "alpha", [], { removedBySource: ["a-1"] })]);
  assert.equal(p.changed, false); assert.equal(p.checks.removedBySource, 1); assert.match(p.reasons.join(" "), /Nothing was removed/);
});

test("another provider delivering the same purchases does not count them twice", () => {
  const doc = baseDoc();
  // Provider beta sees both existing purchases under its own identifiers, same dates.
  const p = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-900", "2026-11-20", 3140), tx("r1", "red-b", "B-901", "2026-12-05", 1800, "QUIET CORNER BOOKS")])]);
  assert.equal(p.changed, false); assert.equal(p.changes.aliased.length, 2); assert.deepEqual(p.changes.added, []);
  // Delivered again later: known by identifier now.
  const again = go(doc, [delivery("r2", "beta", [tx("r2", "red-b", "B-900", "2026-11-20", 3140)])], p.nextState);
  assert.equal(again.changes.aliased.length, 0); assert.equal(again.changed, false);
});

test("a possible duplicate that is not certain is held, not added and not merged", () => {
  const doc = baseDoc();
  // Same amount two days later from the other provider: one purchase dated differently, or a second purchase?
  const d = [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-22", 3140)])];
  const p = go(doc, d);
  assert.equal(p.changed, false); assert.equal(p.checks.held, 1); assert.equal(p.status, "PARTIAL");
  assert.deepEqual(p.changes.held[0].candidates, ["a-1"]);
  // The owner decides; the held record is settled on the next pass without a new delivery.
  const same = go(doc, [], p.nextState, { ...config, decisions: { "beta:B-1": "a-1" } });
  assert.equal(same.changed, false); assert.equal(same.checks.held, 0); assert.equal(same.nextState.aliases["beta:B-1"], "a-1");
  const fresh = go(doc, [], p.nextState, { ...config, decisions: { "beta:B-1": "new" } });
  assert.deepEqual(fresh.changes.added, ["B-1"]);
});

test("two real purchases of one amount stay two; a regular charge next month is new", () => {
  const doc = baseDoc();
  // The same provider reports a second purchase of the same amount on the same day.
  const first = go(doc, [delivery("r0", "alpha", [tx("r0", "red", "a-1", "2026-11-20", 3140)])]);
  const p = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-9", "2026-11-20", 3140)])], first.nextState);
  assert.deepEqual(p.changes.added, ["a-9"]);
  // The other provider reports the same amount a month later: no candidate in reach.
  const next = go(doc, [delivery("r2", "beta", [tx("r2", "red-b", "B-5", "2026-12-12", 3140)])]);
  assert.deepEqual(next.changes.added, ["B-5"]);
  // Two existing, three arriving from the other provider: uncertain, all held.
  const three = go(p.proposal, [delivery("r3", "beta", ["B-1", "B-2", "B-3"].map((id) => tx("r3", "red-b", id, "2026-11-20", 3140)))], p.nextState);
  assert.equal(three.checks.held, 3); assert.equal(three.changed, false);
});

test("balance movement is checked against the transactions delivered", () => {
  const doc = baseDoc();
  const one = go(doc, [delivery("r1", "alpha", [bal("r1", "red", "2026-12-11", 12050)])]);
  const ok = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "n-1", "2026-12-12", 2500), tx("r2", "red", "n-2", "2026-12-12", -1000, "REFUND"), bal("r2", "red", "2026-12-12", 13550)])], one.nextState);
  assert.deepEqual(ok.checks.reconcile, [{ account: "Red Card", differenceCents: 0 }]);
  const off = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "n-1", "2026-12-12", 2500), bal("r2", "red", "2026-12-12", 15000)])], one.nextState);
  assert.equal(off.checks.reconcile[0].differenceCents, 450); assert.equal(off.status, "PARTIAL");
  const blocked = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "n-1", "2026-12-12", 2500), bal("r2", "red", "2026-12-12", 15000)])], one.nextState, { ...config, reconcile: "block" });
  assert.equal(blocked.status, "FAILED"); assert.equal(blocked.changed, false);
});

test("a change made outside the engine stops it; a hand correction does not", () => {
  const doc = baseDoc(), state = adopt(doc, null, config, hash);
  const corrected = copy(doc); corrected.tables.transactions[0].Category = "Dining"; corrected.tables.transactions[0]["Review note"] = "fixed";
  assert.equal(go(corrected, [], state).status, "SUCCESS");
  const tampered = copy(doc); tampered.tables.transactions[0]["Amount USD"] = 1;
  const p = go(tampered, [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)])], state);
  assert.equal(p.status, "FAILED"); assert.equal(p.checks.outside, true); assert.equal(p.changed, false);
  const removed = copy(doc); removed.tables.transactions.pop();
  assert.equal(go(removed, [], state).checks.outside, true);
  const balance = copy(doc); balance.tables.accounts[0]["Balance USD"] = 0;
  assert.equal(go(balance, [], state).checks.outside, true);
});

test("a full run commits, reads back, and leaves an audit line", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599), bal("r1", "red", "2026-12-12", 14649), bal("r1", "chk", "2026-12-12", 90000, "asset")])]);
  const out = exec(store);
  assert.equal(out.status, "SUCCESS"); assert.equal(out.committed, true);
  assert.equal(store.s.doc.revision, 8); assert.equal(store.s.health.writeVerification, "passed"); assert.equal(store.s.health.state, "current");
  assert.equal(store.s.audit.length, 1); assert.equal(store.s.audit[0].added, 1); assert.equal(store.s.state.digest, digestOf(store.s.doc, config, hash));
  const second = exec(store);
  assert.equal(second.committed, false); assert.equal(store.s.doc.revision, 8); assert.equal(store.s.audit.length, 1, "a run with nothing to do leaves no audit line"); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2", "n-1"]);
  assert.equal(verifyChain(store.s.audit, hash).ok, true);
  const edited = copy(store.s.audit); edited[0].added = 0;
  assert.equal(verifyChain(edited, hash).ok, false);
});

test("a dry run writes nothing", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599)])]);
  const out = exec(store, { dryRun: true });
  assert.equal(store.s.applied, 0); assert.deepEqual(out.plan.changes.added, ["n-1"]); assert.equal(out.health.writeVerification, "not executed");
});

test("a write that never lands changes nothing and is retried", () => {
  const d = [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599)])];
  const store = memory(baseDoc(), d); store.s.fail = "before";
  const out = exec(store);
  assert.equal(out.status, "FAILED"); assert.equal(out.committed, false); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2"]); assert.equal(store.s.doc.revision, 7);
  const retry = exec(store);
  assert.equal(retry.committed, true); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2", "n-1"]);
});

test("a write that lands but whose answer is lost is recognised, not repeated", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599)])]); store.s.fail = "after";
  const out = exec(store);
  assert.equal(out.committed, true); assert.equal(out.recovered, true);
  exec(store);
  assert.deepEqual(ids(store.s.doc), ["a-1", "a-2", "n-1"]); assert.equal(store.s.doc.revision, 8); assert.equal(verifyChain(store.s.audit, hash).ok, true);
});

test("an edit that lands while the run is working aborts the write", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599)])]);
  store.s.between = (s) => { s.doc.tables.transactions[0]["Amount USD"] = 99; };
  const out = exec(store);
  assert.equal(out.status, "FAILED"); assert.equal(out.committed, false); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2"]);
  assert.match(store.s.health.reasons.join(" "), /changed while the run was working/);
});

test("the watchdog reports a refresh that never came", () => {
  assert.equal(watchdog(null, { now: NOW }).state, "never verified");
  const health = { lastGoodAt: "2026-12-13T09:00:00Z", status: "SUCCESS", state: "current", accountsOutOfDate: 0 };
  assert.deepEqual(watchdog(health, { now: NOW, lastNotified: "current" }), { state: "current", message: "The finance data is current.", notify: false });
  const late = watchdog(health, { now: "2026-12-15T09:00:01Z", lastNotified: "current" });
  assert.equal(late.state, "overdue"); assert.equal(late.notify, true); assert.doesNotMatch(late.message, /\$|USD/);
  assert.equal(watchdog(health, { now: "2026-12-15T09:00:01Z", lastNotified: "overdue" }).notify, false);
  assert.equal(watchdog({ ...health, status: "FAILED", state: "failed" }, { now: NOW }).state, "failed");
  assert.equal(watchdog({ ...health, accountsOutOfDate: 2 }, { now: NOW }).state, "stale");
  assert.equal(watchdog(health, { now: NOW, lastNotified: "overdue" }).notify, true, "recovery is announced once");
});

test("Plaid's answer becomes staged records; pending is left out; a duplicate link is refused", () => {
  const accounts = [{ account_id: "red", type: "credit", balances: { current: 146.49, iso_currency_code: "USD" } }, { account_id: "chk", type: "depository", balances: { current: null } }];
  const sync = { added: [{ transaction_id: "p-1", account_id: "red", amount: 25.99, date: "2026-12-11", name: "CORNER GROCER 12", pending: false }, { transaction_id: "p-2", account_id: "red", amount: 3, date: "2026-12-12", name: "HOLD", pending: true }, { transaction_id: "p-3", account_id: "red", amount: -10, date: "2026-12-12", name: "REFUND", pending: false, pending_transaction_id: "p-0" }], modified: [], removed: [{ transaction_id: "p-old" }], pages: 2, reachedEnd: true };
  const out = fromPlaid({ runId: "r1", itemId: "item", accounts, sync, startedAt: NOW, finishedAt: NOW });
  assert.deepEqual(out.problems, []); assert.deepEqual(checkRun(out.run, out.records), []);
  assert.deepEqual(out.run.declared, { balance: 1, transaction: 2 }); assert.equal(out.run.pendingSkipped, 1); assert.deepEqual(out.run.removedBySource, ["p-old"]);
  assert.equal(JSON.parse(out.records[1].payload).outflowCents, 2599); assert.equal(JSON.parse(out.records[2].payload).outflowCents, -1000);
  const cut = fromPlaid({ runId: "r1", itemId: "item", accounts, sync: { ...sync, reachedEnd: false }, startedAt: NOW, finishedAt: NOW });
  assert.match(checkRun(cut.run, cut.records).join(" "), /last page/);
  const p = go(baseDoc(), [{ run: out.run, records: out.records }], null, { ...config, accounts: { "plaid:red": { name: "Red Card" }, "plaid:chk": { name: "Meridian Checking" } } });
  assert.deepEqual(p.changes.added, ["p-1", "p-3"]);
  const linked = [{ institutionId: "ins_1", accounts: [{ name: "Red", mask: "1111" }] }];
  assert.equal(linkGuard(linked, { institution: { institution_id: "ins_1" }, accounts: [{ name: "Red", mask: "1111" }] }).ok, false);
  assert.equal(linkGuard(linked, { institution: { institution_id: "ins_1" }, accounts: [{ name: "Other", mask: "2222" }] }).ok, false);
  assert.deepEqual(linkGuard(linked, { institution: { institution_id: "ins_2" }, accounts: [] }), { ok: true, remaining: 8 });
  assert.equal(linkGuard(Array.from({ length: 10 }, (_, i) => ({ institutionId: `i${i}`, accounts: [] })), { institution: { institution_id: "new" } }).ok, false);
});
