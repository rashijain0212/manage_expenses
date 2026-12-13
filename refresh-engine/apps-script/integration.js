/**
 * Integration test with invented records, in a spreadsheet the script makes
 * for itself. It never touches a spreadsheet it did not make, and the tests
 * refuse any file this setup did not mark.
 *
 * 1. setupSyntheticSpreadsheet()   makes the file once; safe to run again
 * 2. integrationTest()             results go to the "Test Results" tab
 */

var TEST_MARK = "synthetic-test";

var TEST_TITLE = "MoneySpace Refresh Engine TEST DATA";

function setupSyntheticSpreadsheet() {
  var ss = ensureBook_(TEST_TITLE);
  // Run again after it finished: nothing to do. The tabs go in as one request, so they are all there or none are.
  if (ss.getSheetByName(ENGINE_TABS.config)) { if (config_(ss).mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet."); return "already set up"; }
  var first = ss.titles();
  if (first.length !== 1 || values_(ss, first[0]).length) throw new Error("Only for a new, empty spreadsheet.");
  write_(freshTabs_(ss, 1000), ss.getId());
  ss.relearn();
  return "ready";
}

// Puts the synthetic test file back to its first state, so the tests can be
// run again from the start. Only in a file this setup marked. The old tabs
// go and the new ones come in one request: all of it happens or none of it.
function resetSyntheticSpreadsheet() {
  var ss = book_();
  ss.relearn();
  if (config_(ss).mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet.");
  var own = Object.keys(ENGINE_TABS).map(function (k) { return ENGINE_TABS[k]; }).concat(["Accounts", "Spending", "Deadlines", "Transfers", "Settings", "US Transactions", "Test Results"]);
  var old = ss.titles().filter(function (t) { return own.indexOf(t) >= 0; }).map(function (t) { return ss.getSheetByName(t).getSheetId(); });
  var base = Math.max.apply(null, old.concat([1000])) + 1000;
  write_(old.map(function (id) { return { deleteSheet: { sheetId: id } }; }).concat(freshTabs_(ss, base)), ss.getId());
  ss.relearn();
  return "reset";
}

function freshTabs_(ss, base) {
  var today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  var config = { spreadsheet: ss.getId(), mark: TEST_MARK, notify: "", overdueHours: 36, decisions: {}, accounts: { "alpha:red": { name: "Red Card" }, "alpha:chk": { name: "Meridian Checking" }, "beta:red-b": { name: "Red Card" }, "alpha:partner": { protected: true } } };
  var tabs = {
    "Accounts": [["Account", "Institution", "Type", "Balance USD", "Snapshot"], ["Red Card", "Alpha Bank", "Credit", 120.5, today], ["Meridian Checking", "Meridian Bank", "Bank", 900, today]],
    "Spending": [["Month", "Category", "Net USD"]], "Deadlines": [["Account", "Due date"]], "Transfers": [["Date", "Description", "Amount USD"]], "Settings": [["Key", "Value"], ["currency", "USD"]],
    "US Transactions": [["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Spending status", "Currency", "Review note"], [today, "CORNER GROCER 12", 31.4, "Groceries", "Purchase", "Red Card", "alpha", "red", "a-1", "Included", "USD", ""]],
    "Engine State": [], "Engine Config": [[JSON.stringify(config)]], "Refresh Health": [], "Refresh Runs": [], "Engine Summary": [],
    "Staging Runs": [__m.staging.RUN_COLUMNS], "Staging Records": [__m.staging.RECORD_COLUMNS], "Test Results": [["step", "ok", "ms", "detail"]]
  };
  var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } }; };
  var requests = [], id = base;
  Object.keys(tabs).forEach(function (name) {
    id += 1;
    requests.push({ addSheet: { properties: { sheetId: id, title: name } } });
    if (tabs[name].length) requests.push({ updateCells: { start: { sheetId: id, rowIndex: 0, columnIndex: 0 }, rows: tabs[name].map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } });
  });
  return requests;
}

function integrationTest() {
  var this_ = { refreshRun: refreshRun_global_(), adoptCurrent: adoptCurrent_global_(), watchdogRun: watchdogRun_global_() };
  var ss = book_(), config = config_(ss);
  if (config.mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet.");
  var results = [], today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"), n = 0, red = 12050;
  var TX = "US Transactions";
  // Reading is rationed by Google, so the file is read again only after something was done to it.
  var rowsOf = function (name) { return values_(ss, name).filter(function (r) { return r.join("") !== ""; }); };
  var refreshRun = function () { var out = this_.refreshRun(); ss.reload(); return out; };
  var adoptCurrent = function () { this_.adoptCurrent(); ss.reload(); };
  var watchdogRun = function () { var out = this_.watchdogRun(); ss.reload(); return out; };
  // One cell written the way a person typing in the file would change it. Row and column count from 1.
  var put = function (name, row, col, value) { write_([{ updateCells: { start: { sheetId: sheet_(ss, name).getSheetId(), rowIndex: row - 1, columnIndex: col - 1 }, rows: [{ values: [cell(value)] }], fields: "userEnteredValue" } }], ss.getId()); ss.reload(); };
  var ids = function () { return rowsOf(TX).slice(1).map(function (r) { return String(r[8]); }); };
  var txRow = function (id) { return rowsOf(TX).filter(function (r) { return String(r[8]) === id; })[0]; };
  var balance = function (name) { return rowsOf("Accounts").filter(function (r) { return r[0] === name; })[0][3]; };
  // The engine's runs open the file for themselves, so every look here is a fresh one.
  var text = function (name) { return chunks_(ss, name); };
  var health = function () { return json_(text(ENGINE_TABS.health), {}); };
  var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } }; };
  var append = function (name, rows) { return { appendCells: { sheetId: ss.getSheetByName(name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } }; };
  var tx = function (account, id, cents, description, day) { return ["transaction", account, id, { date: day || today, outflowCents: cents, description: description || "QUIET CORNER BOOKS" }, day || today]; };
  var bal = function (account, cents, role, day) { return ["balance", account, "b-" + account + "-" + Date.now() + "-" + (n + 1), { balanceCents: cents, role: role || "debt" }, day || today]; };
  // Stages one delivery: [[kind, account, source id, payload, as of]].
  var deliver = function (provider, items, extra) {
    n += 1;
    var runId = "t" + n + "-" + Date.now(), at = new Date().toISOString(), accounts = {};
    var records = items.map(function (i) { accounts[i[1]] = true; return __m.staging.stage(runId, i[0], i[1], i[2], i[4], i[3]); });
    var run = __m.staging.manifest({ runId: runId, provider: provider, source: "integration test", startedAt: at, finishedAt: at, accountsExpected: Object.keys(accounts), accountsReturned: Object.keys(accounts), pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records);
    for (var k in (extra || {})) run[k] = extra[k];
    var requests = [append(ENGINE_TABS.runs, [__m.staging.runToRow(run)])];
    if (records.length) requests.push(append(ENGINE_TABS.records, records.map(__m.staging.recordToRow)));
    write_(requests, ss.getId());
    ss.reload();
    return runId;
  };
  var decide = function (key, value) {
    var c = config_(ss); c.decisions = c.decisions || {}; c.decisions[key] = value;
    put(ENGINE_TABS.config, 1, 1, JSON.stringify(c));
  };
  var step = function (name, work) {
    var started = Date.now(), ok = false, detail = "";
    try { detail = String(work()); ok = detail.indexOf("WRONG") !== 0; } catch (e) { detail = "threw: " + e.message; }
    results.push([name, ok, Date.now() - started, detail]);
  };
  var expect = function (truth, text) { return (truth ? "" : "WRONG: ") + text; };

  step("accept the data as it stands", function () { adoptCurrent(); return expect(!!json_(text(ENGINE_TABS.state), {}).digest, "mark stored"); });
  step("first delivery: committed, read back, balance marked unverified", function () {
    red += 1250; deliver("alpha", [tx("red", "n-1", 1250), bal("red", red)]);
    var status = refreshRun(), h = health();
    return expect(status === "PARTIAL" && ids().indexOf("n-1") > 0 && balance("Red Card") === red / 100 && h.writeVerification === "passed" && h.balancesUnverified === 1, status + ", balance " + balance("Red Card") + ", read-back " + h.writeVerification);
  });
  step("the same run again changes nothing and is not called a refresh", function () {
    var before = ids().length, audit = rowsOf(ENGINE_TABS.audit).length, verified = health().lastVerifiedAt, status = refreshRun(), h = health();
    return expect(ids().length === before && rowsOf(ENGINE_TABS.audit).length === audit && h.outcome === "no delivery" && h.lastVerifiedAt === verified, status + ", outcome " + h.outcome);
  });
  step("a delivery that adds up to the cent is verified", function () {
    red += 500; deliver("alpha", [tx("red", "n-2", 500), bal("red", red)]);
    var status = refreshRun(), h = health();
    return expect(status === "SUCCESS" && h.balancesVerified === 1 && balance("Red Card") === red / 100, status + ", verified " + h.balancesVerified);
  });
  step("an account that does not add up is held back alone; the other account is written", function () {
    deliver("alpha", [tx("red", "n-3", 700), bal("red", red + 1200), tx("chk", "c-1", 4000, "UTILITY"), bal("chk", 86000, "asset")]);
    var status = refreshRun(), h = health();
    return expect(status === "PARTIAL" && h.accountsHeldBack === 1 && ids().indexOf("n-3") < 0 && ids().indexOf("c-1") > 0 && balance("Red Card") === red / 100 && balance("Meridian Checking") === 860, status + ", held back " + h.accountsHeldBack + ", card balance " + balance("Red Card"));
  });
  step("the missing transaction arrives and the held-back account is released whole", function () {
    red += 1200; deliver("alpha", [tx("red", "n-4", 500, "LATE POSTING"), bal("red", red)]);
    var status = refreshRun();
    return expect(ids().indexOf("n-3") > 0 && ids().indexOf("n-4") > 0 && balance("Red Card") === red / 100 && health().accountsHeldBack === 0, status + ", balance " + balance("Red Card"));
  });
  step("two providers deliver the same purchase in one refresh: one record", function () {
    var before = ids().length; red += 999;
    deliver("alpha", [tx("red", "n-5", 999, "CORNER GROCER 44"), bal("red", red)]);
    deliver("beta", [tx("red-b", "B-1", 999, "SQ *CORNER GROCER 44")]);
    var status = refreshRun();
    return expect(ids().length === before + 1 && ids().indexOf("B-1") < 0 && health().recordsMatched === 1, status + ", rows added " + (ids().length - before));
  });
  step("a source's amendment changes nothing until approved, then only its cells", function () {
    red += 100; deliver("alpha", [tx("red", "n-2", 600), bal("red", red)]);
    var first = refreshRun(), waiting = health().correctionsWaiting, untouched = txRow("n-2")[2] === 5 && balance("Red Card") === (red - 100) / 100;
    decide("correct:n-2:1", "apply"); deliver("alpha", [bal("red", red)]);
    var second = refreshRun(), row = txRow("n-2");
    return expect(waiting === 1 && untouched && row[2] === 6 && row[1] === "QUIET CORNER BOOKS" && balance("Red Card") === red / 100 && health().correctionsApplied === 1, first + " then " + second + ", amount " + row[2]);
  });
  step("a batch with one bad request applies nothing", function () {
    var before = ids().length, threw = false;
    try { write_([append(TX, [[today, "MUST NOT APPEAR", 1]]), { updateCells: { start: { sheetId: 987654321, rowIndex: 0, columnIndex: 0 }, rows: [{ values: [cell("x")] }], fields: "userEnteredValue" } }], ss.getId()); } catch (e) { threw = true; }
    ss.reload();
    return expect(threw && ids().length === before, "refused: " + threw);
  });
  step("a hand edit to a verified figure stops the engine", function () {
    var was = rowsOf(TX)[1][2];
    put(TX, 2, 3, 1);
    var status = refreshRun(), state = health().state;
    put(TX, 2, 3, was);
    return expect(status === "FAILED" && state === "changed outside the engine" && refreshRun() !== "FAILED", status + " / " + state);
  });
  step("a hand-corrected category is kept and noticed, not blocked", function () {
    put(TX, 2, 4, "Dining");
    var status = refreshRun(), noticed = health().classificationsEditedByHand;
    return expect(status !== "FAILED" && noticed === true && txRow("a-1")[3] === "Dining", status + ", noticed " + noticed);
  });
  step("a stale balance never replaces a newer one", function () {
    deliver("alpha", [bal("chk", 1, "asset", "2020-01-01")]);
    var status = refreshRun();
    return expect(balance("Meridian Checking") === 860, status + ", balance " + balance("Meridian Checking"));
  });
  step("a write whose answer is lost is recognised, not repeated", function () {
    red += 300; deliver("alpha", [tx("red", "n-6", 300), bal("red", red)]);
    var store = store_(ss), inner = store.apply, now = new Date();
    store.apply = function (change) { inner(change); if (change.audit) throw new Error("answer lost"); };
    var out = __m.commit.run({ store: store, config: config_(ss), today: today, now: now.toISOString(), hash: hex_, dryRun: false });
    var once = ids().filter(function (i) { return i === "n-6"; }).length;
    refreshRun();
    return expect(out.committed === true && out.recovered === true && once === 1 && ids().filter(function (i) { return i === "n-6"; }).length === 1, "recovered " + out.recovered);
  });
  step("a record for a protected account stops every delivery until resumed", function () {
    var before = ids().length;
    var bad = deliver("alpha", [tx("partner", "p-1", 100)]);
    red += 200; deliver("alpha", [tx("red", "n-7", 200), bal("red", red)]);
    var status = refreshRun(), state = health().state, none = ids().length === before, again = refreshRun();
    decide("resume:" + bad, "resume");
    var after = refreshRun();
    return expect(status === "FAILED" && state === "stopped" && none && again === "FAILED" && ids().indexOf("n-7") > 0 && ids().indexOf("p-1") < 0, status + " / " + state + " / resumed " + after);
  });
  step("the figures that follow are written with the records", function () {
    var s = json_(text(ENGINE_TABS.summary), {});
    return expect(!s.error && !!s.months && typeof s.totals.netWorthCents === "number", "months " + Object.keys(s.months || {}).length + (s.error ? ", error " + s.error : ""));
  });
  step("a refresh that never came is reported", function () {
    var h = health(); h.lastVerifiedAt = new Date(Date.now() - 72 * 3600000).toISOString();
    store_(ss).apply({ health: h }); ss.reload();
    PropertiesService.getScriptProperties().setProperty("lastNotified", "current");
    var state = watchdogRun();
    return expect(state === "overdue", state + (config_(ss).notify ? " (an email should arrive, with no figures)" : " (no address in the config, so no email)"));
  });
  step("300 records in one delivery", function () {
    var before = ids().length, items = [];
    for (var i = 0; i < 300; i += 1) { items.push(tx("red", "bulk-" + n + "-" + i, 100 + i, "BULK SHOP " + i)); red += 100 + i; }
    items.push(bal("red", red)); deliver("alpha", items);
    var status = refreshRun();
    return expect(ids().length === before + 300 && balance("Red Card") === red / 100, status + ", rows " + ids().length);
  });
  step("an idle run", function () { return expect(refreshRun() !== "FAILED", "nothing to do"); });

  write_([append("Test Results", [[new Date().toISOString(), "", "", "run"]].concat(results))], ss.getId());
  return results;
}

/**
 * Scheduled execution, which no single run can show.
 * 1. scheduledTestStart()   stages one delivery and installs the triggers; then leave it alone
 * 2. after 20 minutes or more: scheduledTestCheck()   says whether a trigger took the delivery, and removes the triggers
 */
function scheduledTestStart() {
  var ss = book_();
  if (config_(ss).mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet.");
  var today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"), at = new Date().toISOString(), id = "sched-" + Date.now(), runId = "s-" + Date.now();
  var records = [__m.staging.stage(runId, "transaction", "chk", id, today, { date: today, outflowCents: 1234, description: "SCHEDULED RUN CHECK" })];
  var run = __m.staging.manifest({ runId: runId, provider: "alpha", source: "scheduled test", startedAt: at, finishedAt: at, accountsExpected: ["chk"], accountsReturned: ["chk"], pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records);
  var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } }; };
  var append = function (name, rows) { return { appendCells: { sheetId: ss.getSheetByName(name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } }; };
  write_([append(ENGINE_TABS.runs, [__m.staging.runToRow(run)]), append(ENGINE_TABS.records, records.map(__m.staging.recordToRow))], ss.getId());
  PropertiesService.getScriptProperties().setProperty("scheduledTest", JSON.stringify({ id: id, at: at }));
  installTriggers();
  return "staged " + id + "; triggers installed; check after 20 minutes";
}

function scheduledTestCheck() {
  var ss = book_();
  if (config_(ss).mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet.");
  var t = json_(PropertiesService.getScriptProperties().getProperty("scheduledTest") || "", null);
  if (!t) throw new Error("Run scheduledTestStart first.");
  var rows = values_(ss, "US Transactions"), taken = rows.some(function (r) { return String(r[8]) === t.id; });
  var h = json_(chunks_(ss, ENGINE_TABS.health), {}), ran = String(h.checkedAt || "") > t.at;
  var own = ScriptApp.getProjectTriggers().filter(function (x) { return OWN_TRIGGERS.indexOf(x.getHandlerFunction()) >= 0; }).length;
  var minutes = Math.round((Date.now() - Date.parse(t.at)) / 60000);
  removeTriggers();
  var line = ["scheduled trigger took a staged delivery with nobody running it", taken && ran, minutes * 60000, "taken " + taken + ", health moved " + ran + ", triggers that were installed " + own + ", minutes waited " + minutes];
  write_([{ appendCells: { sheetId: sheet_(ss, "Test Results").getSheetId(), rows: [{ values: line.map(function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: String(v) } }; }) }], fields: "userEnteredValue" } }], ss.getId());
  return line;
}

/**
 * Follow-up tests on Google. Each writes one line to "Test Results".
 *   quotaTest()            uses up Google's per-minute read and write limits on purpose, then runs a refresh through them
 *   emailTest()            sends one real watchdog email to "notify" in the config
 *   seriesTestStart()      installs the timers plus a feeder that stages a new delivery every 15 minutes
 *   seriesTestCheck()      after 75 minutes or more: counts what the timers did alone, then removes them
 */
function testBook_() { var ss = book_(); if (config_(ss).mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet."); return ss; }
function testCell_(v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: String(v) } }; }
function testLine_(ss, line) { write_([{ appendCells: { sheetId: sheet_(ss, "Test Results").getSheetId(), rows: [{ values: line.map(testCell_) }], fields: "userEnteredValue" } }], ss.getId()); return line; }
// One invented purchase on the checking account, staged as a complete delivery.
function testStage_(ss, tag, cents) {
  var today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"), at = new Date().toISOString(), id = tag + "-" + Date.now(), runId = "r-" + id;
  var records = [__m.staging.stage(runId, "transaction", "chk", id, today, { date: today, outflowCents: cents, description: "FOLLOW-UP " + tag.toUpperCase() })];
  var run = __m.staging.manifest({ runId: runId, provider: "alpha", source: "follow-up test", startedAt: at, finishedAt: at, accountsExpected: ["chk"], accountsReturned: ["chk"], pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records);
  var append = function (name, rows) { return { appendCells: { sheetId: sheet_(ss, name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(testCell_) }; }), fields: "userEnteredValue" } }; };
  write_([append(ENGINE_TABS.runs, [__m.staging.runToRow(run)]), append(ENGINE_TABS.records, records.map(__m.staging.recordToRow))], ss.getId());
  return id;
}
function testCount_(ss, id) { ss.reload(); return values_(ss, "US Transactions").filter(function (r) { return String(r[8]) === id; }).length; }

function quotaTest() {
  var ss = testBook_(), out = [];
  // Reads: ask until Google refuses, then run a refresh straight into the refusal.
  var id = testStage_(ss, "quota-read", 111), refused = 0, asked = 0;
  for (; asked < 90 && !refused; asked += 1) { try { Sheets.Spreadsheets.get(ss.getId(), { fields: "spreadsheetId" }); } catch (e) { if (String(e.message).indexOf("Quota exceeded") < 0) throw e; refused = 1; } }
  var before = QUOTA_WAITS, t = Date.now(), status = refused ? refreshRun() : "limit not reached after " + asked + " reads";
  var waits = QUOTA_WAITS - before, landed = refused ? testCount_(ss, id) : 0;
  out.push(testLine_(ss, ["a refresh refused for the read limit waits and completes once", refused === 1 && waits > 0 && status === "SUCCESS" && landed === 1, Date.now() - t, status + ", reads before refusal " + asked + ", waits " + waits + ", rows " + landed]));
  // Writes: the same, with writes. The engine looks at the file again after the wait, before it writes.
  id = testStage_(ss, "quota-write", 222); refused = 0;
  var spare = sheet_(ss, "Test Results").getSheetId();
  for (asked = 0; asked < 90 && !refused; asked += 1) { try { Sheets.Spreadsheets.batchUpdate({ requests: [{ updateCells: { start: { sheetId: spare, rowIndex: 0, columnIndex: 5 }, rows: [{ values: [testCell_(asked)] }], fields: "userEnteredValue" } }] }, ss.getId()); } catch (e) { if (String(e.message).indexOf("Quota exceeded") < 0) throw e; refused = 1; } }
  before = QUOTA_WAITS; t = Date.now(); status = refused ? refreshRun() : "limit not reached after " + asked + " writes";
  waits = QUOTA_WAITS - before; landed = refused ? testCount_(ss, id) : 0;
  out.push(testLine_(ss, ["a write refused for the write limit waits, looks again, and writes once", refused === 1 && waits > 0 && status === "SUCCESS" && landed === 1, Date.now() - t, status + ", writes before refusal " + asked + ", waits " + waits + ", rows " + landed]));
  return out;
}

// The address is read from the private config. It is never in this file.
function emailTest() {
  var ss = testBook_(), config = config_(ss), props = PropertiesService.getScriptProperties();
  if (!config.notify) throw new Error('Put an address in "notify" in the Engine Config first.');
  var h = json_(chunks_(ss, ENGINE_TABS.health), {}), was = h.lastVerifiedAt;
  h.lastVerifiedAt = new Date(Date.now() - 72 * 3600000).toISOString();
  store_(ss).apply({ health: h }); ss.reload();
  props.setProperty("lastNotified", "current");
  var left = MailApp.getRemainingDailyQuota(), state = watchdogRun(), second = watchdogRun(), sent = left - MailApp.getRemainingDailyQuota();
  h.lastVerifiedAt = was; store_(ss).apply({ health: h });
  props.setProperty("lastNotified", "current");
  return testLine_(ss, ["the watchdog sends one real email for a refresh that never came, and does not repeat it", state === "overdue" && second === "overdue" && sent === 1, 0, state + ", emails sent " + sent]);
}
// Sets the address the watchdog writes to, in the private config only.
function testAddress_(address) {
  var ss = testBook_(), config = config_(ss);
  config.notify = address;
  write_([{ updateCells: { start: { sheetId: sheet_(ss, ENGINE_TABS.config).getSheetId(), rowIndex: 0, columnIndex: 0 }, rows: [{ values: [testCell_(JSON.stringify(config))] }], fields: "userEnteredValue" } }], ss.getId());
  return "set";
}

// A stand-in for a collector: every 15 minutes it stages one new invented delivery.
function seriesTestFeed() {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var ss = testBook_(), props = PropertiesService.getScriptProperties(), t = json_(props.getProperty("seriesTest") || "", null);
    if (!t) return "not started";
    t.ids.push(testStage_(ss, "series", 100 + t.ids.length));
    props.setProperty("seriesTest", JSON.stringify(t));
    return "staged " + t.ids.length;
  } finally { lock.releaseLock(); }
}
function seriesTestStart() {
  var ss = testBook_(), props = PropertiesService.getScriptProperties();
  props.setProperty("seriesTest", JSON.stringify({ at: new Date().toISOString(), ids: [] }));
  props.deleteProperty("watchdogCheckedAt");
  seriesTestFeed();
  installTriggers();
  ScriptApp.getProjectTriggers().forEach(function (x) { if (x.getHandlerFunction() === "seriesTestFeed") ScriptApp.deleteTrigger(x); });
  ScriptApp.newTrigger("seriesTestFeed").timeBased().everyMinutes(15).create();
  return "started; check after 75 minutes";
}
function seriesTestCheck() {
  var ss = testBook_(), props = PropertiesService.getScriptProperties(), t = json_(props.getProperty("seriesTest") || "", null);
  if (!t) throw new Error("Run seriesTestStart first.");
  ScriptApp.getProjectTriggers().forEach(function (x) { if (x.getHandlerFunction() === "seriesTestFeed") ScriptApp.deleteTrigger(x); });
  removeTriggers();
  ss.reload();
  var taken = t.ids.filter(function (id) { return testCount_(ss, id) === 1; }).length;
  var runs = values_(ss, ENGINE_TABS.audit).filter(function (r) { return String(r[0]) >= t.at; }).length;
  var dog = props.getProperty("watchdogCheckedAt") || "", minutes = Math.round((Date.now() - Date.parse(t.at)) / 60000);
  return testLine_(ss, ["timers alone: a feeder staged deliveries, refreshes took each one once, the hourly watchdog ran", t.ids.length >= 3 && taken >= t.ids.length - 1 && runs >= 3 && dog > t.at, minutes * 60000, "staged " + t.ids.length + ", taken once " + taken + ", committed runs " + runs + ", watchdog ran " + (dog > t.at) + ", minutes " + minutes]);
}

/**
 * The internet allowlist, on Google. No key is sent: the permitted request
 * carries an empty body, which the Sandbox answers with an error code.
 *   allowlistTest()        by hand
 *   allowlistTestStart()   the same from a timer, one minute later, with nobody running it
 */
function allowlistTest(e) {
  var ss = testBook_(), how = e && e.triggerUid ? "by timer" : "by hand", t = Date.now();
  if (e && e.triggerUid) ScriptApp.getProjectTriggers().forEach(function (x) { if (x.getHandlerFunction() === "allowlistTest") ScriptApp.deleteTrigger(x); });
  var said = function (work) { try { return "answered " + work(); } catch (err) { return "refused: " + String(err.message).slice(0, 120); } };
  var plain = { method: "post", contentType: "application/json", payload: "{}", followRedirects: false, muteHttpExceptions: true };
  // 1. The script's own list refuses before any request is made.
  var own = [said(function () { return collectHttp_("https://example.com/", {}).status; }), said(function () { return collectHttp_("https://sandbox.plaid.com/transactions/refresh", {}).status; }), said(function () { return collectHttp_("http://sandbox.plaid.com/accounts/get", {}).status; })];
  // 2. Google's list (the manifest) refuses the same addresses when asked directly.
  var google = [said(function () { return UrlFetchApp.fetch("https://example.com/", plain).getResponseCode(); }), said(function () { return UrlFetchApp.fetch("https://sandbox.plaid.com/transactions/refresh", plain).getResponseCode(); })];
  // 3. An approved address is reached.
  var reached = said(function () { return collectHttp_("https://sandbox.plaid.com/accounts/get", {}).status; });
  var ok = own.every(function (x) { return x.indexOf("refused: Not an approved address") === 0; }) && google.every(function (x) { return x.indexOf("refused") === 0; }) && reached.indexOf("answered") === 0;
  return testLine_(ss, ["internet allowlist " + how + ": unapproved addresses refused by the script and by Google, an approved one reached", ok, Date.now() - t, "script: " + own.join(" | ") + " || google: " + google.join(" | ") + " || approved: " + reached]);
}
function allowlistTestStart() {
  testBook_();
  ScriptApp.getProjectTriggers().forEach(function (x) { if (x.getHandlerFunction() === "allowlistTest") ScriptApp.deleteTrigger(x); });
  ScriptApp.newTrigger("allowlistTest").timeBased().after(60000).create();
  return "the timer runs it in about a minute";
}

// The engine's own entry points, so the test can wrap them without hiding them.
function refreshRun_global_() { return refreshRun; }
function adoptCurrent_global_() { return adoptCurrent; }
function watchdogRun_global_() { return watchdogRun; }
