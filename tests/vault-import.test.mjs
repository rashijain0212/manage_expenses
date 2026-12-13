// Reading a reference file into the Vault, with the synthetic archive: the
// file is made by the offline credential vault's own code, then read by
// MoneySpace's. Every value is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cv from "../credential-vault/core.mjs";
import { BUNDLE, openBundle, planBundle, resolveBundle, verifyBundle } from "../src/vaultimport.mjs";
import { CATALOG, checkItem, fieldLabel, isMasked, readItem } from "../src/vaultrecords.mjs";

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

const rec = (id, fields, more = {}) => checkItem(readItem({ id, label: id, kind: "bank", institution: "Meridian Bank", country: "US", owner: "Me", fields, custom: [], ...more }));

test("verification covers the whole record: identifier, linked account, favourite, owner, added fields and the save time of untouched records", () => {
  const old = { ...rec("x:1", { bankAccount: "0001" }, { account: "acct-7", favorite: true }), updated: "2026-01-01T00:00:00Z" };
  const add = rec("m:new", { bankAccount: "0002" }, { owner: "Partner", custom: [{ id: "c0", label: "Locker", type: "text", value: "B-12" }] });
  const after = [old, { ...add, updated: "2026-12-12T00:00:00Z" }];
  assert.equal(verifyBundle([old], after, [add]), "");
  const swap = (id, change) => after.map((i) => (i.id === id ? { ...i, ...change } : i));
  assert.match(verifyBundle([old], swap("x:1", { favorite: false }), [add]), /x:1.*not as it was/);
  assert.match(verifyBundle([old], swap("x:1", { account: "" }), [add]), /x:1.*not as it was/);
  assert.match(verifyBundle([old], swap("x:1", { updated: "2026-12-12T00:00:00Z" }), [add]), /x:1.*not as it was/);
  assert.match(verifyBundle([old], swap("m:new", { owner: "Me" }), [add]), /m:new.*did not read back/);
  assert.match(verifyBundle([old], swap("m:new", { account: "acct-9" }), [add]), /m:new.*did not read back/);
  assert.match(verifyBundle([old], swap("m:new", { favorite: true }), [add]), /m:new.*did not read back/);
  assert.match(verifyBundle([old], swap("m:new", { custom: [{ id: "c9", label: "Locker", type: "text", value: "B-12" }] }), [add]), /m:new.*did not read back/);
  assert.match(verifyBundle([old], [...after, { ...add }], [add]), /share an identifier/);
  assert.match(verifyBundle([old], [...after, rec("stray", { bankAccount: "9" })], [add]), /different number/);
});

test("replacing a stored record keeps its favourite mark and its linked account", () => {
  const old = rec("m:a", { bankAccount: "0001" }, { account: "acct-7", favorite: true });
  const { save } = resolveBundle([old], [rec("m:a", { bankAccount: "0002" })], { "m:a": "replace" });
  assert.deepEqual([save[0].favorite, save[0].account, save[0].fields.bankAccount], [true, "acct-7", "0002"]);
});

test("likely duplicates are found whatever the spacing or hyphens, and no stored value is rewritten", () => {
  const stored = [rec("x:1", { card: "4000 0000 0000 0002" }), rec("x:2", { bankAccount: "00-12.34 56" }), rec("x:3", { bankAccount: "123456" })];
  const frozen = JSON.stringify(stored);
  const incoming = [rec("m:a", { card: "4000-0000-0000-0002" }), rec("m:b", { bankAccount: "00123456" }), rec("m:c", { bankAccount: "0123456" }), rec("m:d", { virtualCard: "4000000000000002" })];
  const plan = planBundle(stored, incoming);
  assert.deepEqual(plan.map((p) => p.state), ["likely", "likely", "new", "likely"]);
  assert.equal(plan[1].match, "x:2");
  assert.equal(JSON.stringify(stored), frozen);
  // Leading zeros are part of the number: 0123456 is neither 123456 nor 00123456.
  const { save } = resolveBundle(stored, incoming, { "m:a": "add" });
  assert.deepEqual(save.map((i) => [i.id, i.fields.card ?? i.fields.bankAccount]), [["m:a", "4000-0000-0000-0002"], ["m:c", "0123456"]]);
  // The same identifier with other spacing is not "the same": the owner chooses, and the stored spelling stays by default.
  assert.equal(planBundle(stored, [rec("x:1", { card: "4000000000000002" })])[0].state, "differs");
  assert.equal(resolveBundle(stored, [rec("x:1", { card: "4000000000000002" })]).save.length, 0);
});

test("a copy kept alongside never takes an identifier another incoming record has", () => {
  const stored = [rec("m:x", { bankAccount: "1" })];
  for (const incoming of [[rec("m:x", { bankAccount: "2" }), rec("m:x~2", { bankAccount: "3" })], [rec("m:x~2", { bankAccount: "3" }), rec("m:x", { bankAccount: "2" })]]) {
    const { save } = resolveBundle(stored, incoming, { "m:x": "both" });
    assert.deepEqual(save.map((i) => i.id).sort(), ["m:x~2", "m:x~3"]);
    assert.equal(save.find((i) => i.id === "m:x~3").fields.bankAccount, "2");
    assert.equal(verifyBundle(stored, store(stored, save), save), "");
  }
});

test("hostile detail names in the reference Vault are stored as plain names, refused, or treated as secrets, never mistaken for a known detail", () => {
  assert.equal(Object.getPrototypeOf(CATALOG), null);
  for (const name of ["constructor", "toString", "hasOwnProperty", "valueOf", "prototype", "__defineGetter__"]) {
    assert.equal(CATALOG[name], undefined);
    assert.equal(fieldLabel(name), name);
    assert.equal(isMasked(name), true);
    const kept = rec("h:1", { [name]: "0042 " });
    assert.ok(Object.hasOwn(kept.fields, name));
    assert.equal(kept.fields[name], "0042 ");
  }
  // "__proto__" as a detail name would vanish on assignment: it is refused aloud, never dropped.
  const raw = JSON.parse('{"id":"h:2","label":"L","kind":"bank","institution":"Meridian Bank","fields":{"__proto__":"x","bankAccount":"1"},"custom":[]}');
  assert.ok(Object.hasOwn(readItem(raw).fields, "__proto__"));
  assert.throws(() => checkItem(raw), /__proto__/);
  assert.equal(planBundle([], [readItem(raw)])[0].state, "refused");
  assert.equal(Object.prototype.x, undefined);
  for (const name of ["card_pin", "CVV", "netbankingPassword", "recovery-codes", "securityAnswer", "OTP"]) assert.throws(() => rec("h:3", { [name]: "1" }), /secret/);
  for (const label of ["Card PIN", "pass word", "Security answer"]) assert.throws(() => rec("h:4", {}, { custom: [{ id: "c0", label, type: "text", value: "1" }] }), /secret/);
  // A number field that only exists on the prototype is never read as an account number.
  assert.equal(planBundle([rec("s:1", { bankAccount: "1" })], [rec("m:1", { constructor: "1" })])[0].state, "new");
});

test("bank codes are masked until revealed, like routing numbers", () => {
  for (const k of ["routing", "achRouting", "wireRouting", "ifsc", "micr", "swift", "iban"]) assert.equal(isMasked(k), true, k);
});
