/**
 * Integration test for a NEW, EMPTY, PRIVATE spreadsheet with invented
 * records. Never add this file to a spreadsheet that holds real data:
 * setupSyntheticSpreadsheet refuses anything but an empty file, and the
 * tests refuse any file it did not set up.
 *
 * 1. setupSyntheticSpreadsheet()   once
 * 2. integrationTest()             reads results in the "Test Results" tab
 */

var TEST_MARK = "synthetic-test";

function setupSyntheticSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sheets = ss.getSheets();
  if (sheets.length !== 1 || sheets[0].getLastRow() > 0) throw new Error("Only for a new, empty spreadsheet.");
  var today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  var config = { spreadsheet: ss.getId(), mark: TEST_MARK, overdueHours: 36, accounts: { "alpha:red": { name: "Red Card" }, "alpha:chk": { name: "Meridian Checking" } } };
  var tabs = {
    "Accounts": [["Account", "Institution", "Type", "Balance USD", "Snapshot"], ["Red Card", "Alpha Bank", "Credit", 120.5, today], ["Meridian Checking", "Meridian Bank", "Bank", 900, today]],
    "Spending": [["Month", "Category", "Net USD"]], "Deadlines": [["Account", "Due date"]], "Transfers": [["Date", "Description", "Amount USD"]], "Settings": [["Key", "Value"], ["currency", "USD"]],
    "US Transactions": [["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Spending status", "Currency"], [today, "CORNER GROCER 12", 31.4, "Groceries", "Purchase", "Red Card", "alpha", "red", "a-1", "Included", "USD"]],
    "Engine State": [], "Engine Config": [[JSON.stringify(config)]], "Refresh Health": [], "Refresh Runs": [],
    "Staging Runs": [__m.staging.RUN_COLUMNS], "Staging Records": [__m.staging.RECORD_COLUMNS], "Test Results": [["step", "ok", "ms", "detail"]]
  };
  var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } }; };
  var requests = [], id = 1000;
  Object.keys(tabs).forEach(function (name) {
    id += 1;
    requests.push({ addSheet: { properties: { sheetId: id, title: name } } });
    if (tabs[name].length) requests.push({ updateCells: { start: { sheetId: id, rowIndex: 0, columnIndex: 0 }, rows: tabs[name].map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } });
  });
  Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
  SpreadsheetApp.flush();
  return "ready";
}

function integrationTest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), config = config_(ss);
  if (config.mark !== TEST_MARK) throw new Error("This is not the synthetic test spreadsheet.");
  var results = [], today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"), n = 0;
  var rowsOf = function (name) { return ss.getSheetByName(name).getDataRange().getValues().filter(function (r) { return r.join("") !== ""; }); };
  var health = function () { return json_(chunks_(ss, ENGINE_TABS.health), {}); };
  var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } }; };
  var append = function (name, rows) { return { appendCells: { sheetId: ss.getSheetByName(name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } }; };
  var deliver = function (count) {
    n += 1;
    var runId = "t" + n + "-" + Date.now(), at = new Date().toISOString(), records = [];
    for (var i = 0; i < count; i += 1) records.push(__m.staging.stage(runId, "transaction", "red", runId + "-" + i, today, { date: today, outflowCents: 100 + i, description: "QUIET CORNER BOOKS " + i }));
    var run = __m.staging.manifest({ runId: runId, provider: "alpha", source: "integration test", startedAt: at, finishedAt: at, accountsExpected: ["red"], accountsReturned: ["red"], pages: [{ request: "t", pages: 1, reachedEnd: true }] }, records);
    Sheets.Spreadsheets.batchUpdate({ requests: [append(ENGINE_TABS.runs, [__m.staging.runToRow(run)]), append(ENGINE_TABS.records, records.map(__m.staging.recordToRow))] }, ss.getId());
    SpreadsheetApp.flush();
  };
  var step = function (name, work) {
    var started = Date.now(), ok = false, detail = "";
    try { detail = String(work()); ok = detail.indexOf("WRONG") !== 0; } catch (e) { detail = "threw: " + e.message; }
    results.push([name, ok, Date.now() - started, detail]);
  };
  var expect = function (truth, text) { return (truth ? "" : "WRONG: ") + text; };

  step("accept the data as it stands", function () { adoptCurrent(); return expect(!!json_(chunks_(ss, ENGINE_TABS.state), {}).digest, "mark stored"); });
  step("one delivery is committed and read back", function () {
    var before = rowsOf("US Transactions").length; deliver(1);
    var status = refreshRun(), h = health();
    return expect(status === "SUCCESS" && rowsOf("US Transactions").length === before + 1 && h.writeVerification === "passed" && h.committed === true, status + ", rows " + rowsOf("US Transactions").length + ", read-back " + h.writeVerification);
  });
  step("the same run again changes nothing", function () {
    var before = rowsOf("US Transactions").length, audit = rowsOf(ENGINE_TABS.audit).length, status = refreshRun();
    return expect(rowsOf("US Transactions").length === before && rowsOf(ENGINE_TABS.audit).length === audit, status + ", rows unchanged");
  });
  step("a batch with one bad request applies nothing", function () {
    var before = rowsOf("US Transactions").length, threw = false;
    try { Sheets.Spreadsheets.batchUpdate({ requests: [append("US Transactions", [[today, "MUST NOT APPEAR", 1]]), { updateCells: { start: { sheetId: 987654321, rowIndex: 0, columnIndex: 0 }, rows: [{ values: [cell("x")] }], fields: "userEnteredValue" } }] }, ss.getId()); } catch (e) { threw = true; }
    SpreadsheetApp.flush();
    return expect(threw && rowsOf("US Transactions").length === before, "refused: " + threw + ", rows " + rowsOf("US Transactions").length);
  });
  step("a hand edit to a verified figure stops the engine", function () {
    var range = ss.getSheetByName("US Transactions").getRange(2, 3), was = range.getValue();
    range.setValue(1); SpreadsheetApp.flush(); deliver(1);
    var before = rowsOf("US Transactions").length, status = refreshRun(), state = health().state;
    range.setValue(was); SpreadsheetApp.flush();
    var after = refreshRun();
    return expect(status === "FAILED" && state === "changed outside the engine" && rowsOf("US Transactions").length === before + 1 && after === "SUCCESS", status + " / " + state + " / then " + after);
  });
  step("a refresh that never came is reported", function () {
    var h = health(); h.lastGoodAt = new Date(Date.now() - 72 * 3600000).toISOString();
    store_(ss).apply({ health: h });
    PropertiesService.getScriptProperties().setProperty("lastNotified", "current");
    var state = watchdogRun();
    return expect(state === "overdue", state + " (an email should arrive, with no figures)");
  });
  step("300 records in one delivery", function () {
    var before = rowsOf("US Transactions").length; deliver(300);
    var status = refreshRun();
    return expect(status === "SUCCESS" && rowsOf("US Transactions").length === before + 300, status + ", rows " + rowsOf("US Transactions").length);
  });
  step("an idle run", function () { return expect(refreshRun() === "SUCCESS", "nothing to do"); });

  Sheets.Spreadsheets.batchUpdate({ requests: [append("Test Results", [[new Date().toISOString(), "", "", "run"]].concat(results))] }, ss.getId());
  return results;
}
