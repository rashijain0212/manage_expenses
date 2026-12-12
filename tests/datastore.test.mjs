// The finance data file. Invented data only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FORMAT, SCHEMA, StoreError, checkStore, fromSheet, parseStore, regressions, toByKey } from "../src/datastore.mjs";
import { decode } from "../src/schema.mjs";
import { sampleValues } from "../src/sample.mjs";
import { values, TODAY } from "./fixtures.mjs";

const doc = (tables = {}, extra = {}) => ({ format: FORMAT, schema: SCHEMA, revision: 3, updatedAt: "2026-12-11T14:00:00Z", tables: { accounts: [{ Account: "Everyday Checking", Type: "Bank", "Balance USD": 1200.5 }], spending: [], deadlines: [], transfers: [], settings: [], ...tables }, ...extra });
const tx = (id, date, amount) => ({ "Transaction ID": id, Date: date, "Amount USD": amount, Merchant: "Corner Grocer", "Spending status": "Included" });

test("a sheet turned into the file and read back gives exactly the same decoded data", () => {
  for (const source of [sampleValues(TODAY), values()]) {
    const file = JSON.stringify(fromSheet(source, { updatedAt: "2026-12-11T00:00:00Z" }));
    const back = toByKey(parseStore(file)).byKey;
    assert.deepEqual(decode(back), decode(source));
  }
});

test("migration keeps every record: counts per table match the sheet", () => {
  const source = sampleValues(TODAY), made = fromSheet(source);
  for (const [key, rows] of Object.entries(source)) {
    if (key === "benefitsFormatted" || !rows.length) continue;
    assert.equal(made.tables[key].length, rows.slice(1).filter((r) => r.some((c) => String(c ?? "").trim() !== "")).length, key);
  }
});

test("a percentage cell is stored as the number a person reads", () => {
  const made = fromSheet({ benefits: [["Card", "Rate", "Unit"], ["Birch Card", 0.05, "Cashback %"], ["Cedar Card", 3, "Multiplier"]], benefitsFormatted: [["Card", "Rate", "Unit"], ["Birch Card", "5%", "Cashback %"], ["Cedar Card", "3", "Multiplier"]] });
  assert.deepEqual(made.tables.benefits.map((r) => r.Rate), [5, 3]);
  const back = toByKey({ ...doc(), tables: { ...doc().tables, benefits: made.tables.benefits } }).byKey;
  assert.deepEqual(back.benefitsFormatted.slice(1).map((r) => r[1]), ["5", "3"], "no percent sign, so the reader does not scale it again");
});

test("records are matched by field name, so column order and missing fields do not matter", () => {
  const a = doc({ transactions: [tx("t1", "2026-12-01", 12.5), { Merchant: "Night Owl Cafe", "Amount USD": 4, Date: "2026-12-02", "Transaction ID": "t2", "Spending status": "Included", Note: "extra field" }, { "Transaction ID": "t3", Date: "2026-12-03", "Amount USD": 1 }] });
  const rows = toByKey(a).byKey.transactions;
  assert.deepEqual(rows[0], ["Transaction ID", "Date", "Amount USD", "Merchant", "Spending status", "Note"]);
  assert.deepEqual(rows[2], ["t2", "2026-12-02", 4, "Night Owl Cafe", "Included", "extra field"]);
  assert.deepEqual(rows[3], ["t3", "2026-12-03", 1, "", "", ""], "a missing field is blank, never zero");
});

test("corrupt, cut-off, empty or foreign content is refused with the reason", () => {
  const good = JSON.stringify(doc());
  assert.throws(() => parseStore(""), (e) => e instanceof StoreError && e.code === "empty");
  assert.throws(() => parseStore("   "), (e) => e.code === "empty");
  assert.throws(() => parseStore(good.slice(0, good.length - 20)), (e) => e.code === "corrupt" && /cut off/.test(e.message));
  assert.throws(() => parseStore("<html>Sign in</html>"), (e) => e.code === "corrupt");
  assert.throws(() => parseStore("[]"), (e) => e.code === "invalid");
  assert.throws(() => parseStore('{"backup":"moneyspace-vault"}'), (e) => e.code === "invalid");
  assert.doesNotThrow(() => parseStore(good));
});

test("each malformed part is named", () => {
  const cases = [
    [{ ...doc(), format: "other" }, /format must be/],
    [{ ...doc(), schema: 2 }, /schema 2 is not supported/],
    [{ ...doc(), revision: 0 }, /revision/],
    [{ ...doc(), revision: 1.5 }, /revision/],
    [{ ...doc(), updatedAt: "yesterday" }, /updatedAt/],
    [{ ...doc(), tables: null }, /tables is missing/],
    [doc({ accounts: undefined }), /Table "accounts" is missing/],
    [doc({ vault: [] }), /"vault" is not a MoneySpace table/],
    [doc({ transactions: "none" }), /must be a list/],
    [doc({ transactions: [["2026-12-01", 5]] }), /not an object/],
    [doc({ transactions: [{ Date: "2026-12-01", "Amount USD": { cents: 5 } }] }), /must be text, a number/],
    [doc({ transactions: [{ Date: "2026-12-01", "Amount USD": Infinity }] }), /must be text, a number/],
  ];
  for (const [d, reason] of cases) assert.match(checkStore(d).join(" "), reason);
  assert.deepEqual(checkStore(doc()), []);
});

test("a newer copy that lost history is flagged before it replaces the last good one", () => {
  const before = doc({ transactions: [tx("a", "2026-10-03", 5), tx("b", "2026-10-09", 6), tx("c", "2026-11-02", 7), tx("d", "2026-12-01", 8), tx("e", "2026-12-05", 9)] });
  const next = (list, extra = {}) => doc({ transactions: list }, { revision: 4, ...extra });
  assert.deepEqual(regressions(null, before, TODAY), []);
  assert.deepEqual(regressions(before, next([...before.tables.transactions, tx("f", "2026-12-10", 1)]), TODAY), [], "a normal refresh adds records");
  assert.deepEqual(regressions(before, next(before.tables.transactions.filter((r) => r["Transaction ID"] !== "e")), TODAY), [], "the month in progress may be corrected");
  assert.match(regressions(before, next(before.tables.transactions.filter((r) => r["Transaction ID"] !== "a")), TODAY).join(" "), /2026-10 had 2 transactions and now has 1/);
  assert.match(regressions(before, next(before.tables.transactions.slice(3)), TODAY).join(" "), /2026-10 had 2.*now has 0.*2026-11 had 1/s);
  assert.match(regressions(before, next(before.tables.transactions, { revision: 2 }), TODAY).join(" "), /went back from revision 3 to 2/);
  assert.match(regressions(before, { ...next(before.tables.transactions), tables: { ...before.tables, accounts: [] } }, TODAY).join(" "), /"accounts" was emptied/);
});

test("the fingerprint changes with the revision, so the app reloads only when the file changed", () => {
  assert.equal(toByKey(doc()).fingerprint, toByKey(doc()).fingerprint);
  assert.notEqual(toByKey(doc()).fingerprint, toByKey({ ...doc(), revision: 4 }).fingerprint);
});

test("a large history stays readable: 20,000 transactions", () => {
  const many = Array.from({ length: 20_000 }, (_, i) => tx(`t${i}`, `20${String(10 + (i % 17)).padStart(2, "0")}-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, (i % 500) + 0.25));
  const text = JSON.stringify(doc({ transactions: many }));
  const started = Date.now();
  const model = decode(toByKey(parseStore(text)).byKey);
  assert.equal(model.transactions.length, 20_000);
  assert.ok(Date.now() - started < 5000, `read in ${Date.now() - started} ms`);
  assert.ok(text.length < 4_000_000, `${text.length} bytes`);
});

test("a small file cannot describe a table too wide to hold in memory", () => {
  const wide = Array.from({ length: 60 }, (_, r) => Object.fromEntries(Array.from({ length: 80 }, (_, c) => [`k${r}_${c}`, 1])));
  const crafted = doc({ transactions: [...wide, ...Array.from({ length: 40_000 }, () => ({}))] });
  const started = Date.now();
  assert.match(checkStore(crafted).join(" "), /too many different fields/);
  assert.throws(() => parseStore(JSON.stringify(crafted)), (e) => e.code === "invalid");
  assert.ok(Date.now() - started < 3000);
  assert.match(checkStore(doc({ transactions: [{ ["n".repeat(81)]: 1 }] })).join(" "), /field name is too long/);
  assert.deepEqual(checkStore(doc({ transactions: [Object.fromEntries(Array.from({ length: 80 }, (_, c) => [`c${c}`, c]))] })), []);
  // Names that exist on every object are data here, nothing more.
  const odd = toByKey(doc({ transactions: [{ constructor: "a", toString: "b", Date: "2026-12-01" }, { Date: "2026-12-02" }] })).byKey.transactions;
  assert.deepEqual(odd, [["constructor", "toString", "Date"], ["a", "b", "2026-12-01"], ["", "", "2026-12-02"]]);
});
