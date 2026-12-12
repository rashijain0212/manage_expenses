// The encrypted vault. Every value here is invented: test card numbers
// published for testing, and made-up account numbers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CIPHER, FORMAT, ITERATIONS, KDF, MIN_PASSPHRASE, VaultError, checkSettings, deriveKey, fromBackup, fromBase64, fromRows, newSettings, open, passphraseProblem, seal, toBackup, toBase64, toRows } from "../src/vaultcrypto.mjs";
import { FIELDS, cleanItem, createVault } from "../src/vault.mjs";
import { fakeDrive } from "./fakedrive.mjs";
import { VAULT_FILE, createVaultFile, driveVaultStorage, findVault, memoryStorage } from "../src/vaultstore.mjs";

const PASS = "plum kettle orbit seven lanterns", OTHER = "amber violin tundra forty walrus";
const CARD = "4111 1111 1111 1111", ACCOUNT = "000123456789", ROUTING = "110000000";
const item = (id = "a:acct-1", extra = {}) => ({ id, account: id.slice(2), label: "", fields: { card: CARD, bankAccount: ACCOUNT, routing: ROUTING, expiry: "12/30", notes: "Opened at the downtown branch", ...extra } });
const SECRETS = [CARD, "4111", ACCOUNT, ROUTING, "downtown", "12/30", PASS, "plum kettle"];
const leaks = (stored) => SECRETS.filter((s) => JSON.stringify(stored).includes(s));
const flip = (b64, at = 10) => { const bytes = fromBase64(b64); bytes[at] ^= 1; return toBase64(bytes); };

async function opened(storage = memoryStorage()) {
  const v = createVault({ now: () => "2026-01-01T00:00:00.000Z" });
  v.attach(storage);
  assert.equal(await v.load(), "none");
  await v.create(PASS);
  return { v, storage };
}

test("settings: AES-256-GCM, PBKDF2-SHA-256 at 600,000 rounds, a random salt each time", () => {
  const a = newSettings(), b = newSettings();
  assert.deepEqual([a.format, a.v, a.kdf, a.cipher, a.iterations], [FORMAT, 1, KDF, CIPHER, 600_000]);
  assert.equal(ITERATIONS, 600_000);
  assert.equal(fromBase64(a.salt).length, 16);
  assert.notEqual(a.salt, b.salt);
});

test("stored settings are refused when weakened, unknown or malformed", () => {
  const ok = newSettings();
  assert.doesNotThrow(() => checkSettings(ok));
  for (const bad of [{ ...ok, iterations: 1000 }, { ...ok, iterations: 599_999 }, { ...ok, iterations: 1e12 }, { ...ok, iterations: "600000" }, { ...ok, v: 3 }, { ...ok, v: 0 }, { ...ok, kdf: "MD5" }, { ...ok, cipher: "AES-128-CBC" }, { ...ok, salt: "AAAA" }, { ...ok, salt: "not base64!" }, { ...ok, format: "other" }, null, "x"]) {
    assert.throws(() => checkSettings(bad), (e) => e instanceof VaultError && e.code === "format");
  }
});

test("a round trip returns the data, and the stored form holds nothing readable", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const data = { items: [item()] };
  const sealed = await seal(key, settings, data, 1);
  assert.deepEqual(await open(key, sealed), data);
  assert.deepEqual(leaks(sealed), []);
  assert.deepEqual(leaks(toRows(sealed)), []);
  assert.deepEqual(Object.keys(sealed.header).sort(), ["cipher", "format", "iterations", "kdf", "nonce", "rev", "salt", "v"]);
  assert.equal(key.extractable, false, "the key cannot be exported from the browser");
  assert.deepEqual(key.usages.sort(), ["decrypt", "encrypt"]);
});

test("every save uses a new nonce, and equal data never encrypts to equal text", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const seen = new Set(), bodies = new Set();
  for (let i = 1; i <= 40; i += 1) { const s = await seal(key, settings, { items: [item()] }, i); seen.add(s.header.nonce); bodies.add(s.body); assert.equal(fromBase64(s.header.nonce).length, 12); }
  assert.equal(seen.size, 40);
  assert.equal(bodies.size, 40);
});

test("the stored size does not show how many items there are", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const none = await seal(key, settings, { items: [] }, 1);
  const some = await seal(key, settings, { items: Array.from({ length: 8 }, (_, i) => item(`a:acct-${i}`)) }, 2);
  assert.equal(none.body.length, some.body.length);
});

test("a wrong passphrase fails, including one that differs by a single character or by case", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const sealed = await seal(key, settings, { items: [item()] }, 1);
  for (const wrong of [OTHER, PASS + " ", PASS.toUpperCase(), PASS.slice(1), ""]) {
    await assert.rejects(async () => open(await deriveKey(wrong, settings), sealed), (e) => e instanceof VaultError && e.code === "wrong");
  }
});

test("the same passphrase typed in a different Unicode form opens the vault", async () => {
  const settings = newSettings();
  const sealed = await seal(await deriveKey("café violet harbour ninety", settings), settings, { items: [] }, 1);
  assert.deepEqual(await open(await deriveKey("café violet harbour ninety", settings), sealed), { items: [] });
});

test("any change to the ciphertext, nonce, salt, rounds or revision is detected", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const sealed = await seal(key, settings, { items: [item()] }, 3);
  const tampered = [
    { ...sealed, body: flip(sealed.body) },
    { ...sealed, body: flip(sealed.body, fromBase64(sealed.body).length - 1) },
    { ...sealed, body: toBase64(fromBase64(sealed.body).subarray(0, 4096)) },
    { ...sealed, header: { ...sealed.header, nonce: flip(sealed.header.nonce, 0) } },
    { ...sealed, header: { ...sealed.header, rev: 2 } },
    { ...sealed, header: { ...sealed.header, rev: 4 } },
  ];
  for (const t of tampered) await assert.rejects(() => open(key, t), (e) => e instanceof VaultError && e.code === "wrong");
  // A changed salt or round count gives a different key, so it fails too.
  for (const h of [{ ...sealed.header, salt: flip(sealed.header.salt, 0) }, { ...sealed.header, iterations: 700_000 }]) {
    await assert.rejects(async () => open(await deriveKey(PASS, h), { ...sealed, header: h }), (e) => e.code === "wrong");
  }
  // The same key with a swapped header alone fails as well: the header is authenticated.
  await assert.rejects(() => open(key, { ...sealed, header: { ...sealed.header, iterations: 700_000 } }), (e) => e.code === "wrong");
  // An older saved copy cannot be passed off under a newer revision number.
  const older = await seal(key, settings, { items: [] }, 1);
  await assert.rejects(() => open(key, { header: { ...older.header, rev: 3 }, body: older.body }), (e) => e.code === "wrong");
});

test("rows: a vault survives the spreadsheet form; an empty sheet is empty; a foreign sheet is refused", async () => {
  const settings = newSettings(), key = await deriveKey(PASS, settings);
  const big = { items: Array.from({ length: 120 }, (_, i) => item(`a:acct-${i}`, { notes: "x".repeat(500) })) };
  const sealed = await seal(key, settings, big, 1);
  const rows = toRows(sealed);
  assert.ok(rows.length > 2, "long ciphertext is split into pieces");
  assert.ok(rows.every((r) => r[0].length <= 40_000));
  assert.deepEqual(await open(key, fromRows(rows)), big);
  assert.equal(fromRows([]), null);
  assert.equal(fromRows([["", ""], []]), null);
  for (const foreign of [[["Date", "Amount"], ["2026-01-01", 5]], [[FORMAT, "{not json"]], [[FORMAT, JSON.stringify({ ...settings, iterations: 10 })]]]) assert.throws(() => fromRows(foreign), (e) => e.code === "format");
});

test("passphrase floor: short, repeated, numeric and obvious choices are refused", () => {
  assert.equal(MIN_PASSPHRASE, 14);
  for (const weak of ["", "short", "thirteen char", "aaaaaaaaaaaaaaaaaaaa", "12345678901234567890", "abcabcabcabcabcabc", "my moneyspace vault", "password password 1"]) assert.ok(passphraseProblem(weak), weak);
  assert.equal(passphraseProblem(PASS), "");
});

test("the vault: create, save, lock, unlock; storage holds ciphertext only", async () => {
  const { v, storage } = await opened();
  assert.equal(v.status, "open");
  await v.put(item());
  await v.put(item("x:custom", { card: "5555 5555 5555 4444" }));
  assert.equal(v.items.length, 2);
  assert.deepEqual(leaks(storage.peek()), []);
  assert.ok(!JSON.stringify(storage.peek()).includes("5555"));
  assert.equal(storage.peek()[0][0], FORMAT);
  v.lock();
  assert.equal(v.status, "locked");
  assert.deepEqual(v.items, [], "nothing decrypted is left after locking");
  await assert.rejects(() => v.put(item()), (e) => e.code === "locked");
  await assert.rejects(() => v.unlock(OTHER), (e) => e.code === "wrong");
  assert.equal(v.status, "locked");
  assert.deepEqual(v.items, []);
  await v.unlock(PASS);
  assert.equal(v.items.find((i) => i.id === "a:acct-1").fields.card, CARD);
  await v.remove("a:acct-1");
  assert.deepEqual(v.items.map((i) => i.id), ["x:custom"]);
});

test("a fresh page starts locked: the key is not stored anywhere", async () => {
  const { v, storage } = await opened();
  await v.put(item());
  const again = createVault();
  again.attach(storage);
  assert.equal(await again.load(), "locked");
  assert.deepEqual(again.items, []);
  await again.unlock(PASS);
  assert.equal(again.items.length, 1);
});

test("items keep only the known fields: no security code, PIN or password field exists", async () => {
  assert.deepEqual(FIELDS.map((f) => f[0]), ["bankAccount", "routing", "card", "virtualCard", "expiry", "notes"]);
  const clean = cleanItem({ id: "a:1", account: "1", fields: { card: " 4111 ", cvv: "123", cvc: "123", pin: "0000", password: "hunter2", otp: "111111" } });
  assert.deepEqual(clean.fields, { card: "4111" });
  // A secret is refused outright, not dropped from a record that is then saved.
  const { v } = await opened();
  await assert.rejects(v.put({ id: "a:1", account: "1", fields: { card: CARD, cvv: "123", pin: "0000" } }), (e) => e.code === "refused" && /sign-in secret/.test(e.message));
  assert.equal(v.items.length, 0);
});

test("creating never overwrites a vault that already exists", async () => {
  const { v, storage } = await opened();
  await v.put(item());
  const before = JSON.stringify(storage.peek());
  const second = createVault();
  second.attach(storage);
  await assert.rejects(() => second.create(OTHER), (e) => e.code === "exists");
  assert.equal(JSON.stringify(storage.peek()), before);
  assert.equal(second.status, "locked");
});

test("a weak passphrase creates nothing", async () => {
  const storage = memoryStorage(), v = createVault();
  v.attach(storage); await v.load();
  await assert.rejects(() => v.create("too short"), (e) => e.code === "weak");
  assert.equal(storage.peek(), null);
  assert.equal(v.status, "none");
});

test("a change on another device is noticed instead of being overwritten", async () => {
  const { v: phone, storage } = await opened();
  const mac = createVault();
  mac.attach(storage); await mac.load(); await mac.unlock(PASS);
  await mac.put(item("a:from-mac"));
  await assert.rejects(() => phone.put(item("a:from-phone")), (e) => e.code === "conflict");
  assert.deepEqual(phone.items, [], "the failed change is not kept in memory either");
  phone.lock(); await phone.unlock(PASS);
  assert.deepEqual(phone.items.map((i) => i.id), ["a:from-mac"]);
  await phone.put(item("a:from-phone"));
  assert.equal(phone.items.length, 2);
});

test("a save that does not arrive whole is reported, and the open copy keeps its data", async () => {
  const inner = memoryStorage();
  let drop = false;
  const flaky = { read: inner.read, write: async (rows) => inner.write(drop ? rows.slice(0, 1) : rows), peek: inner.peek };
  const { v } = await opened(flaky);
  await v.put(item());
  drop = true;
  await assert.rejects(() => v.put(item("a:second")), (e) => e.code === "verify" || e.code === "format");
  assert.deepEqual(v.items.map((i) => i.id), ["a:acct-1"]);
  const failing = { read: inner.read, write: async () => { throw new Error("offline"); } };
  const w = createVault(); w.attach(failing);
  await assert.rejects(() => w.load().then(() => w.create(PASS)));
});

test("stored text altered by someone else does not open, and says so", async () => {
  const { v, storage } = await opened();
  await v.put(item());
  v.lock();
  const rows = storage.peek().map((r) => [...r]);
  rows[1][0] = flip(rows[1][0]);
  const tampered = memoryStorage(rows), t = createVault();
  t.attach(tampered); await t.load();
  await assert.rejects(() => t.unlock(PASS), (e) => e.code === "wrong" && /changed or damaged/.test(e.message));
  assert.equal(t.status, "locked");
  assert.deepEqual(t.items, []);
});

test("changing the passphrase re-encrypts with a new salt; the old one stops working", async () => {
  const { v, storage } = await opened();
  await v.put(item());
  const saltBefore = JSON.parse(storage.peek()[0][1]).salt;
  await assert.rejects(() => v.changePassphrase(OTHER, "ruby pencil glacier eleven moths"), (e) => e.code === "wrong");
  await assert.rejects(() => v.changePassphrase(PASS, "weak"), (e) => e.code === "weak");
  await v.changePassphrase(PASS, OTHER);
  assert.notEqual(JSON.parse(storage.peek()[0][1]).salt, saltBefore);
  v.lock();
  await assert.rejects(() => v.unlock(PASS), (e) => e.code === "wrong");
  await v.unlock(OTHER);
  assert.equal(v.items[0].fields.card, CARD);
});

test("backup and restore: the file is ciphertext, needs its passphrase, and replaces only after it opens", async () => {
  const { v, storage } = await opened();
  await v.put(item());
  const file = v.backup();
  assert.deepEqual(leaks(file), []);
  await v.remove("a:acct-1");
  await v.put(item("a:later"));
  const before = JSON.stringify(storage.peek());
  await assert.rejects(() => v.restore(file, OTHER), (e) => e.code === "wrong");
  await assert.rejects(() => v.restore("{}", PASS), (e) => e.code === "format");
  await assert.rejects(() => v.restore(file.replace(/"body":"(.{20})(.)/, (m, head, c) => `"body":"${head}${c === "A" ? "B" : "A"}`), PASS));
  assert.equal(JSON.stringify(storage.peek()), before, "a backup that does not open changes nothing");
  await v.restore(file, PASS);
  assert.deepEqual(v.items.map((i) => i.id), ["a:acct-1"]);
  assert.ok(JSON.parse(storage.peek()[0][1]).rev > JSON.parse(JSON.parse(file).header ? JSON.stringify(JSON.parse(file).header) : "{}").rev);
  // Recovery into an empty place, as after losing the spreadsheet.
  const empty = memoryStorage(), fresh = createVault();
  fresh.attach(empty); await fresh.load();
  await fresh.restore(file, PASS);
  assert.equal(fresh.items[0].fields.bankAccount, ACCOUNT);
  assert.deepEqual(fromBackup(toBackup(fromRows(empty.peek()))).header.format, FORMAT);
});

test("Drive storage: one private file, ciphertext only, and only the app's own files", async () => {
  const drive = fakeDrive({ foreign: [{ id: "finance_file_made_elsewhere", name: "finance.json", mimeType: "application/json", text: "{}" }] });
  const token = async () => "drive-token";
  assert.deepEqual(await findVault("drive-token", drive.fetchImpl), { id: "", count: 0 });
  const id = await createVaultFile("drive-token", drive.fetchImpl);
  const made = [...drive.files.values()].filter((f) => !f.foreign);
  assert.deepEqual(made.map((f) => f.name).sort(), ["MoneySpace", VAULT_FILE]);
  assert.deepEqual(drive.files.get(id).parents, [made.find((f) => f.name === "MoneySpace").id], "the vault file sits in the MoneySpace folder");
  assert.deepEqual(await findVault("drive-token", drive.fetchImpl), { id, count: 1 });
  // A second device creates nothing new: it finds the same file, and reuses the folder.
  const folders = () => [...drive.files.values()].filter((f) => f.name === "MoneySpace").length;
  await createVaultFile("drive-token", drive.fetchImpl);
  assert.equal(folders(), 1);
  assert.equal((await findVault("drive-token", drive.fetchImpl)).count, 2, "two vault files are reported, not chosen between");
  drive.files.delete([...drive.files.keys()].at(-1));

  const storage = driveVaultStorage(token, id, drive.fetchImpl);
  assert.deepEqual(await storage.read(), [], "a new file is an empty vault");
  const v = createVault();
  v.attach(storage); await v.load(); await v.create(PASS);
  await v.put(item());
  assert.deepEqual(leaks(drive.calls.map((c) => c.body + c.url)), [], "nothing readable in any request body or address");
  assert.deepEqual(leaks(drive.files.get(id).text), []);
  assert.equal(JSON.parse(drive.files.get(id).text).backup, FORMAT);
  assert.ok(drive.calls.every((c) => c.auth === "Bearer drive-token"));
  assert.ok(drive.calls.every((c) => /^https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\/files/.test(c.url)), "Drive only: no Sheets request");
  assert.ok(drive.calls.every((c) => !/permissions/.test(c.url) && !/"role"|"type":"anyone"/.test(c.body)), "no sharing permission is ever added");
  assert.ok(!drive.calls.some((c) => c.url.includes("finance_file_made_elsewhere")));
  // Another device, same Drive: finds the file and opens it with the passphrase.
  const second = createVault();
  second.attach(driveVaultStorage(token, (await findVault("drive-token", drive.fetchImpl)).id, drive.fetchImpl));
  await second.load(); await second.unlock(PASS);
  assert.equal(second.items[0].fields.card, CARD);
});

test("Drive storage: a damaged, foreign or unreachable file is reported, never treated as empty", async () => {
  const drive = fakeDrive({ foreign: [{ id: "someone_elses_file_id", name: VAULT_FILE, mimeType: "application/json", text: "{}" }] });
  const token = async () => "drive-token";
  const id = await createVaultFile("drive-token", drive.fetchImpl);
  const v = createVault();
  v.attach(driveVaultStorage(token, id, drive.fetchImpl)); await v.load(); await v.create(PASS); await v.put(item());
  const good = drive.files.get(id).text;
  for (const text of [good.slice(0, 200), "{}", '{"backup":"something-else"}', "not json at all", JSON.stringify([["Date", "Amount"]])]) {
    drive.files.get(id).text = text;
    const w = createVault(); w.attach(driveVaultStorage(token, id, drive.fetchImpl));
    await assert.rejects(() => w.load(), (e) => e.code === "format", text.slice(0, 20));
    await assert.rejects(() => w.create(OTHER), (e) => e.code === "format", "a damaged vault is not replaced by a new one");
    assert.equal(drive.files.get(id).text, text);
  }
  drive.files.get(id).text = good;
  // A file this app did not create cannot be read or written at all.
  const foreign = createVault(); foreign.attach(driveVaultStorage(token, "someone_elses_file_id", drive.fetchImpl));
  await assert.rejects(() => foreign.load(), (e) => e.code === "not_found");
  // The file was deleted or moved out of reach.
  drive.files.delete(id);
  const gone = createVault(); gone.attach(driveVaultStorage(token, id, drive.fetchImpl));
  await assert.rejects(() => gone.load(), (e) => e.code === "not_found");
  assert.throws(() => driveVaultStorage(token, ""), (e) => e.code === "not_found");
  // Drive access that ran out stops the save and keeps the open vault's data.
  const drive2 = fakeDrive(); const id2 = await createVaultFile("t", drive2.fetchImpl);
  let ok = true;
  const x = createVault(); x.attach(driveVaultStorage(async () => { if (!ok) throw new VaultError("write", "ran out"); return "t"; }, id2, drive2.fetchImpl));
  await x.load(); await x.create(PASS); await x.put(item());
  ok = false;
  await assert.rejects(() => x.put(item("a:second")), (e) => e.code === "write");
  assert.deepEqual(x.items.map((i) => i.id), ["a:acct-1"]);
});

test("reading the finance sheet still only ever sends GET requests", async () => {
  const { readSheet } = await import("../src/sheets.mjs");
  const methods = [];
  const fake = async (url, init) => { methods.push(init.method ?? "GET"); return new Response(JSON.stringify({ valueRanges: [] }), { status: 200 }); };
  await readSheet("t", "finance_sheet_id_0123456789", fake).catch(() => {});
  assert.ok(methods.length > 0 && methods.every((m) => m === "GET"));
});

test("the page: locked shows nothing; unlocked shows dots until a field is revealed", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const { decode } = await import("../src/schema.mjs");
  const { values, TODAY } = await import("./fixtures.mjs");
  const { accountKey } = await import("../src/ui/pages/vault.mjs");
  const model = decode(values());
  const first = model.accounts.find((a) => !a.derived);
  const stored = [{ ...item(accountKey(first)), updated: "" }, { id: "x:1", account: "", label: "Spare <b>card</b>", fields: { card: "5555 5555 5555 4444" }, updated: "" }];
  const ui = (extra = {}) => ({ reveal: new Set(), error: null, notice: "", editing: null, draft: null, confirm: null, ...extra });
  const page = (vault) => views.vault({ model, today: TODAY, f: formatters(false, "USD"), ui: {}, mode: "live", vault });
  for (const status of ["locked", "none"]) assert.deepEqual(leaks(page({ status, items: [], ui: ui() })), []);
  const closed = page({ status: "open", items: stored, ui: ui() });
  assert.deepEqual(leaks(closed), [], "nothing confidential is in the page while fields are hidden");
  assert.ok(!closed.includes("5555"));
  assert.match(closed, /Spare &lt;b&gt;card&lt;\/b&gt;/, "names are escaped");
  assert.match(closed, /data-action="vault-reveal"/);
  assert.match(closed, /data-action="vault-copy"/);
  const one = page({ status: "open", items: stored, ui: ui({ reveal: new Set([`${accountKey(first)}|card`]) }) });
  assert.ok(one.includes(CARD));
  assert.ok(!one.includes(ACCOUNT) && !one.includes(ROUTING) && !one.includes("5555"), "revealing one field reveals only that field");
  const editing = page({ status: "open", items: stored, ui: ui({ editing: "x:1", draft: { label: "Spare", card: "5555 5555 5555 4444" } }) });
  assert.ok(editing.includes("5555 5555 5555 4444") && !editing.includes(CARD), "only the item being edited is shown in full");
  assert.doesNotMatch(closed + editing, /name="cvv"|security code<\/span>|data-field="(cvv|pin|password)"/i);
});

// ---- Found by the security review ------------------------------------------------

test("restore works over a stored file that is too damaged to read", async () => {
  const { v } = await opened();
  await v.put(item());
  const file = v.backup();
  const drive = fakeDrive(); const id = await createVaultFile("t", drive.fetchImpl);
  drive.files.get(id).text = "garbage that is not a vault";
  const w = createVault(); w.attach(driveVaultStorage(async () => "t", id, drive.fetchImpl));
  await assert.rejects(() => w.load(), (e) => e.code === "format");
  await assert.rejects(() => w.restore(file, OTHER), (e) => e.code === "wrong");
  assert.equal(drive.files.get(id).text, "garbage that is not a vault", "a backup that does not open still changes nothing");
  await w.restore(file, PASS);
  assert.equal(w.status, "open");
  assert.equal(w.items[0].fields.card, CARD);
  assert.deepEqual(leaks(drive.files.get(id).text), []);
});

test("a restore that does not reach storage leaves the open vault exactly as it was", async () => {
  const other = createVault(); other.attach(memoryStorage()); await other.load(); await other.create(OTHER); await other.put(item("a:from-backup"));
  const file = other.backup();
  let fail = false; const inner = memoryStorage();
  const storage = { read: () => inner.read(), write: async (rows) => { if (fail) throw new VaultError("write", "offline"); return inner.write(rows); }, peek: inner.peek };
  const v = createVault(); v.attach(storage); await v.load(); await v.create(PASS); await v.put(item());
  const stored = JSON.stringify(inner.peek());
  fail = true;
  await assert.rejects(() => v.restore(file, OTHER), (e) => e.code === "write");
  assert.deepEqual(v.items.map((i) => i.id), ["a:acct-1"], "the backup's items are not left in view");
  fail = false;
  await v.put(item("a:second"));
  const again = createVault(); again.attach(storage); await again.load();
  await again.unlock(PASS);
  assert.deepEqual(again.items.map((i) => i.id).sort(), ["a:acct-1", "a:second"], "still the original vault under the original passphrase");
  await assert.rejects(() => createVault().restore(file, OTHER));
  assert.notEqual(JSON.stringify(inner.peek()), stored);
});

test("when a save cannot be confirmed the vault locks and says the outcome is unknown", async () => {
  let failRead = false; const inner = memoryStorage();
  const storage = { read: async () => { if (failRead) throw new VaultError("network", "offline"); return inner.read(); }, write: async (rows) => { await inner.write(rows); failRead = true; } };
  const v = createVault(); v.attach(memoryStorage()); await v.load(); await v.create(PASS);
  // Move the vault onto the storage whose read fails right after a write.
  await inner.write(toRows(fromBackup(v.backup())));
  const w = createVault(); w.attach(storage); await w.load(); await w.unlock(PASS);
  await assert.rejects(() => w.changePassphrase(PASS, OTHER), (e) => e.code === "unknown" && /new one may already be in effect/.test(e.message));
  assert.equal(w.status, "locked");
  assert.deepEqual(w.items, [], "nothing decrypted stays in memory");
  await assert.rejects(() => w.put(item()), (e) => e.code === "locked");
  failRead = false;
  await assert.rejects(() => w.unlock(PASS), (e) => e.code === "wrong");
  storage.write = inner.write;
  await w.unlock(OTHER);
  assert.equal(w.status, "open", "the new passphrase is the one in effect, as the message said it might be");
});

test("stored settings cannot demand an absurd amount of key work, and an oversized body is refused first", async () => {
  const { v } = await opened();
  const good = JSON.parse(v.backup());
  for (const iterations of [2_000_001, 10_000_000, 599_999, 1]) assert.throws(() => fromBackup(JSON.stringify({ ...good, header: { ...good.header, iterations } })), (e) => e.code === "format");
  assert.throws(() => fromBackup(JSON.stringify({ ...good, body: "A".repeat(2_000_001) })), (e) => e.code === "format");
  assert.doesNotThrow(() => fromBackup(JSON.stringify(good)));
});
