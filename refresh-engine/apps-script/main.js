/**
 * The part that only runs in Google Apps Script: reading the spreadsheet,
 * writing it in one request, the lock, the timers and the email.
 *
 * The engine works in ONE spreadsheet, which it made itself, and reaches it
 * only through the Sheets API by an identifier kept in Script Properties.
 * That is what lets it run with three narrow permissions (appsscript.json):
 * files made by or opened with this script, its own timers, sending email.
 * It cannot see any other spreadsheet, the one it is attached to included
 * (tried on Google on 13 Dec 2026: the API answers "Requested entity was
 * not found" for a spreadsheet made by hand).
 *
 * If the identifier is missing, or the file cannot be opened, it stops.
 * It never looks for, or makes, another file in its place.
 *
 * It does not ask who the user is: the watchdog's address is "notify" in
 * the private config. Holds no secret and no account data: the private
 * lists are read from the "Engine Config" tab of its spreadsheet.
 */

var ENGINE_TABS = { state: "Engine State", config: "Engine Config", health: "Refresh Health", audit: "Refresh Runs", summary: "Engine Summary", runs: "Staging Runs", records: "Staging Records" };
var CHUNK = 40000, STATE_ROWS = 60, HEALTH_ROWS = 30, SUMMARY_ROWS = 30;

function hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, "0"); }).join("");
}
function json_(text, fallback) { try { return text ? JSON.parse(text) : fallback; } catch (e) { return fallback; } }

// ---- The engine's spreadsheet, through the Sheets API only.
var BOOK_KEY = "spreadsheetId", META_KEY = "spreadsheetTabs";
// Google allows 60 reads and 60 writes a minute (found on the first real
// run, 13 Dec 2026). A request refused for that reason was not carried out,
// so waiting and asking again is safe. Any other failure is passed on.
// After a wait, `again` (if given) runs before the request is repeated: a
// write uses it to make sure the file is still as it was read.
var QUOTA_WAITS = 0;
function quota_(work, again) {
  for (var tries = 0; ; tries += 1) {
    try { return work(); }
    catch (e) {
      if (tries >= 6 || String(e.message).indexOf("Quota exceeded") < 0) throw e;
      Utilities.sleep(15000); QUOTA_WAITS += 1;
      if (again) again();
    }
  }
}
function write_(requests, id, again) { return quota_(function () { return Sheets.Spreadsheets.batchUpdate({ requests: requests }, id); }, again); }
// The spreadsheet's days are counted in this zone. Times from providers are
// kept as they came (ISO, with their own offset) in the staging tabs.
var ZONE = "America/Chicago";
function open_(id) {
  var props = PropertiesService.getScriptProperties();
  var gone = function (e) { return new Error("The engine's spreadsheet cannot be opened (" + e.message + "). Nothing else is used in its place."); };
  // The list of tabs is kept between runs, so a run costs one read less.
  // It is thrown away whenever a tab is missing or was just added.
  var kept = json_(props.getProperty(META_KEY) || "", null), meta = kept && kept.id === id ? kept : null;
  var learn = function () {
    var got;
    try { got = quota_(function () { return Sheets.Spreadsheets.get(id, { fields: "spreadsheetId,properties.timeZone,sheets.properties(sheetId,title)" }); }); } catch (e) { throw gone(e); }
    meta = { id: id, zone: (got.properties && got.properties.timeZone) || "Etc/UTC", tabs: (got.sheets || []).map(function (s) { return [s.properties.title, s.properties.sheetId]; }) };
    props.setProperty(META_KEY, JSON.stringify(meta));
  };
  if (!meta) learn();
  var cache = null;
  var idOf = function (name) { for (var i = 0; i < meta.tabs.length; i += 1) if (meta.tabs[i][0] === name) return meta.tabs[i][1]; return null; };
  // Every tab in one request. Rows come back cut short at their last filled cell: they are squared off here.
  var load = function () {
    var got, titles = meta.tabs.map(function (t) { return t[0]; });
    try { got = quota_(function () { return Sheets.Spreadsheets.Values.batchGet(id, { ranges: titles.map(function (t) { return "'" + t.replace(/'/g, "''") + "'"; }), valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING" }); }); }
    catch (e) { props.deleteProperty(META_KEY); throw gone(e); }
    cache = {};
    (got.valueRanges || []).forEach(function (r, i) {
      var rows = r.values || [], width = rows.reduce(function (w, x) { return Math.max(w, x.length); }, 0);
      cache[titles[i]] = rows.map(function (x) { var out = x.slice(); while (out.length < width) out.push(""); return out; });
    });
  };
  return {
    getId: function () { return id; },
    getSpreadsheetTimeZone: function () { return meta.zone; },
    titles: function () { return meta.tabs.map(function (t) { return t[0]; }); },
    reload: function () { cache = null; },
    // Everything in the file as one text, to tell whether it changed.
    whole: function () { if (!cache) load(); return JSON.stringify(cache); },
    relearn: function () { learn(); cache = null; },
    getSheetByName: function (name) {
      if (idOf(name) === null) return null;
      return { getSheetId: function () { return idOf(name); }, getValues: function () { if (!cache) load(); return cache[name] || []; } };
    },
  };
}
// The spreadsheet named in Script Properties, or a stop. Never another one.
function book_() {
  var id = PropertiesService.getScriptProperties().getProperty(BOOK_KEY);
  if (!id) throw new Error("The engine has no spreadsheet yet. Run the setup first.");
  return open_(id);
}
// Makes the engine's spreadsheet once. The identifier is stored before
// anything is written into the file, so a setup that stops half-way finds
// the same file again instead of making a second one. If the stored file
// cannot be opened this throws: it does not make a replacement.
function ensureBook_(title) {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty(BOOK_KEY);
  if (id) { // setup always looks at the file itself
    var book = open_(id); book.relearn();
    if (book.getSpreadsheetTimeZone() !== ZONE) { write_([{ updateSpreadsheetProperties: { properties: { timeZone: ZONE }, fields: "timeZone" } }], id); book.relearn(); }
    return book;
  }
  var made = Sheets.Spreadsheets.create({ properties: { title: title, timeZone: ZONE } }, { fields: "spreadsheetId" });
  props.setProperty(BOOK_KEY, made.spreadsheetId);
  props.deleteProperty(META_KEY);
  return open_(made.spreadsheetId);
}
function sheet_(ss, name) { var s = ss.getSheetByName(name); if (!s) throw new Error('The tab "' + name + '" is missing.'); return s; }
function values_(ss, name) { var s = ss.getSheetByName(name); return s ? s.getValues() : []; }
function chunks_(ss, name) { return values_(ss, name).map(function (r) { return String(r[0] == null ? "" : r[0]); }).join(""); }

function store_(ss) {
  var seen = null, used = false;
  return {
    read: function () {
      // Every read after the first is a fresh look at the file. The first uses
      // what this run read a moment ago for its config, if it did.
      if (used) ss.reload();
      used = true;
      var byKey = {};
      __m.schema.TABS.forEach(function (tab) { var rows = values_(ss, tab.name); if (rows.length) byKey[tab.key] = rows; });
      // The engine's own records. Text that is there but cannot be read is a
      // fault to stop on, never a reason to start again from nothing.
      var problem = "", stateText = chunks_(ss, ENGINE_TABS.state), state = json_(stateText, null);
      if (stateText && state === null) problem = "The engine's state cannot be read. Nothing is written until it is restored.";
      var audit = [];
      values_(ss, ENGINE_TABS.audit).forEach(function (r) {
        if (String(r[0]) === "") return;
        var line = json_(String(r[2]), null);
        if (line === null) problem = problem || "A line of the audit trail cannot be read. Nothing is written until it is looked at."; else audit.push(line);
      });
      if (!stateText && audit.length) problem = problem || "The audit trail has runs but the engine's state is empty. Nothing is written until it is restored.";
      var health = json_(chunks_(ss, ENGINE_TABS.health), null);
      var doc = __m.datastore.fromSheet(byKey, { revision: (state && state.revision) || 1, updatedAt: (health && health.lastCommitAt) || "2000-01-01T00:00:00Z", source: "spreadsheet" });
      __m.schema.TABS.forEach(function (tab) { if (!tab.optional && !doc.tables[tab.key]) doc.tables[tab.key] = []; });
      var runs = values_(ss, ENGINE_TABS.runs).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.runFromRow(r.map(String)); });
      var records = values_(ss, ENGINE_TABS.records).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.recordFromRow(r.map(String)); });
      var deliveries = runs.map(function (run) { return { run: run, records: records.filter(function (r) { return r.runId === run.runId; }) }; });
      seen = { byKey: byKey, doc: doc, whole: ss.whole() };
      var summary = json_(chunks_(ss, ENGINE_TABS.summary), null);
      return { doc: doc, state: state, deliveries: deliveries, health: health, audit: audit, summary: summary, problem: problem };
    },
    // Everything in one request: Google applies all of it or none of it.
    apply: function (change) {
      var requests = [];
      var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: String(v == null ? "" : v) } }; };
      var column = function (name, text, rows) {
        var parts = []; for (var i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
        if (parts.length > rows) throw new Error('"' + name + '" has outgrown its tab.');
        while (parts.length < rows) parts.push("");
        requests.push({ updateCells: { start: { sheetId: sheet_(ss, name).getSheetId(), rowIndex: 0, columnIndex: 0 }, rows: parts.map(function (p) { return { values: [cell(p)] }; }), fields: "userEnteredValue" } });
      };
      if (change.doc) {
        var T = __m.schema.TABS.find(function (t) { return t.key === "transactions"; }), A = __m.schema.TABS.find(function (t) { return t.key === "accounts"; });
        var header = seen.byKey.transactions[0].map(String), was = {};
        (seen.doc.tables.transactions || []).forEach(function (r) { was[String(r["Transaction ID"])] = true; });
        var added = change.doc.tables.transactions.filter(function (r) { return !was[String(r["Transaction ID"])]; });
        var unknown = added.length ? Object.keys(added[0]).filter(function (k) { return header.indexOf(k) < 0; }) : [];
        if (unknown.length) throw new Error('The transactions tab has no column "' + unknown[0] + '".');
        if (added.length) requests.push({ appendCells: { sheetId: sheet_(ss, T.name).getSheetId(), rows: added.map(function (r) { return { values: header.map(function (h) { return cell(r[h]); }) }; }), fields: "userEnteredValue" } });
        // An approved correction: only the cells it names, in the row of its record.
        var idAt = header.indexOf("Transaction ID"), tid = sheet_(ss, T.name).getSheetId();
        change.doc.tables.transactions.forEach(function (r) {
          var old = seen.doc.tables.transactions.find(function (o) { return String(o["Transaction ID"]) === String(r["Transaction ID"]); });
          if (!old) return;
          var fields = Object.keys(r).filter(function (k) { return r[k] !== old[k]; });
          if (!fields.length) return;
          var row = seen.byKey.transactions.findIndex(function (cells, i) { return i > 0 && String(cells[idAt]) === String(r["Transaction ID"]); });
          fields.forEach(function (k) {
            var col = header.indexOf(k);
            if (row < 1 || col < 0) throw new Error('A correction needs the column "' + k + '" and the row of its record.');
            requests.push({ updateCells: { start: { sheetId: tid, rowIndex: row, columnIndex: col }, rows: [{ values: [cell(r[k])] }], fields: "userEnteredValue" } });
          });
        });
        var head = seen.byKey.accounts[0].map(String), bc = head.indexOf("Balance USD"), sc = head.indexOf("Snapshot"), nameAt = head.indexOf("Account");
        change.doc.tables.accounts.forEach(function (r) {
          var old = seen.doc.tables.accounts.find(function (o) { return o.Account === r.Account; });
          if (!old || (old["Balance USD"] === r["Balance USD"] && old.Snapshot === r.Snapshot)) return;
          var row = seen.byKey.accounts.findIndex(function (cells, i) { return i > 0 && cells[nameAt] === r.Account; });
          if (row < 1 || bc < 0 || sc < 0) throw new Error("The Accounts tab does not have the row or columns for a balance.");
          var id = sheet_(ss, A.name).getSheetId();
          requests.push({ updateCells: { start: { sheetId: id, rowIndex: row, columnIndex: bc }, rows: [{ values: [cell(r["Balance USD"])] }], fields: "userEnteredValue" } });
          requests.push({ updateCells: { start: { sheetId: id, rowIndex: row, columnIndex: sc }, rows: [{ values: [cell(r.Snapshot)] }], fields: "userEnteredValue" } });
        });
      }
      if (change.state) column(ENGINE_TABS.state, JSON.stringify(change.state), STATE_ROWS);
      if (change.summary) column(ENGINE_TABS.summary, JSON.stringify(change.summary), SUMMARY_ROWS);
      if (change.health) column(ENGINE_TABS.health, JSON.stringify(change.health, null, 1), HEALTH_ROWS);
      if (change.audit) requests.push({ appendCells: { sheetId: sheet_(ss, ENGINE_TABS.audit).getSheetId(), rows: [{ values: [cell(change.audit.at), cell(change.audit.status), cell(JSON.stringify(change.audit))] }], fields: "userEnteredValue" } });
      // The write is built on what was last read. If Google's limit makes it
      // wait, the file is read again first, and the write is given up if anything moved.
      var was_ = seen && seen.whole;
      if (requests.length) write_(requests, ss.getId(), function () {
        ss.reload();
        if (was_ && ss.whole() !== was_) throw new Error("The spreadsheet changed while waiting for Google's limit. Nothing was written.");
      });
      ss.reload();
    },
  };
}

// The private lists name the one spreadsheet they were written for, and it
// must be the one in Script Properties. Lists copied from another file stop the run.
function config_(ss) {
  var config = json_(chunks_(ss, ENGINE_TABS.config), {});
  if (!config.spreadsheet || config.spreadsheet !== ss.getId()) throw new Error("The engine is not set up for this spreadsheet.");
  return config;
}

function run_(dryRun) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: "BUSY" };
  try {
    var ss = book_(), now = new Date();
    var config = config_(ss);
    var today = Utilities.formatDate(now, ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
    return __m.commit.run({ store: store_(ss), config: config, today: today, now: now.toISOString(), hash: hex_, dryRun: dryRun });
  } finally { lock.releaseLock(); }
}

// Timer: looks for deliveries and commits what passes.
function refreshRun() { return run_(false).status; }
// By hand: shows what a run would do and writes nothing.
function refreshDryRun() { var out = run_(true); Logger.log(JSON.stringify({ status: out.status, reasons: out.health && out.health.reasons, added: out.plan && out.plan.changes.added.length, held: out.plan && out.plan.checks.held })); return out.status; }
// By hand, once, and after any deliberate hand edit: accept the data as it stands.
function adoptCurrent() {
  var ss = book_(), store = store_(ss), a = store.read();
  store.apply({ state: __m.engine.adopt(a.doc, a.state, config_(ss), hex_) });
}
// Timer of its own: says so when no verified refresh arrived. States and counts only.
function watchdogRun() {
  var ss = book_(), props = PropertiesService.getScriptProperties();
  var config = config_(ss);
  var out = __m.commit.watchdog(json_(chunks_(ss, ENGINE_TABS.health), null), { now: new Date().toISOString(), overdueHours: config.overdueHours || 36, lastNotified: props.getProperty("lastNotified") || "" });
  // When the engine has nothing worse to report, collection is looked at
  // too: stopped, overdue or failing. Its own record, kept apart from the engine's.
  if (out.state === "current" || out.state === "partial") {
    var c = __m.collector.watchdogNote({ props: { get: function (k) { return props.getProperty(k); } }, now: function () { return new Date().toISOString(); } });
    if (c) { var told = props.getProperty("lastNotified") || ""; out = { state: c.state, message: c.message, notify: c.state !== told }; }
  }
  // Without an address the state is still returned, and it is not marked as told.
  props.setProperty("watchdogCheckedAt", new Date().toISOString());
  if (out.notify && config.notify) { MailApp.sendEmail(String(config.notify), "MoneySpace refresh: " + out.state, out.message); props.setProperty("lastNotified", out.state); }
  return out.state;
}
// Only the triggers this engine installed, known by the function they call.
// Any other trigger in the project is left alone.
var OWN_TRIGGERS = ["refreshRun", "watchdogRun"];
function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (OWN_TRIGGERS.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
}
function installTriggers() {
  removeTriggers();
  ScriptApp.newTrigger("refreshRun").timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger("watchdogRun").timeBased().everyHours(1).create();
}
