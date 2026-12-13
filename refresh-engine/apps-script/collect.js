
/**
 * Collection from a provider's Sandbox, on Google's own timer.
 *
 * This is the only place the script reaches the internet. It can call the
 * addresses in __m.collector.WHITELIST and no others: the list is checked
 * here, and Google checks the same list from the manifest
 * (urlFetchWhitelist). Redirects are not followed.
 *
 * The Sandbox key is typed by the owner into Project Settings > Script
 * Properties, never into a file or a chat:
 *   collect.env                 sandbox
 *   plaid.sandbox.client_id     (the client id)
 *   plaid.sandbox.secret        (the Sandbox secret)
 *
 * Invented money only: it stages into the synthetic test spreadsheet and
 * refuses any other. Nothing here writes to the log.
 */
var COLLECT_MARK = "synthetic-test", COLLECT_TRIGGER = "collectRun", COLLECT_HOURS = 6;

function collectHttp_(url, body) {
  if (!__m.collector.allowed(url)) throw new Error("Not an approved address.");
  var res = UrlFetchApp.fetch(url, { method: "post", contentType: "application/json", payload: JSON.stringify(body), followRedirects: false, muteHttpExceptions: true, validateHttpsCertificates: true });
  return { status: res.getResponseCode(), text: res.getContentText() };
}
function collectDeps_() {
  var props = PropertiesService.getScriptProperties(), ss = null;
  // Sandbox answers go into the synthetic spreadsheet, or nowhere.
  var book = function () { if (!ss) { var b = book_(); if (config_(b).mark !== COLLECT_MARK) throw new Error("Sandbox collection stages into the synthetic test spreadsheet only."); ss = b; } return ss; };
  var cell = function (v) { return { userEnteredValue: { stringValue: String(v == null ? "" : v) } }; };
  var append = function (b, name, rows) { return { appendCells: { sheetId: sheet_(b, name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } }; };
  return {
    http: collectHttp_,
    props: { get: function (k) { return props.getProperty(k); }, set: function (k, v) { props.setProperty(k, v); }, del: function (k) { props.deleteProperty(k); } },
    sleep: function (ms) { Utilities.sleep(ms); }, now: function () { return new Date().toISOString(); }, clock: function () { return Date.now(); }, hash: hex_,
    // The delivery as it sits in the file, read fresh each time: every run
    // row with that name, then its record rows, as text. Null when there is none.
    staged: function (runId) {
      var b = book(); b.reload();
      var text = function (r, width) { var out = []; for (var i = 0; i < width; i += 1) out.push(String(r[i] == null ? "" : r[i])); return out; };
      var runs = values_(b, ENGINE_TABS.runs).filter(function (r) { return String(r[0]) === runId; });
      if (!runs.length) return null;
      var records = values_(b, ENGINE_TABS.records).filter(function (r) { return String(r[0]) === runId; });
      return runs.map(function (r) { return text(r, __m.staging.RUN_COLUMNS.length); }).concat(records.map(function (r) { return text(r, __m.staging.RECORD_COLUMNS.length); }));
    },
    // The run and its records in one request: Google applies all of it or none.
    stage: function (run, records) {
      var b = book(), requests = [append(b, ENGINE_TABS.runs, [__m.staging.runToRow(run)])];
      if (records.length) requests.push(append(b, ENGINE_TABS.records, records.map(__m.staging.recordToRow)));
      write_(requests, b.getId());
    },
  };
}
// One at a time, and never while a refresh is writing: the same lock as the engine.
function collectLocked_(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: "BUSY" };
  try { return work(collectDeps_()); } finally { lock.releaseLock(); }
}
// Timer: asks the Sandbox for what is new and stages it. Returns a state, never data.
function collectRun() { return collectLocked_(function (d) { return __m.collector.collectPlaid(d); }).status; }
// By hand, once: makes the one Sandbox connection. Run again: nothing is made.
function collectSetupSandbox() { return collectLocked_(function (d) { return __m.collector.setupSandbox(d); }).status; }
// How collection is going: times and counts.
function collectionHealth() { return JSON.stringify(__m.collector.freshness(collectDeps_())); }

function removeCollection() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === COLLECT_TRIGGER) ScriptApp.deleteTrigger(t); });
}
function installCollection() {
  removeCollection();
  ScriptApp.newTrigger(COLLECT_TRIGGER).timeBased().everyHours(COLLECT_HOURS).create();
}
// The emergency stop. Collection stops at once and stays stopped; the
// spreadsheet, the staged deliveries, the cursor and the key are left as they are.
function collectionStop() {
  PropertiesService.getScriptProperties().setProperty(__m.collector.KEYS.disabled, "true");
  removeCollection();
  return "stopped";
}
// Only by hand, after a stop.
function collectionResume() {
  PropertiesService.getScriptProperties().deleteProperty(__m.collector.KEYS.disabled);
  installCollection();
  return "resumed";
}
