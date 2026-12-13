// Finance data in Drive: locating, loading, moving and manual records. Invented data only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDrive } from "./fakedrive.mjs";
import { compareSources, compareWithDrive, MANUAL_FILE, addManual, emptyManual, loadData, locate, mergeManual, migrate, parseManual, preview } from "../src/drivedata.mjs";
import { FINANCE_FILE, fromSheet, parseStore, toByKey } from "../src/datastore.mjs";
import { decode } from "../src/schema.mjs";
import { sampleValues } from "../src/sample.mjs";

const TODAY = "2026-12-11";
const sheet = () => sampleValues(TODAY);
const at = () => "2026-12-11T10:00:00Z";
const setup = async () => { const drive = fakeDrive(); const made = await migrate("t", sheet(), { fetchImpl: drive.fetchImpl, now: at }); return { drive, made, where: await locate("t", drive.fetchImpl) }; };
const edit = (drive, id, change) => { const f = drive.files.get(id); const doc = JSON.parse(f.text); change(doc); f.text = JSON.stringify(doc); };
const manualTx = (id, amount = 9.5) => ({ id, table: "transactions", data: { Date: "2026-12-09", "Amount USD": amount, Merchant: "Hand Entered Shop", "Spending status": "Included", Account: "Everyday Checking" } });

test("preview: same counts on both sides and identical data, without touching Drive", () => {
  const p = preview(sheet(), { now: at });
  assert.ok(p.rows.length >= 5);
  assert.ok(p.rows.every((r) => r.sheet === r.file), JSON.stringify(p.rows));
  assert.equal(p.identical, true);
  assert.ok(p.bytes > 1000);
});

test("preview: filled cells with no heading of their own are named, and stop the move before Drive is touched", async () => {
  const odd = sheet(); odd.accounts = odd.accounts.map((r, i) => [...r, i === 0 ? "" : i === 1 ? "stray" : ""]);
  const p = preview(odd, { now: at });
  assert.equal(p.identical, false);
  assert.deepEqual(p.lost, [{ tab: "Accounts", column: odd.accounts[0].length, heading: "", cells: 1 }]);
  const drive = fakeDrive();
  await assert.rejects(migrate("t", odd, { fetchImpl: drive.fetchImpl, now: at }), (e) => e.code === "differs");
  assert.equal(drive.files.size, 0);
  assert.deepEqual(preview(sheet(), { now: at }).lost, []);
});

test("hand-entered records are merged without losing the header rows", () => {
  const doc = fromSheet(sheet(), { updatedAt: at() }), id = { id: "m-1", table: "transactions", addedAt: at(), data: { Date: "2026-12-10", "Amount USD": 4, Merchant: "Corner Grocer" } };
  const merged = mergeManual(doc, { records: [id] });
  assert.equal(merged.added, 1); assert.deepEqual(merged.doc.columns, doc.columns);
  assert.deepEqual(toByKey(merged.doc).byKey.transactions[0].slice(0, doc.columns.transactions.length), doc.columns.transactions);
});

test("move: creates finance.json and manual.json once, private, and the app then reads the same data", async () => {
  const { drive, made, where } = await setup();
  assert.deepEqual([...drive.files.values()].map((f) => f.name).sort(), ["MoneySpace", FINANCE_FILE, MANUAL_FILE].sort());
  assert.deepEqual([where.financeId, where.manualId], [made.financeId, made.manualId]);
  assert.equal(made.private, true);
  assert.equal(made.account, "owner@example.test");
  assert.ok(drive.calls.every((c) => !/permissions/.test(c.url)), "no sharing permission is added");
  assert.ok(drive.calls.every((c) => !/spreadsheets/.test(c.url)), "the spreadsheet is not written or read by the move");
  const loaded = await loadData("t", where, null, { today: TODAY, fetchImpl: drive.fetchImpl });
  assert.deepEqual(decode(loaded.byKey), decode(sheet()));
  assert.deepEqual([loaded.info.revision, loaded.info.manual], [1, 0]);
});

test("move: never replaces a finance file that exists", async () => {
  const { drive, made } = await setup();
  const before = drive.files.get(made.financeId).text;
  await assert.rejects(() => migrate("t", sheet(), { fetchImpl: drive.fetchImpl }), (e) => e.code === "exists");
  assert.equal(drive.files.get(made.financeId).text, before);
  assert.equal(drive.files.size, 3);
});

test("load: unchanged files are not downloaded again; a refresh is picked up", async () => {
  const { drive, where } = await setup();
  const first = await loadData("t", where, null, { today: TODAY, fetchImpl: drive.fetchImpl });
  const n = drive.calls.length;
  const second = await loadData("t", where, first, { today: TODAY, fetchImpl: drive.fetchImpl });
  assert.equal(second, first);
  assert.ok(drive.calls.slice(n).every((c) => !/alt=media/.test(c.url)), "only the two small metadata requests");
  assert.equal(drive.calls.length - n, 2);
  edit(drive, where.financeId, (d) => { d.revision = 2; d.source = "Daily refresh"; d.tables.transactions.push({ "Transaction ID": "new-1", Date: "2026-12-10", "Amount USD": 3, Merchant: "Test Kiosk", "Spending status": "Included" }); });
  const third = await loadData("t", where, first, { today: TODAY, fetchImpl: drive.fetchImpl });
  assert.notEqual(third.stamp, first.stamp);
  assert.deepEqual([third.info.revision, third.info.source], [2, "Daily refresh"]);
  assert.equal(decode(third.byKey).transactions.length, decode(first.byKey).transactions.length + 1);
});

test("load: a refresh that lost history, or a damaged or binned file, is refused and the last good copy stays", async () => {
  const { drive, where } = await setup();
  const good = await loadData("t", where, null, { today: TODAY, fetchImpl: drive.fetchImpl });
  const text = drive.files.get(where.financeId).text;
  const oldMonth = JSON.parse(text).tables.transactions.map((r) => String(r.Date).slice(0, 7)).filter((m) => m < "2026-12").sort()[0];
  assert.ok(oldMonth, "the sample has a finished month");
  edit(drive, where.financeId, (d) => { d.revision = 2; d.tables.transactions = d.tables.transactions.filter((r) => !String(r.Date).startsWith(oldMonth)); });
  await assert.rejects(() => loadData("t", where, good, { today: TODAY, fetchImpl: drive.fetchImpl }), (e) => e.code === "regressed" && e.message.includes(oldMonth));
  for (const bad of [text.slice(0, 500), "", "<html>", '{"format":"moneyspace-finance"}']) {
    drive.files.get(where.financeId).text = bad;
    await assert.rejects(() => loadData("t", where, good, { today: TODAY, fetchImpl: drive.fetchImpl }), (e) => ["corrupt", "empty", "invalid"].includes(e.code), bad.slice(0, 10));
  }
  drive.files.get(where.financeId).text = text;
  drive.files.get(where.financeId).trashed = true;
  await assert.rejects(() => loadData("t", where, good, { today: TODAY, fetchImpl: drive.fetchImpl }), (e) => e.code === "trashed");
  drive.files.get(where.financeId).trashed = false;
  drive.files.delete(where.financeId);
  await assert.rejects(() => loadData("t", where, good, { today: TODAY, fetchImpl: drive.fetchImpl }), (e) => e.code === "not_found");
  await assert.rejects(() => loadData("t", { financeId: "" }, null, {}), (e) => e.code === "missing");
});

test("manual records: saved once, shown with the finance data, and untouched by a refresh", async () => {
  const { drive, where } = await setup();
  const opts = { fetchImpl: drive.fetchImpl, now: at };
  const base = await loadData("t", where, null, { today: TODAY, fetchImpl: drive.fetchImpl });
  assert.deepEqual(await addManual("t", where.manualId, [manualTx("m-1"), manualTx("m-2", 4)], opts), { added: 2, total: 2, revision: 2 });
  assert.deepEqual(await addManual("t", where.manualId, [manualTx("m-1"), manualTx("m-3", 1)], opts), { added: 1, total: 3, revision: 3 }, "the same record is not stored twice");
  assert.deepEqual(await addManual("t", where.manualId, [manualTx("m-1")], opts), { added: 0, total: 3, revision: 3 }, "nothing new: nothing written");
  const withManual = await loadData("t", where, base, { today: TODAY, fetchImpl: drive.fetchImpl });
  const n = decode(base.byKey).transactions.length;
  assert.equal(decode(withManual.byKey).transactions.length, n + 3);
  assert.deepEqual([withManual.info.manual, withManual.info.manualShown], [3, 3]);
  // The refresh replaces finance.json whole. It does not know about manual records.
  const manualBefore = drive.files.get(where.manualId).text;
  edit(drive, where.financeId, (d) => { d.revision = 2; d.tables.transactions.push({ "Transaction ID": "m-2", Date: "2026-12-09", "Amount USD": 4, Merchant: "Hand Entered Shop", "Spending status": "Included" }); });
  const after = await loadData("t", where, withManual, { today: TODAY, fetchImpl: drive.fetchImpl });
  assert.equal(drive.files.get(where.manualId).text, manualBefore, "manual.json is not touched by a refresh");
  assert.equal(decode(after.byKey).transactions.length, n + 3, "the bank's copy of m-2 replaces the hand-entered one: no duplicate");
  assert.equal(after.info.manualShown, 2);
  // finance.json was never written by adding manual records.
  assert.ok(drive.calls.filter((c) => c.method === "PATCH").every((c) => c.url.includes(where.manualId)));
});

test("manual records: a malformed file is refused and never overwritten", async () => {
  const { drive, where } = await setup();
  const good = JSON.stringify(emptyManual(at()));
  for (const bad of ["", "{", "[]", '{"format":"moneyspace-finance"}', JSON.stringify({ ...emptyManual(at()), schema: 2 }), JSON.stringify({ ...emptyManual(at()), records: [{ id: "x", table: "vault", data: {} }] }), JSON.stringify({ ...emptyManual(at()), records: [{ id: "", table: "transactions", data: {} }] }), JSON.stringify({ ...emptyManual(at()), records: [{ id: "x", table: "transactions", data: { a: { b: 1 } } }] })]) {
    assert.throws(() => parseManual(bad), (e) => ["empty", "corrupt", "invalid"].includes(e.code), bad.slice(0, 30));
    drive.files.get(where.manualId).text = bad;
    await assert.rejects(() => addManual("t", where.manualId, [manualTx("m-9")], { fetchImpl: drive.fetchImpl }));
    assert.equal(drive.files.get(where.manualId).text, bad);
    await assert.rejects(() => loadData("t", where, null, { today: TODAY, fetchImpl: drive.fetchImpl }));
  }
  assert.doesNotThrow(() => parseManual(good));
  assert.deepEqual(mergeManual(parseStore(drive.files.get(where.financeId).text), parseManual(good)).added, 0);
});

test("locate: two finance files are reported, neither is chosen; an empty Drive finds nothing", async () => {
  const empty = fakeDrive();
  assert.deepEqual(await locate("t", empty.fetchImpl), { folderId: "", financeId: "", manualId: "" });
  const { drive, where } = await setup();
  drive.files.set("second_finance_file_id", { ...drive.files.get(where.financeId), id: "second_finance_file_id" });
  await assert.rejects(() => locate("t", drive.fetchImpl), (e) => e.code === "several");
});

test("manual records: built-in names are not tables, and oversized files are refused before download", async () => {
  const { drive, where } = await setup();
  for (const table of ["constructor", "toString", "__proto__", "accounts"]) assert.throws(() => parseManual(JSON.stringify({ ...emptyManual(at()), records: [{ id: "x", table, data: {} }] })), (e) => e.code === "invalid", table);
  assert.throws(() => parseManual(JSON.stringify({ ...emptyManual(at()), records: [{ id: "x", table: "transactions", data: Object.fromEntries(Array.from({ length: 81 }, (_, i) => [`f${i}`, 1])) }] })), (e) => e.code === "invalid");
  assert.deepEqual(await addManual("t", where.manualId, [{ id: "x", table: "constructor", data: {} }], { fetchImpl: drive.fetchImpl }), { added: 0, total: 0, revision: 1 });
  const big = { ...drive, fetchImpl: async (u, init) => { const r = await drive.fetchImpl(u, init); if (String(u).includes("alt=media") || !String(u).includes(where.financeId)) return r; const body = await r.json(); return new Response(JSON.stringify({ ...body, size: "50000000" }), { status: 200 }); } };
  const n = drive.calls.length;
  await assert.rejects(() => loadData("t", where, null, { today: TODAY, fetchImpl: big.fetchImpl }), (e) => e.code === "invalid" && /larger than it should be/.test(e.message));
  assert.ok(drive.calls.slice(n).every((c) => !/alt=media/.test(c.url)), "nothing was downloaded");
});

test("compare: identical after the move; each kind of drift is counted and named, without amounts", async () => {
  const { drive, where } = await setup();
  const same = await compareWithDrive("t", sheet(), { fetchImpl: drive.fetchImpl });
  assert.equal(same.same, true, JSON.stringify(same.rows.filter((r) => !r.same)));
  assert.ok(same.rows.find((r) => r.name === "Transactions").sheet > 0);
  assert.deepEqual([same.revision, same.account], [1, "owner@example.test"]);
  // The refresh wrote one more transaction to Drive than to the sheet.
  edit(drive, where.financeId, (d) => { d.revision = 2; d.tables.transactions.push({ ...d.tables.transactions[0], "Transaction ID": "only-in-drive", Merchant: "Drift Test Shop", Description: "Drift Test Shop" }); });
  const extra = await compareWithDrive("t", sheet(), { fetchImpl: drive.fetchImpl });
  const tx = extra.rows.find((r) => r.name === "Transactions");
  assert.equal(extra.same, false);
  assert.deepEqual([tx.same, tx.drive - tx.sheet, tx.onlyDrive, tx.onlySheet], [false, 1, 1, 0]);
  assert.ok(tx.examples.some((e) => /Drift Test Shop/.test(e)));
  assert.ok(!JSON.stringify(extra).match(/"amount"|"balance"/), "no amounts in the result");
  // A balance that differs: same count, one record differs on each side, the total differs.
  const { drive: d2, where: w2 } = await setup();
  edit(d2, w2.financeId, (d) => { const key = Object.keys(d.tables.accounts[0]).find((k) => /balance/i.test(k)); d.tables.accounts[0][key] = Number(d.tables.accounts[0][key]) + 1; });
  const bal = await compareWithDrive("t", sheet(), { fetchImpl: d2.fetchImpl });
  const acc = bal.rows.find((r) => r.name === "Accounts and balances");
  assert.deepEqual([acc.same, acc.sheet === acc.drive, acc.onlySheet, acc.onlyDrive], [false, true, 1, 1]);
  assert.equal(bal.totals.find((t) => t.name === "Total of all balances").same, false);
  // Hand-entered records are not counted as a difference.
  const { drive: d3, where: w3 } = await setup();
  await addManual("t", w3.manualId, [manualTx("m-1")], { fetchImpl: d3.fetchImpl });
  assert.equal((await compareWithDrive("t", sheet(), { fetchImpl: d3.fetchImpl })).same, true);
  assert.equal(compareSources(sheet(), sheet()).same, true);
  await assert.rejects(() => compareWithDrive("t", sheet(), { fetchImpl: fakeDrive().fetchImpl }), (e) => e.code === "missing");
});
