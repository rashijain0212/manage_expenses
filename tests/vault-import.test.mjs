// Reading a reference file into the Vault, with the synthetic archive: the
// file is made by the offline credential vault's own code, then read by
// MoneySpace's. Every value is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cv from "../credential-vault/core.mjs";
import { BUNDLE, openBundle, planBundle, resolveBundle, verifyBundle } from "../src/vaultimport.mjs";
import { checkItem, readItem } from "../src/vaultrecords.mjs";

const ARCHIVE = readFileSync(new URL("./fixtures-archive/synthetic-archive.json", import.meta.url), "utf8");
const PASS = "reference pass 22";
async function made() {
  const { records } = cv.splitArchive(await cv.openFile(ARCHIVE, "Synthetic fixture only 2026!", cv.ARCHIVE));
  const vault = cv.applyImport(cv.emptyVault(), records).vault;
  return { vault, file: await cv.sealFile(cv.BUNDLE, cv.referenceBundle(vault, "2026-12-12"), PASS) };
}
const store = (list, add) => { const ids = new Set(add.map((i) => i.id)); return [...list.filter((i) => !ids.has(i.id)), ...add.map((i) => checkItem(readItem(i)))]; };

test("the two programs agree on the reference file's format", () => assert.equal(BUNDLE, cv.BUNDLE));

test("a reference file opens with its passphrase and holds reference details only", async () => {
  const { file } = await made();
  const { items } = await openBundle(file, PASS);
  assert.deepEqual(items.map((i) => [i.id, i.institution, i.kind, i.country, i.label]), [["m:sample-bank", "Example US Bank", "bank", "US", "Example checking"], ["m:sample-card", "Example US Bank", "card", "US", "Example card"], ["m:sample-in", "Example India Bank", "bank", "IN", "Example savings"]]);
  assert.deepEqual(items[1].fields, { card: "0000000000000000", expiry: "12/30", network: "Visa" });
  assert.ok(!/Invented|cvv|pin|password|Synthetic/i.test(JSON.stringify(items)));
  for (const i of items) checkItem(i);
});

test("a wrong passphrase, an altered file and the wrong kind of file are refused", async () => {
  const { file, vault } = await made();
  await assert.rejects(openBundle(file, PASS + "x"), { code: "wrong" });
  const f = JSON.parse(file);
  await assert.rejects(openBundle(JSON.stringify({ ...f, header: { ...f.header, iterations: 700000 } }), PASS), { code: "wrong" });
  await assert.rejects(openBundle(JSON.stringify({ ...f, header: { ...f.header, iterations: 10 } }), PASS), { code: "format" });
  await assert.rejects(openBundle("{}", PASS), { code: "format" });
  // The archive and the credential vault hold secrets: MoneySpace will not even try to open them.
  await assert.rejects(openBundle(ARCHIVE, "Synthetic fixture only 2026!"), /holds sign-in secrets/);
  await assert.rejects(openBundle(await cv.sealFile(cv.VAULT, vault, "sixteen characters at least"), "sixteen characters at least"), /holds sign-in secrets/);
});

test("first import adds everything; importing again adds nothing; stored records are untouched", async () => {
  const { items } = await openBundle((await made()).file, PASS);
  const own = checkItem(readItem({ id: "x:1", label: "My own record", kind: "other", institution: "Quiet Corner Books", fields: { notes: "kept" }, custom: [] }));
  const first = resolveBundle([own], items);
  assert.deepEqual(first.done, { added: 3, replaced: 0, both: 0, same: 0, kept: 0, skipped: 0, refused: 0 });
  const after = store([own], first.save);
  assert.equal(verifyBundle([own], after, first.save), "");
  assert.equal(after.length, 4);
  const again = resolveBundle(after, items);
  assert.deepEqual([again.save.length, again.done.same], [0, 3]);
  assert.deepEqual(planBundle(after, items).map((p) => p.state), ["same", "same", "same"]);
});

test("a record stored with other details is kept unless the owner says replace, and both can be kept", async () => {
  const { items } = await openBundle((await made()).file, PASS);
  const stored = store([], items).map((i) => (i.id === "m:sample-card" ? { ...i, favorite: true, fields: { ...i.fields, expiry: "01/29" } } : i));
  assert.deepEqual(planBundle(stored, items).map((p) => p.state), ["same", "differs", "same"]);
  const keep = resolveBundle(stored, items);
  assert.deepEqual([keep.save, keep.done.kept], [[], 1]);
  const replace = resolveBundle(stored, items, { "m:sample-card": "replace" });
  assert.deepEqual([replace.save.length, replace.save[0].fields.expiry, replace.save[0].favorite], [1, "12/30", true]);
  const both = resolveBundle(stored, items, { "m:sample-card": "both" });
  assert.equal(both.save[0].id, "m:sample-card~2");
  const after = store(stored, both.save);
  assert.equal(after.find((i) => i.id === "m:sample-card").fields.expiry, "01/29");
  assert.equal(verifyBundle(stored, after, both.save), "");
});

test("the same account stored under another identifier is flagged and skipped unless the owner adds it", async () => {
  const { items } = await openBundle((await made()).file, PASS);
  const hand = checkItem(readItem({ id: "x:9", label: "Checking, typed by hand", kind: "bank", institution: "example us bank", fields: { bankAccount: "000012345678" }, custom: [] }));
  const plan = planBundle([hand], items);
  assert.deepEqual(plan.map((p) => [p.state, p.match]), [["likely", "Checking, typed by hand"], ["new", ""], ["new", ""]]);
  assert.equal(resolveBundle([hand], items).save.length, 2);
  assert.equal(resolveBundle([hand], items, { "m:sample-bank": "add" }).save.length, 3);
});

test("a record the Vault's rules refuse is left out with the reason, and the rest still import", async () => {
  const { items } = await openBundle((await made()).file, PASS);
  const bad = [{ ...items[0], custom: [{ id: "a1", label: "ATM PIN", type: "text", value: "0042" }] }, items[1], { ...items[2], id: items[1].id }];
  const plan = planBundle([], bad);
  assert.deepEqual(plan.map((p) => p.state), ["refused", "new", "refused"]);
  assert.match(plan[0].why, /Nothing was saved|secret|PIN/i);
  assert.equal(resolveBundle([], bad).save.length, 1);
});

test("verification notices a record that changed and a stored record that was disturbed", async () => {
  const { items } = await openBundle((await made()).file, PASS);
  const old = checkItem(readItem({ id: "x:1", label: "Old", kind: "other", institution: "A", fields: { notes: "n" }, custom: [] }));
  const good = store([old], items);
  assert.equal(verifyBundle([old], good, items), "");
  assert.match(verifyBundle([old], good.map((i) => (i.id === "m:sample-in" ? { ...i, fields: { ...i.fields, ifsc: "X" } } : i)), items), /Example savings.*did not read back/);
  assert.match(verifyBundle([old], good.filter((i) => i.id !== "x:1"), items), /Old.*not as it was/);
});
