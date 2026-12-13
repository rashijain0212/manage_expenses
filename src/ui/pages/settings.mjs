// Settings: data freshness, data checks, the import helper and this device.

import { esc, panel, empty } from "../html.mjs";
import { formatDate, relativeDays } from "../../dates.mjs";
import { REGIONS, setting } from "../../schema.mjs";
import { freshness } from "../../calc.mjs";
import { VAULT_LINK, plural } from "./shared.mjs";

// Which cells of the sheet the file cannot hold, so the sheet can be put right.
const lostCells = (lost = []) => lost.map((l) => `${esc(l.tab)}, column ${l.column}: ${l.cells} filled ${l.cells === 1 ? "cell" : "cells"} under ${l.heading ? `a second “${esc(l.heading)}” heading` : "no heading"}. `).join("");

export function settings(ctx) {
  const { model, today, f, mode, checkedAt, standalone, ui = {} } = ctx;
  const onDrive = ctx.source === "drive" && mode === "live";
  const fresh = freshness(model, today);
  const time = checkedAt ? new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Not yet";
  const stamp = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "Not recorded" : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
  const data = panel("Data and freshness", `<dl class="facts wide">
      ${mode === "live" ? `<div><dt>Data source</dt><dd>${onDrive ? "Google Drive files" : "Google Sheets"}</dd></div>` : ""}
      ${onDrive ? `<div><dt>Google account</dt><dd class="wrap-any">${f.masked ? "Hidden" : esc(ctx.driveAccount || "Not reported")}</dd></div>
      <div><dt>Last refresh written</dt><dd>${ctx.dataInfo ? `${esc(stamp(ctx.dataInfo.updatedAt))}${ctx.dataInfo.source ? `, by ${esc(ctx.dataInfo.source)}` : ""}` : "Not read yet"}</dd></div>` : ""}
      <div><dt>${onDrive ? "Drive last checked" : "Sheet last read"}</dt><dd>${mode === "sample" ? "Sample data, no sheet" : esc(time)}</dd></div>
      <div><dt>Bank data snapshot</dt><dd class="${fresh.level === "stale" || fresh.level === "unknown" ? "warn-text" : ""}">${fresh.snapshot ? `${esc(formatDate(fresh.snapshot, { year: true }))}, ${esc(relativeDays(-fresh.age))}` : "Not recorded"}</dd></div>
      <div><dt>Source of records</dt><dd>${esc(fresh.source || "Not recorded")}</dd></div>
      <div><dt>Coverage</dt><dd>${esc(setting(model, "Coverage") || "Not recorded")}</dd></div>
    </dl>
    <p class="hint">${onDrive ? "Two separate steps keep this current. Bank data reaches finance.json in your Google Drive through the automatic refresh. MoneySpace then checks that file, about once a minute while open. Refresh here checks it again. It does not contact your banks." : "Two separate steps keep this current. Bank data reaches your Google Sheet through ChatGPT Finances. MoneySpace then reads the sheet, about once a minute while open. Refresh here re-reads the sheet. It does not contact your banks."}</p>
    ${fresh.lagging.length ? `<p class="hint warn-text">Older or undated snapshots: ${esc(fresh.lagging.map((a) => a.name).join(", "))}.</p>` : ""}`);

  const problems = panel("Data checks", model.warnings.length && f.masked ? `<p class="hint">${plural(model.warnings.length, "note")} about the sheet. Hidden while amounts are hidden, because they can quote rows.</p>` : model.warnings.length
    ? `<ul class="plain">${model.warnings.slice(0, 20).map((w) => `<li>${esc(w)}</li>`).join("")}</ul>${model.warnings.length > 20 ? `<p class="hint">${model.warnings.length - 20} more not shown.</p>` : ""}`
    : empty("No problems found", "Every row in the sheet was readable."));

  // What is typed here is kept while the page refreshes, in memory only.
  const draft = ui.importDraft ?? {};
  const importer = panel("Import helper", `
    <p class="hint">Paste lines from a bank or card statement. MoneySpace sorts them, flags possible duplicates and prepares rows for the US Transactions tab, in that tab's own columns. It cannot write to the sheet, and nothing leaves this device.</p>
    <label class="field block"><span>Account the statement is from</span><select id="import-account" data-input="import-account"><option value="">Choose an account</option>${model.accounts.filter((a) => !a.derived).map((a) => `<option value="${esc(a.name)}"${draft.account === a.name ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
    <label class="field block"><span>Statement lines</span><textarea id="import-text" rows="5" spellcheck="false" placeholder="2026-12-03, Example Store, 21.50" data-input="import-text">${esc(draft.text ?? "")}</textarea></label>
    ${REGIONS.india ? `<div class="import-opts">
      <label class="check"><input type="checkbox" id="import-dayfirst"> Dates are day first, as on Indian statements</label>
      <label class="field inline"><span>Holdings source</span><input id="import-source" type="text" autocomplete="off" placeholder="Broker"></label>
    </div>` : ""}
    <div class="actions"><button type="button" class="btn" data-action="import-review">Review</button><span id="import-note" class="hint" role="status"></span></div>
    <div id="import-result" aria-live="polite"></div>`);

  const install = panel("On your phone and Mac", `
    <p class="hint">${standalone ? "MoneySpace is running as an installed app." : "iPhone: open MoneySpace in Safari, tap Share, then Add to Home Screen. Mac: in Safari choose File, Add to Dock, or in Chrome use the install button in the address bar."}</p>
    <p class="hint">Each device signs in to Google on its own. The installed app cannot send payment reminders. Use calendar reminders for your target dates.</p>`);

  const privacy = panel("Privacy on this device", `
    <label class="field block"><span>Sign out by itself after no use for</span><select data-change="auto-signout">${[[0, "Never"], [5, "5 minutes"], [15, "15 minutes"], [30, "30 minutes"]].map(([v, t]) => `<option value="${v}"${(ctx.autoSignOut ?? 0) === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
    <p class="hint">Signing out clears every figure from this tab; Google sign-in brings it back. Whatever you choose, the screen is covered whenever MoneySpace is in the background, and Hide amounts hides figures, notes and data checks while you look.</p>`);

  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "Not recorded" : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }); };
  // Where the finance data is kept, and the move from the spreadsheet to Drive.
  const m = ui.move ?? {}, info = ctx.dataInfo, c = ui.compare ?? {};
  const storage = mode !== "live" ? "" : onDrive ? panel("Where your data is kept", `<dl class="facts wide">
      <div><dt>Storage</dt><dd>Google Drive, MoneySpace folder</dd></div>
      <div><dt>Google account</dt><dd class="wrap-any">${f.masked ? "Hidden" : esc(ctx.driveAccount || "Not reported")}</dd></div>
      ${info ? `<div><dt>finance.json</dt><dd>Revision ${esc(String(info.revision))}, written ${esc(when(info.updatedAt))}${info.source ? ` by ${esc(info.source)}` : ""}</dd></div>
      <div><dt>manual.json</dt><dd>${plural(info.manual, "record")} entered by hand${info.manual !== info.manualShown ? `, ${info.manual - info.manualShown} since delivered by the refresh` : ""}</dd></div>` : ""}
    </dl>
    <p class="hint">The refresh writes finance.json and nothing else. Records you add here go to manual.json, which the refresh never writes. The vault is a third file, encrypted.</p>
    <div class="actions"><button type="button" class="btn quiet" data-action="source-sheet">Go back to the spreadsheet on this device</button></div>`)
    : panel("Where your data is kept", `<dl class="facts wide"><div><dt>Storage</dt><dd>Google Sheets</dd></div></dl>
    <p class="hint">MoneySpace can keep the same data as private files in your Google Drive. The move copies what the spreadsheet holds now into finance.json. The preview counts the rows in the sheet and the records the file would hold. The spreadsheet is only read and stays as it is.</p>
    <div class="actions"><button type="button" class="btn" data-action="move-preview">${m.plan ? "Count again" : "Preview the move"}</button></div>
    <div role="status" aria-live="polite">
    ${m.plan ? `<div class="table-wrap"><table><thead><tr><th scope="col">Table</th><th scope="col" class="r">Sheet</th><th scope="col" class="r">File</th></tr></thead>
      <tbody>${m.plan.rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r num">${r.sheet}</td><td class="r num${r.sheet === r.file ? "" : " bad-text"}">${r.file}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint ${m.plan.identical ? "" : "bad-text"}">${m.plan.identical ? `Every row is carried over, and the file reads back as exactly the same data. Size: ${Math.max(1, Math.round(m.plan.bytes / 1024))} KB.` : `${lostCells(m.plan.lost)}The file would not read back as the same data, so it cannot be created. Nothing was changed.`}</p>
      ${m.plan.identical && !m.done ? (ctx.moveEnabled ? `<div class="actions"><button type="button" class="btn" data-action="move-create"${m.busy ? " disabled" : ""}>Create the files in Drive</button></div>
      <p class="hint">Google will ask which account to use. Choose the account your automatic refresh is connected to. Nothing is replaced: if that account already has a finance.json from MoneySpace, the move stops.</p>` : '<p class="hint">Creating the files is switched off in this release. This preview changes nothing.</p>') : ""}` : ""}
    ${m.busy ? '<p class="hint">Working with Google Drive.</p>' : ""}
    ${m.error ? `<p class="hint bad-text">${esc(m.error)}</p>` : ""}
    ${m.done ? `<p class="hint">Files created and read back.</p><dl class="facts wide">
      <div><dt>Google account</dt><dd class="wrap-any">${f.masked ? "Hidden" : esc(m.done.account || "Not reported")}</dd></div>
      <div><dt>finance.json ID</dt><dd class="wrap-any">${esc(m.done.financeId)}</dd></div>
      <div><dt>manual.json ID</dt><dd class="wrap-any">${esc(m.done.manualId)}</dd></div>
      <div><dt>Sharing</dt><dd class="${m.done.private ? "" : "warn-text"}">${m.done.private ? "Private to you" : "Shared with someone. Check it in Google Drive"}</dd></div>
    </dl>
    <p class="hint">This device still reads the spreadsheet. Switch when the refresh is writing finance.json. You can switch back at any time.</p>
    <div class="actions"><button type="button" class="btn" data-action="source-drive">Use Drive on this device</button></div>` : `<details class="vault-more" data-keep="source-drive"><summary>Files already created</summary>
      <p class="hint">If the files were created before, on this or another device, this device can read them. You will sign in again, with the account that holds them.</p>
      <div class="actions"><button type="button" class="btn quiet" data-action="source-drive">Use Drive on this device</button></div></details>`}</div>
    <details class="vault-more" data-keep="compare-sources"><summary>Compare the spreadsheet with the Drive files</summary>
      <p class="hint">For the days when the refresh writes both. Every record in finance.json is compared with the spreadsheet as it was last read. Only counts and names are shown.</p>
      <div class="actions"><button type="button" class="btn quiet" data-action="compare-sources"${c.busy ? " disabled" : ""}>${c.result ? "Compare again" : "Compare now"}</button></div>
      <div role="status" aria-live="polite">
      ${c.busy ? '<p class="hint">Reading finance.json from Google Drive.</p>' : ""}
      ${c.error ? `<p class="hint bad-text">${esc(c.error)}</p>` : ""}
      ${c.result ? `<p class="lede ${c.result.same ? "" : "bad-text"}">${c.result.same ? "The same data in both." : "The two differ."}</p>
      <p class="hint">Compared ${esc(stamp(c.at))} with finance.json revision ${esc(String(c.result.revision))}, written ${esc(stamp(c.result.updatedAt))}${c.result.source ? ` by ${esc(c.result.source)}` : ""}${f.masked ? "" : `, in ${esc(c.result.account || "an unnamed account")}`}.</p>
      <div class="table-wrap"><table><thead><tr><th scope="col">Records</th><th scope="col" class="r">Sheet</th><th scope="col" class="r">Drive</th><th scope="col">Result</th></tr></thead>
      <tbody>${c.result.rows.map((r) => `<tr><td>${esc(r.name)}${!r.same && r.examples.length && !f.masked ? `<span class="meta block">${esc(r.examples.join("; "))}</span>` : ""}</td><td class="r num">${r.sheet}</td><td class="r num">${r.drive}</td><td class="${r.same ? "" : "bad-text"}">${r.same ? "Same" : `${r.onlySheet + r.onlyDrive} differ`}</td></tr>`).join("")}
      ${c.result.totals.map((t) => `<tr><td>${esc(t.name)}</td><td></td><td></td><td class="${t.same ? "" : "bad-text"}">${t.same ? "Same" : "Differs"}</td></tr>`).join("")}</tbody></table></div>` : ""}</div></details>`);

  // Shows that this app can keep a private file in Drive. Invented data only.
  const t = ui.driveTest ?? {};
  const drive = mode !== "live" ? "" : panel("Drive storage test", `
    <p class="hint">Creates and reads one test file of invented data, finance.test.json, in a MoneySpace-Test folder in your Google Drive. Your finance data and your vault are not involved. Google asks for access to files MoneySpace creates, and to nothing else in your Drive.</p>
    <p class="hint">Google will ask which account to use. Choose the account your automatic refresh is connected to. It can be a different account from the one that owns the spreadsheet.</p>
    <div class="actions"><button type="button" class="btn" data-action="drive-test-open"${t.busy ? " disabled" : ""}>${t.result ? "Read the test file again" : "Check Drive"}</button>${t.result ? `<button type="button" class="btn quiet" data-action="drive-test-write"${t.busy ? " disabled" : ""}>Write a test change</button><button type="button" class="btn quiet" data-action="drive-test-account"${t.busy ? " disabled" : ""}>Use another Google account</button>` : ""}</div>
    ${t.result ? '<p class="hint">The refresh can reach this file only if it is connected to the Drive account shown below. The test file lives in that account only.</p>' : ""}
    <div role="status" aria-live="polite">
    ${t.busy ? '<p class="hint">Working with Google Drive.</p>' : ""}
    ${t.error ? `<p class="hint bad-text">${esc(t.error)}</p>` : ""}
    ${t.result ? `<p class="hint">${t.result.written ? `Written and read back. Revision ${t.result.was} is now ${t.result.revision}.` : t.result.created ? "Test file created and read back." : "Test file found and read."}</p>
    <dl class="facts wide">
      <div><dt>Drive account</dt><dd class="wrap-any">${f.masked ? "Hidden" : esc(t.result.account || "Not reported")}</dd></div>
      <div><dt>Owner</dt><dd class="${t.result.owned ? "" : "warn-text"}">${t.result.owned ? "This account" : "Another account"}</dd></div>
      <div><dt>File ID</dt><dd class="wrap-any">${esc(t.result.fileId)}</dd></div>
      <div><dt>Revision</dt><dd>${esc(String(t.result.revision))}</dd></div>
      <div><dt>Last written</dt><dd>${esc(when(t.result.updatedAt))}</dd></div>
      <div><dt>Written by</dt><dd>${esc(t.result.source || "Not recorded")}</dd></div>
      <div><dt>Test records</dt><dd>${esc(String(t.result.records))}${t.result.ids.length ? `, latest ${esc(t.result.ids.at(-1))}` : ""}</dd></div>
      <div><dt>Sharing</dt><dd class="${t.result.private ? "" : "warn-text"}">${t.result.private ? "Private to you" : "Shared with someone. Check it in Google Drive"}</dd></div>
    </dl>` : ""}</div>`);

  const session = panel("This device", `
    <div class="actions">
      ${mode === "sample" ? '<button type="button" class="btn" data-action="signout">Leave sample data</button>' : '<button type="button" class="btn" data-action="signout">Sign out</button><button type="button" class="btn quiet" data-action="forget">Sign out and forget this sheet</button>'}
    </div>
    <p class="hint">Signing out clears all financial data from this tab. The access token is kept in memory only and is never stored. Only your privacy setting and the sheet's ID are remembered on this device.</p>`);

  const advanced = `<details class="panel fold" data-keep="settings-advanced"><summary><h2>Advanced data tools</h2><span class="meta">Import, storage and diagnostics</span></summary><div class="fold-body stack">${storage}${problems}${importer}${drive}</div></details>`;
  return `${VAULT_LINK}<div class="stack"><div class="two-col"><div class="stack">${data}${privacy}</div><div class="stack">${session}${install}</div></div>${advanced}</div>`;
}

export function importResult(result, f, opts = {}) {
  if (!result) return "";
  if (result.holdings) {
    const h = result.holdings;
    const rupees = (n) => (n === null ? "" : f.masked ? "Hidden" : esc(`₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`));
    return `${h.errors.length ? `<ul class="plain bad-text">${h.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      ${h.rows.length ? `<p class="lede">${h.rows.length} holding${h.rows.length === 1 ? "" : "s"} read. The same security on two lines is merged.</p>
      <div class="table-wrap"><table><thead><tr><th scope="col">Holding</th><th scope="col" class="r">Quantity</th><th scope="col" class="r">Invested</th><th scope="col" class="r">Value</th></tr></thead>
      <tbody>${h.rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r num">${f.masked ? "Hidden" : esc(String(Math.round(r.quantity * 10000) / 10000))}</td><td class="r num">${rupees(r.invested)}</td><td class="r num">${rupees(r.value)}</td></tr>`).join("")}</tbody></table></div>
      <div class="actions"><button type="button" class="btn" data-action="import-copy">Copy rows for India Investments</button><span id="import-copied" class="hint" role="status"></span></div>
      <p class="hint">Replace this source's old rows in the India Investments tab with these. Columns: ${esc(result.header.join(", "))}.</p>` : ""}`;
  }
  const { rows, errors, summary } = result;
  const flag = { new: "New", duplicate: "Already in sheet", possible: "Possible duplicate, check" };
  return `
    ${errors.length ? `<ul class="plain bad-text">${errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    ${rows.length ? `<p class="lede">${summary.fresh} new, ${summary.duplicates} already in sheet, ${summary.possible} possible duplicate${summary.possible === 1 ? "" : "s"}${summary.needsReview ? `, ${summary.needsReview} need a category` : ""}</p>
    <p class="hint">${result.flipped ? "Purchases in this statement are written as negative numbers, so they were read that way." : result.signUnclear ? "This statement mixes positive and negative amounts. Check that purchases and refunds are the right way round." : "Purchases are read as positive amounts and money back as negative."} <button type="button" class="btn quiet" data-action="import-flip">Read amounts the other way</button></p>
    <p class="hint">New rows: purchases ${f.money(summary.purchases)}, refunds ${f.money(summary.refunds)}, payments ${f.money(summary.payments)}.</p>
    <div class="table-wrap"><table><thead><tr><th scope="col">Copy</th><th scope="col">Date</th><th scope="col">Merchant</th><th scope="col">Category</th><th scope="col">Type</th><th scope="col" class="r">Amount</th><th scope="col">Check</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr><td><input type="checkbox" data-import-row="${i}" aria-label="Include ${esc(r.merchant)}"${r.keep ?? r.duplicate !== "duplicate" ? " checked" : ""}></td><td>${esc(formatDate(r.date))}</td><td>${esc(r.merchant)}</td><td>${r.category ? esc(r.category) : '<span class="warn-text">Needs review</span>'}</td><td>${esc(r.type)}</td><td class="r num">${f.money(r.amount)}</td><td class="${r.duplicate === "new" && !r.needsReview ? "" : "warn-text"}">${flag[r.duplicate]}${r.needsReview ? `${r.duplicate === "new" ? "" : "; "}goes in as Review` : ""}</td></tr>`).join("")}</tbody></table></div>
    <div class="actions">${opts.drive ? '<button type="button" class="btn" data-action="import-save">Save ticked rows to MoneySpace</button>' : ""}<button type="button" class="btn${opts.drive ? " quiet" : ""}" data-action="import-copy">Copy ticked rows for the sheet</button><button type="button" class="btn quiet" data-action="import-csv">Download as CSV</button><span id="import-copied" class="hint" role="status"></span></div>
    <p class="hint">For ${esc(result.account)}. Paste below the last row of the US Transactions tab. Each row has its own transaction ID, so importing the same statement again adds nothing twice. Rows without a recognised category go in as Review and are not counted until you set one.</p>` : ""}`;
}
