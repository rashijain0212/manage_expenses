// The relay's batch checks and its apply logic, against an in-memory
// stand-in for Firestore. Invented data only. The same logic is run
// against the real emulator and security rules in tests-firebase/.

import { test } from "node:test";
import assert from "node:assert/strict";
import { RelayError, fromFields, fromValue, toFields, toValue } from "../relay/firestore.mjs";
import { COLLECTIONS, apply, digest, rollback, validate } from "../relay/relay.mjs";

const UID = "owner-uid";
const row = (id, date, amountCents, extra = {}) => ({ id, date, amountCents, status: "included", merchant: "Corner Grocer", accountId: "acct-1", ...extra });
const batch = (name, ops) => ({ schema: 1, batch: name, ops });

// Documents with update times, atomic commits and preconditions.
function fakeDb() {
  const docs = new Map(); let clock = 0, commits = 0, failNext = 0, onCommit = null;
  const prefix = "projects/demo/databases/(default)/documents/";
  return {
    docs, get commits() { return commits; }, failNext: (n) => { failNext = n; }, before: (fn) => { onCommit = fn; },
    name: (path) => prefix + path,
    get: async (path) => (docs.has(path) ? structuredClone(docs.get(path)) : null),
    commit: async (writes) => {
      if (onCommit) { const fn = onCommit; onCommit = null; fn(); }
      if (failNext) { failNext -= 1; throw new RelayError("network", "offline"); }
      for (const w of writes) {
        const path = (w.update?.name ?? w.delete).slice(prefix.length), have = docs.get(path), want = w.currentDocument ?? {};
        if (want.exists === false && have) throw new RelayError("conflict", "exists");
        if (want.updateTime && (!have || have.updateTime !== want.updateTime)) throw new RelayError("conflict", "stale");
      }
      commits += 1;
      for (const w of writes) { const path = (w.update?.name ?? w.delete).slice(prefix.length); if (w.delete) docs.delete(path); else docs.set(path, { data: fromFields(w.update.fields), updateTime: `t${++clock}` }); }
      return {};
    },
    put: (path, data) => docs.set(path, { data, updateTime: `t${++clock}` }),
  };
}
const ctx = (db) => ({ db, uid: UID, now: () => "2026-01-01T00:00:00.000Z" });
const month = (db, m) => db.docs.get(`users/${UID}/months/${m}`)?.data.rows ?? null;

test("values survive the trip to Firestore's typed form and back", () => {
  const v = { text: "a", whole: -1250, fraction: 0.5, yes: true, none: null, list: [1, "x", { deep: [true] }], map: { a: { b: 2 } } };
  assert.deepEqual(fromFields(toFields(v)), v);
  assert.deepEqual(toValue(1250), { integerValue: "1250" }, "cents stay whole numbers");
  assert.equal(fromValue({ integerValue: "9007199254740991" }), 9007199254740991);
  assert.throws(() => toValue(() => {}), RelayError);
});

test("a well-formed batch passes; the Vault and other non-finance places are refused", () => {
  assert.deepEqual(validate(batch("2026-01-daily-01", [{ op: "set", collection: "accounts", id: "acct-1", data: { name: "Everyday Checking", balanceCents: 123456 } }, { op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250)], remove: ["t0"] }, { op: "delete", collection: "deadlines", id: "d1" }])), []);
  assert.ok(!COLLECTIONS.includes("vault") && !COLLECTIONS.includes("imports") && !COLLECTIONS.includes("months") && !COLLECTIONS.includes("meta"));
  for (const collection of ["vault", "imports", "months", "meta", "owners", "automation", "../vault", ""]) assert.ok(validate(batch("b-000001", [{ op: "set", collection, id: "x", data: { a: 1 } }])).length, collection);
});

test("malformed batches are refused with the reason", () => {
  const bad = [
    [{ schema: 2, batch: "b-000001", ops: [{ op: "delete", collection: "accounts", id: "a" }] }, /schema/],
    [batch("x", [{ op: "delete", collection: "accounts", id: "a" }]), /batch must be/],
    [batch("b-000001", []), /non-empty/],
    [batch("b-000001", [{ op: "drop", collection: "accounts", id: "a" }]), /set, delete or rows/],
    [batch("b-000001", [{ op: "set", collection: "accounts", id: "a/b", data: {} }]), /id is missing or malformed/],
    [batch("b-000001", [{ op: "set", collection: "accounts", id: "a", data: { schema: 9 } }]), /must not set schema/],
    [batch("b-000001", [{ op: "set", collection: "accounts", id: "a", data: { f: () => 1 } }]), /plain values/],
    [batch("b-000001", [{ op: "set", collection: "accounts", id: "a", data: { n: NaN } }]), /plain values/],
    [batch("b-000001", [{ op: "set", collection: "accounts", id: "a", data: {} }, { op: "delete", collection: "accounts", id: "a" }]), /appears twice/],
    [batch("b-000001", [{ op: "rows", month: "2026-13", upsert: [row("t", "2026-13-01", 1)] }]), /YYYY-MM/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [row("t", "2026-02-01", 1)] }]), /a day in 2026-01/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [row("t", "2026-01-01", 12.5)] }]), /whole number of cents/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [{ id: "t", date: "2026-01-01", status: "included" }] }]), /whole number of cents/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [row("t", "2026-01-01", 1, { status: "maybe" })] }]), /status must be/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [row("t", "2026-01-01", 1), row("t", "2026-01-02", 2)] }]), /appears twice/],
    [batch("b-000001", [{ op: "rows", month: "2026-01", upsert: [row("t", "2026-01-01", 1)], remove: ["t"] }]), /both upserted and removed/],
    [batch("b-000001", [{ op: "rows", month: "2026-01" }]), /must list something/],
    ["not a batch", /not an object/],
  ];
  for (const [b, reason] of bad) assert.match(validate(b).join(" "), reason);
});

test("applying writes the changes, the version marker and the import record together", async () => {
  const db = fakeDb();
  const b = batch("2026-01-daily-01", [{ op: "set", collection: "accounts", id: "acct-1", data: { name: "Everyday Checking", balanceCents: 123456 } }, { op: "rows", month: "2026-01", upsert: [row("t2", "2026-01-09", 4200), row("t1", "2026-01-05", 1250)] }]);
  assert.deepEqual(await apply(b, ctx(db)), { status: "applied", changed: 2, undoKept: true });
  assert.equal(db.commits, 1, "one atomic commit");
  assert.deepEqual(db.docs.get(`users/${UID}/accounts/acct-1`).data, { schema: 1, name: "Everyday Checking", balanceCents: 123456 });
  assert.deepEqual(month(db, "2026-01").map((r) => r.id), ["t1", "t2"], "rows are kept in date order");
  assert.equal(db.docs.get(`users/${UID}/meta/state`).data.version, 1);
  const record = db.docs.get(`users/${UID}/imports/2026-01-daily-01`).data;
  assert.equal(record.digest, await digest(b.ops));
  assert.equal(record.ops, 2);
});

test("the same batch again changes nothing; the same name with other content is an error", async () => {
  const db = fakeDb();
  const b = batch("2026-01-daily-01", [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250)] }]);
  await apply(b, ctx(db));
  const before = JSON.stringify([...db.docs]);
  assert.deepEqual(await apply(structuredClone(b), ctx(db)), { status: "already", changed: 0 });
  assert.equal(JSON.stringify([...db.docs]), before);
  assert.equal(db.commits, 1);
  await assert.rejects(() => apply(batch("2026-01-daily-01", [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 9999)] }]), ctx(db)), (e) => e.code === "reused");
  assert.equal(month(db, "2026-01")[0].amountCents, 1250);
});

test("a transaction sent twice under different batches is stored once", async () => {
  const db = fakeDb();
  await apply(batch("batch-one", [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250)] }]), ctx(db));
  const again = await apply(batch("batch-two", [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250), row("t2", "2026-01-06", 300)] }]), ctx(db));
  assert.equal(again.changed, 1);
  assert.deepEqual(month(db, "2026-01").map((r) => r.id), ["t1", "t2"]);
  const same = await apply(batch("batch-three", [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250)] }]), ctx(db));
  assert.equal(same.changed, 0, "identical content is not rewritten");
  assert.equal(db.docs.get(`users/${UID}/meta/state`).data.version, 2, "and the version is not bumped for nothing");
});

test("an invalid batch writes nothing at all", async () => {
  const db = fakeDb();
  await assert.rejects(() => apply(batch("b-000001", [{ op: "set", collection: "accounts", id: "a", data: { ok: 1 } }, { op: "set", collection: "vault", id: "main", data: { body: "x" } }]), ctx(db)), (e) => e.code === "invalid");
  assert.equal(db.docs.size, 0);
  assert.equal(db.commits, 0);
});

test("a failure part-way leaves nothing behind, and the retry applies it once", async () => {
  const db = fakeDb();
  const b = batch("2026-01-daily-01", [{ op: "set", collection: "accounts", id: "a", data: { n: 1 } }, { op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250)] }]);
  db.failNext(1);
  await assert.rejects(() => apply(b, ctx(db)), (e) => e.code === "network");
  assert.equal(db.docs.size, 0, "all or nothing");
  assert.equal((await apply(b, ctx(db))).status, "applied");
  assert.equal((await apply(b, ctx(db))).status, "already");
  assert.equal(month(db, "2026-01").length, 1);
});

test("a change made by someone else between reading and writing causes a re-read, not a lost update", async () => {
  const db = fakeDb();
  db.put(`users/${UID}/months/2026-01`, { schema: 1, month: "2026-01", rows: [row("t1", "2026-01-05", 1250)] });
  db.before(() => db.put(`users/${UID}/months/2026-01`, { schema: 1, month: "2026-01", rows: [row("t1", "2026-01-05", 1250), row("other", "2026-01-07", 700)] }));
  await apply(batch("batch-mine", [{ op: "rows", month: "2026-01", upsert: [row("t9", "2026-01-09", 900)] }]), ctx(db));
  assert.deepEqual(month(db, "2026-01").map((r) => r.id), ["t1", "other", "t9"], "both changes are kept");
});

test("rollback puts back exactly what a batch replaced, as a recorded batch of its own", async () => {
  const db = fakeDb();
  await apply(batch("batch-base", [{ op: "set", collection: "accounts", id: "a", data: { balanceCents: 100 } }, { op: "set", collection: "deadlines", id: "d", data: { due: "2026-01-20" } }, { op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250), row("t2", "2026-01-06", 300)] }]), ctx(db));
  const snapshot = (paths) => JSON.stringify(paths.map((p) => db.docs.get(`users/${UID}/${p}`)?.data ?? null));
  const paths = ["accounts/a", "accounts/new", "deadlines/d", "months/2026-01", "months/2026-02"];
  const before = snapshot(paths);
  await apply(batch("batch-bad", [{ op: "set", collection: "accounts", id: "a", data: { balanceCents: 999 } }, { op: "set", collection: "accounts", id: "new", data: { balanceCents: 5 } }, { op: "delete", collection: "deadlines", id: "d" }, { op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 7777), row("t3", "2026-01-08", 10)], remove: ["t2"] }, { op: "rows", month: "2026-02", upsert: [row("f1", "2026-02-01", 1)] }]), ctx(db));
  assert.notEqual(snapshot(paths), before);
  const undone = await rollback("batch-bad", ctx(db));
  assert.equal(undone.status, "applied");
  const after = paths.map((p) => db.docs.get(`users/${UID}/${p}`)?.data ?? null);
  assert.deepEqual(after.slice(0, 4), JSON.parse(before).slice(0, 4));
  assert.deepEqual(after[4].rows, [], "the month added by the bad batch is empty again");
  assert.equal(db.docs.get(`users/${UID}/imports/undo-batch-bad`).data.undoes, "batch-bad");
  assert.ok(db.docs.has(`users/${UID}/imports/batch-bad`), "the record of the bad batch stays");
  assert.equal((await rollback("batch-bad", ctx(db))).status, "already", "undoing twice does nothing more");
  await assert.rejects(() => rollback("never-applied", ctx(db)), (e) => e.code === "not_found");
});
