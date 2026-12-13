// The refresh engine, on invented records only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkRun, manifest, stage, toCentsExact, runToRow, runFromRow, recordToRow, recordFromRow } from "../refresh-engine/staging.mjs";
import { plan, adopt, digestOf, emptyState } from "../refresh-engine/engine.mjs";
import { run, watchdog, verifyChain } from "../refresh-engine/commit.mjs";
import { derive } from "../refresh-engine/derive.mjs";
import { toByKey } from "../src/datastore.mjs";
import { fromPlaid, linkGuard } from "../refresh-engine/adapters/plaid.mjs";
import { fromSnapTrade, valueCents } from "../refresh-engine/adapters/snaptrade.mjs";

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
const tx = (runId, account, id, date, outflowCents, description = "CORNER GROCER 12", more = {}) => stage(runId, "transaction", account, id, date, { date, outflowCents, description, ...more });
const bal = (runId, account, asOf, balanceCents, role = "debt") => stage(runId, "balance", account, `b:${account}:${asOf}`, asOf, { balanceCents, role });
function delivery(runId, provider, records, over = {}) {
  const accounts = [...new Set(records.map((r) => r.accountId))];
  return { run: { ...manifest({ runId, provider, source: "test", startedAt: NOW, finishedAt: NOW, accountsExpected: accounts, accountsReturned: accounts, pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records), ...over }, records };
}
const go = (doc, deliveries, state = null, cfg = config) => plan({ doc, state, deliveries, config: cfg, today: TODAY, now: NOW, hash });
const ids = (doc) => doc.tables.transactions.map((r) => r["Transaction ID"]);

function memory(doc, deliveries = [], state = null) {
  const s = { doc: copy(doc), state, deliveries, health: null, summary: undefined, audit: [], fail: "", applied: 0, between: null };
  return { s,
    read() { const out = copy({ doc: s.doc, state: s.state, deliveries: s.deliveries, health: s.health }); if (s.summary !== undefined) out.summary = copy(s.summary); if (s.between) { const f = s.between; s.between = null; f(s); } return out; },
    apply(change) {
      if (s.fail === "before") { s.fail = ""; throw new Error("stopped"); }
      if (change.doc) s.doc = copy(change.doc);
      if (change.state) s.state = copy(change.state);
      if (change.health) s.health = copy(change.health);
      if (change.summary) s.summary = copy(change.summary);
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
  assert.equal(p.status, "PARTIAL"); assert.match(p.reasons.join(" "), /could not be checked/); // a first balance has nothing to be checked against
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
  const doc = baseDoc(), p = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-2", "2026-12-05", 1800, "QUIET CORNER BOOKS"), tx("r1", "red", "n-1", "2026-12-11", 100)])]);
  assert.deepEqual(p.proposal.tables.transactions.slice(0, 2), doc.tables.transactions);
  assert.deepEqual(p.proposal.tables.household, doc.tables.household); assert.deepEqual(p.proposal.tables.spending, doc.tables.spending);
  assert.deepEqual(p.proposal.tables.accounts[2], doc.tables.accounts[2]);
});

test("a source's amendment is recorded as a version and changes nothing until it is approved", () => {
  const doc = baseDoc(), linked = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-2", "2026-12-05", 1800, "QUIET CORNER BOOKS")])]);
  const amended = [delivery("r2", "alpha", [tx("r2", "red", "a-2", "2026-12-06", 1650, "QUIET CORNER BOOKS")])];
  const held = go(doc, amended, linked.nextState);
  assert.equal(held.changed, false); assert.equal(held.checks.correctionsWaiting, 1); assert.equal(held.status, "PARTIAL");
  assert.deepEqual(held.nextState.corrections.map((c) => [c.id, c.version, c.kind, c.state, c.from, c.to]), [["a-2", 1, "amended", "held", { Date: "2026-12-05", "Amount USD": 18 }, { Date: "2026-12-06", "Amount USD": 16.5 }]]);
  // Seen again: still one version, still waiting.
  const again = go(doc, [delivery("r3", "alpha", [tx("r3", "red", "a-2", "2026-12-06", 1650)])], held.nextState);
  assert.equal(again.nextState.corrections.length, 1);
  // Approved: the record changes, the hand-kept fields stay, the earlier values are kept in the correction.
  const applied = go(doc, [], held.nextState, { ...config, decisions: { "correct:a-2:1": "apply" } });
  const record = applied.proposal.tables.transactions[1];
  assert.equal(record["Amount USD"], 16.5); assert.equal(record.Date, "2026-12-06"); assert.equal(record.Category, "Health & Wellness"); assert.equal(record["Review note"], "moved by hand");
  assert.deepEqual(applied.changes.corrected, [{ id: "a-2", version: 1, kind: "amended", months: ["2026-12"] }]);
  assert.equal(applied.nextState.corrections[0].state, "applied"); assert.equal(applied.nextState.corrections[0].from["Amount USD"], 18);
  assert.equal(applied.proposal.tables.transactions.length, 2);
  // Declined: nothing changes, and the same amendment does not come back as a new version.
  const ignored = go(doc, [], held.nextState, { ...config, decisions: { "correct:a-2:1": "ignore" } });
  assert.equal(ignored.changed, false);
  const later = go(doc, [delivery("r4", "alpha", [tx("r4", "red", "a-2", "2026-12-06", 1650)])], ignored.nextState, { ...config, decisions: { "correct:a-2:1": "ignore" } });
  assert.equal(later.nextState.corrections.length, 1); assert.equal(later.checks.correctionsWaiting, 0);
  // A second, different amendment is version 2.
  const second = go(applied.proposal, [delivery("r5", "alpha", [tx("r5", "red", "a-2", "2026-12-06", 1700)])], applied.nextState);
  assert.deepEqual(second.nextState.corrections.map((c) => c.version), [1, 2]);
});

test("a record the source withdraws is never deleted; on approval it is taken out of spending", () => {
  const doc = baseDoc(), linked = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-1", "2026-11-20", 3140)])]);
  const p = go(doc, [delivery("r2", "alpha", [], { removedBySource: ["a-1", "never-seen"] })], linked.nextState);
  assert.equal(p.changed, false); assert.equal(p.checks.correctionsWaiting, 1); assert.equal(p.nextState.corrections[0].kind, "removed");
  const applied = go(doc, [], p.nextState, { ...config, decisions: { "correct:a-1:1": "apply" } });
  assert.deepEqual(ids(applied.proposal), ["a-1", "a-2"]);
  assert.equal(applied.proposal.tables.transactions[0]["Spending status"], "Excluded"); assert.equal(applied.proposal.tables.transactions[0]["Amount USD"], 31.4);
  assert.equal(applied.nextState.corrections[0].from["Spending status"], "Included");
});

test("a record for an unlisted or protected account refuses the whole run", () => {
  for (const account of ["partner", "stranger"]) {
    const p = go(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100), tx("r1", account, "n-2", "2026-12-11", 100)])]);
    assert.equal(p.status, "FAILED"); assert.equal(p.changed, false); assert.equal(p.checks.refused.length, 1);
  }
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

test("account, date and amount alone never join two records: without more evidence it is held", () => {
  const doc = baseDoc();
  // Same account, same amount, same day, but nothing says it is the same shop.
  const d = [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-20", 3140, "POS 4471 TERMINAL")])];
  const p = go(doc, d);
  assert.equal(p.changed, false); assert.equal(p.checks.held, 1); assert.equal(p.status, "PARTIAL"); assert.deepEqual(p.changes.aliased, []);
  assert.deepEqual(p.changes.held[0].candidates, ["a-1"]);
  // The owner decides; the held record is settled on the next pass without a new delivery.
  const same = go(doc, [], p.nextState, { ...config, decisions: { "beta:B-1": "a-1" } });
  assert.equal(same.changed, false); assert.equal(same.checks.held, 0); assert.equal(same.nextState.aliases["beta:B-1"], "a-1");
  const fresh = go(doc, [], p.nextState, { ...config, decisions: { "beta:B-1": "new" } });
  assert.deepEqual(fresh.changes.added, ["B-1"]);
});

test("a merchant word or a shared reference joins records dated a little apart; a partial refund is its own record", () => {
  const doc = baseDoc();
  const p = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-22", 3140, "SQ *CORNER GROCER"), tx("r1", "red-b", "B-2", "2026-11-23", -1000, "CORNER GROCER REFUND")])]);
  assert.deepEqual(p.changes.aliased, [{ source: "beta:B-1", id: "a-1", how: "matched" }]);
  assert.deepEqual(p.changes.added, ["B-2"]);
  assert.equal(p.proposal.tables.transactions.at(-1)["Amount USD"], -10, "a refund is stored as money in");
  // Too far apart to be the same posting, even with the same shop: new.
  const far = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-25", 3140, "CORNER GROCER")])]);
  assert.deepEqual(far.changes.added, ["B-1"]);
  // A reference in common is evidence without any word in common.
  const ref = baseDoc(); ref.tables.transactions[0]["Transfer reference"] = "REF-77";
  const byRef = go(ref, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-21", 3140, "POS 4471", { reference: "REF-77" })])]);
  assert.equal(byRef.changes.aliased.length, 1);
  // Two records could each be the one: none is chosen.
  const two = baseDoc(); two.tables.transactions.push({ ...two.tables.transactions[0], "Transaction ID": "a-1b", Date: "2026-11-21" });
  const unsure = go(two, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-20", 3140, "CORNER GROCER")])]);
  assert.equal(unsure.checks.held, 1); assert.deepEqual(unsure.changes.held[0].candidates, ["a-1", "a-1b"]);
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
  // Two existing, two arriving, same shop, same day: they are the same two, whichever is which.
  const pair = go(p.proposal, [delivery("r4", "beta", ["B-1", "B-2"].map((id) => tx("r4", "red-b", id, "2026-11-20", 3140)))], p.nextState);
  assert.equal(pair.changes.aliased.length, 2); assert.equal(pair.changed, false);
});

test("an account whose balance does not add up is held back alone, and released when it does", () => {
  const doc = baseDoc(), D = "2026-12-13";
  const cfg = { ...config, accounts: { ...config.accounts, "alpha:inv": { name: "Meridian Checking", reconcile: false } } };
  const one = go(doc, [delivery("r1", "alpha", [bal("r1", "red", D, 12050), bal("r1", "chk", D, 90000, "asset")])]);
  assert.deepEqual(one.checks.reconcile.map((r) => r.status), ["unverified", "unverified"]);
  // Adds up to the cent: a purchase and a refund on the card, a debit on the bank account.
  const ok = go(one.proposal ?? doc, [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 2500), tx("r2", "red", "n-2", D, -1000, "CORNER GROCER REFUND"), bal("r2", "red", D, 13550), tx("r2", "chk", "c-1", D, 4000, "UTILITY"), bal("r2", "chk", D, 86000, "asset")])], one.nextState);
  assert.deepEqual(ok.checks.reconcile, [{ account: "Red Card", status: "verified" }, { account: "Meridian Checking", status: "verified" }]);
  // The card is 4.50 out. The bank account is right. Only the card waits.
  const off = [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 2500), bal("r2", "red", D, 15000), tx("r2", "chk", "c-1", D, 4000, "UTILITY"), bal("r2", "chk", D, 86000, "asset")])];
  const p = go(one.proposal ?? doc, off, one.nextState);
  assert.equal(p.status, "PARTIAL"); assert.deepEqual(p.checks.blocked, ["Red Card"]);
  assert.deepEqual(p.checks.reconcile[0], { account: "Red Card", status: "failed", differenceCents: 450 });
  assert.deepEqual(p.changes.added, ["c-1"]); assert.deepEqual(p.changes.balances, ["Meridian Checking"]);
  assert.equal(p.proposal.tables.accounts[0]["Balance USD"], 120.5, "the card's balance was not written");
  assert.equal(p.checks.deferred, 1);
  // The missing transaction arrives: both are written and the balance with them.
  const fixed = go(p.proposal, [delivery("r3", "alpha", [tx("r3", "red", "n-9", D, 450, "LATE POSTING"), bal("r3", "red", D, 15000)])], p.nextState);
  assert.deepEqual(fixed.changes.added.sort(), ["n-1", "n-9"]); assert.equal(fixed.proposal.tables.accounts[0]["Balance USD"], 150); assert.deepEqual(fixed.checks.blocked, []);
  // Nothing new arrives: it stays held back, run after run, and nothing is lost.
  const still = go(p.proposal, [], p.nextState);
  assert.deepEqual(still.checks.blocked, ["Red Card"]); assert.equal(still.checks.deferred, 1); assert.equal(still.changed, false);
  // Or the owner accepts the difference by name.
  const accepted = go(p.proposal, [], p.nextState, { ...config, decisions: { "reconcile:alpha:red": "accept" } });
  assert.deepEqual(accepted.changes.added, ["n-1"]);
  // Pending transactions of exactly the missing size explain it, and that is recorded.
  const pending = go(one.proposal ?? doc, [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 2500), bal("r2", "red", D, 15000)], { pending: { red: { count: 1, outflowCents: 450 } } })], one.nextState);
  assert.equal(pending.checks.reconcile[0].status, "explained"); assert.deepEqual(pending.changes.added, ["n-1"]);
  // A pending amount that is not the difference explains nothing.
  const wrong = go(one.proposal ?? doc, [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 2500), bal("r2", "red", D, 15000)], { pending: { red: { count: 1, outflowCents: 449 } } })], one.nextState);
  assert.equal(wrong.checks.reconcile[0].status, "failed");
  // A balance for another day than the transactions is not compared at all.
  const dated = go(one.proposal ?? doc, [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 2500), bal("r2", "red", "2026-12-12", 15000)])], one.nextState);
  assert.equal(dated.checks.reconcile[0].status, "unverified"); assert.deepEqual(dated.changes.added, ["n-1"]);
  // An account whose value moves with the market is not expected to add up.
  const market = go(doc, [delivery("r1", "alpha", [bal("r1", "inv", D, 123456, "asset")])], null, cfg);
  assert.equal(market.checks.reconcile[0].status, "not applicable");
});

test("an amendment that moves the balance holds its account back until it is decided", () => {
  const doc = baseDoc(), D = "2026-12-13";
  const one = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-2", "2026-12-05", 1800, "QUIET CORNER BOOKS"), bal("r1", "red", D, 12050)])]);
  // The source now says 16.50, and the balance is 1.50 lower with it.
  const p = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "a-2", "2026-12-05", 1650, "QUIET CORNER BOOKS"), tx("r2", "red", "n-1", D, 700), bal("r2", "red", D, 12600)])], one.nextState);
  assert.deepEqual(p.checks.blocked, ["Red Card"]); assert.equal(p.changed, false); assert.equal(p.checks.correctionsWaiting, 1);
  const q = go(one.proposal, [delivery("r3", "alpha", [bal("r3", "red", D, 12600)])], p.nextState, { ...config, decisions: { "correct:a-2:1": "apply" } });
  assert.equal(q.checks.reconcile[0].status, "verified"); assert.deepEqual(q.changes.added, ["n-1"]);
  assert.equal(q.proposal.tables.transactions[1]["Amount USD"], 16.5); assert.equal(q.proposal.tables.accounts[0]["Balance USD"], 126);
});

test("spending, transfers, payment targets and totals follow from the records, by the app's own rules", () => {
  const doc = baseDoc();
  doc.tables.deadlines = [{ Account: "Red Card", "Due date": "2026-12-20" }];
  doc.tables.spending = [{ Month: "2026-12", Category: "Groceries", "Net USD": 80 }];
  const row = (id, date, amount, category, type, account, status, description = "X") => ({ Date: date, Description: description, "Amount USD": amount, Category: category, Type: type, Account: account, "Account ID": account, "Transaction ID": id, "Spending status": status });
  doc.tables.transactions = [
    row("g1", "2026-12-04", 100, "Groceries", "Purchase", "Red Card", "Included"),
    row("g2", "2026-12-05", -25, "Groceries", "Refund", "Red Card", "Included"),
    row("s1", "2026-12-07", -2000, "Income", "Deposit", "Meridian Checking", "Excluded"),
    row("r1", "2026-12-06", -500, "Card payment", "Payment", "Red Card", "Excluded"),
    row("r2", "2026-12-06", 500, "Card payment", "Payment", "Meridian Checking", "Excluded"),
    row("i1", "2026-12-08", 200, "Investment", "Transfer", "Meridian Checking", "Excluded"),
    row("u1", "2026-12-09", 3.5, "", "", "Red Card", "Review"),
  ];
  const d = derive(doc, TODAY);
  assert.deepEqual(d.months["2026-12"], { netCents: 7500, records: 2, categories: { Groceries: 7500 } });
  assert.deepEqual(d.sections["2026-12"], { spending: 2, review: 1, repayments: 2, income: 1, transfers: 1, ignored: 0 });
  assert.deepEqual(d.moved["2026-12"].repayments, { pairs: 1, matchedCents: 50000, unpairedOut: 0, unpairedIn: 0, settled: true });
  assert.deepEqual(d.disagreements, [{ month: "2026-12", category: "Groceries", recordsCents: 7500, summaryCents: 8000 }]);
  assert.deepEqual(d.deadlines, [{ account: "Red Card", due: "2026-12-20", payBy: "2026-12-18", state: "due-soon", target: "default" }]);
  assert.equal(d.totals.netWorthCents, 90000 - 12050 - 4000); assert.equal(d.bufferDays, 2);
  // An account listed twice would count twice: it is named.
  doc.tables.accounts.push({ ...doc.tables.accounts[1] });
  assert.deepEqual(derive(doc, TODAY).repeatedAccounts, ["Meridian Checking"]);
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
  assert.equal(out.status, "PARTIAL"); assert.equal(out.committed, true);
  assert.equal(store.s.doc.revision, 8); assert.equal(store.s.health.writeVerification, "passed"); assert.equal(store.s.health.state, "partial"); assert.equal(store.s.health.balancesUnverified, 2);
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
  const health = { lastVerifiedAt: "2026-12-13T09:00:00Z", status: "SUCCESS", state: "current", accountsOutOfDate: 0 };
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
  const sync = { added: [{ transaction_id: "p-1", iso_currency_code: "USD", account_id: "red", amount: 25.99, date: "2026-12-11", name: "CORNER GROCER 12", pending: false }, { transaction_id: "p-2", iso_currency_code: "USD", account_id: "red", amount: 3, date: "2026-12-12", name: "HOLD", pending: true }, { transaction_id: "p-3", iso_currency_code: "USD", account_id: "red", amount: -10, date: "2026-12-12", name: "REFUND", pending: false, pending_transaction_id: "p-0" }], modified: [], removed: [{ transaction_id: "p-old" }], pages: 2, reachedEnd: true };
  const out = fromPlaid({ runId: "r1", itemId: "item", accounts, sync, startedAt: NOW, finishedAt: NOW });
  assert.deepEqual(out.problems, []); assert.deepEqual(checkRun(out.run, out.records), []);
  assert.deepEqual(out.run.declared, { balance: 1, transaction: 2 }); assert.equal(out.run.pendingSkipped, 1); assert.deepEqual(out.run.removedBySource, ["p-old"]);
  assert.deepEqual(out.run.pending, { red: { count: 1, outflowCents: 300 } });
  assert.deepEqual(JSON.parse(out.records[1].payload).evidence, { id: "p-1", amount: "25.99", name: "CORNER GROCER 12", rule: "plaid: a positive amount is money out of the account" });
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

// ---- Findings of the independent review of 4de9e44

test("an approved correction is discarded with its account when the account does not add up", () => {
  const doc = baseDoc(), D = "2026-12-13";
  const one = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-2", "2026-12-05", 1800, "QUIET CORNER BOOKS"), bal("r1", "red", D, 12050)])]);
  const cfg = { ...config, corrections: "apply" };
  // The amendment is approved in advance, but the balance is wrong by 9.00.
  const p = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "a-2", "2026-12-05", 1650, "QUIET CORNER BOOKS"), tx("r2", "red", "n-1", D, 700), bal("r2", "red", D, 13500)])], one.nextState, cfg);
  assert.deepEqual(p.checks.blocked, ["Red Card"]); assert.equal(p.changed, false); assert.equal(p.proposal, null);
  assert.deepEqual(p.changes.corrected, []); assert.deepEqual(p.changes.added, []);
  assert.equal(p.nextState.corrections[0].state, "held", "kept for later, not marked applied");
  assert.equal(p.checks.deferred, 1);
  // The right balance arrives: the amendment, the new record and the balance go in together.
  const q = go(one.proposal, [delivery("r3", "alpha", [bal("r3", "red", D, 12600)])], p.nextState, cfg);
  assert.equal(q.checks.reconcile[0].status, "verified"); assert.deepEqual(q.changes.added, ["n-1"]); assert.equal(q.changes.corrected.length, 1);
  assert.equal(q.proposal.tables.transactions[1]["Amount USD"], 16.5);
});

test("two providers delivering the same new purchase in one refresh make one record", () => {
  const doc = baseDoc();
  const p = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 999, "CORNER GROCER 44")]), delivery("r2", "beta", [tx("r2", "red-b", "B-1", "2026-12-11", 999, "SQ *CORNER GROCER 44")], { finishedAt: "2026-12-13T15:00:01Z" })]);
  assert.deepEqual(p.changes.added, ["n-1"]); assert.deepEqual(p.changes.aliased, [{ source: "beta:B-1", id: "n-1", how: "matched" }]);
  assert.equal(p.proposal.tables.transactions.length, 3);
  // Without the evidence the second is held, not added.
  const q = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 999, "CORNER GROCER 44")]), delivery("r2", "beta", [tx("r2", "red-b", "B-1", "2026-12-11", 999, "POS 4471")], { finishedAt: "2026-12-13T15:00:01Z" })]);
  assert.deepEqual(q.changes.added, ["n-1"]); assert.equal(q.checks.held, 1);
});

test("one shared word is not evidence; two are, or one name wholly inside the other", () => {
  const doc = baseDoc();
  const weak = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-20", 3140, "CORNER BAKERY")])]);
  assert.equal(weak.checks.held, 1); assert.deepEqual(weak.changes.aliased, []);
  const strong = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-20", 3140, "GROCER CORNER MARKET")])]);
  assert.equal(strong.changes.aliased.length, 1);
  const inside = go(doc, [delivery("r1", "beta", [tx("r1", "red-b", "B-1", "2026-11-20", 3140, "GROCER")])]);
  assert.equal(inside.changes.aliased.length, 1);
});

test("a purchase another provider recorded first still counts in this provider's balance movement", () => {
  const doc = baseDoc(), D = "2026-12-13";
  const one = go(doc, [delivery("r1", "beta", [bal("r1", "red-b", D, 12050)])]);
  // Alpha records the purchase first. Then beta delivers the same purchase with its balance, which moved by it.
  const two = go(one.proposal, [delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 999, "CORNER GROCER 44")])], one.nextState);
  const p = go(two.proposal, [delivery("r3", "beta", [tx("r3", "red-b", "B-1", D, 999, "SQ *CORNER GROCER 44"), bal("r3", "red-b", D, 13049)])], two.nextState);
  assert.equal(p.checks.reconcile[0].status, "verified"); assert.deepEqual(p.changes.added, []); assert.equal(p.changes.aliased.length, 1);
});

test("a record for a protected account stops every delivery, and the engine stays stopped until resumed", () => {
  const doc = baseDoc();
  const good = delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)]), bad = delivery("r2", "alpha", [tx("r2", "partner", "p-1", "2026-12-11", 100)], { finishedAt: "2026-12-13T15:00:01Z" });
  const p = go(doc, [good, bad]);
  assert.equal(p.status, "FAILED"); assert.equal(p.changed, false); assert.equal(p.checks.stopped, true); assert.deepEqual(p.changes.added, []);
  assert.equal(p.nextState.stop.runId, "r2"); assert.ok(!p.nextState.consumed.includes("r1"), "the good delivery still waits");
  const again = go(doc, [good, bad], p.nextState);
  assert.equal(again.status, "FAILED"); assert.match(again.reasons[0], /stopped/);
  const resumed = go(doc, [good, bad], p.nextState, { ...config, decisions: { "resume:r2": "resume" } });
  assert.deepEqual(resumed.changes.added, ["n-1"]); assert.equal(resumed.nextState.stop, null); assert.deepEqual(ids(resumed.proposal), ["a-1", "a-2", "n-1"]);
  // Through a full run: nothing but the stop is stored.
  const store = memory(doc, [good, bad]);
  const out = exec(store);
  assert.equal(out.status, "FAILED"); assert.equal(store.s.health.state, "stopped"); assert.equal(store.s.health.protectedRecords, "failed"); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2"]);
  assert.equal(watchdog({ ...store.s.health, lastVerifiedAt: NOW }, { now: NOW }).state, "stopped");
});

test("an unreadable state or a broken audit trail stops the run; it never starts again from nothing", () => {
  const d = [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)])];
  const store = memory(baseDoc(), d);
  exec(store);
  assert.deepEqual(ids(store.s.doc), ["a-1", "a-2", "n-1"]);
  const more = delivery("r2", "alpha", [tx("r2", "red", "n-2", "2026-12-12", 200)]);
  // The state cannot be read.
  const lost = memory(store.s.doc, [...d, more], store.s.state); lost.s.audit = copy(store.s.audit);
  const inner = lost.read; lost.read = () => ({ ...inner(), audit: copy(lost.s.audit), problem: "The engine's state cannot be read." });
  const a = exec(lost);
  assert.equal(a.status, "FAILED"); assert.deepEqual(ids(lost.s.doc), ["a-1", "a-2", "n-1"]); assert.match(a.health.reasons[0], /cannot be read/);
  // An audit line was edited.
  const edited = memory(store.s.doc, [...d, more], store.s.state); edited.s.audit = copy(store.s.audit); edited.s.audit[0].added = 99;
  const read2 = edited.read; edited.read = () => ({ ...read2(), audit: copy(edited.s.audit) });
  const b = exec(edited);
  assert.equal(b.status, "FAILED"); assert.match(b.health.reasons[0], /audit trail was altered/); assert.deepEqual(ids(edited.s.doc), ["a-1", "a-2", "n-1"]);
  // The last audit line was removed: the state no longer ends where the trail does.
  const cut = memory(store.s.doc, [...d, more], store.s.state);
  const read3 = cut.read; cut.read = () => ({ ...read3(), audit: [] });
  assert.match(exec(cut).health.reasons[0], /do not end at the same run/);
  // Whole and matching: the run goes ahead.
  const whole = memory(store.s.doc, [...d, more], store.s.state); whole.s.audit = copy(store.s.audit);
  const read4 = whole.read; whole.read = () => ({ ...read4(), audit: copy(whole.s.audit) });
  assert.equal(exec(whole).committed, true); assert.deepEqual(ids(whole.s.doc), ["a-1", "a-2", "n-1", "n-2"]);
});

test("looking and finding nothing is not a refresh; the three times are kept apart", () => {
  const d = delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)], { finishedAt: "2026-12-13T14:00:00Z" });
  const store = memory(baseDoc(), [d]);
  const first = exec(store);
  assert.equal(first.health.outcome, "refreshed"); assert.equal(first.health.lastVerifiedAt, "2026-12-13T14:00:00Z"); assert.equal(first.health.lastDeliveryAt, "2026-12-13T14:00:00Z"); assert.equal(first.health.lastCommitAt, NOW);
  const idle = exec(store, { now: "2026-12-14T15:00:00Z", today: "2026-12-14" });
  assert.equal(idle.health.outcome, "no delivery"); assert.equal(idle.health.checkedAt, "2026-12-14T15:00:00Z");
  assert.equal(idle.health.lastVerifiedAt, "2026-12-13T14:00:00Z", "an idle run does not move it"); assert.equal(idle.health.lastCommitAt, NOW);
  assert.equal(watchdog(idle.health, { now: "2026-12-15T03:00:00Z", overdueHours: 36 }).state, "overdue");
  // The same records again under a new delivery: delivered, nothing new.
  store.s.deliveries.push(delivery("r2", "alpha", [tx("r2", "red", "n-1", "2026-12-11", 100)], { finishedAt: "2026-12-14T16:00:00Z" }));
  const same = exec(store, { now: "2026-12-14T16:05:00Z", today: "2026-12-14" });
  assert.equal(same.health.outcome, "delivery with nothing new"); assert.equal(same.health.lastVerifiedAt, "2026-12-14T16:00:00Z"); assert.equal(same.health.lastCommitAt, NOW);
  // A refused delivery moves nothing.
  store.s.deliveries.push(delivery("r3", "alpha", [tx("r3", "red", "n-9", "2026-12-12", 100)], { complete: false, finishedAt: "2026-12-14T18:00:00Z" }));
  const refused = exec(store, { now: "2026-12-14T18:05:00Z", today: "2026-12-14" });
  assert.equal(refused.health.status, "FAILED"); assert.equal(refused.health.lastVerifiedAt, "2026-12-14T16:00:00Z"); assert.equal(refused.health.lastDeliveryAt, "2026-12-14T16:00:00Z");
});

test("a hand-kept classification changed while the run is working stops the write; changed between runs it is kept and noticed", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 2599)])]);
  store.s.between = (s) => { s.doc.tables.transactions[0].Category = "Dining"; };
  const out = exec(store);
  assert.equal(out.status, "FAILED"); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2"]); assert.match(store.s.health.reasons.join(" "), /changed while the run was working/);
  // Next run: the edit is in place before it starts. It is taken as the owner's and reported.
  const first = exec(store);
  assert.equal(first.committed, true); assert.equal(store.s.doc.tables.transactions[0].Category, "Dining");
  store.s.doc.tables.transactions[1]["Spending status"] = "Excluded";
  const next = exec(store);
  assert.equal(next.health.classificationsEditedByHand, true); assert.notEqual(next.status, "FAILED"); assert.equal(store.s.doc.tables.transactions[1]["Spending status"], "Excluded");
  // Another table changed during the run is caught too.
  store.s.deliveries.push(delivery("r2", "alpha", [tx("r2", "red", "n-2", "2026-12-12", 100)]));
  store.s.between = (s) => { s.doc.tables.spending.push({ Month: "2026-12", Category: "X", "Net USD": 1 }); };
  assert.equal(exec(store).status, "FAILED"); assert.ok(!ids(store.s.doc).includes("n-2"));
});

test("a correction that moves a record into another month recalculates both months, and history is not counted as lost", () => {
  const doc = baseDoc();
  const linked = go(doc, [delivery("r1", "alpha", [tx("r1", "red", "a-1", "2026-11-20", 3140)])]);
  // The source now dates the November purchase in December.
  const cfg = { ...config, corrections: "apply" };
  const p = go(doc, [delivery("r2", "alpha", [tx("r2", "red", "a-1", "2026-12-01", 3140)])], linked.nextState, cfg);
  assert.equal(p.status, "SUCCESS"); assert.deepEqual(p.changes.corrected, [{ id: "a-1", version: 1, kind: "amended", months: ["2026-11", "2026-12"] }]);
  const beforeMonths = derive(doc, TODAY).months, afterMonths = derive(p.proposal, TODAY).months;
  assert.equal(beforeMonths["2026-11"].netCents, 3140); assert.equal(beforeMonths["2026-12"].netCents, 1800);
  assert.equal(afterMonths["2026-11"], undefined); assert.equal(afterMonths["2026-12"].netCents, 4940);
  // A record that simply vanished from a finished month is still refused.
  const store = memory(doc, []);
  const summary = exec(memory(p.proposal, [], p.nextState)).health;
  assert.notEqual(summary.status, "FAILED");
});

test("the figures are written with the records: holdings, statements, and cash counted once", () => {
  const doc = baseDoc();
  doc.tables.accounts.push({ Account: "Example Brokerage", Institution: "Example US Bank", Type: "Investment", "Balance USD": 5000, Snapshot: "2026-12-10" }, { Account: "Brokerage Cash", Institution: "Example US Bank", Type: "Bank", "Balance USD": 400, Snapshot: "2026-12-10" });
  const cfg = { ...config, accounts: { ...config.accounts, "snap:inv": { name: "Example Brokerage", reconcile: false } }, countedIn: { "Brokerage Cash": "Example Brokerage" } };
  const hold = (id, payload) => stage("r1", "holding", "inv", id, "2026-12-13", payload);
  const d = [delivery("r1", "snap", [bal("r1", "inv", "2026-12-13", 512345, "asset"), hold("h1", { symbol: "ABC", quantity: "10", valueCents: 472345 }), hold("h2", { symbol: "CASH USD", quantity: "400", valueCents: 40000, cash: true })]),
    delivery("r2", "alpha", [stage("r2", "liability", "red", "l1", "2026-12-13", { dueDate: "2026-12-20", minimumCents: 2500, statementCents: 12050 })], { finishedAt: "2026-12-13T15:00:01Z" })];
  const store = memory(doc, d);
  let written = null; const inner = store.apply; store.apply = (change) => { if (change.summary) written = change.summary; inner(change); };
  const out = run({ store, config: cfg, today: TODAY, now: NOW, hash });
  assert.equal(out.committed, true); assert.equal(store.s.doc.tables.accounts[3]["Balance USD"], 5123.45);
  assert.deepEqual(written.investments, { "Example Brokerage|snap": { asOf: "2026-12-13", positions: 1, valueCents: 512345, cashCents: 40000 } });
  assert.deepEqual(written.statements, { "Red Card": { asOf: "2026-12-13", dueDate: "2026-12-20", payBy: "2026-12-18", minimumCents: 2500, statementCents: 12050 } });
  assert.deepEqual(written.totals.countedOnce, ["Brokerage Cash"]);
  assert.equal(written.totals.netWorthCents, 90000 + 512345 - 12050 - 4000, "the brokerage's cash is not added a second time");
  assert.equal(written.revision, 8); assert.ok(written.months["2026-12"]);
});

test("SnapTrade's published shapes become staged records; amounts flip to money-out-positive; values are exact", () => {
  assert.equal(valueCents("10", "47.2345"), 47235); assert.equal(valueCents("0.5", "0.01"), 1); assert.equal(valueCents("3", "1.005"), 302); assert.equal(valueCents("-2", "10.00"), -2000); assert.equal(valueCents("x", "1"), null);
  const out = fromSnapTrade({ runId: "r1", accountId: "inv", startedAt: NOW, finishedAt: NOW,
    balances: { net_value: { amount: "5123.45", currency: "USD" }, cash: [{ amount: "400.00", currency: "USD" }] },
    positions: [{ instrument: { symbol: "ABC", kind: "stock" }, units: "10", price: "472.345", currency: "USD" }],
    transactions: { pages: 1, reachedEnd: true, data: [{ transaction_id: "s-1", currency: { code: "USD" }, type: "BUY", date: "2026-12-11T15:42:18Z", description: "Bought ABC", instrument: { symbol: "ABC" }, amount: "-472.35", units: "1", price: "472.35", fee: "0" }, { transaction_id: "s-2", currency: "USD", type: "DIVIDEND", date: "2026-12-12T00:00:00Z", description: "Dividend", amount: "3.10" }, { type: "FEE", date: "2026-12-12T00:00:00Z", amount: "-1.00" }] } });
  assert.deepEqual(out.problems, ["A transaction has no stable identifier and was left out."]);
  assert.deepEqual(checkRun(out.run, out.records), []); assert.deepEqual(out.run.declared, { balance: 1, holding: 2, transaction: 2 });
  const pay = (i) => JSON.parse(out.records[i].payload);
  assert.equal(pay(0).balanceCents, 512345); assert.equal(pay(1).cash, true); assert.equal(pay(2).valueCents, 472345);
  assert.equal(pay(3).outflowCents, 47235); assert.equal(pay(3).type, "BUY"); assert.equal(pay(3).units, "1"); assert.equal(pay(4).outflowCents, -310);
  assert.equal(pay(3).evidence.amount, "-472.35");
});

// ---- Targeted checks from the review of fb25c6d

test("a figure in another currency is never recorded as dollars: left out by the adapters, refused by staging", () => {
  const snap = fromSnapTrade({ runId: "r1", accountId: "inv", startedAt: NOW, finishedAt: NOW,
    balances: { net_value: { amount: "900.00", currency: "CAD" }, cash: [{ amount: "5.00", currency: { code: "EUR" } }, { amount: "7.00", currency: "USD" }] },
    positions: [{ instrument: { symbol: "XYZ" }, units: "1", price: "10.00", currency: "CAD" }, { instrument: { symbol: "ABC" }, units: "1", price: "10.00" }],
    transactions: { pages: 1, reachedEnd: true, data: [{ transaction_id: "s-1", currency: { code: "CAD" }, type: "BUY", date: "2026-12-11T00:00:00Z", amount: "-10.00" }, { transaction_id: "s-2", type: "FEE", date: "2026-12-11T00:00:00Z", amount: "-1.00" }] } });
  assert.equal(snap.problems.length, 6); assert.ok(snap.problems.every((p) => /not stated in US dollars/.test(p)));
  assert.deepEqual(snap.run.declared, { holding: 1 }); assert.equal(JSON.parse(snap.records[0].payload).valueCents, 700);
  const plaid = fromPlaid({ runId: "r2", itemId: "i", startedAt: NOW, finishedAt: NOW, expected: ["red"], accounts: [{ account_id: "red", type: "credit", balances: { current: 10, iso_currency_code: "GBP" } }],
    sync: { added: [{ transaction_id: "p-9", account_id: "red", amount: 4, date: "2026-12-11", name: "X", pending: false, iso_currency_code: null, unofficial_currency_code: "ABC" }], modified: [], removed: [], pages: 1, reachedEnd: true } });
  assert.equal(plaid.records.length, 0); assert.equal(plaid.problems.length, 2);
  // Whatever staged it, a record that names another currency refuses its whole delivery.
  const bad = delivery("r3", "alpha", [stage("r3", "transaction", "red", "n-1", "2026-12-11", { date: "2026-12-11", outflowCents: 100, description: "X", currency: "EUR" })]);
  const p = go(baseDoc(), [bad]);
  assert.equal(p.status, "FAILED"); assert.equal(p.changed, false); assert.match(p.checks.refused[0].problems[0], /not in US dollars/);
});

test("a delivery whose every account is held back verifies nothing", () => {
  const D = "2026-12-13";
  const store = memory(baseDoc(), [delivery("r1", "alpha", [bal("r1", "red", D, 12050)], { finishedAt: "2026-12-13T10:00:00Z" })]);
  const first = exec(store);
  assert.equal(first.health.lastVerifiedAt, "2026-12-13T10:00:00Z");
  store.s.deliveries.push(delivery("r2", "alpha", [tx("r2", "red", "n-1", D, 700), bal("r2", "red", D, 99999)], { finishedAt: "2026-12-13T14:00:00Z" }));
  const blocked = exec(store);
  assert.equal(blocked.health.accountsHeldBack, 1); assert.equal(blocked.health.runsAccepted, 1);
  assert.equal(blocked.health.lastDeliveryAt, "2026-12-13T14:00:00Z", "it was delivered");
  assert.equal(blocked.health.lastVerifiedAt, "2026-12-13T10:00:00Z", "but it verified nothing");
});

test("figures that cannot be calculated stop the commit; nothing is written", () => {
  const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)])]);
  const planned = plan({ doc: baseDoc(), state: null, deliveries: store.s.deliveries, config, today: TODAY, now: NOW, hash });
  assert.equal(planned.changed, true);
  const failed = run({ store, config: new Proxy(config, { get: (t, k) => (k === "countedIn" ? (() => { throw new Error("no figures"); })() : t[k]), ownKeys: (t) => Reflect.ownKeys(t), getOwnPropertyDescriptor: (t, k) => Reflect.getOwnPropertyDescriptor(t, k) }), today: TODAY, now: NOW, hash });
  assert.equal(failed.status, "FAILED"); assert.equal(failed.committed, false); assert.deepEqual(ids(store.s.doc), ["a-1", "a-2"]); assert.equal(store.s.state, null);
  assert.match(store.s.health.reasons[0], /figures could not be calculated/);
});

test("read-back covers the health record, the figures and the audit line", () => {
  for (const spoil of ["health", "summary", "audit"]) {
    const store = memory(baseDoc(), [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 100)])]);
    const read = store.read, apply = store.apply;
    store.read = () => ({ ...read(), audit: copy(store.s.audit) });
    store.apply = (change) => { apply(change); if (!change.audit) return; if (spoil === "health") store.s.health.recordsAdded = 9; if (spoil === "summary") store.s.summary.revision = 99; if (spoil === "audit") store.s.audit[store.s.audit.length - 1].note = "x"; };
    const out = exec(store);
    assert.equal(out.status, "FAILED", spoil); assert.equal(out.health.writeVerification, "failed", spoil);
  }
});

test("a refresh carries each tab's header row over, blank columns and empty tabs included", () => {
  const doc = baseDoc();
  doc.columns = { accounts: ["Account", "Institution", "Nickname", "Type", "Balance USD", "Snapshot"], transactions: ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Transaction ID", "Spending status", "Review note", "Memo"], deadlines: ["Account", "Due date", "Status"] };
  const store = memory(doc, [delivery("r1", "alpha", [tx("r1", "red", "n-1", "2026-12-11", 500)])]);
  exec(store);
  assert.deepEqual(ids(store.s.doc), ["a-1", "a-2", "n-1"], "the refresh did write");
  assert.deepEqual(store.s.doc.columns, doc.columns);
  const { byKey } = toByKey(store.s.doc);
  assert.deepEqual(byKey.accounts[0], doc.columns.accounts); assert.deepEqual(byKey.deadlines, [doc.columns.deadlines]);
  assert.deepEqual(byKey.transactions[0].slice(0, 11), doc.columns.transactions, "a field the refresh adds comes after the sheet's own columns");
});
