// The credential vault's core, exercised with the synthetic archive that
// was prepared for this purpose. Every value in it is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cv from "../credential-vault/core.mjs";
import { CATALOG } from "../src/vaultrecords.mjs";
import { checkItem, readItem } from "../src/vaultrecords.mjs";

const ARCHIVE = readFileSync(new URL("./fixtures-archive/synthetic-archive.json", import.meta.url), "utf8");
const PASS = "Synthetic fixture only 2026!";
const open = () => cv.openFile(ARCHIVE, PASS, cv.ARCHIVE);
const field = (rec, key) => rec.fields.find((f) => f.key === key);

test("the synthetic archive opens with its passphrase and holds two institutions and three records", async () => {
  const plain = await open();
  assert.equal(plain.institutions.length, 2);
  assert.equal(plain.institutions.flatMap((i) => i.records).length, 3);
  assert.equal(cv.fileFormat(ARCHIVE), cv.ARCHIVE);
});

test("a wrong passphrase, a changed header and a changed body are all refused", async () => {
  await assert.rejects(cv.openFile(ARCHIVE, PASS + " ", cv.ARCHIVE), { code: "wrong" });
  await assert.rejects(cv.openFile(ARCHIVE, PASS.normalize("NFD").toLowerCase(), cv.ARCHIVE), { code: "wrong" });
  const a = JSON.parse(ARCHIVE);
  await assert.rejects(cv.openFile(JSON.stringify({ ...a, header: { ...a.header, iterations: 600001 } }), PASS, cv.ARCHIVE), { code: "wrong" });
  await assert.rejects(cv.openFile(JSON.stringify({ ...a, header: { ...a.header, iterations: 1000 } }), PASS, cv.ARCHIVE), { code: "format" });
  const body = a.body.slice(0, 40) + (a.body[40] === "A" ? "B" : "A") + a.body.slice(41);
  await assert.rejects(cv.openFile(JSON.stringify({ ...a, body }), PASS, cv.ARCHIVE), { code: "wrong" });
  await assert.rejects(cv.openFile(ARCHIVE, PASS, cv.VAULT), { code: "format" });
  await assert.rejects(cv.openFile("not json", PASS, cv.ARCHIVE), { code: "format" });
});

test("every field of every record is kept with its exact value", async () => {
  const plain = await open(), { records, problems, notes } = cv.splitArchive(plain, "fp");
  assert.deepEqual(problems, []);
  for (const inst of plain.institutions) for (const rec of inst.records) {
    const got = records.find((r) => r.id === rec.id);
    assert.deepEqual(Object.fromEntries(got.fields.map((f) => [f.key, f.value])), rec.fields);
    assert.deepEqual([got.institution, got.country, got.owner, got.type, got.label], [inst.institution, inst.country, inst.owner, rec.type, rec.label]);
  }
  const bank = records.find((r) => r.id === "sample-bank");
  assert.equal(field(bank, "password").value, "  Invented-password!  ", "spaces around a password stay");
  assert.equal(field(bank, "accessPin").value, "0042", "leading zeros stay");
  assert.equal(field(bank, "accountNumber").value, "000012345678");
  assert.equal(notes[0].text, plain.notes);
});

test("only listed reference fields are classed reference; secrets and everything unknown stay behind", async () => {
  const { records } = cv.splitArchive(await open());
  const cls = (id) => Object.fromEntries(records.find((r) => r.id === id).fields.map((f) => [f.key, f.class]));
  assert.deepEqual(cls("sample-bank"), { accountHolder: "reference", accountNumber: "reference", routingNumber: "reference", accountType: "reference", username: "reference", password: "secret", accessPin: "secret" });
  assert.deepEqual(cls("sample-card"), { cardNumber: "reference", expiry: "reference", cvv: "secret", network: "reference", cardPin: "secret" });
  assert.deepEqual(cls("sample-in"), { accountNumber: "reference", ifsc: "reference", customerId: "reference", ipin: "secret", upiPin: "secret", numberAsProvided: "unclassified", cvvCandidate1: "secret", cvvCandidate2: "secret", notes: "unclassified" });
});

test("the reference copy holds no secret, no note and no unclassified value, and the Vault accepts it", async () => {
  const { records } = cv.splitArchive(await open());
  const stay = records.flatMap((r) => r.fields.filter((f) => f.class !== "reference").map((f) => f.value));
  for (const r of records) {
    const { item, left, problems } = cv.referenceItem(r);
    assert.deepEqual(problems, []);
    assert.equal(left, r.fields.filter((f) => f.class !== "reference").length);
    const text = JSON.stringify([item.fields, item.custom]);
    for (const v of stay) assert.ok(!Object.values(item.fields).includes(v) || r.fields.some((f) => f.class === "reference" && f.value === v), `a value that stays is not in the reference copy`);
    assert.ok(!/Invented-password|Invented-IPIN|Synthetic ambiguity/.test(text));
    const checked = checkItem(readItem(item));
    assert.equal(checked.id, `m:${r.id}`);
  }
  const bank = cv.referenceItem(records[0]).item;
  assert.deepEqual(bank.fields, { holder: "Sample User", bankAccount: "000012345678", routing: "000000000", accountType: "Checking", username: "sample-user" });
  assert.deepEqual([bank.kind, bank.country, bank.institution, bank.owner, bank.label], ["bank", "US", "Example US Bank", "Sample Owner", "Example checking"]);
  const india = cv.referenceItem(records[2]).item;
  assert.deepEqual(india.fields, { bankAccount: "00001234", ifsc: "TEST0000000", customerId: "00042" });
  assert.deepEqual(india.custom, []);
});

test("a secret-named field can never be marked reference; an unclassified one can, by the user only", async () => {
  const { records } = cv.splitArchive(await open());
  const vault = cv.applyImport(cv.emptyVault(), records).vault;
  assert.throws(() => cv.editRecord(vault, "sample-in", (r) => { field(r, "cvvCandidate1").class = "reference"; }), { code: "refused" });
  assert.throws(() => cv.editRecord(vault, "sample-bank", (r) => { field(r, "password").class = "reference"; }), { code: "refused" });
  const next = cv.editRecord(vault, "sample-in", (r) => { field(r, "numberAsProvided").class = "reference"; });
  const item = cv.referenceItem(next.records.find((r) => r.id === "sample-in")).item;
  assert.deepEqual(item.custom, [{ id: "a1", label: "numberAsProvided", type: "text", value: "0000000000000000" }]);
  assert.equal(field(vault.records[2], "numberAsProvided").class, "unclassified", "the earlier vault is untouched");
  // A stored file that claims a secret is reference is corrected when read.
  const forged = cv.readVault({ schemaVersion: 1, records: [{ id: "x", fields: [{ key: "cardPin", value: "0042", class: "reference" }] }] });
  assert.equal(forged.records[0].fields[0].class, "secret");
});

test("names that mean a secret are recognised, and reference names are not mistaken for them", () => {
  for (const k of ["password", "Net banking password", "ipin", "MPIN", "upiPin", "cardPin", "cvv", "CVV2", "cvc", "securityAnswer", "Security question 1", "recoveryCodes", "backupCode", "otp", "transactionPassword", "tpin", "accessCode", "secretKey", "passcode"]) assert.ok(cv.isSecretName(k), k);
  for (const k of ["accountNumber", "ifsc", "routingNumber", "username", "customerId", "expiry", "branch", "notes", "numberAsProvided", "locker"]) assert.ok(!cv.isSecretName(k), k);
  assert.equal(cv.classifyField("notes", "anything").class, "unclassified", "free text is never assumed safe");
  assert.equal(cv.classifyField("url", "http://plain.example").class, "unclassified");
  assert.equal(cv.classifyField("accountNumber", "1".repeat(41)).class, "unclassified");
});

test("the reference list only names details the Vault has, with the Vault's own limits", () => {
  assert.deepEqual(cv.VAULT_LIMITS, Object.fromEntries(Object.entries(CATALOG).map(([k, v]) => [k, v[1]])));
});

test("importing twice changes nothing; a changed record asks, and nothing is replaced by default", async () => {
  const { records, notes } = cv.splitArchive(await open(), "fp");
  const first = cv.applyImport(cv.emptyVault(), records, {}, { source: "fp", date: "2026-12-12", notes });
  assert.deepEqual(first.done, { added: 3, same: 0, kept: 0, replaced: 0, both: 0 });
  const again = cv.applyImport(first.vault, records, {}, { source: "fp", notes });
  assert.deepEqual(again.done, { added: 0, same: 3, kept: 0, replaced: 0, both: 0 });
  assert.equal(again.vault.records.length, 3);
  assert.equal(again.vault.notes.length, 1);
  const changed = records.map((r) => (r.id === "sample-card" ? { ...r, fields: r.fields.map((f) => (f.key === "cvv" ? { ...f, value: "008" } : f)) } : r));
  assert.deepEqual(cv.planImport(first.vault, changed).map((p) => p.state), ["same", "differs", "same"]);
  const kept = cv.applyImport(first.vault, changed);
  assert.equal(field(kept.vault.records[1], "cvv").value, "007");
  assert.equal(kept.done.kept, 1);
  const both = cv.applyImport(first.vault, changed, { "sample-card": "both" });
  assert.deepEqual(both.vault.records.map((r) => r.id), ["sample-bank", "sample-card", "sample-in", "sample-card~2"]);
  const replaced = cv.applyImport(first.vault, changed, { "sample-card": "replace" });
  assert.equal(field(replaced.vault.records[1], "cvv").value, "008");
  assert.equal(field(first.vault.records[1], "cvv").value, "007");
});

test("anything the format does not expect is kept and reported, never dropped", () => {
  const { records, problems, notes } = cv.splitArchive({ schemaVersion: 1, extraTop: { a: 1 }, institutions: [
    { institution: "Alpha Bank", country: "SG", owner: "Me", branchCode: "77", records: [{ id: "a", type: "locker", label: "L", colour: "red", fields: { key: 7 } }, { id: "a", type: "bank", fields: "loose text" }, { type: "bank", fields: {} }] },
    { institution: "No records" },
  ] });
  assert.equal(records.length, 3);
  assert.deepEqual(records.map((r) => r.id), ["a", "a~2", "Alpha Bank#3"]);
  assert.deepEqual(records[0].fields.map((f) => [f.key, f.value]), [["key", "7"], ["record.colour", "red"], ["institution.branchCode", "77"]]);
  assert.deepEqual(records[1].fields[0], { key: "fields", value: "loose text", class: "unclassified" });
  assert.equal(notes[0].text, "{\"a\":1}");
  assert.ok(problems.length >= 6);
  const item = cv.referenceItem(records[0]).item;
  assert.deepEqual([item.kind, item.country], ["other", ""]);
  assert.deepEqual(item.custom.map((c) => [c.label, c.value]), [["Kind in the archive", "locker"], ["Country in the archive", "SG"]]);
  assert.throws(() => cv.splitArchive({ records: [] }), { code: "format" });
});

test("a vault file and a reference file seal, read back, and refuse the wrong passphrase or a weak one", async () => {
  const { records } = cv.splitArchive(await open());
  const vault = cv.applyImport(cv.emptyVault(), records).vault;
  const pass = "sixteen or more characters here";
  const file = await cv.sealFile(cv.VAULT, vault, pass);
  assert.equal(JSON.parse(file).header.iterations, 1000000);
  assert.ok(!/Invented|sample-user|0042|Example/.test(file));
  assert.deepEqual(cv.readVault(await cv.openFile(file, pass, cv.VAULT)), cv.readVault(vault));
  await assert.rejects(cv.openFile(file, pass + "x", cv.VAULT), { code: "wrong" });
  await assert.rejects(cv.sealFile(cv.VAULT, vault, "short pass"), { code: "weak" });
  await assert.rejects(cv.sealFile(cv.VAULT, vault, "aaaaaaaaaaaaaaaaaaaa"), { code: "weak" });
  const bundle = cv.referenceBundle(vault, "2026-12-12");
  assert.equal(bundle.items.length, 3);
  assert.equal(bundle.stayed, 10);
  const ref = await cv.sealFile(cv.BUNDLE, bundle, "fourteen chars ok");
  assert.equal((await cv.openFile(ref, "fourteen chars ok", cv.BUNDLE)).items.length, 3);
  assert.notEqual(await cv.fingerprint(file), await cv.fingerprint(ref));
  assert.match(await cv.fingerprint(file), /^[0-9a-f]{64}$/);
  // The mark covers the whole file: the same ciphertext under a changed header is another file.
  const parsed = JSON.parse(file), other = JSON.stringify({ ...parsed, header: { ...parsed.header, iterations: parsed.header.iterations + 1 } });
  assert.notEqual(await cv.fingerprint(other), await cv.fingerprint(file));
  assert.notEqual(await cv.fingerprint(`${file} `), await cv.fingerprint(file));
});

test("pasted text becomes fields exactly as written; a line without a separator is set aside", () => {
  const { fields, unread } = cv.parsePaste("Account number: 000123\nPassword:  two  spaces \nIFSC = TEST0000001\nnote: a: b\nno separator here\n\nPassword: second\nempty:\n");
  assert.deepEqual(fields, [
    { key: "Account number", value: "000123", class: "reference" },
    { key: "Password", value: " two  spaces ", class: "secret" },
    { key: "IFSC", value: "TEST0000001", class: "reference" },
    { key: "note", value: "a: b", class: "unclassified" },
    { key: "Password 2", value: "second", class: "secret" },
  ]);
  assert.deepEqual(unread, ["no separator here", "empty:"]);
});

test("the core imports nothing and reaches for no network or storage", () => {
  const src = readFileSync(new URL("../credential-vault/core.mjs", import.meta.url), "utf8");
  assert.ok(!/^\s*import\s/m.test(src));
  assert.ok(!/\bfetch\(|XMLHttpRequest|localStorage|sessionStorage|indexedDB|navigator\.|document\.|console\./.test(src));
});

test("the built single file is exactly what the build produces from the sources, and allows no network", async () => {
  const { build } = await import("../credential-vault/build.mjs");
  const built = readFileSync(new URL("../credential-vault/MoneySpace-Credential-Vault.html", import.meta.url), "utf8");
  assert.equal(built, build());
  assert.match(built, /default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'; style-src 'sha256-[A-Za-z0-9+/=]+'; connect-src 'none'/);
  assert.ok(!/src=|href="http|@import|url\(/.test(built), "no outside resource is referenced");
  const app = readFileSync(new URL("../credential-vault/app.mjs", import.meta.url), "utf8");
  assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|console\.|innerHTML|sendBeacon/.test(app));
});

test("MoneySpace's offline cache does not include the credential vault", () => {
  assert.ok(!readFileSync(new URL("../sw.js", import.meta.url), "utf8").includes("credential-vault"));
});

test("hostile and unexpected field names never reach the reference copy", () => {
  const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "prototype", "раssword", "ｐａｓｓｗｏｒｄ", "p.a.s.s.w.o.r.d", "Card PIN ", "card-pin", "CVV​", "account number (password)", "accountNumber\u0000pin", "notes", "", " ", "accountNumber ", "ACCOUNT_NUMBER", "ifsc\n", "username:password", "x".repeat(500)];
  const plain = JSON.parse(JSON.stringify({ institutions: [{ institution: "Alpha Bank", country: "US", owner: "Me", records: [{ id: "h", type: "constructor", label: "L", fields: {} }] }] }));
  for (const n of names) Object.defineProperty(plain.institutions[0].records[0].fields, n, { value: `value of ${n.length}`, enumerable: true, configurable: true, writable: true });
  const { records } = cv.splitArchive(plain);
  assert.equal(records[0].fields.length, names.length, "every field is kept");
  const cls = Object.fromEntries(records[0].fields.map((f) => [f.key, f.class]));
  // Only plain spellings of listed names are reference. Everything else stays.
  assert.deepEqual(Object.keys(cls).filter((k) => cls[k] === "reference").sort(), ["ACCOUNT_NUMBER", "accountNumber ", "ifsc\n"].sort());
  for (const k of ["p.a.s.s.w.o.r.d", "Card PIN ", "card-pin", "CVV​", "account number (password)", "accountNumber\u0000pin", "username:password"]) assert.equal(cls[k], "secret", JSON.stringify(k));
  for (const k of ["__proto__", "constructor", "toString", "hasOwnProperty", "prototype", "раssword", "ｐａｓｓｗｏｒｄ", "notes", "", " "]) assert.equal(cls[k], "unclassified", JSON.stringify(k));
  const { item } = cv.referenceItem(records[0]);
  assert.deepEqual(Object.keys(item.fields).sort(), ["bankAccount", "ifsc"]);
  assert.equal(Object.getPrototypeOf(item.fields), Object.prototype);
  assert.deepEqual(item.custom.map((c) => c.label), ["ACCOUNT_NUMBER", "Kind in the archive"], "a second value for one detail goes under its own name; an unknown kind is recorded, not guessed");
  assert.equal(item.kind, "other");
  assert.ok(!JSON.stringify(item).includes("value of 8\""), "nothing unclassified is in the item");
  checkItem(readItem(item));
});

test("one-time codes are left out on every path and named, never stored", () => {
  for (const k of ["otp", "OTP", "loginOtp", "One-time password", "one time code", "verificationCode", "SMS code", "authCode", "2FA code", "mfaCode", "totp"]) assert.ok(cv.isOneTimeName(k), k);
  for (const k of ["recoveryCodes", "backupCode", "ifscCode", "password", "securityCode", "accountNumber", "notes"]) assert.ok(!cv.isOneTimeName(k), k);
  const { records, excluded } = cv.splitArchive({ institutions: [{ institution: "Alpha Bank", records: [{ id: "a", type: "bank", fields: { accountNumber: "0001", otp: "123456", "Verification code": "9" } }] }] });
  assert.deepEqual(records[0].fields.map((f) => f.key), ["accountNumber"]);
  assert.deepEqual(excluded, [{ id: "a", institution: "Alpha Bank", key: "otp" }, { id: "a", institution: "Alpha Bank", key: "Verification code" }]);
  const vault = cv.applyImport(cv.emptyVault(), records).vault;
  assert.throws(() => cv.editRecord(vault, "a", (r) => { r.fields.push({ key: "SMS code", value: "1", class: "secret" }); }), { code: "refused" });
  assert.deepEqual(cv.parsePaste("OTP: 1\nPIN: 0002").excluded, ["OTP"]);
  const read = cv.readVault({ schemaVersion: 1, records: [{ id: "x", fields: [{ key: "otp", value: "1", class: "secret" }, { key: "pin", value: "2", class: "secret" }] }] });
  assert.deepEqual([read.records[0].fields.map((f) => f.key), read.oneTimeLeftOut], [["pin"], 1]);
});

test("an import that fails part way leaves the vault exactly as it was", async () => {
  const { records } = cv.splitArchive(await open());
  const vault = cv.applyImport(cv.emptyVault(), records.slice(0, 1)).vault, before = JSON.stringify(vault);
  assert.throws(() => cv.applyImport(vault, [records[1], records[1]]), { code: "format" });
  assert.throws(() => cv.applyImport(vault, [records[1], null]));
  assert.equal(JSON.stringify(vault), before);
  assert.equal(Object.isFrozen(vault), false, "unchanged by value, not by freezing");
});

test("the offline page runs only from disk and guards every late result", () => {
  const app = readFileSync(new URL("../credential-vault/app.mjs", import.meta.url), "utf8");
  assert.ok(!/localhost|127\.0\.0\.1/.test(app));
  assert.match(app, /const blocked = location\.protocol !== "file:";/);
  assert.match(app, /if \(mine !== epoch\) return;/);
  // No step changes the page's state before its result is accepted: st is only assigned inside apply functions, lock and the two start forms.
  assert.ok(!/await [^;]*;\s*st\.(vault|pass|incoming) =/.test(app));
});

test("an identifier made for a copy never lands on one that another record has", async () => {
  // Inside one archive: "a" twice, and a third record really called "a~2".
  const { records, problems } = cv.splitArchive({ schemaVersion: 1, institutions: [{ institution: "Alpha Bank", records: [
    { id: "a", type: "bank", fields: { username: "one" } }, { id: "a", type: "bank", fields: { username: "two" } }, { id: "a~2", type: "bank", fields: { username: "three" } },
    { type: "bank", fields: { username: "four" } }, { id: "Alpha Bank#4", type: "bank", fields: { username: "five" } },
  ] }] });
  assert.equal(new Set(records.map((r) => r.id)).size, 5);
  assert.deepEqual(records.map((r) => [r.id, r.fields[0].value]), [["a", "one"], ["a~3", "two"], ["a~2", "three"], ["Alpha Bank#4~2", "four"], ["Alpha Bank#4", "five"]]);
  assert.ok(problems.some((p) => p.includes("a~3")));
  // On import: keeping both copies of "x" while the same import also brings a record called "x~2".
  const rec = (id, v) => ({ id, institution: "Alpha Bank", country: "", owner: "", type: "bank", label: id, fields: [{ key: "username", value: v, class: "reference" }] });
  const first = cv.applyImport(cv.emptyVault(), [rec("x", "old")]).vault;
  const both = cv.applyImport(first, [rec("x", "new"), rec("x~2", "other")], { x: "both" });
  assert.deepEqual(both.vault.records.map((r) => [r.id, r.fields[0].value]), [["x", "old"], ["x~3", "new"], ["x~2", "other"]]);
  // The other order as well.
  const flipped = cv.applyImport(first, [rec("x~2", "other"), rec("x", "new")], { x: "both" });
  assert.deepEqual(flipped.vault.records.map((r) => r.id), ["x", "x~2", "x~3"]);
});
