// Vault records: kinds, institutions, lossless reading, strict saving and
// the move to version 2. Every value is invented.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createVault } from "../src/vault.mjs";
import { memoryStorage } from "../src/vaultstore.mjs";
import { deriveKey, fromRows, newSettings, seal, toRows } from "../src/vaultcrypto.mjs";
import { CATALOG, KINDS, MAX_ITEMS, checkItem, fitsEarlierRelease, namesSecret, readItem, safeLink, searchText, sectionsFor } from "../src/vaultrecords.mjs";

const PASS = "plum kettle orbit seven lanterns";
const fresh = async (storage = memoryStorage()) => { const v = createVault({ now: () => "2026-01-01T00:00:00.000Z" }); v.attach(storage); await v.load(); await v.create(PASS); return { v, storage }; };
const reopen = async (storage) => { const v = createVault(); v.attach(storage); await v.load(); await v.unlock(PASS); return v; };
const version = (storage) => fromRows(storage.peek()).header.v;
const old = (id = "a:acct-1") => ({ id, account: id.slice(2), label: "", fields: { card: "4111 1111 1111 1111", bankAccount: "000123456789", routing: "110000000", expiry: "12/30", notes: "Opened at the harbour branch" } });
const bank = (extra = {}) => ({ id: "x:1", label: "Everyday savings", kind: "bank", institution: "Meridian Bank", country: "IN", owner: "Me", fields: { holder: "Sample User", bankAccount: "000012345678", ifsc: "MERI0000123", customerId: "00098765" }, ...extra });

test("a vault made by the earlier release opens unchanged and stays at version 1 until a new kind of record is saved", async () => {
  // Written exactly as release 33 wrote it: version 1, items with the six original details.
  const storage = memoryStorage(), settings = newSettings(), key = await deriveKey(PASS, settings);
  await storage.write(toRows(await seal(key, settings, { items: [{ ...old(), updated: "2026-11-01T00:00:00.000Z" }] }, 4)));
  const v = await reopen(storage);
  assert.deepEqual(v.items[0].fields, old().fields);
  assert.equal(v.items[0].updated, "2026-11-01T00:00:00.000Z");
  // Editing an old record in the old shape keeps the vault readable by the earlier release.
  await v.put({ ...old(), fields: { ...old().fields, expiry: "01/31" } });
  assert.equal(version(storage), 1);
  // The first record that release could not read whole moves the vault to version 2.
  await v.put(bank());
  assert.equal(version(storage), 2);
  const again = await reopen(storage);
  assert.deepEqual(again.items.map((i) => i.id).sort(), ["a:acct-1", "x:1"]);
  assert.deepEqual(again.items.find((i) => i.id === "a:acct-1").fields, { ...old().fields, expiry: "01/31" });
  // It stays at version 2 from then on, through a passphrase change too.
  await again.changePassphrase(PASS, "amber violin tundra forty walrus");
  assert.equal(version(storage), 2);
});

test("values are stored exactly as typed: leading zeros, inner and outer spaces, long numbers", async () => {
  const { v, storage } = await fresh();
  const exact = { bankAccount: "000012345678", customerId: " 0007 ", iban: "GB00 TEST 0000 0000 0000 00", notes: "line one\n  line two  \n" };
  await v.put(bank({ fields: exact }));
  assert.deepEqual((await reopen(storage)).items[0].fields, exact);
});

test("a value that does not fit is refused with its name, never shortened", async () => {
  const { v } = await fresh();
  await assert.rejects(v.put(bank({ fields: { bankAccount: "1".repeat(41) } })), (e) => e.code === "refused" && /Account number is longer than 40 characters\. Nothing was saved\./.test(e.message));
  await assert.rejects(v.put(bank({ label: "n".repeat(81) })), /The name is longer than 80/);
  await assert.rejects(v.put(bank({ custom: [{ label: "Locker", type: "text", value: "x".repeat(2001) }] })), /Locker is longer than 2000/);
  await assert.rejects(v.put({ id: "x:2", fields: { notes: "n" } }), /Give the record a name or an institution/);
  assert.equal(v.items.length, 0);
});

test("sign-in secrets are refused in the synced vault, by detail name and by added-field name", async () => {
  const { v } = await fresh();
  for (const key of ["password", "cvv", "cvc", "pin", "upiPin", "mpin", "ipin", "otp", "recoveryCodes", "securityAnswer", "transaction_password"]) {
    await assert.rejects(v.put(bank({ fields: { [key]: "0000" } })), (e) => e.code === "refused" && /sign-in secret/.test(e.message), key);
  }
  for (const label of ["NetBanking password", "ATM PIN", "CVV", "Recovery codes", "Security answer", "One-time code", "T-PIN"]) {
    await assert.rejects(v.put(bank({ custom: [{ label, type: "text", value: "0000" }] })), /sign-in secret/, label);
  }
  // Names that only look alike are fine.
  for (const label of ["PIN code of branch", "Pincode", "Spinning class locker", "Relationship manager", "Passport office branch"]) assert.equal(namesSecret(label), false, label);
  await v.put(bank({ custom: [{ label: "PIN code of branch", type: "text", value: "560001" }] }));
  assert.equal(v.items.length, 1);
  assert.equal(Object.keys(CATALOG).some(namesSecret), false, "no built-in detail is a secret");
});

test("reading never drops what this version does not know", async () => {
  const storage = memoryStorage(), settings = { ...newSettings(), v: 2 }, key = await deriveKey(PASS, settings);
  const stored = { id: "x:9", label: "From a later version", kind: "pension", institution: "Meridian Bank", country: "SG", owner: "Partner", favorite: true, fields: { futureDetail: "kept", bankAccount: "0001" }, custom: [{ id: "c1", label: "Locker", type: "colour", value: "B-12" }], updated: "2026-12-01T00:00:00.000Z" };
  await storage.write(toRows(await seal(key, settings, { items: [stored, ...Array.from({ length: 250 }, (_, i) => ({ id: `x:n${i}`, label: `Record ${i}`, fields: { notes: "n" } }))] }, 1)));
  const v = await reopen(storage);
  assert.equal(v.items.length, 251, "more than the earlier limit of 200 are all kept");
  const got = v.items[0];
  assert.deepEqual([got.kind, got.country, got.owner, got.favorite, got.fields.futureDetail, got.custom[0].value], ["pension", "SG", "Partner", true, "kept", "B-12"]);
  // The form shows the unknown detail under its own heading rather than hiding it.
  assert.deepEqual(sectionsFor(got).at(-1), ["Other stored details", ["futureDetail", "bankAccount"]]);
});

test("several records are saved together or not at all, and the limit is enforced", async () => {
  const { v, storage } = await fresh();
  await assert.rejects(v.putAll([bank(), bank({ id: "x:2", fields: { cvv: "123" } })]), /sign-in secret/);
  assert.equal(v.items.length, 0);
  await assert.rejects(v.putAll([bank(), bank()]), /same ID/);
  await v.putAll([bank(), bank({ id: "x:2", label: "Salary account" })]);
  assert.equal((await reopen(storage)).items.length, 2);
  await assert.rejects(v.putAll(Array.from({ length: MAX_ITEMS }, (_, i) => bank({ id: `x:m${i}` }))), (e) => e.code === "size");
});

test("the form follows the kind and the country, and a link is only ever plain https", () => {
  const keys = (item) => sectionsFor(readItem(item)).map(([title]) => title);
  assert.deepEqual(keys(bank()), ["Account", "India codes", "International", "Debit card", "Branch", "Contact on file", "Support and notes"]);
  // Switching the country changes the form, and a detail already held (the IFSC) is still shown.
  assert.deepEqual(keys(bank({ country: "US" })), ["Account", "US routing", "International", "Debit card", "Branch", "Contact on file", "Support and notes", "Other stored details"]);
  assert.deepEqual(keys(bank({ country: "US", fields: { bankAccount: "0001" } })), ["Account", "US routing", "International", "Debit card", "Branch", "Contact on file", "Support and notes"]);
  assert.ok(keys(bank({ country: "" })).includes("US routing") && keys(bank({ country: "" })).includes("India codes"));
  assert.deepEqual(keys(old()), ["Details"]);
  assert.deepEqual(KINDS.map(([k]) => k), ["bank", "card", "login", "investment", "loan", "insurance", "other"]);
  assert.equal(safeLink("https://bank.example/login"), "https://bank.example/login");
  for (const bad of ["http://bank.example", "javascript:alert(1)", "bank.example", "https://user:pw@bank.example", "data:text/html,x", ""]) assert.equal(safeLink(bad), "", bad);
  assert.throws(() => checkItem(bank({ kind: "login", fields: { loginUrl: "http://bank.example" } })), /starts with https/);
});

test("search looks through names only, and the earlier release's shape is told apart", () => {
  const text = searchText(readItem(bank()));
  assert.match(text, /meridian bank everyday savings bank account me india/);
  assert.doesNotMatch(text, /000012345678|MERI0000123|00098765/i);
  assert.equal(fitsEarlierRelease(readItem(old())), true);
  for (const change of [{ kind: "bank" }, { institution: "Meridian Bank" }, { favorite: true }, { fields: { ifsc: "MERI0000123" } }, { fields: { notes: "n".repeat(601) } }, { fields: { card: " 4111 " } }, { custom: [{ label: "Locker", value: "B" }] }]) assert.equal(fitsEarlierRelease(readItem({ ...old(), ...change })), false, JSON.stringify(change).slice(0, 40));
});

test("locking clears added fields as well as details", async () => {
  const { v } = await fresh();
  await v.put(bank({ custom: [{ id: "c1", label: "Locker", type: "text", value: "B-12" }] }));
  const held = v.items[0];
  v.lock();
  assert.deepEqual([held.fields.bankAccount, held.custom[0].value, v.items.length], ["", "", 0]);
});
