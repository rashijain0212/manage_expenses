// The single Apps Script file: built from the modules, and run against a
// stand-in for Google's services. Not a test on Google itself.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build, buildTest, MODULES } from "../refresh-engine/build.mjs";
import { manifest, stage, runToRow, recordToRow, RUN_COLUMNS, RECORD_COLUMNS } from "../refresh-engine/staging.mjs";
import { digestOf } from "../refresh-engine/engine.mjs";
import { fromSheet } from "../src/datastore.mjs";
import { collect, HOST } from "../refresh-engine/collect-plaid.mjs";
import { WHITELIST, KEYS } from "../refresh-engine/collector.mjs";
import { fakePlaid, txn } from "./fakeplaid.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const built = build(), builtTest = buildTest();

// A stand-in for Google's services. One spreadsheet, reached only through the
// Sheets API, as on Google. `tabs` null means no spreadsheet exists yet.
function standIn(tabs) {
  const sheets = Object.entries(tabs ?? {}).map(([name, rows], i) => ({ name, id: i + 1, rows }));
  const ID = "stand-in";
  let exists = tabs !== null, zone = "UTC";
  const log = { mail: [], batches: 0, failNext: false, triggers: [], existing: [], deleted: [], created: [], gets: 0, reads: 0, quota: 0, slept: 0, fetches: [], hours: {}, plaid: null };
  // Google's limit: the next `quota` requests are refused before anything is done.
  const limit = () => { if (log.quota > 0) { log.quota -= 1; throw new Error("Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'"); } };
  const value = (c) => { const v = c.userEnteredValue; return "numberValue" in v ? v.numberValue : "boolValue" in v ? v.boolValue : v.stringValue; };
  const gone = () => { throw new Error("Requested entity was not found."); };
  // As Google returns values: rows cut at their last filled cell, empty rows at the end left out.
  const trimmed = (rows) => { const out = rows.map((r) => { const x = Array.from(r, (c) => c ?? ""); while (x.length && x[x.length - 1] === "") x.pop(); return x; }); while (out.length && !out[out.length - 1].length) out.pop(); return out; };
  const Sheets = { Spreadsheets: {
    get(id) { limit(); if (!exists || id !== ID) gone(); log.gets += 1; return { spreadsheetId: ID, properties: { timeZone: zone }, sheets: sheets.map((x) => ({ properties: { sheetId: x.id, title: x.name } })) }; },
    create({ properties }) { if (exists) throw new Error("the stand-in holds one spreadsheet"); exists = true; zone = properties.timeZone ?? "UTC"; log.created.push(properties.title); sheets.push({ name: "Sheet1", id: 0, rows: [] }); return { spreadsheetId: ID }; },
    Values: { batchGet(id, { ranges }) { limit(); if (!exists || id !== ID) gone(); log.reads += 1; return { valueRanges: ranges.map((r) => { const name = r.slice(1, -1).replaceAll("''", "'"), values = trimmed(sheets.find((x) => x.name === name).rows); return values.length ? { range: r, values } : { range: r }; }) }; } },
    batchUpdate({ requests }, id) {
    if (log.onWrite) { const f = log.onWrite; log.onWrite = null; f(); }
    limit();
    if (!exists || id !== ID) gone();
    // As Google does: one bad request and nothing is applied.
    const coming = new Set(requests.filter((r) => r.addSheet).map((r) => r.addSheet.properties.sheetId));
    for (const r of requests) { if (r.addSheet || r.updateSpreadsheetProperties) continue; if (r.deleteSheet) { if (!sheets.some((s) => s.id === r.deleteSheet.sheetId)) throw new Error("Invalid request"); continue; } const id = r.appendCells ? r.appendCells.sheetId : r.updateCells?.start.sheetId; if (!sheets.some((s) => s.id === id) && !coming.has(id)) throw new Error("Invalid request"); }
    if (log.failNext) { log.failNext = false; throw new Error("Service unavailable"); }
    for (const r of requests) {
      if (r.updateSpreadsheetProperties) { zone = r.updateSpreadsheetProperties.properties.timeZone; continue; }
      if (r.deleteSheet) { sheets.splice(sheets.findIndex((x) => x.id === r.deleteSheet.sheetId), 1); continue; }
      if (r.addSheet) { if (sheets.some((x) => x.name === r.addSheet.properties.title || x.id === r.addSheet.properties.sheetId)) throw new Error("already exists"); sheets.push({ name: r.addSheet.properties.title, id: r.addSheet.properties.sheetId, rows: [] }); continue; }
      if (r.appendCells) { const s = sheets.find((x) => x.id === r.appendCells.sheetId); for (const row of r.appendCells.rows) s.rows.push(row.values.map(value)); continue; }
      const { start, rows } = r.updateCells, s = sheets.find((x) => x.id === start.sheetId);
      rows.forEach((row, i) => row.values.forEach((c, j) => { while (s.rows.length <= start.rowIndex + i) s.rows.push([]); s.rows[start.rowIndex + i][start.columnIndex + j] = value(c); }));
    }
    log.batches += 1;
  } } };
  const props = exists ? { spreadsheetId: ID } : {};
  const context = vm.createContext({
    Date, JSON, Math, Object, Array, String, Number, RegExp, Map, Set, Error, isNaN, parseInt, parseFloat,
    Sheets,
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, computeDigest: (_, text) => [...createHash("sha256").update(text).digest()].map((b) => (b > 127 ? b - 256 : b)), formatDate: (d) => d.toISOString().slice(0, 10), sleep: () => { log.slept += 1; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    MailApp: { getRemainingDailyQuota: () => 100 - log.mail.length, sendEmail: (to, subject, body) => log.mail.push({ to, subject, body }) },
    Logger: { log() {} },
    // As Google does with a urlFetchWhitelist: an address outside it is refused before anything is sent.
    UrlFetchApp: { fetch(url, options) {
      log.fetches.push({ url, options });
      if (!WHITELIST.some((prefix) => url.startsWith(prefix))) throw new Error("Request failed: the address is not in the allowed list");
      const a = log.plaid ? log.plaid.answer(url, JSON.parse(options.payload)) : { status: 400, body: { error_code: "INVALID_FIELD" } };
      return { getResponseCode: () => a.status, getContentText: () => (typeof a.body === "string" ? a.body : JSON.stringify(a.body)) };
    } },
    ScriptApp: { getProjectTriggers: () => log.existing, deleteTrigger(t) { log.deleted.push(t.getHandlerFunction()); }, newTrigger: (name) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => log.triggers.push(name) }), everyHours: (h) => ({ create: () => { log.hours[name] = h; log.triggers.push(name); } }), after: () => ({ create: () => log.triggers.push(name) }) }) }) },
  });
  vm.runInContext(built, context);
  vm.runInContext(builtTest, context);
  return { context, sheets, log, props, zone: () => zone, lose: () => { exists = false; }, call: (name, arg) => vm.runInContext(`${name}(${arg === undefined ? "" : JSON.stringify(arg)})`, context), tab: (name) => sheets.find((s) => s.name === name).rows };
}

const config = { spreadsheet: "stand-in", accounts: { "alpha:red": { name: "Red Card" }, "alpha:chk": { name: "Meridian Checking" } }, overdueHours: 36, notify: "owner@example.test" };
const today = new Date().toISOString().slice(0, 10);
const HEAD = ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Spending status", "Currency"];
const tabs = () => ({
  Accounts: [["Account", "Institution", "Type", "Balance USD", "Snapshot"], ["Red Card", "Alpha Bank", "Credit", 120.5, today], ["Meridian Checking", "Meridian Bank", "Bank", 900, today]],
  Spending: [["Month", "Category", "Net USD"]], Deadlines: [["Account", "Due date"]], Transfers: [["Date", "Description", "Amount USD"]], Settings: [["Key", "Value"], ["currency", "USD"]],
  "US Transactions": [HEAD, ["2026-11-20", "CORNER GROCER 12", 31.4, "Groceries", "Purchase", "Red Card", "alpha", "red", "a-1", "Included", "USD"]],
  "Engine State": [], "Engine Config": [[JSON.stringify(config)]], "Refresh Health": [], "Refresh Runs": [], "Engine Summary": [],
  "Staging Runs": [RUN_COLUMNS], "Staging Records": [RECORD_COLUMNS],
});
function deliver(g, runId, records) {
  const at = new Date().toISOString();
  g.tab("Staging Runs").push(runToRow(manifest({ runId, provider: "alpha", source: "test", startedAt: at, finishedAt: at, accountsExpected: ["red"], accountsReturned: ["red"], pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records)));
  for (const r of records) g.tab("Staging Records").push(recordToRow(r));
}

test("the integration test for Google runs clean on the stand-in, in a spreadsheet the script made itself", () => {
  const g = standIn(null);
  assert.throws(() => g.call("refreshRun"), /no spreadsheet yet/, "with no identifier it stops; it does not look for a file");
  assert.equal(g.call("setupSyntheticSpreadsheet"), "ready");
  assert.deepEqual(g.log.created, ["MoneySpace Refresh Engine TEST DATA"]); assert.equal(g.props.spreadsheetId, "stand-in");
  const results = g.call("integrationTest");
  assert.equal(JSON.stringify(results.filter((r) => r[1] !== true)), "[]", JSON.stringify(results));
  assert.equal(results.length, 18); assert.equal(g.log.mail.length, 0, "the synthetic config has no address until the owner adds one");
  // Reset: the same file, back to its first state, and the tests pass again from the start.
  assert.equal(g.call("resetSyntheticSpreadsheet"), "reset");
  assert.equal(g.log.created.length, 1); assert.equal(g.tab("US Transactions").length, 2); assert.equal(g.tab("Test Results").length, 1);
  assert.ok(g.sheets.some((x) => x.name === "Sheet1"), "a tab the setup did not make is left alone");
  assert.equal(JSON.stringify(g.call("integrationTest").filter((r) => r[1] !== true)), "[]");
  // Setup again: nothing made, nothing written.
  const batches = g.log.batches;
  assert.equal(g.call("setupSyntheticSpreadsheet"), "already set up");
  assert.equal(g.log.created.length, 1); assert.equal(g.log.batches, batches);
  // The stored file can no longer be opened: stop. No replacement is made.
  g.lose();
  assert.throws(() => g.call("setupSyntheticSpreadsheet"), /cannot be opened.*Nothing else is used/);
  assert.throws(() => g.call("refreshRun"), /cannot be opened/);
  assert.equal(g.log.created.length, 1);
});

test("a setup that stops after making the file finds the same file again", () => {
  const g = standIn(null);
  g.log.failNext = true; // the file is made, then writing its tabs fails
  assert.throws(() => g.call("setupSyntheticSpreadsheet"), /Service unavailable/);
  assert.equal(g.log.created.length, 1); assert.equal(g.props.spreadsheetId, "stand-in"); assert.equal(g.sheets.length, 1, "no tab was written");
  assert.equal(g.call("setupSyntheticSpreadsheet"), "ready");
  assert.equal(g.log.created.length, 1, "no second spreadsheet");
  assert.ok(g.sheets.some((x) => x.name === "Engine Config"));
});

test("the setup and the tests refuse a file they did not mark; lists from another file stop the run", () => {
  // In a spreadsheet with data, or one set up for something else, it refuses.
  const real = standIn(tabs());
  assert.throws(() => real.call("setupSyntheticSpreadsheet"), /not the synthetic test spreadsheet/);
  assert.throws(() => real.call("integrationTest"), /not the synthetic test spreadsheet/);
  assert.throws(() => real.call("resetSyntheticSpreadsheet"), /not the synthetic test spreadsheet/);
  assert.equal(real.tab("US Transactions").length, 2);
  const filled = standIn({ Sheet1: [["something"]] });
  assert.throws(() => filled.call("setupSyntheticSpreadsheet"), /empty spreadsheet/);
  const other = standIn({ ...tabs(), "Engine Config": [[JSON.stringify({ ...config, spreadsheet: "another-file" })]] });
  assert.throws(() => other.call("refreshRun"), /not set up for this spreadsheet/);
  assert.throws(() => other.call("adoptCurrent"), /not set up for this spreadsheet/);
});

test("the built file is what the build makes from the current modules", () => {
  assert.equal(readFileSync(new URL("../refresh-engine/dist/Code.gs", import.meta.url), "utf8"), built, "run: node refresh-engine/build.mjs");
  assert.doesNotMatch(built, /^\s*(import|export)\b/m);
  assert.equal(readFileSync(new URL("../refresh-engine/dist/IntegrationTest.gs", import.meta.url), "utf8"), builtTest);
});

test("every module exports the same names inside the built file", async () => {
  const g = standIn(tabs());
  for (const path of MODULES) {
    const name = path.replace(/^.*\//, "").replace(/\.mjs$/, "");
    const real = Object.keys(await import(`../${path}`)).sort();
    assert.deepEqual(vm.runInContext(`Object.keys(__m.${name}).sort()`, g.context), real, path);
  }
});

test("a run on the stand-in spreadsheet appends, updates, verifies and repeats safely", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "QUIET CORNER BOOKS" }), stage("r1", "balance", "red", "b1", today, { balanceCents: 14649, role: "debt" })]);
  assert.equal(g.call("refreshRun"), "PARTIAL"); // a first balance cannot be checked against anything
  const rows = g.tab("US Transactions");
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[2], [today, "QUIET CORNER BOOKS", 25.99, "", "", "Red Card", "alpha", "red", "n-1", "Review", "USD"]);
  assert.deepEqual(rows[1], ["2026-11-20", "CORNER GROCER 12", 31.4, "Groceries", "Purchase", "Red Card", "alpha", "red", "a-1", "Included", "USD"], "the existing row was not rewritten");
  assert.equal(g.tab("Accounts")[1][3], 146.49); assert.equal(g.tab("Accounts")[2][3], 900);
  const health = JSON.parse(g.tab("Refresh Health").map((r) => r[0]).join(""));
  assert.equal(health.writeVerification, "passed"); assert.equal(health.committed, true); assert.equal(health.recordsAdded, 1);
  assert.equal(g.tab("Refresh Runs").length, 1);
  // The same result as the modules give in Node on the same data.
  const state = JSON.parse(g.tab("Engine State").map((r) => r[0]).join(""));
  const byKey = { accounts: g.tab("Accounts"), spending: g.tab("Spending"), deadlines: g.tab("Deadlines"), transfers: g.tab("Transfers"), settings: g.tab("Settings"), transactions: rows.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c))) };
  assert.equal(state.digest, digestOf(fromSheet(byKey), config, hash));
  const before = g.log.batches;
  assert.equal(g.call("refreshRun"), "SUCCESS");
  assert.equal(rows.length, 3); assert.equal(g.tab("Refresh Runs").length, 1); assert.equal(g.log.batches, before + 1, "only the health record moved");
});

test("a request Google refuses leaves every tab as it was", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  const before = JSON.stringify(g.sheets.filter((s) => !/Refresh Health/.test(s.name)));
  g.log.failNext = true;
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(JSON.stringify(g.sheets.filter((s) => !/Refresh Health/.test(s.name))), before);
  assert.equal(g.call("refreshRun"), "SUCCESS");
  assert.equal(g.tab("US Transactions").length, 3);
});

test("a hand edit to verified figures stops the engine on the stand-in", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  g.tab("US Transactions")[1][2] = 1;
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(g.tab("US Transactions").length, 2);
  assert.equal(JSON.parse(g.tab("Refresh Health").map((r) => r[0]).join("")).state, "changed outside the engine");
});

test("on the stand-in: a state that cannot be read, or is missing, stops the run instead of starting again", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  assert.equal(g.call("refreshRun"), "SUCCESS");
  const state = g.tab("Engine State").map((r) => [...r]);
  deliver(g, "r2", [stage("r2", "transaction", "red", "n-2", today, { date: today, outflowCents: 100, description: "Y" })]);
  // Cut off mid-way.
  g.tab("Engine State")[0][0] = String(g.tab("Engine State")[0][0]).slice(0, 40);
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(g.tab("US Transactions").length, 3);
  assert.match(JSON.parse(g.tab("Refresh Health").map((r) => r[0]).join("")).reasons[0], /state cannot be read/);
  // Emptied, while the audit trail shows runs.
  g.tab("Engine State").forEach((r) => { r[0] = ""; });
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(g.tab("US Transactions").length, 3);
  // An audit line edited by hand.
  state.forEach((r, i) => { g.tab("Engine State")[i][0] = r[0]; });
  const line = g.tab("Refresh Runs")[0][2];
  g.tab("Refresh Runs")[0][2] = line.replace('"added":1', '"added":7');
  assert.equal(g.call("refreshRun"), "FAILED");
  // Restored: the waiting delivery is taken.
  g.tab("Refresh Runs")[0][2] = line;
  assert.equal(g.call("refreshRun"), "SUCCESS");
  assert.equal(g.tab("US Transactions").length, 4);
});

test("the watchdog emails once when no refresh was verified, with no figures", () => {
  const g = standIn(tabs());
  assert.equal(g.call("watchdogRun"), "never verified");
  assert.equal(g.call("watchdogRun"), "never verified");
  assert.equal(g.log.mail.length, 1); assert.doesNotMatch(g.log.mail[0].body, /\d+\.\d\d|\$/);
  assert.equal(g.log.mail[0].to, "owner@example.test", "the address comes from the private config");
  // Another trigger in the same project is not the engine's to remove.
  g.log.existing.push({ getHandlerFunction: () => "someoneElses" }, { getHandlerFunction: () => "refreshRun" });
  g.call("installTriggers");
  assert.deepEqual(g.log.triggers, ["refreshRun", "watchdogRun"]); assert.deepEqual(g.log.deleted, ["refreshRun"]);
});

test("the Sandbox collector pages to the end, talks only to the Sandbox, and never prints the key", async () => {
  const calls = [];
  const pages = [{ added: [{ transaction_id: "p-1", iso_currency_code: "USD", account_id: "red", amount: 5, date: "2026-12-11", name: "A", pending: false }], has_more: true, next_cursor: "c1" }, { added: [{ transaction_id: "p-2", iso_currency_code: "USD", account_id: "red", amount: 6.5, date: "2026-12-12", name: "B", pending: false }], has_more: false, next_cursor: "c2" }];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const path = url.slice(HOST.length);
    const data = path === "/sandbox/public_token/create" ? { public_token: "public-sandbox-x" } : path === "/item/public_token/exchange" ? { access_token: "access-sandbox-x", item_id: "item-1" } : path === "/transactions/sync" ? pages.shift() : { accounts: [{ account_id: "red", type: "credit", balances: { current: 11.5, iso_currency_code: "USD" } }] };
    return { ok: true, status: 200, json: async () => data };
  };
  const out = await collect({ clientId: "id", secret: "sandbox-secret", fetchImpl, runId: "r1" });
  assert.ok(calls.every((c) => c.url.startsWith("https://sandbox.plaid.com/")));
  assert.deepEqual(calls.filter((c) => c.url.endsWith("/transactions/sync")).map((c) => c.body.cursor), ["", "c1"]);
  assert.deepEqual(out.checks, []); assert.deepEqual(out.run.declared, { balance: 1, transaction: 2 }); assert.deepEqual(out.run.pages, [{ request: "transactions/sync", pages: 2, reachedEnd: true }]);
  assert.doesNotMatch(JSON.stringify(out), /sandbox-secret|access-sandbox/);
  const failing = async () => ({ ok: false, status: 400, json: async () => ({ error_code: "INVALID_API_KEYS", error_message: "secret sandbox-secret is wrong" }) });
  await assert.rejects(collect({ clientId: "id", secret: "sandbox-secret", fetchImpl: failing }), (e) => /INVALID_API_KEYS/.test(e.message) && !/sandbox-secret/.test(e.message));
  await assert.rejects(collect({ clientId: "", secret: "" }), /No Sandbox key/);
});

test("the built file has no number written with separators, which Google's editor refuses", () => {
  assert.doesNotMatch(built, /\b\d[\d_]*_\d/);
  assert.match(built, /\/ 86400000;/);
  // Found on Google on 13 Dec 2026: its parser at save time also refuses `??=` ("Unexpected token =").
  assert.doesNotMatch(built + builtTest, /\?\?=|\|\|=|&&=/);
});

test("the manifest asks for four permissions and no more; the internet is reached in one place, with redirects off", () => {
  const manifest = JSON.parse(readFileSync(new URL("../refresh-engine/apps-script/appsscript.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.oauthScopes, ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/script.scriptapp", "https://www.googleapis.com/auth/script.send_mail", "https://www.googleapis.com/auth/script.external_request"]);
  assert.deepEqual(manifest.urlFetchWhitelist, WHITELIST);
  assert.equal(manifest.runtimeVersion, "V8"); assert.equal(manifest.dependencies.enabledAdvancedServices[0].serviceId, "sheets");
  assert.equal(manifest.webapp, undefined, "no web app"); assert.equal(manifest.executionApi, undefined, "no way in from outside");
  assert.doesNotMatch(built + builtTest, /Session\.|DriveApp|SpreadsheetApp|openById|GmailApp|getUi\(|doGet|doPost|console\.log/);
  // The engine's file asks the internet once, through the checked function. The test file asks only to show Google refusing.
  assert.equal(built.split("UrlFetchApp.fetch(").length - 1, 1);
  assert.match(built, /UrlFetchApp\.fetch\(url, \{[^}]*followRedirects: false/);
  assert.equal(builtTest.split("UrlFetchApp.fetch(").length - 1, builtTest.split(", plain).getResponseCode()").length - 1); assert.match(builtTest, /var plain = \{.*followRedirects: false/);
  assert.doesNotMatch(built.slice(built.indexOf("apps-script/collect.js")), /Logger\.log/, "collection writes nothing to the log");
});

const synthetic = () => ({ ...tabs(), "Engine Config": [[JSON.stringify({ ...config, mark: "synthetic-test", accounts: { ...config.accounts, "plaid:chk": { name: "Meridian Checking" } } })]], "Test Results": [["test", "passed", "ms", "detail"]] });
const sandboxKey = (g) => { g.props[KEYS.env] = "sandbox"; g.props[KEYS.clientId] = "client-x"; g.props[KEYS.secret] = "sandbox-secret-x"; };

test("on the stand-in, with nobody in between: the Sandbox is asked, the answer staged, the cursor moved, and the engine commits it", () => {
  const g = standIn(synthetic());
  g.call("adoptCurrent"); sandboxKey(g);
  const held = [{ account_id: "chk", type: "depository", balances: { current: 874, iso_currency_code: "USD" } }];
  g.log.plaid = fakePlaid({ script: [{ added: [txn("t-1", 25.99)], next_cursor: "c1", has_more: true }, { added: [txn("t-2", 0.01)], next_cursor: "c2" }], accounts: held });
  assert.equal(g.call("collectRun"), "NOT SET UP");
  assert.equal(g.call("collectSetupSandbox"), "READY"); assert.equal(g.call("collectSetupSandbox"), "ALREADY SET UP");
  const batches = g.log.batches;
  assert.equal(g.call("collectRun"), "STAGED");
  assert.equal(g.log.batches - batches, 1, "the run and its records went in as one request");
  assert.equal(g.tab("Staging Runs").length, 2); assert.equal(g.tab("Staging Records").length, 4); assert.equal(JSON.parse(g.props[KEYS.cursor]).at, "c2");
  // The first balance from a new source has nothing before it to be checked against, and the engine says so.
  assert.equal(g.call("refreshRun"), "PARTIAL"); assert.match(g.tab("Refresh Health").map((r) => r[0]).join(""), /"balancesUnverified": 1/);
  assert.deepEqual(g.tab("US Transactions").slice(2).map((r) => [r[8], r[2], r[5]]), [["t-1", 25.99, "Meridian Checking"], ["t-2", 0.01, "Meridian Checking"]]);
  assert.equal(g.tab("Accounts")[2][3], 874);
  // Every request: an approved address, https, redirects off, and no key anywhere but the request to Plaid.
  for (const f of g.log.fetches) { assert.ok(WHITELIST.includes(f.url)); assert.equal(f.options.followRedirects, false); assert.equal(f.options.method, "post"); }
  const everything = JSON.stringify(g.sheets);
  assert.doesNotMatch(everything, /sandbox-secret-x|access-sandbox-x|client-x/, "no key or token in any tab");
  assert.match(g.call("collectionHealth"), /"lastStatus":"STAGED"/);
  // A staging write Google refuses: the cursor stays, and the next run covers the same ground once.
  g.log.plaid.script.push({ added: [txn("t-3", 5)], next_cursor: "c3" }, { added: [txn("t-3", 5)], next_cursor: "c3" });
  held[0].balances.current = 869;
  g.log.failNext = true;
  assert.throws(() => g.call("collectRun"), /Service unavailable/);
  assert.equal(JSON.parse(g.props[KEYS.cursor]).at, "c2"); assert.equal(g.tab("Staging Runs").length, 2);
  assert.equal(g.call("collectRun"), "STAGED"); assert.equal(JSON.parse(g.props[KEYS.cursor]).at, "c3");
  assert.equal(g.tab("Staging Records").filter((r) => r[3] === "t-3").length, 1);
  // The second delivery's balance agrees with the first plus what was spent: checked and taken.
  assert.equal(g.call("refreshRun"), "SUCCESS"); assert.equal(g.tab("Accounts")[2][3], 869); assert.equal(g.tab("US Transactions").filter((r) => r[8] === "t-3").length, 1);
});

test("collection stages invented money into the synthetic spreadsheet only; the stop switch stops it and deletes nothing", () => {
  // A spreadsheet that is not marked as the synthetic one: refused before anything is staged.
  const real = standIn(tabs()); sandboxKey(real);
  real.log.plaid = fakePlaid({ script: [{ added: [txn("t-1", 25.99)], next_cursor: "c1" }] });
  real.call("collectSetupSandbox");
  assert.throws(() => real.call("collectRun"), /synthetic test spreadsheet only/);
  assert.equal(real.tab("Staging Runs").length, 1); assert.equal(JSON.parse(real.props[KEYS.cursor]).at, "");
  const g = standIn(synthetic()); sandboxKey(g);
  g.log.plaid = fakePlaid({ script: [{ added: [txn("t-1", 25.99)], next_cursor: "c1" }] });
  g.call("collectSetupSandbox"); g.call("installCollection");
  assert.deepEqual(g.log.triggers, ["collectRun"]); assert.equal(g.log.hours.collectRun, 6);
  g.log.existing.push({ getHandlerFunction: () => "collectRun" }, { getHandlerFunction: () => "refreshRun" });
  const fetches = g.log.fetches.length, before = JSON.stringify(g.sheets), key = g.props[KEYS.secret], cursor = g.props[KEYS.cursor];
  assert.equal(g.call("collectionStop"), "stopped");
  assert.deepEqual(g.log.deleted, ["collectRun"], "only the collection timer; the engine's timers are left");
  assert.equal(g.call("collectRun"), "DISABLED"); assert.equal(g.log.fetches.length, fetches, "no request while stopped");
  assert.equal(JSON.stringify(g.sheets), before); assert.equal(g.props[KEYS.secret], key); assert.equal(g.props[KEYS.cursor], cursor);
  assert.equal(g.call("collectionResume"), "resumed"); assert.equal(g.call("collectRun"), "STAGED");
  // The watchdog says so once when collection is stopped, with the engine's own data in order.
  g.call("adoptCurrent"); g.call("refreshRun"); g.props.lastNotified = "current";
  g.call("collectionStop");
  assert.equal(g.call("watchdogRun"), "collection stopped"); assert.equal(g.call("watchdogRun"), "collection stopped");
  assert.equal(g.log.mail.length, 1); assert.match(g.log.mail[0].subject, /collection stopped/); assert.doesNotMatch(g.log.mail[0].body, /\d+\.\d\d/);
  g.call("collectionResume");
  // A delivery the engine refuses stays in the staging tabs, whole: nothing prunes them.
  g.log.plaid.script.push({ added: [txn("t-x", 7, { account_id: "not-on-the-list" })], next_cursor: "c2" });
  assert.equal(g.call("collectRun"), "STAGED");
  const stagedRows = JSON.stringify([g.tab("Staging Runs"), g.tab("Staging Records")]);
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(JSON.stringify([g.tab("Staging Runs"), g.tab("Staging Records")]), stagedRows, "the refused delivery is still there to be looked at");
  assert.equal(g.tab("Staging Records").filter((r) => r[3] === "t-x").length, 1);
  // The allowlist test for Google, on the stand-in: refused by the script, refused by the list, approved address reached.
  const line = g.call("allowlistTest");
  assert.equal(line[1], true, line[3]); assert.match(line[0], /by hand/);
  assert.equal(g.call("allowlistTest", { triggerUid: "1" })[1], true);
  assert.equal(g.log.fetches.filter((f) => f.url.startsWith("http://")).length, 0);
});

test("a request refused for Google's rate limit is waited out and asked again; a run costs few reads", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  g.log.quota = 3; // the next three requests are refused, whichever they are
  assert.equal(g.call("refreshRun"), "SUCCESS");
  assert.equal(g.log.slept, 3); assert.equal(g.tab("US Transactions").length, 3, "written once");
  // An ordinary run: no look at the tab list, three reads of the values (before, just before writing, after).
  deliver(g, "r2", [stage("r2", "transaction", "red", "n-2", today, { date: today, outflowCents: 100, description: "Y" })]);
  const gets = g.log.gets, reads = g.log.reads;
  assert.equal(g.call("refreshRun"), "SUCCESS");
  assert.equal(g.log.gets - gets, 0); assert.equal(g.log.reads - reads, 3);
  // An idle run reads once.
  const idle = g.log.reads;
  g.call("refreshRun");
  assert.equal(g.log.reads - idle, 1);
  // The limit never lifting is an error, not an endless wait.
  g.log.quota = 99;
  assert.throws(() => g.call("refreshRun"), /Quota exceeded/);
});

test("a write that had to wait for Google's limit is given up if the file moved meanwhile", () => {
  const g = standIn(tabs());
  g.call("adoptCurrent");
  deliver(g, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  // The engine's write is refused once; while it waits, someone types in the file.
  g.log.onWrite = () => { g.log.quota = 1; g.sheets.find((x) => x.name === "Accounts").rows[2][3] = 901; };
  assert.equal(g.call("refreshRun"), "FAILED");
  assert.equal(g.tab("US Transactions").length, 2, "nothing was written on top of the change");
  assert.equal(g.log.slept, 1);
  // Unchanged file: the wait is harmless and the write lands once.
  const h = standIn(tabs());
  h.call("adoptCurrent");
  deliver(h, "r1", [stage("r1", "transaction", "red", "n-1", today, { date: today, outflowCents: 2599, description: "X" })]);
  h.log.onWrite = () => { h.log.quota = 1; };
  assert.equal(h.call("refreshRun"), "SUCCESS");
  assert.equal(h.tab("US Transactions").length, 3); assert.equal(h.log.slept, 1);
});

test("the spreadsheet is made in, or moved to, America/Chicago; the follow-up tests run on the stand-in", () => {
  const g = standIn(null);
  g.call("setupSyntheticSpreadsheet");
  assert.equal(g.zone(), "America/Chicago");
  const old = standIn({ Sheet1: [] });
  old.call("setupSyntheticSpreadsheet");
  assert.equal(old.zone(), "America/Chicago", "an existing file is moved by running the setup again");
  // Email: refused without an address; with one, exactly one message, no figures.
  g.call("adoptCurrent");
  assert.throws(() => g.call("emailTest"), /notify/);
  g.call("testAddress_", "owner@example.test");
  assert.equal(g.call("emailTest")[1], true);
  assert.equal(g.log.mail.length, 1); assert.equal(g.log.mail[0].to, "owner@example.test"); assert.doesNotMatch(g.log.mail[0].subject + g.log.mail[0].body, /\d+\.\d\d/);
  // Series: the feeder stages, the refresh takes each once, the watchdog leaves its time.
  g.call("seriesTestStart");
  assert.deepEqual(g.log.triggers.slice(-3), ["refreshRun", "watchdogRun", "seriesTestFeed"]);
  for (let i = 0; i < 3; i += 1) { assert.equal(g.call("refreshRun"), "SUCCESS"); g.call("seriesTestFeed"); }
  g.call("refreshRun"); g.call("watchdogRun");
  const line = g.call("seriesTestCheck");
  assert.equal(line[1], true, line[3]);
});
