// Google Sheets and Drive reads. Every failure becomes a SheetsError with a
// code the UI can explain. No response body is ever logged.

import { REGIONS, TABS } from "./schema.mjs";

export class SheetsError extends Error {
  constructor(code, message) { super(message); this.name = "SheetsError"; this.code = code; }
}

const MESSAGES = {
  expired: "Google access has expired.",
  forbidden: "This Google account cannot open the MoneySpace spreadsheet.",
  api_disabled: "The Google API is not enabled for the MoneySpace Cloud project.",
  not_found: "The spreadsheet was not found. It may have been moved or deleted.",
  quota: "Google is limiting requests right now.",
  network: "No connection to Google.",
  server: "Google Sheets had a temporary problem.",
  bad_response: "Google returned something unexpected.",
};

async function failure(response) {
  let reason = "", message = "";
  try {
    const body = await response.json();
    message = String(body?.error?.message ?? "");
    reason = String(body?.error?.status ?? "") + " " + JSON.stringify(body?.error?.details ?? body?.error?.errors ?? "");
  } catch { /* body is optional */ }
  const s = response.status;
  let code = "bad_response";
  if (s === 401) code = "expired";
  else if (s === 403 && /SERVICE_DISABLED|accessNotConfigured|has not been used|is disabled/i.test(reason + message)) code = "api_disabled";
  else if (s === 403 && /rateLimit|quota/i.test(reason + message)) code = "quota";
  else if (s === 403) code = "forbidden";
  else if (s === 404) code = "not_found";
  else if (s === 429) code = "quota";
  else if (s >= 500) code = "server";
  else if (s === 400 && /Unable to parse range/i.test(message)) code = "bad_range";
  const error = new SheetsError(code, MESSAGES[code] ?? `Google returned an error (${s}).`);
  error.detail = message;
  return error;
}

// A request that never answers is given up on, so a refresh cannot hang.
export const REQUEST_TIMEOUT = 20_000;

async function get(url, token, fetchImpl, timeout = REQUEST_TIMEOUT, init = null) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  const slow = () => new SheetsError("network", "Google Sheets did not answer in time. MoneySpace will try again.");
  try {
    let response;
    try {
      response = await fetchImpl(url, { ...init, headers: { Authorization: "Bearer " + token, ...init?.headers }, cache: "no-store", credentials: "omit", signal: controller?.signal });
    } catch {
      throw controller?.signal.aborted ? slow() : new SheetsError("network", MESSAGES.network);
    }
    if (!response.ok) throw await failure(response);
    try { return await response.json(); } catch { throw controller?.signal.aborted ? slow() : new SheetsError("bad_response", MESSAGES.bad_response); }
  } finally {
    clearTimeout(timer);
  }
}

// The same guarded request for other modules. Reading the finance sheet
// never passes `init`, so it can only ever send a GET.
export const request = get;

function batchUrl(sheetId, tabs) {
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values:batchGet`);
  for (const tab of tabs) url.searchParams.append("ranges", tab.range);
  url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
  url.searchParams.set("dateTimeRenderOption", "FORMATTED_STRING");
  return url;
}

// Returns { byKey, fingerprint }. An optional tab that does not exist is left
// out and the read retried, so older sheets keep working.
const absent = new Set();

export async function readSheet(token, sheetId, fetchImpl = fetch, timeout = REQUEST_TIMEOUT) {
  // India tabs found missing are not asked for again until the page reloads.
  let tabs = TABS.filter((t) => (REGIONS.india || !t.inr) && !absent.has(`${sheetId}|${t.key}`)), data;
  // The API names one unreadable range per error, so drop one optional tab
  // at a time until the read succeeds or a required tab is the problem.
  for (;;) {
    try { data = await get(batchUrl(sheetId, tabs), token, fetchImpl, timeout); break; }
    catch (error) {
      const gone = error.code === "bad_range" ? tabs.find((t) => t.optional && (error.detail ?? "").includes(t.name)) : null;
      if (!gone) {
        if (error.code === "bad_range") throw new SheetsError("structure", `A required tab is missing from the spreadsheet. ${error.detail ?? ""}`.trim());
        throw error;
      }
      // Optional tabs that are not there are not asked for again this session.
      if (gone.inr || gone.key === "transactions" || gone.key === "merchants" || gone.key === "household") absent.add(`${sheetId}|${gone.key}`);
      tabs = tabs.filter((t) => t !== gone);
    }
  }
  if (!Array.isArray(data?.valueRanges) || data.valueRanges.length !== tabs.length) throw new SheetsError("bad_response", MESSAGES.bad_response);
  const byKey = {};
  tabs.forEach((tab, i) => { byKey[tab.key] = data.valueRanges[i].values ?? []; });
  // Reward rates are also read as the sheet displays them, because only
  // that tells a cell formatted as a percentage (5% stored as 0.05) from a
  // plain number. A failure here fails the read: a guessed rate is worse.
  for (const key of ["benefits", "household"]) {
    const benefits = tabs.find((t) => t.key === key);
    if (!benefits || !byKey[key].length) continue;
    const url = batchUrl(sheetId, [benefits]);
    url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
    const shown = await get(url, token, fetchImpl, timeout);
    byKey[`${key}Formatted`] = shown?.valueRanges?.[0]?.values ?? [];
  }
  return { byKey, fingerprint: JSON.stringify(byKey) };
}

// Finds spreadsheets named like "MoneySpace" that this account can see.
// Returns every candidate so the caller never has to guess between two.
export async function discoverSheets(token, fetchImpl = fetch) {
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", "trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet' and name contains 'money'");
  url.searchParams.set("fields", "files(id,name,modifiedTime,ownedByMe)");
  url.searchParams.set("orderBy", "modifiedTime desc");
  url.searchParams.set("pageSize", "50");
  const data = await get(url, token, fetchImpl);
  return (data.files ?? [])
    .filter((f) => /money\s*-?_?space/i.test(f.name ?? "") && /^[\w-]{20,}$/.test(f.id ?? ""))
    .map((f) => ({ id: f.id, name: f.name, modified: String(f.modifiedTime ?? "").slice(0, 10), ownedByMe: !!f.ownedByMe }));
}

export function parseSheetId(input) {
  const text = String(input ?? "").trim();
  const fromUrl = text.match(/\/spreadsheets\/d\/([\w-]{20,})/) ?? text.match(/[#&?]sheet=([\w-]{20,})/);
  const id = fromUrl ? fromUrl[1] : text;
  return /^[\w-]{20,}$/.test(id) ? id : null;
}
