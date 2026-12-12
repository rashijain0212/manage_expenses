// The Drive connection test. Invented data only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDrive } from "./fakedrive.mjs";
import { TEST_FILE, TEST_FOLDER, openTest, writeTest } from "../src/drivetest.mjs";
import { parseStore } from "../src/datastore.mjs";

const at = (() => { let n = 0; return () => `2026-12-11T10:00:${String(n++).padStart(2, "0")}Z`; })();
const opts = (drive) => ({ fetchImpl: drive.fetchImpl, now: at });

test("first use creates one private test file in its own folder; later sessions find the same file", async () => {
  const drive = fakeDrive();
  const first = await openTest("t", opts(drive));
  assert.equal(first.created, true);
  assert.equal(first.revision, 1);
  assert.equal(first.private, true);
  assert.deepEqual([first.account, first.owned, first.inFolder], ["owner@example.test", true, true], "the account the file belongs to is reported");
  assert.deepEqual([...drive.files.values()].map((f) => f.name).sort(), [TEST_FOLDER, TEST_FILE].sort());
  assert.equal(first.folderId, [...drive.files.values()].find((f) => f.name === TEST_FOLDER).id);
  // A new session: nothing remembered, same Drive.
  const second = await openTest("t2", opts(drive));
  assert.equal(second.created, false);
  assert.equal(second.fileId, first.fileId);
  assert.equal(drive.files.size, 2, "nothing new was created");
  assert.ok(drive.calls.every((c) => !/permissions/.test(c.url)), "no sharing permission is added");
  assert.ok(drive.calls.every((c) => /googleapis\.com\/(upload\/)?drive\/v3\/(files|about)/.test(c.url)));
});

test("a write keeps the file ID, raises the revision by one and is read back", async () => {
  const drive = fakeDrive();
  const { fileId } = await openTest("t", opts(drive));
  const a = await writeTest("t", fileId, opts(drive));
  assert.deepEqual([a.fileId, a.was, a.revision, a.records, a.written], [fileId, 1, 2, 2, true]);
  const b = await writeTest("t", fileId, opts(drive));
  assert.deepEqual([b.revision, b.records, b.ids.at(-1)], [3, 3, "app-3"]);
  assert.equal(drive.files.size, 2);
  assert.doesNotThrow(() => parseStore(drive.files.get(fileId).text));
});

test("a change made elsewhere is seen, and the app's next write keeps it", async () => {
  const drive = fakeDrive();
  const { fileId } = await openTest("t", opts(drive));
  // The refresh replaces the content under the same ID.
  const doc = JSON.parse(drive.files.get(fileId).text);
  doc.revision = 2; doc.source = "ChatGPT"; doc.updatedAt = "2026-12-11T11:00:00Z";
  doc.tables.transactions.push({ "Transaction ID": "gpt-2", Date: "2026-12-03", "Amount USD": 7, Merchant: "Test Bakery", "Spending status": "Included" });
  drive.files.get(fileId).text = JSON.stringify(doc);
  const seen = await openTest("t", opts(drive));
  assert.deepEqual([seen.revision, seen.source, seen.records, seen.ids.at(-1)], [2, "ChatGPT", 2, "gpt-2"]);
  const after = await writeTest("t", fileId, opts(drive));
  assert.deepEqual(after.ids, ["app-1", "gpt-2", "app-3"]);
});

test("a damaged, missing, shared or duplicated test file is reported and never overwritten", async () => {
  const drive = fakeDrive();
  const { fileId } = await openTest("t", opts(drive));
  const good = drive.files.get(fileId).text;
  for (const text of [good.slice(0, 80), "", "{}", '{"format":"moneyspace-finance","schema":9}']) {
    drive.files.get(fileId).text = text;
    await assert.rejects(() => openTest("t", opts(drive)), (e) => ["corrupt", "empty", "invalid"].includes(e.code));
    await assert.rejects(() => writeTest("t", fileId, opts(drive)), (e) => ["corrupt", "empty", "invalid"].includes(e.code));
    assert.equal(drive.files.get(fileId).text, text);
  }
  drive.files.get(fileId).text = good;
  drive.files.get(fileId).shared = true;
  assert.equal((await openTest("t", opts(drive))).private, false);
  const copy = { ...drive.files.get(fileId), id: "another_test_file_id" }; drive.files.set(copy.id, copy);
  await assert.rejects(() => openTest("t", opts(drive)), (e) => e.code === "several");
  drive.files.delete(copy.id); drive.files.delete(fileId);
  await assert.rejects(() => writeTest("t", fileId, opts(drive)), (e) => e.code === "not_found");
});

test("the test only ever writes its own test file, never a real finance file moved into its place", async () => {
  const drive = fakeDrive();
  const { fileId } = await openTest("t", opts(drive));
  const doc = JSON.parse(drive.files.get(fileId).text);
  doc.tables.accounts = [{ Account: "Everyday Checking", Type: "Bank", "Balance USD": 10 }];
  const real = JSON.stringify(doc); drive.files.get(fileId).text = real;
  await assert.rejects(() => writeTest("t", fileId, opts(drive)), (e) => e.code === "not_test");
  assert.equal(drive.files.get(fileId).text, real);
});
