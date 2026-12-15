// MoneySpace entry point: state, routing, events and the refresh loop.
// Financial data and the Google token live in this module's memory only.

import { consumeRedirect, isExpired, isStandalone, requestVaultWrite, revoke, signInWithDrive, signInWithPopup, signInWithRedirect } from "./src/auth.mjs";
import { REGIONS, decode, SchemaError } from "./src/schema.mjs";
import { discoverSheets, parseSheetId, readSheet, SheetsError } from "./src/sheets.mjs";
import { createRefresher } from "./src/refresh.mjs";
import { sampleValues } from "./src/sample.mjs";
import { formatDate, todayISO } from "./src/dates.mjs";
import { readSaved, scopeKey, setAlert } from "./src/alerts.mjs";
import { toCents } from "./src/money.mjs";
import { freshness, utilizationAfter } from "./src/calc.mjs";
import { setting } from "./src/schema.mjs";
import { HOLDINGS_HEADER, LEDGER_HEADER, flagDuplicates, holdingsToSheetRows, ledgerRow, looksLikeHoldings, parseHoldings, parseImport, summarize, toCsv, toLedgerRows } from "./src/importer.mjs";
import { esc, formatters, icon } from "./src/ui/html.mjs";
import * as views from "./src/ui/views.mjs";
import { wireVault } from "./src/vaultapp.mjs";
import { openTest, writeTest } from "./src/drivetest.mjs";
import { MOVE_ENABLED } from "./src/flags.mjs";
import { StoreError } from "./src/datastore.mjs";
import { driveAccount } from "./src/drive.mjs";
import { addManual, compareWithDrive, loadData, locate, migrate, preview } from "./src/drivedata.mjs";

// MoneySpace never runs inside another page's frame, where clicks could be steered.
if (window.top !== window.self) { document.documentElement.textContent = ""; throw new Error("MoneySpace does not run inside a frame."); }

const PAGES = { home: "Home", spending: "Spending", accounts: "Accounts", credit: "Credit & Bills", vault: "Vault", settings: "Settings" };
const NAV = ["home", "spending", "accounts", "credit", "vault"];
// The Vault is a primary destination on every device; Settings is in the header on mobile.
const SIDE_NAV = NAV;
const KEY_SHEET = "moneyspace.sheet", KEY_MASK = "moneyspace.masked", KEY_HINT = "moneyspace.installHint", KEY_REGION = "moneyspace.region", KEY_HOUSING = "moneyspace.noHousing", KEY_LOCK = "moneyspace.autoSignOut", KEY_SOURCE = "moneyspace.source", KEY_ALERTS = "moneyspace.alerts";

// Only display preferences, the sheet's ID and which alerts were dealt with
// (a fingerprint, a status and a day each) are ever stored. Never tokens or data.
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  remove: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};

const $ = (id) => document.getElementById(id);
const standalone = isStandalone();

const state = {
  mode: "out", session: null, sheetId: "", model: null, checkedAt: null, page: "home",
  // Where the finance data is read from on this device: the spreadsheet, or the files in Drive.
  source: store.get(KEY_SOURCE) === "drive" ? "drive" : "sheet", driveAccount: "", dataInfo: null,
  masked: store.get(KEY_MASK) === "1", busy: false, expired: false,
  authProblem: null, loadProblem: null, candidates: null, needLink: false,
  region: REGIONS.india && store.get(KEY_REGION) === "india" ? "india" : "us", ui: { month: null, cardQuery: "", cardAmount: "", period: "month", from: null, to: null, noHousing: store.get(KEY_HOUSING) === "1", alerts: {}, alertsKey: "" }, importRows: null,
};
let timer = null, expiryTimer = null, lastError = null, idleTimer = null, lastActive = Date.now();
// Drive source: where the files are and the last good copy read. Sheet
// source: the rows last read, for the move to Drive. Memory only.
let driveWhere = null, driveCache = null, lastByKey = null;
// Minutes without use before signing out by itself. 0 is off. A preference only.
const lockMinutes = () => { const n = Number(store.get(KEY_LOCK)); return [5, 15, 30].includes(n) ? n : 0; };

// The encrypted vault. Its key and decrypted items live inside this object
// only; the app state above never holds them.
const vaultApp = wireVault({ state, render: () => render(), store, $, download: (name, text) => download(name, text), explain: (error) => explain(error) });

// ---- Errors in plain language ----------------------------------------------

const DRIVE_SOURCE = {
  not_found: ["The finance file was not found", "finance.json is no longer in this Drive account. Look in the Trash in Google Drive, or go back to the spreadsheet in Settings."],
  forbidden: ["This Google account cannot open the finance file", "Sign in with the account that holds your MoneySpace files."],
  api_disabled: ["Google Drive is not switched on for MoneySpace", "The Google Drive API has to be enabled once in the MoneySpace Cloud project."],
  server: ["Google Drive had a temporary problem", "MoneySpace will retry shortly."],
};
function explain(error) {
  if (error instanceof StoreError) return { title: "The finance file could not be used", text: error.message, kind: "store" };
  if (state.source === "drive" && DRIVE_SOURCE[error?.code]) return { title: DRIVE_SOURCE[error.code][0], text: DRIVE_SOURCE[error.code][1], kind: "store" };
  if (error instanceof SchemaError) return { title: "The spreadsheet layout is not what MoneySpace expects", text: error.message, kind: "structure" };
  const code = error?.code ?? "failed";
  const table = {
    expired: ["Google access has expired", "Reconnect to keep reading your sheet."],
    forbidden: ["This Google account cannot open the sheet", "Sign in with the account that owns the MoneySpace spreadsheet, or ask for it to be shared with this account."],
    not_found: ["The spreadsheet was not found", "It may have been moved or deleted. Open your private MoneySpace link again to point this device at the right sheet."],
    api_disabled: ["A Google API is switched off", "Enable the Google Sheets API (and Drive API for automatic lookup) in the MoneySpace Google Cloud project, then try again."],
    quota: ["Google is limiting requests", "MoneySpace will retry more slowly. Nothing is wrong with your data."],
    network: ["No connection", "Check your internet connection. MoneySpace will retry on its own."],
    server: ["Google Sheets had a temporary problem", "MoneySpace will retry shortly."],
    structure: ["A required tab is missing", error?.message ?? ""],
    bad_response: ["Google returned something unexpected", "Try again in a moment."],
    popup_blocked: ["The sign-in window was blocked", "Allow pop-ups for this site, then choose Continue with Google again."],
    popup_closed: ["Sign-in was not finished", "The Google window was closed. Choose Continue with Google to try again."],
    access_denied: ["Google did not grant access", "Sign-in was cancelled, or this account is not on the app's test-user list in Google Cloud."],
    missing_scope: ["Sheets permission was not granted", "Sign in again and leave the Google Sheets box ticked."],
    state_mismatch: ["Sign-in could not be verified", "Please try again."],
    gis_missing: ["Google sign-in did not load", "Check your connection and reload the page."],
  };
  const [title, text] = table[code] ?? ["Something went wrong", error?.message || "Please try again."];
  return { title, text, kind: code };
}

// ---- Session ---------------------------------------------------------------

const refresher = createRefresher({
  load: async () => {
    if (state.mode !== "live") throw new SheetsError("expired", "Not signed in.");
    if (isExpired(state.session)) throw new SheetsError("expired", "Google access has expired.");
    if (state.source === "drive") {
      // Unchanged files are not downloaded again, and a file that lost
      // history is refused: the copy on screen stays.
      const data = await loadData(state.session.token, driveWhere, driveCache, { today: todayISO() });
      if (data !== driveCache) { data.model = decode(data.byKey); driveCache = data; }
      state.dataInfo = data.info;
      return { fingerprint: data.stamp, model: data.model };
    }
    const { byKey, fingerprint } = await readSheet(state.session.token, state.sheetId);
    lastByKey = byKey;
    return { fingerprint, model: decode(byKey) };
  },
  onData: ({ model }, at) => { state.model = model; state.checkedAt = at; state.loadProblem = null; lastError = null; state.busy = false; render(); },
  onChecked: (at) => { state.checkedAt = at; state.loadProblem = null; lastError = null; state.busy = false; renderChrome(); },
  onError: (error) => {
    lastError = error; state.busy = false;
    const problem = explain(error);
    if (problem.kind === "expired") { state.expired = true; state.session = null; clearTimeout(timer); render(); return; }
    if (problem.kind === "forbidden" || problem.kind === "not_found") {
      // No longer authorized for this sheet: clear everything sensitive.
      const keepLink = problem.kind === "not_found";
      endSession();
      state.authProblem = problem; state.needLink = keepLink;
      render(); return;
    }
    state.loadProblem = problem;
    render();
  },
});

let lastTools = null;
function endSession() {
  clearTimeout(timer); clearTimeout(expiryTimer); clearTimeout(idleTimer);
  refresher.reset();
  // The vault locks and forgets its storage with the session.
  vaultApp.end();
  driveAccess = null; state.ui.driveTest = null; state.ui.move = null; state.ui.compare = null;
  driveWhere = null; driveCache = null; lastByKey = null; state.dataInfo = null; state.driveAccount = "";
  // What was typed or filtered belongs to the session that is ending.
  Object.assign(state.ui, { tx: {}, importDraft: null, cardQuery: "", cardAmount: "" });
  Object.assign(state, { mode: "out", session: null, model: null, checkedAt: null, busy: false, expired: false, loadProblem: null, candidates: null, needLink: false, importRows: null });
  lastError = null;
  // Nothing from the session that ended stays in the page, hidden or not.
  for (const id of ["page-title", "freshness", "banner", "page-tools", "view"]) { const el = $(id); if (el) el.textContent = ""; }
  lastTools = null;
  document.title = "MoneySpace";
}

function schedule() {
  clearTimeout(timer);
  if (state.mode !== "live" || document.hidden || state.expired) return;
  timer = setTimeout(async () => { await refreshNow(false); schedule(); }, refresher.nextDelay(lastError));
}

async function refreshNow(showBusy = true) {
  if (state.mode !== "live" || state.expired) return;
  if (showBusy) { state.busy = true; renderChrome(); }
  await refresher.run();
}

async function startLive(session) {
  // A new sign-in may be a different Google account. Nothing read with the
  // earlier one stays on screen or in memory while the new one loads, and
  // an answer still on its way for the earlier one is thrown away.
  refresher.reset();
  vaultApp.end();
  state.model = null; state.checkedAt = null; state.importRows = null; state.loadProblem = null;
  state.session = session; state.mode = "live"; state.expired = false; state.authProblem = null; state.busy = true;
  armIdle();
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => { state.expired = true; state.session = null; clearTimeout(timer); render(); }, Math.max(0, session.expiresAt - Date.now()));
  if (state.source === "drive") {
    render();
    try {
      const account = await driveAccount(session.token), where = await locate(session.token);
      if (state.session !== session) return;
      state.driveAccount = account;
      if (!where.financeId) throw new StoreError("missing", "");
      driveWhere = where;
    } catch (error) {
      if (state.session !== session) return;
      const account = state.driveAccount;
      const problem = error.code === "missing"
        ? { title: "No finance file in this Google account", text: `MoneySpace has not created a finance.json in the Drive of ${account || "this account"}. Sign in with the account that holds your MoneySpace files, or use the spreadsheet instead.` }
        : explain(error);
      endSession();
      state.authProblem = problem;
      render(); return;
    }
    await refresher.run();
    schedule();
    return;
  }
  if (!state.sheetId) {
    render();
    try {
      if (!session.canLookup) throw new SheetsError("lookup_declined", "");
      const found = await discoverSheets(session.token);
      if (state.session !== session) return;
      if (found.length === 1) useSheet(found[0].id);
      else if (found.length > 1) { state.candidates = found; state.busy = false; state.mode = "choose"; render(); return; }
      else throw new SheetsError("lookup_empty", "");
    } catch (error) {
      if (state.session !== session) return;
      state.mode = "choose"; state.busy = false; state.needLink = true;
      state.authProblem = error.code === "lookup_empty"
        ? { title: "No MoneySpace spreadsheet was found", text: "This Google account has no spreadsheet with MoneySpace in its name. Paste the link once below, or sign in with the account that owns it." }
        : error.code === "lookup_declined"
          ? { title: "Automatic lookup was not allowed", text: "Without the Drive lookup permission MoneySpace cannot find the sheet by itself. Paste the link once below." }
          : { ...explain(error), text: `Automatic lookup failed. ${explain(error).text} You can paste the link once below instead.` };
      render(); return;
    }
  }
  render();
  await refresher.run();
  schedule();
}

function useSheet(id) {
  state.sheetId = id; store.set(KEY_SHEET, id);
  state.candidates = null; state.needLink = false; state.authProblem = null;
  if (state.mode === "choose") state.mode = "live";
  offerInstallLink();
}

async function signIn() {
  if (state.session && !state.expired && !isExpired(state.session) && (state.sheetId || state.source === "drive")) { state.mode = "live"; state.authProblem = null; state.busy = true; render(); await refresher.run(); schedule(); return; }
  const lookup = !state.sheetId;
  state.busy = true; state.authProblem = null; render();
  try {
    await startLive(state.source === "drive"
      ? await signInWithDrive({ choose: !state.expired, hint: state.expired ? state.driveAccount : "" })
      : await signInWithPopup({ lookup, prompt: state.expired ? "" : "select_account" }));
  } catch (error) {
    state.busy = false;
    if (state.expired && state.model) { state.loadProblem = explain(error); render(); return; }
    state.authProblem = explain(error); render();
  }
}

// Optional: sign out after a set time without use. Signing out is the lock:
// it clears every figure from memory, and Google sign-in opens it again.
function armIdle() {
  clearTimeout(idleTimer);
  lastActive = Date.now();
  const minutes = lockMinutes();
  if (!minutes || state.mode !== "live") return;
  idleTimer = setTimeout(idleCheck, minutes * 60_000);
}
function idleCheck() {
  const minutes = lockMinutes();
  if (!minutes || state.mode !== "live") return;
  const left = minutes * 60_000 - (Date.now() - lastActive);
  if (left > 0) { idleTimer = setTimeout(idleCheck, left); return; }
  signOut();
  state.authProblem = { title: "Signed out after a while without use", text: `MoneySpace signs out after ${minutes} minutes without use. Your data was cleared from this tab. Sign in to continue.` };
  render();
}
for (const type of ["pointerdown", "keydown", "scroll"]) document.addEventListener(type, () => { lastActive = Date.now(); }, { passive: true, capture: true });

function signOut({ forget = false } = {}) {
  // Every Google token held in memory is revoked, not only the session's.
  const tokens = new Set([state.session?.token, driveAccess?.token, vaultApp.token].filter(Boolean));
  endSession();
  for (const token of tokens) revoke(token);
  if (forget) { store.remove(KEY_SHEET); state.sheetId = ""; }
  state.authProblem = null;
  location.hash = "";
  render();
}

function startSample() {
  endSession();
  state.mode = "sample"; state.model = decode(sampleValues(todayISO())); state.checkedAt = null; state.authProblem = null;
  render();
}

// ---- Rendering -------------------------------------------------------------

// The model for the country in view. India is a separate set of figures.
function inView() {
  return REGIONS.india && state.region === "india" && state.model?.india ? state.model.india : state.model;
}

// What was done with each alert is kept apart for each source of data: the
// sample, each spreadsheet, each Drive account, and each country's figures.
function loadAlerts() {
  const key = scopeKey(KEY_ALERTS, state.mode === "sample" ? "sample" : state.source === "drive" ? `drive:${state.driveAccount}` : `sheet:${state.sheetId}`, state.region);
  if (key !== state.ui.alertsKey) { state.ui.alertsKey = key; state.ui.alerts = readSaved(store.get(key), todayISO()); }
}

function context() {
  loadAlerts();
  const model = inView();
  return { model, today: todayISO(), f: formatters(state.masked, model?.currency), ui: state.ui, mode: state.mode, checkedAt: state.checkedAt, standalone, autoSignOut: lockMinutes(), moveEnabled: MOVE_ENABLED, source: state.source, dataInfo: state.dataInfo, driveAccount: state.driveAccount, vault: state.page === "vault" ? vaultApp.context() : null };
}

function navLinks(withLabels, list = NAV) {
  return list.map((p) => `<a href="#/${p}" data-nav="${p}"${state.page === p ? ' aria-current="page"' : ""}>${icon(p)}<span>${withLabels[p]}</span></a>`).join("");
}

function banners() {
  const out = [];
  if (state.mode === "sample") out.push('<div class="alert info" role="status"><div><strong>Sample data</strong><p>These accounts are invented. Sign in to see your own.</p></div></div>');
  if (state.expired) out.push('<div class="alert warn" role="alert"><div><strong>Google access has expired</strong><p>You are looking at the last data read. Reconnect to update it.</p></div><button type="button" class="btn" data-action="signin">Reconnect</button></div>');
  else if (state.loadProblem) out.push(`<div class="alert warn" role="alert"><div><strong>${esc(state.loadProblem.title)}</strong><p>${esc(state.loadProblem.text)}${state.model ? " Showing the last data that was read." : ""}</p></div><button type="button" class="btn" data-action="refresh">Try again</button></div>`);
  if (state.model) {
    const fresh = freshness(inView(), todayISO());
    if (fresh.level === "stale") out.push(`<div class="alert warn" role="status"><div><strong>Bank data is ${fresh.age} days old</strong><p>The sheet was last updated from your banks on ${esc(formatDate(fresh.snapshot, { year: true }))}. Balances may have changed.</p></div></div>`);
  }
  if (state.mode === "live" && state.model && !standalone && isAppleTouch() && store.get(KEY_HINT) !== "1") {
    out.push(`<div class="alert info" role="status"><div><strong>Add MoneySpace to your Home Screen</strong><p>In Safari tap Share, then Add to Home Screen.</p></div><button type="button" class="btn quiet" data-action="dismiss-hint" aria-label="Dismiss install tip">${icon("close")}</button></div>`);
  }
  return out.join("");
}

const isAppleTouch = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function freshnessLine() {
  if (state.mode === "sample") return "Sample data, not your finances";
  const drive = state.source === "drive";
  if (!state.model) return state.busy ? (drive ? "Reading your Drive files" : "Reading your sheet") : "";
  const fresh = freshness(state.model, todayISO());
  const time = state.checkedAt ? new Date(state.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  return `${!REGIONS.india ? "Balances" : state.region === "india" && state.model.india ? "India balances" : state.model.india ? "US balances" : "Balances"} last updated ${fresh.snapshot ? formatDate(fresh.snapshot) : "an unknown date"}${time ? ` · ${drive ? "Drive checked" : "Sheet read"} ${time}` : ""}`;
}

// Header, navigation and banners. Cheap, so it also runs on unchanged refreshes.
function renderChrome() {
  const signedIn = (state.mode === "live" || state.mode === "sample");
  $("app").dataset.signedIn = String(signedIn);
  if (!signedIn) return;
  document.title = `${PAGES[state.page]} · MoneySpace`;
  // Home greets by name when the sheet's Settings tab has a "Name" row.
  const owner = state.model ? setting(state.model, "Name", "First name") : "";
  $("page-title").textContent = state.page === "home" ? (owner ? `Hello, ${owner}` : "Hello") : PAGES[state.page];
  $("freshness").textContent = freshnessLine();
  // Page controls sit beside the title. Only rewritten when they change, so
  // an open dropdown is not closed by a background refresh.
  const tools = (REGIONS.india && state.model?.india && !["settings", "vault"].includes(state.page) ? views.regionPicker(state.region) : "") + (state.page === "spending" && state.model ? views.monthPicker(context()) : "");
  if (tools !== lastTools) { $("page-tools").innerHTML = tools; lastTools = tools; }
  $("side-nav").innerHTML = navLinks(PAGES, SIDE_NAV);
  $("tabbar").innerHTML = navLinks({ ...PAGES, credit: "Cards" });
  for (const el of document.querySelectorAll('[data-nav="settings"]')) state.page === "settings" ? el.setAttribute("aria-current", "page") : el.removeAttribute("aria-current");
  const hide = $("hide");
  hide.innerHTML = `${icon(state.masked ? "eyeOff" : "eye")}<span>${state.masked ? "Show amounts" : "Hide amounts"}</span>`;
  hide.setAttribute("aria-pressed", String(state.masked));
  const refresh = $("refresh");
  refresh.hidden = state.mode !== "live";
  refresh.disabled = state.busy || state.expired;
  refresh.innerHTML = `${icon("refresh")}<span>${state.busy ? (state.source === "drive" ? "Reading Drive" : "Reading sheet") : "Refresh"}</span>`;
  $("banner").innerHTML = banners();
}

const skeleton = () => `<div class="skeleton" aria-busy="true" aria-label="Loading your data"><div class="sk sk-tall"></div><div class="home-grid"><div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div></div></div>`;

function render() {
  renderChrome();
  const view = $("view");
  const focusId = document.activeElement?.id;
  // A refresh redraws the page. What was open, and where the page was
  // scrolled to, is put back, so reading is not interrupted.
  const samePage = view.dataset.page === state.page;
  const keyOf = (d, i) => d.dataset.keep || `${d.querySelector("summary")?.textContent.trim().slice(0, 48)}#${i}`;
  const opened = new Map(samePage ? [...view.querySelectorAll("details")].map((d, i) => [keyOf(d, i), d.open]) : []);
  const scrollY = window.scrollY;
  // A passphrase being typed survives a redraw. It is held for this call only.
  const held = [...view.querySelectorAll("input[data-hold]")].map((el) => [el.id, el.value]);
  if (state.mode === "out" || state.mode === "choose") {
    view.innerHTML = views.signIn({ busy: state.busy, error: state.authProblem, candidates: state.candidates, needLink: state.needLink, standalone, drive: state.source === "drive" });
    document.title = "MoneySpace";
  } else if (!state.model) {
    view.innerHTML = state.loadProblem
      ? `<div class="panel">${`<div class="empty"><strong>${esc(state.loadProblem.title)}</strong><p>${esc(state.loadProblem.text)}</p></div>`}<div class="actions"><button type="button" class="btn" data-action="signout">Sign out</button></div></div>`
      : skeleton();
  } else {
    view.innerHTML = views[state.page](context());
    view.dataset.page = state.page;
    if (state.page === "settings" && state.importRows) renderImport();
    [...view.querySelectorAll("details")].forEach((d, i) => { const was = opened.get(keyOf(d, i)); if (was !== undefined) d.open = was; });
    if (samePage && window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    for (const [id, value] of held) { const el = $(id); if (el && value) el.value = value; }
    if (state.page === "vault") vaultApp.sync();
  }
  if (state.mode === "out" || state.mode === "choose" || !state.model) delete view.dataset.page;
  if (focusId && $(focusId) && document.activeElement !== $(focusId)) $(focusId).focus({ preventScroll: true });
}

function renderImport() {
  const el = $("import-result");
  if (el) el.innerHTML = views.importResult(state.importRows, formatters(state.masked), { drive: state.source === "drive" && state.mode === "live" });
}

function route() {
  const match = location.hash.match(/^#\/(\w+)/);
  const next = match && Object.hasOwn(PAGES, match[1]) ? match[1] : "home";
  const creditMatch = next === "credit" ? location.hash.match(/^#\/credit\/(guide|payments|cards|health)(?:$|[?])/) : null;
  const creditTab = creditMatch?.[1] ?? "guide";
  const changed = next !== state.page || (next === "credit" && creditTab !== state.ui.creditTab);
  state.ui.creditTab = creditTab;
  state.page = next;
  vaultApp.route(next);
  render();
  if (changed) { window.scrollTo(0, 0); $("view").focus({ preventScroll: true }); }
}

// ---- Drive storage test ------------------------------------------------------
// Access to the app's own Drive files, in memory only, asked for when a
// button needs it. The request must be the first thing the button does.
let driveAccess = null;
const DRIVE_TEXT = {
  not_found: "The file was not found in your Drive. It may have been deleted or moved to the Trash.",
  forbidden: "This Google account cannot open the file.",
  api_disabled: "Google Drive is not switched on for MoneySpace yet. The Google Drive API has to be enabled once in the MoneySpace Cloud project.",
};
async function driveTest(work, choose = false) {
  if (state.mode !== "live" || state.ui.driveTest?.busy) return;
  const kept = state.ui.driveTest?.result ?? null;
  state.ui.driveTest = { busy: true, result: kept }; render();
  try {
    // The first request of a session always shows Google's account list, so
    // the Drive account is chosen on purpose, never assumed.
    if (choose || !driveAccess || Date.now() >= driveAccess.expiresAt - 30_000) driveAccess = await requestVaultWrite(Date.now(), { choose: choose || !driveAccess });
    state.ui.driveTest = { result: await work(driveAccess.token, kept) };
  } catch (error) {
    state.ui.driveTest = { result: kept, error: error instanceof StoreError ? error.message : DRIVE_TEXT[error?.code] ?? (explain(error).text || "Try again in a moment.") };
  }
  render();
}

// Switches this device between the spreadsheet and the Drive files. The two
// use different Google permissions, so the session ends and sign-in follows.
function setSource(next) {
  if (next === "drive") store.set(KEY_SOURCE, "drive"); else store.remove(KEY_SOURCE);
  signOut();
  state.source = next;
  render();
}

// ---- Events ----------------------------------------------------------------

const actions = {
  ...vaultApp.actions,
  // Moving the data to Drive. The first button only counts; the second
  // creates the files, in the account chosen in Google's window.
  "move-preview": () => {
    if (state.source !== "sheet" || !lastByKey) return;
    const plan = preview(lastByKey);
    state.ui.move = { plan: { rows: plan.rows, identical: plan.identical, bytes: plan.bytes } }; render();
  },
  "move-create": async () => {
    if (!MOVE_ENABLED || state.source !== "sheet" || !lastByKey || !state.ui.move?.plan?.identical || state.ui.move.busy) return;
    const plan = state.ui.move.plan;
    state.ui.move = { plan, busy: true }; render();
    try {
      driveAccess = await requestVaultWrite(Date.now(), { choose: true });
      state.ui.move = { plan, done: await migrate(driveAccess.token, lastByKey) };
    } catch (error) {
      state.ui.move = { plan, error: error instanceof StoreError ? error.message : DRIVE_TEXT[error?.code] ?? (explain(error).text || "Try again in a moment.") };
    }
    render();
  },
  // During the days both are written: is finance.json the same data as the sheet?
  "compare-sources": async () => {
    if (state.source !== "sheet" || !lastByKey || state.ui.compare?.busy) return;
    state.ui.compare = { busy: true }; render();
    try {
      if (!driveAccess || Date.now() >= driveAccess.expiresAt - 30_000) driveAccess = await requestVaultWrite(Date.now(), { choose: !driveAccess });
      state.ui.compare = { result: await compareWithDrive(driveAccess.token, lastByKey), at: Date.now() };
    } catch (error) {
      state.ui.compare = { error: error instanceof StoreError ? error.message : DRIVE_TEXT[error?.code] ?? (explain(error).text || "Try again in a moment.") };
    }
    render();
  },
  "source-drive": () => setSource("drive"),
  "source-sheet": () => setSource("sheet"),
  "import-save": async () => {
    const say = (text) => { const el = $("import-copied"); if (el) el.textContent = text; };
    const picked = pickedImport();
    if (!picked.length) { say("No rows are ticked."); return; }
    if (state.source !== "drive" || !driveWhere?.manualId) { say("This Drive account has no manual.json yet."); return; }
    say("Saving to Google Drive.");
    try {
      const account = importAccount();
      const records = picked.map((row) => {
        const cells = ledgerRow(row, account);
        const data = Object.fromEntries(LEDGER_HEADER.map((name, i) => [name, name === "Amount USD" ? Number(cells[i]) : cells[i]]).filter(([, value]) => value !== ""));
        return { id: String(data["Transaction ID"]), table: "transactions", data };
      });
      const out = await addManual(state.session.token, driveWhere.manualId, records);
      await refresher.run();
      say(out.added ? `${out.added} row${out.added > 1 ? "s" : ""} saved to your manual records.${out.added < records.length ? ` ${records.length - out.added} were already there.` : ""}` : "These rows were already in your manual records. Nothing was added.");
    } catch (error) { say(`Not saved. ${error instanceof StoreError ? error.message : explain(error).text}`); }
  },
  "drive-test-open": () => driveTest((token) => openTest(token)),
  "drive-test-account": () => { state.ui.driveTest = null; driveTest((token) => openTest(token), true); },
  "drive-test-write": () => driveTest(async (token, kept) => writeTest(token, kept?.fileId ?? (await openTest(token)).fileId)),
  signin: signIn,
  "card-pick": (el) => { state.ui.cardQuery = el.dataset.value; render(); },
  "card-method": (el) => { state.ui.cardMethod = el.dataset.value; render(); },
  "card-scope": (el) => { state.ui.cardScope = el.dataset.value; render(); },
  "card-channel": (el) => { state.ui.cardChannel = el.dataset.value; render(); },
  // The kind of purchase chosen for the store in the box, kept for that store only.
  "card-service": (el) => { state.ui.cardService = { query: (state.ui.cardQuery ?? "").trim().toLowerCase(), key: el.dataset.value }; render(); },
  "tx-clear": () => { const { period, from, to, q } = state.ui.tx ?? {}; state.ui.tx = { period, from, to, q }; render(); },
  // The four views inside Spending, and the month stepper beside the title.
  "spend-tab": (el) => { state.ui.spendTab = el.dataset.value; render(); window.scrollTo(0, 0); },
  "month-step": (el) => { if (el.dataset.value) { state.ui.month = el.dataset.value; render(); } },
  // From a category, a merchant or a cash-flow line to its transactions.
  "tx-open": (el) => {
    const { category = "", sub = "", merchant = "", type = "", month } = el.dataset;
    if (month) state.ui.month = month;
    state.ui.spendTab = "transactions";
    state.ui.tx = { category, subcategory: sub, merchant, type };
    if (state.page === "spending") { render(); window.scrollTo(0, 0); } else location.hash = "#/spending";
  },
  // Needs attention: what the user did with an alert. Only the list changes.
  "alert-set": (el) => { loadAlerts(); state.ui.alerts = setAlert(state.ui.alerts, el.dataset.id, el.dataset.value, todayISO()); store.set(state.ui.alertsKey, JSON.stringify(state.ui.alerts)); render(); },
  "alert-restore": () => { loadAlerts(); state.ui.alerts = Object.fromEntries(Object.entries(state.ui.alerts).filter(([, v]) => v.s === "reviewed")); store.set(state.ui.alertsKey, JSON.stringify(state.ui.alerts)); render(); },
  "toggle-housing": () => { state.ui.noHousing = !state.ui.noHousing; store.set(KEY_HOUSING, state.ui.noHousing ? "1" : "0"); render(); },
  // Months and periods differ per country, so those choices start over.
  region: (el) => { state.region = REGIONS.india && el.dataset.value === "india" ? "india" : "us"; store.set(KEY_REGION, state.region); Object.assign(state.ui, { month: null, from: null, to: null, tx: {} }); render(); },
  // Fallback for installed apps where the Google window cannot report back.
  "signin-redirect": () => signInWithRedirect({ lookup: !state.sheetId }),
  sample: startSample,
  signout: () => signOut(),
  forget: () => signOut({ forget: true }),
  refresh: async () => { await refreshNow(true); schedule(); },
  hide: () => { state.masked = !state.masked; store.set(KEY_MASK, state.masked ? "1" : "0"); render(); },
  "choose-sheet": async (el) => { useSheet(el.dataset.id); state.busy = true; render(); await refresher.run(); schedule(); },
  "dismiss-hint": () => { store.set(KEY_HINT, "1"); renderChrome(); },
  "import-review": () => {
    const input = $("import-text").value;
    if (REGIONS.india && looksLikeHoldings(input)) {
      state.importRows = { holdings: parseHoldings(input, { source: $("import-source")?.value.trim() || "Broker", asOf: todayISO() }), header: HOLDINGS_HEADER };
      renderImport();
      return;
    }
    // Every row belongs to an account, so the account comes first.
    const account = state.model?.accounts.find((a) => a.name === $("import-account").value) ?? null;
    if (!account) { $("import-note").textContent = "Choose the account this statement is from first."; $("import-account").focus(); return; }
    $("import-note").textContent = "";
    const parsed = parseImport(input, { dayFirst: Boolean($("import-dayfirst")?.checked), card: account.type === "credit", flip: state.ui.importDraft?.flip ?? null });
    const rows = flagDuplicates(parsed.rows, state.model?.transactions ?? [], account);
    state.importRows = { rows, errors: parsed.errors, summary: summarize(rows), account: account.name, flipped: parsed.flipped, signUnclear: parsed.signUnclear };
    renderImport();
  },
  // The statement's sign convention, turned round by hand when the guess is wrong.
  "import-flip": () => { state.ui.importDraft = { ...state.ui.importDraft, flip: !state.importRows?.flipped }; actions["import-review"](); },
  "import-copy": async () => {
    if (state.importRows?.holdings) {
      const status = $("import-copied");
      try { await navigator.clipboard.writeText(holdingsToSheetRows(state.importRows.holdings)); status.textContent = `${state.importRows.holdings.rows.length} rows copied. Paste into the India Investments tab.`; }
      catch { status.textContent = "Copy was blocked by the browser. Select the rows in the table and copy them by hand."; }
      return;
    }
    const picked = pickedImport();
    const note = $("import-copied");
    if (!picked.length) { note.textContent = "No rows are ticked."; return; }
    try { await navigator.clipboard.writeText(toLedgerRows(picked, importAccount())); note.textContent = `${picked.length} row${picked.length > 1 ? "s" : ""} copied. Paste below the last row of the US Transactions tab.`; }
    catch { note.textContent = "Copy was blocked by the browser. Use Download as CSV instead."; }
  },
  "import-csv": () => {
    const picked = pickedImport();
    if (!picked.length) { $("import-copied").textContent = "No rows are ticked."; return; }
    download("moneyspace-import.csv", toCsv(LEDGER_HEADER, picked.map((r) => ledgerRow(r, importAccount()))));
    $("import-copied").textContent = `${picked.length} row${picked.length > 1 ? "s" : ""} saved as a file on this device.`;
  },
  "tx-more": () => { state.ui.tx = { ...state.ui.tx, shown: (Number(state.ui.tx?.shown) || 100) + 100 }; $("tx-list").innerHTML = views.transactionList(context()); },
  "tx-export": () => {
    const data = views.transactionExport(context());
    if (!data?.rows.length) { $("tx-exported").textContent = "Nothing to export."; return; }
    download("moneyspace-transactions.csv", toCsv(data.header, data.rows));
    $("tx-exported").textContent = `${data.rows.length} transactions saved as a file on this device.`;
  },
};

const importAccount = () => state.model?.accounts.find((a) => a.name === state.importRows?.account) ?? null;
const pickedImport = () => (state.importRows?.rows ?? []).filter((r) => r.keep ?? r.duplicate !== "duplicate");

// Saves text as a file on this device. Nothing is sent anywhere.
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el);
});

document.addEventListener("change", (event) => {
  const key = event.target.dataset.change;
  if (["month", "period", "from", "to"].includes(key)) { state.ui[key] = event.target.value; render(); }
  // A new filter starts the list again from its first page.
  if (key?.startsWith("tx-")) { state.ui.tx = { ...state.ui.tx, [key.slice(3)]: event.target.value, shown: 0 }; render(); }
  if (key === "auto-signout") { store.set(KEY_LOCK, event.target.value); armIdle(); }
  if (event.target.dataset.importRow !== undefined && state.importRows?.rows) state.importRows.rows[Number(event.target.dataset.importRow)].keep = event.target.checked;
  if (event.target.dataset.input === "import-account") state.ui.importDraft = { ...state.ui.importDraft, account: event.target.value };
});

let searchTimer = null;
document.addEventListener("input", (event) => {
  const el = event.target;
  vaultApp.input(el);
  if (el.dataset.input === "calc") {
    const out = $(el.dataset.out);
    const payment = toCents(el.value);
    const balance = Number(el.dataset.balance), limit = Number(el.dataset.limit);
    if (payment === null || payment <= 0) out.textContent = "";
    else if (payment > balance) out.textContent = "That is more than the current balance.";
    else out.textContent = `Utilization after payment: ${formatters(state.masked).percent(utilizationAfter(balance, limit, payment)).replace(/&[^;]+;/g, "")}`;
  }
  if (el.dataset.input === "card-query" || el.dataset.input === "card-amount") {
    state.ui[el.dataset.input === "card-query" ? "cardQuery" : "cardAmount"] = el.value;
    const wasOpen = $("guide-more")?.open;
    $("guide-result").innerHTML = views.cardGuideResult(context());
    if (wasOpen && $("guide-more")) $("guide-more").open = true;
    for (const chip of document.querySelectorAll('[data-action="card-pick"]')) chip.setAttribute("aria-pressed", String(chip.dataset.value.toLowerCase() === state.ui.cardQuery.trim().toLowerCase()));
  }
  if (el.dataset.input === "import-text") state.ui.importDraft = { ...state.ui.importDraft, text: el.value, flip: null };
  if (el.dataset.input === "tx-search") {
    state.ui.tx = { ...state.ui.tx, q: el.value, shown: 0 };
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { if ($("tx-list")) $("tx-list").innerHTML = views.transactionList(context()); }, 120);
  }
  if (el.dataset.input === "search") {
    const term = el.value.trim().toLowerCase();
    let shown = 0;
    for (const row of document.querySelectorAll("[data-search]")) { const hit = row.dataset.search.includes(term); row.hidden = !hit; if (hit) shown += 1; }
    $("search-empty").hidden = shown > 0;
  }
});

document.addEventListener("submit", (event) => {
  if (vaultApp.submit(event)) return;
  if (event.target.dataset.submit !== "sheet-link") return;
  event.preventDefault();
  const id = parseSheetId($("sheet-link").value);
  if (!id) { state.authProblem = { title: "That link is not a Google Sheets link", text: "Paste the full link to the spreadsheet, or your private MoneySpace link." }; render(); return; }
  useSheet(id);
  if (state.session && !isExpired(state.session)) { state.mode = "live"; state.busy = true; render(); refresher.run().then(schedule); }
  else { state.mode = "out"; render(); }
});

// While MoneySpace is in the background its figures are covered, so the
// app switcher and a glance at a parked tab show nothing.
const cover = (on) => { if (on) document.documentElement.dataset.cover = "1"; else delete document.documentElement.dataset.cover; };
window.addEventListener("pagehide", () => cover(true));
window.addEventListener("pageshow", () => cover(false));

document.addEventListener("visibilitychange", () => {
  cover(document.hidden);
  if (document.hidden) { clearTimeout(timer); return; }
  // Time spent in the background counts towards signing out.
  if (lockMinutes() && state.mode === "live" && Date.now() - lastActive >= lockMinutes() * 60_000) { idleCheck(); return; }
  if (state.mode !== "live" || state.expired) return;
  if (isExpired(state.session)) { state.expired = true; state.session = null; render(); return; }
  if (!refresher.lastSuccess || Date.now() - refresher.lastSuccess > 30_000) refreshNow(false).then(schedule); else schedule();
});
window.addEventListener("online", () => { if (state.mode === "live" && !state.expired) refreshNow(false).then(schedule); });
window.addEventListener("hashchange", route);

// ---- Install support -------------------------------------------------------

// Safari copies the page's manifest when adding to the Home Screen or Dock, and
// the installed app gets its own empty storage. Pointing Safari at a manifest
// whose start URL carries the sheet ID lets the installed app find the sheet
// without any typing. The ID is a locator, not a secret or a permission.
function offerInstallLink() {
  const safari = /Safari/.test(navigator.userAgent) && !/Chrome|CriOS|Edg|FxiOS/.test(navigator.userAgent);
  if (!safari || standalone || !state.sheetId) return;
  const base = location.origin + location.pathname.replace(/index\.html$/, "");
  const manifest = {
    name: "MoneySpace", short_name: "MoneySpace", display: "standalone", background_color: "#f7f4ee", theme_color: "#f7f4ee",
    start_url: `${base}#sheet=${state.sheetId}`, scope: base,
    icons: [192, 512].map((s) => ({ src: `${base}icons/icon-${s}.png`, sizes: `${s}x${s}`, type: "image/png" })),
  };
  document.querySelector('link[rel="manifest"]')?.setAttribute("href", "data:application/manifest+json," + encodeURIComponent(JSON.stringify(manifest)));
}

// ---- Startup ---------------------------------------------------------------

function boot() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const linked = parseSheetId(fragment.get("sheet") ?? "");
  if (linked) {
    // A link may set the sheet the first time. It never replaces a sheet
    // already chosen on this device without being asked: a crafted link
    // could otherwise show someone else's figures as the user's own.
    const current = parseSheetId(store.get(KEY_SHEET)) ?? "";
    if (!current || current === linked || window.confirm("This link points MoneySpace at a different spreadsheet from the one saved on this device.\n\nSwitch to the spreadsheet in the link? Choose Cancel to keep your current one.")) store.set(KEY_SHEET, linked);
    history.replaceState(null, "", location.pathname + location.search);
  }
  state.sheetId = parseSheetId(store.get(KEY_SHEET)) ?? "";
  offerInstallLink();

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => {
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }

  let redirected = null;
  try { redirected = consumeRedirect(); } catch (error) { state.authProblem = explain(error); }
  if (new URLSearchParams(location.search).get("sample") === "1") { startSample(); route(); return; }
  route();
  if (redirected) startLive(redirected);
}

boot();
