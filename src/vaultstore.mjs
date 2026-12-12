// Where the encrypted vault is kept: a spreadsheet of its own, separate from
// the finance sheet. Only ciphertext and its settings are ever sent here.
//
// Writing uses Google's `drive.file` permission, which reaches only files
// this app created. The token that can write the vault therefore cannot
// change the finance sheet, and the finance sheet's token cannot write at all.

import { request, SheetsError } from "./sheets.mjs";

export const VAULT_TAB = "Vault";
export const VAULT_TITLE = "MoneySpace Vault (encrypted)";
// A fixed block is always written, so a shorter vault leaves no old rows behind.
export const VAULT_ROWS = 48;
const RANGE = `${VAULT_TAB}!A1:B${VAULT_ROWS}`;
const BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const ID = /^[\w-]{20,}$/;

const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const valuesUrl = (id) => new URL(`${BASE}/${encodeURIComponent(id)}/values/${encodeURIComponent(RANGE)}`);

// Creates the vault's own spreadsheet and returns its ID.
export async function createVaultSheet(token, fetchImpl = fetch) {
  const url = new URL(BASE);
  url.searchParams.set("fields", "spreadsheetId");
  const made = await request(url, token, fetchImpl, undefined, json("POST", { properties: { title: VAULT_TITLE }, sheets: [{ properties: { title: VAULT_TAB } }] }));
  if (!ID.test(made?.spreadsheetId ?? "")) throw new SheetsError("bad_response", "Google did not return the new spreadsheet.");
  return made.spreadsheetId;
}

export async function readVaultRows(token, id, fetchImpl = fetch) {
  if (!ID.test(id ?? "")) throw new SheetsError("not_found", "The vault spreadsheet is not set.");
  const url = valuesUrl(id);
  url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
  const data = await request(url, token, fetchImpl);
  return Array.isArray(data?.values) ? data.values : [];
}

// Writes the stored form. `never` is the finance sheet's ID: writing there
// is refused here as well as by Google's permission.
export async function writeVaultRows(token, id, rows, { never = "", fetchImpl = fetch } = {}) {
  if (!ID.test(id ?? "")) throw new SheetsError("not_found", "The vault spreadsheet is not set.");
  if (never && id === never) throw new SheetsError("forbidden", "The vault is never written to the finance spreadsheet.");
  if (!Array.isArray(rows) || rows.length > VAULT_ROWS) throw new SheetsError("bad_response", "The vault is too large to store.");
  const values = Array.from({ length: VAULT_ROWS }, (_, i) => [String(rows[i]?.[0] ?? ""), String(rows[i]?.[1] ?? "")]);
  const url = valuesUrl(id);
  // RAW: cells are stored as typed, never read as formulas.
  url.searchParams.set("valueInputOption", "RAW");
  url.searchParams.set("fields", "updatedCells");
  await request(url, token, fetchImpl, undefined, json("PUT", { range: RANGE, majorDimension: "ROWS", values }));
}

// Storage in memory, for the sample-data demonstration and for tests.
export function memoryStorage(initial = null) {
  let rows = initial;
  return { read: async () => (rows ? rows.map((r) => [...r]) : []), write: async (next) => { rows = next.map((r) => [...r]); }, peek: () => rows };
}
