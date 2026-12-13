// The test copy differs from the app only by the listed changes; it never
// names the real Drive files, storage keys or spreadsheet; and each copy
// refuses the other's vault file even when handed its ID.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { BANNER, CHANGES, COPIED, SYNTHETIC_SHEET, build } from "../tools/staging.mjs";
import { fakeDrive } from "./fakedrive.mjs";
import * as realStore from "../src/vaultstore.mjs";
import { createVault } from "../src/vault.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const OUT = build(mkdtempSync(join(tmpdir(), "ms-staging-")));
const copy = (file) => import(join(OUT, file));
const PASS = "correct horse battery staple 42";

test("the test copy changes only the listed lines", () => {
  const changed = new Set([...CHANGES.map(([f]) => f), "styles.css"]);
  for (const name of COPIED) for (const path of statSync(join(ROOT, name)).isDirectory() ? walk(join(ROOT, name)) : [join(ROOT, name)]) {
    const rel = relative(ROOT, path);
    if (!changed.has(rel)) assert.ok(readFileSync(path).equals(readFileSync(join(OUT, rel))), `${rel} must be identical`);
  }
  for (const [file, , to] of CHANGES) assert.ok(readFileSync(join(OUT, file), "utf8").includes(to), `${file}: ${to.slice(0, 40)}`);
  assert.ok(readFileSync(join(OUT, "index.html"), "utf8").includes(BANNER));
  // The page's own network rule no longer allows the Sheets address at all.
  assert.match(readFileSync(join(OUT, "index.html"), "utf8"), /connect-src https:\/\/www\.googleapis\.com https:\/\/accounts\.google\.com/);
});

test("the test copy has its own Drive names, storage keys and cache, and none of the real ones", async () => {
  const [drive, store, data, manual, vaultapp] = await Promise.all(["src/drive.mjs", "src/vaultstore.mjs", "src/datastore.mjs", "src/drivedata.mjs", "src/vaultapp.mjs"].map(copy));
  assert.deepEqual([drive.FOLDER_NAME, store.VAULT_FILE, data.FINANCE_FILE, manual.MANUAL_FILE], ["MoneySpace-Staging", "vault.staging.enc.json", "finance.staging.json", "manual.staging.json"]);
  assert.deepEqual([vaultapp.KEY_VAULT, vaultapp.KEY_VAULT_REV], ["moneyspace-staging.vault", "moneyspace-staging.vault.rev"]);
  const all = [...walk(join(OUT, "src")), join(OUT, "app.mjs"), join(OUT, "sw.js"), join(OUT, "index.html")];
  for (const path of all) {
    const text = readFileSync(path, "utf8"), rel = relative(OUT, path);
    assert.ok(!text.includes('"moneyspace.'), `${rel}: a storage key of the real app`);
    assert.ok(!/= "(vault\.enc|finance|manual|finance\.test)\.json"/.test(text), `${rel}: a real file name`);
    assert.ok(!/(FOLDER_NAME|TEST_FOLDER) = "MoneySpace(-Test)?"/.test(text), `${rel}: a real folder name`);
    assert.ok(!text.includes("sheets.googleapis.com"), `${rel}: the Sheets address`);
    assert.ok(!text.includes("moneyspace-shell-"), `${rel}: the real cache name`);
  }
  // Every key the app keeps in the browser is covered: all of them start with the app's prefix.
  const keys = [...readFileSync(join(ROOT, "app.mjs"), "utf8").matchAll(/(?:local|session)Storage/g)].length;
  assert.ok(keys > 0);
  for (const file of ["app.mjs", "src/vaultapp.mjs", "src/auth.mjs"]) for (const m of readFileSync(join(ROOT, file), "utf8").matchAll(/const (KEY_\w+|STATE_KEY) = "([^"]+)"|, (KEY_\w+) = "([^"]+)"/g)) assert.match(m[2] ?? m[4], /^moneyspace\./, `${file}: ${m[1] ?? m[3]}`);
  const sw = readFileSync(join(OUT, "sw.js"), "utf8"), live = readFileSync(join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "moneyspace-staging-v\d+"/);
  assert.ok(sw.includes('k.startsWith("moneyspace-staging-") && k !== CACHE'));
  // Both directions: the real app removes only its own old caches too.
  assert.ok(live.includes('k.startsWith("moneyspace-shell-") && k !== CACHE'));
  const manifest = JSON.parse(readFileSync(join(OUT, "manifest.webmanifest"), "utf8"));
  assert.deepEqual([manifest.name, manifest.short_name, manifest.start_url, manifest.scope], ["MoneySpace TEST", "MS TEST", "./", "./"]);
});

test("the test copy reads no spreadsheet and accepts no link", async () => {
  const sheets = await copy("src/sheets.mjs");
  const fetchWas = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("no network in the test copy's sheet code"); };
  try {
    for (const link of ["https://docs.google.com/spreadsheets/d/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "https://example.test/app/#sheet=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ""]) assert.equal(sheets.parseSheetId(link), null);
    assert.equal(sheets.parseSheetId(SYNTHETIC_SHEET), SYNTHETIC_SHEET);
    assert.deepEqual((await sheets.discoverSheets("token")).map((s) => s.id), [SYNTHETIC_SHEET]);
    const read = await sheets.readSheet("token", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    assert.ok(read.byKey && typeof read.fingerprint === "string");
    assert.equal(calls, 0);
  } finally { globalThis.fetch = fetchWas; }
});

test("each copy refuses the other's vault file, even when handed its ID, and leaves it untouched", async () => {
  const drive = fakeDrive(), f = drive.fetchImpl, staging = await copy("src/vaultstore.mjs");
  // The real app makes its vault; the test copy makes its own, in the same Drive.
  const realId = await realStore.createVaultFile("t", f), testId = await staging.createVaultFile("t", f);
  const real = createVault(); real.attach(realStore.driveVaultStorage(async () => "t", realId, f)); await real.load(); await real.create(PASS);
  await real.put({ id: "x:1", label: "Everyday savings", kind: "bank", institution: "Meridian Bank", fields: { bankAccount: "000012345678" }, custom: [] });
  const realBytes = drive.files.get(realId).text;
  assert.ok(realBytes.length > 100);
  // Lookup by name: neither sees the other's file.
  assert.deepEqual(await staging.findVault("t", f), { id: testId, count: 1 });
  assert.deepEqual(await realStore.findVault("t", f), { id: realId, count: 1 });
  // The test copy, given the real vault's ID (as if it had read the real app's remembered ID).
  const wrong = staging.driveVaultStorage(async () => "t", realId, f);
  await assert.rejects(() => wrong.read(), (e) => e.code === "wrong_file" && /vault\.staging\.enc\.json/.test(e.message));
  const v = createVault(); v.attach(wrong);
  await assert.rejects(() => v.load(), (e) => e.code === "wrong_file");
  await assert.rejects(() => v.create(PASS), (e) => e.code === "wrong_file");
  assert.equal(drive.files.get(realId).text, realBytes);
  const before = drive.calls.length;
  await assert.rejects(() => wrong.read());
  assert.ok(drive.calls.slice(before).every((c) => c.method === "GET" && !c.url.includes("alt=media")), "only metadata was asked for");
  // And the reverse: the real app, given the test copy's ID.
  const back = realStore.driveVaultStorage(async () => "t", testId, f);
  await assert.rejects(() => back.read(), (e) => e.code === "wrong_file");
  const r = createVault(); r.attach(back);
  await assert.rejects(() => r.create(PASS), (e) => e.code === "wrong_file");
  assert.equal(drive.files.get(testId).text ?? "", "");
});

test("a remembered file is used as the vault only if Drive says it is one", async () => {
  const drive = fakeDrive({ foreign: [{ id: "foreign_file_abcdefghij", name: "vault.enc.json", text: "x" }] }), f = drive.fetchImpl;
  const id = await realStore.createVaultFile("t", f), file = drive.files.get(id), folder = drive.files.get(file.parents[0]);
  assert.equal((await realStore.checkVaultFile("t", id, f)).id, id);
  const refused = async (why) => assert.rejects(() => realStore.checkVaultFile("t", id, f), (e) => e.code === "wrong_file" && why.test(e.message));
  file.trashed = true; await refused(/Trash/); file.trashed = false;
  file.name = "finance.json"; await refused(/not named vault\.enc\.json/); file.name = "vault.enc.json";
  folder.name = "Other"; await refused(/not in the MoneySpace folder/); folder.name = "MoneySpace";
  const parents = file.parents; file.parents = []; await refused(/not in the MoneySpace folder/); file.parents = ["missing_folder_abcdefghij"]; await refused(/not in the MoneySpace folder/); file.parents = parents;
  folder.trashed = true; await refused(/not in the MoneySpace folder/); folder.trashed = false;
  await assert.rejects(() => realStore.checkVaultFile("t", folder.id, f), (e) => e.code === "wrong_file");
  // A file this app did not create cannot be seen at all.
  await assert.rejects(() => realStore.checkVaultFile("t", "foreign_file_abcdefghij", f), (e) => e.code === "not_found");
  assert.equal((await realStore.checkVaultFile("t", id, f)).name, "vault.enc.json");
});
