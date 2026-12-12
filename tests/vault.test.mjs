// The encrypted vault. Every value here is invented: test card numbers
// published for testing, and made-up account numbers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CIPHER, FORMAT, ITERATIONS, KDF, MIN_PASSPHRASE, VaultError, checkSettings, deriveKey, fromBackup, fromBase64, fromRows, newSettings, open, passphraseProblem, seal, toBackup, toBase64, toRows } from "../src/vaultcrypto.mjs";
import { FIELDS, cleanItem, createVault } from "../src/vault.mjs";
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
  for (const bad of [{ ...ok, iterations: 1000 }, { ...ok, iterations: 599_999 }, { ...ok, iterations: 1e12 }, { ...ok, iterations: "600000" }, { ...ok, v: 2 }, { ...ok, kdf: "MD5" }, { ...ok, cipher: "AES-128-CBC" }, { ...ok, salt: "AAAA" }, { ...ok, salt: "not base64!" }, { ...ok, format: "other" }, null, "x"]) {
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
  const { v } = await opened();
  await v.put({ id: "a:1", account: "1", fields: { card: CARD, cvv: "123", pin: "0000" } });
  assert.deepEqual(Object.keys(v.items[0].fields), ["card"]);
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
  await assert.rejects(() => v.restore(file.replace(/"body":"(.{20})./, '"body":"$1A'), PASS));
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

// A stand-in for Google Drive: files by ID, the requests it received, and
// the `drive.file` rule that an app sees only the files it created.
function fakeDrive({ foreign = [] } = {}) {
  const files = new Map(), calls = []; let n = 0;
  for (const f of foreign) files.set(f.id, { ...f, foreign: true });
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, trashed: false, parents: f.parents ?? [] });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input)), method = init.method ?? "GET", body = typeof init.body === "string" ? init.body : "";
    calls.push({ method, url: String(input), auth: init.headers?.Authorization ?? "", body });
    const id = url.pathname.split("/files/")[1];
    if (method === "GET" && !id) {
      const q = url.searchParams.get("q") ?? "", name = q.match(/name = '([^']*)'/)?.[1], folder = /mimeType = 'application\/vnd\.google-apps\.folder'/.test(q);
      return json({ files: [...files.values()].filter((f) => !f.foreign && f.name === name && (f.mimeType === "application/vnd.google-apps.folder") === folder).map(meta) });
    }
    if (method === "POST" && url.pathname.startsWith("/upload/")) {
      const parts = body.split(/--moneyspace-[0-9a-f]+(?:--)?\r?\n?/).filter((x) => x.trim());
      const info = JSON.parse(parts[0].split("\r\n\r\n")[1]), text = parts[1] ? parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "") : "";
      const f = { id: `file_${++n}_abcdefghij`, ...info, text }; files.set(f.id, f); return json(meta(f));
    }
    if (method === "POST") { const info = JSON.parse(body); const f = { id: `folder_${++n}_abcdefghij`, ...info }; files.set(f.id, f); return json(meta(f)); }
    const f = files.get(id);
    // A file the app did not create does not exist as far as the app can tell.
    if (!f || f.foreign) return json({ error: { status: "NOT_FOUND" } }, 404);
    if (method === "GET") return url.searchParams.get("alt") === "media" ? new Response(f.text ?? "", { status: 200 }) : json(meta(f));
    if (method === "PATCH") { f.text = body; return json(meta(f)); }
    return json({ error: { status: "INVALID_ARGUMENT" } }, 400);
  };
  return { files, calls, fetchImpl };
}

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
