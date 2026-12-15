// The finance data file: `finance.json` in the MoneySpace Drive folder.
//
// It carries the same tables the app has always read, as named records:
//
//   { "format": "moneyspace-finance", "schema": 1, "revision": 42,
//     "updatedAt": "2026-12-11T14:00:00Z", "source": "daily refresh",
//     "tables": { "accounts": [ { "Account": "...", "Balance USD": 12.34 } ], ... },
//     "columns": { "accounts": ["Account", "Type", "Balance USD", "Notes"], ... } }
//
// "columns" is each tab's header row as the sheet has it. A record leaves out
// its blank cells, so without this list a column that is blank in every row,
// or a tab with no rows yet, would disappear. It is optional: a file written
// before it existed reads exactly as it did.
//
// Records are objects, not rows, so a value can never slide into the wrong
// column. Each table is turned back into the header-and-rows form the
// existing decoder reads, so every calculation stays exactly as it was.
//
// One writer: the finance refresh. The app only reads this file.

import { TABS } from "./schema.mjs";

export const FINANCE_FILE = "finance.json";
export const FORMAT = "moneyspace-finance";
export const SCHEMA = 1;
const MAX_RECORDS = 50_000, MAX_FIELDS = 80, MAX_TEXT = 4_000;
// Column names across one table, and the length of a name. Without these a
// small file could describe a table too wide to hold in memory.
const MAX_COLUMNS = 200, MAX_NAME = 80;
export const MAX_FILE_BYTES = 20_000_000;
const KEYS = TABS.map((t) => t.key);
const REQUIRED = TABS.filter((t) => !t.optional).map((t) => t.key);

export class StoreError extends Error {
  constructor(code, message, problems = []) { super(message); this.name = "StoreError"; this.code = code; this.problems = problems; }
}

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const scalar = (v) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_TEXT);

// Parses the file's text. Malformed JSON is reported as such, never read as empty.
export function parseStore(text) {
  if (typeof text !== "string" || !text.trim()) throw new StoreError("empty", "The finance file is empty.");
  if (text.length > MAX_FILE_BYTES) throw new StoreError("invalid", "The finance file is too large to be a MoneySpace file.");
  let doc;
  try { doc = JSON.parse(text); } catch { throw new StoreError("corrupt", "The finance file is not valid JSON. It may have been cut off while being written."); }
  const problems = checkStore(doc);
  if (problems.length) throw new StoreError("invalid", `The finance file is not in the expected form: ${problems.slice(0, 3).join(" ")}`, problems);
  return doc;
}

// Every reason the document cannot be used. An empty list means it can.
export function checkStore(doc) {
  if (!plain(doc)) return ["It is not an object."];
  const out = [];
  if (doc.format !== FORMAT) out.push(`format must be "${FORMAT}".`);
  if (doc.schema !== SCHEMA) out.push(`schema ${JSON.stringify(doc.schema)} is not supported; this version reads schema ${SCHEMA}.`);
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) out.push("revision must be a whole number, 1 or more.");
  if (typeof doc.updatedAt !== "string" || Number.isNaN(Date.parse(doc.updatedAt))) out.push("updatedAt must be a date and time.");
  if (!plain(doc.tables)) return [...out, "tables is missing."];
  for (const key of Object.keys(doc.tables)) if (!KEYS.includes(key)) out.push(`Table "${key.slice(0, 40)}" is not a MoneySpace table.`);
  for (const key of REQUIRED) if (!Array.isArray(doc.tables[key])) out.push(`Table "${key}" is missing.`);
  const heads = headersOf(doc.columns, doc.tables, out);
  let total = 0;
  for (const [key, records] of Object.entries(doc.tables)) {
    if (!Array.isArray(records)) { if (!REQUIRED.includes(key)) out.push(`Table "${key.slice(0, 40)}" must be a list.`); continue; }
    total += records.length;
    const columns = new Set(heads.get(key));
    records.some((record, i) => {
      const where = `${key} record ${i + 1}`;
      if (!plain(record)) { out.push(`${where}: not an object.`); return true; }
      const names = Object.keys(record);
      if (names.length > MAX_FIELDS) { out.push(`${where}: too many fields.`); return true; }
      const wrong = names.find((n) => !scalar(record[n]));
      if (wrong !== undefined) { out.push(`${where}: field "${wrong.slice(0, 40)}" must be text, a number, true, false or null.`); return true; }
      for (const n of names) { if (n.length > MAX_NAME) { out.push(`${where}: a field name is too long.`); return true; } columns.add(n); }
      if (columns.size > MAX_COLUMNS) { out.push(`Table "${key.slice(0, 40)}" has too many different fields.`); return true; }
      return false;
    });
  }
  if (total > MAX_RECORDS) out.push("Too many records.");
  return out;
}

// Checks the header lists and returns the named columns of each table.
// A heading may be longer than a field name: nothing is stored under it.
function headersOf(columns, tables, out) {
  const named = new Map();
  if (columns === undefined) return named;
  if (!plain(columns)) { out.push("columns must be an object."); return named; }
  for (const [key, header] of Object.entries(columns)) {
    const where = `columns for "${key.slice(0, 40)}"`;
    if (!KEYS.includes(key) || !Array.isArray(tables[key])) out.push(`${where}: there is no such table in the file.`);
    else if (!Array.isArray(header) || header.length > MAX_COLUMNS || !header.every((h) => typeof h === "string" && h.length <= MAX_TEXT)) out.push(`${where}: must be a list of at most ${MAX_COLUMNS} column names.`);
    else named.set(key, header.map((h) => h.trim()).filter(Boolean));
  }
  return named;
}

// Records back to a header row and value rows. With the sheet's own header
// the columns keep their order, their wording and their blanks, and a field
// the header does not name follows at the end. Without it, the columns are
// the fields found, in first-seen order.
function toRows(records, original) {
  const names = (original ?? []).map((h) => h.trim());
  // Under a repeated heading the first column holds the value, as in fromSheet.
  const fields = names.map((name, i) => (name && names.indexOf(name) === i ? name : null));
  const seen = new Set(names);
  for (const record of records) for (const name of Object.keys(record)) if (!seen.has(name)) { seen.add(name); fields.push(name); }
  if (!original && !fields.length) return [];
  const header = [...(original ?? []), ...fields.slice(names.length)];
  return [header, ...records.map((record) => fields.map((name) => (name !== null && Object.hasOwn(record, name) ? record[name] ?? "" : "")))];
}

// The form the decoder reads. Reward rates in the file are the numbers as
// a person reads them (5 for 5%), so the displayed copy is the same table.
export function toByKey(doc) {
  const byKey = {};
  for (const tab of TABS) {
    const records = doc.tables[tab.key];
    if (!Array.isArray(records)) continue;
    const original = plain(doc.columns) && Object.hasOwn(doc.columns, tab.key) ? doc.columns[tab.key] : null;
    // A required table with no records yet is still a table: a file with no
    // header list gives it the column names the app needs.
    byKey[tab.key] = original || records.length || tab.optional ? toRows(records, original) : [[...tab.required]];
  }
  if (byKey.benefits?.length) byKey.benefitsFormatted = byKey.benefits.map((row, i) => (i === 0 ? row : row.map((cell) => String(cell ?? ""))));
  return { byKey, fingerprint: `${doc.revision}|${doc.updatedAt}` };
}

// Builds the document from what was read from the spreadsheet: the
// migration, done in the browser, with nothing passing through a third party.
export function fromSheet(byKey, { revision = 1, updatedAt, source = "Migrated from the spreadsheet" } = {}) {
  const tables = {}, columns = {};
  for (const key of KEYS) {
    const values = byKey[key];
    if (!Array.isArray(values) || !values.length) continue;
    const original = headerOf(values), header = original.map((h) => h.trim());
    columns[key] = original;
    // A percentage cell holds 0.05 and shows "5%". The file keeps what is shown.
    const rateAt = key === "benefits" ? header.findIndex((h) => /^(rate|reward rate|cashback)/i.test(h)) : -1;
    tables[key] = values.slice(1).filter((cells) => Array.isArray(cells) && cells.some((c) => String(c ?? "").trim() !== "")).map((cells, r) => {
      const record = {};
      header.forEach((name, i) => {
        // No heading, or a heading already used further left: see unstored().
        if (!name || header.indexOf(name) !== i) return;
        let value = cells[i] ?? "";
        if (i === rateAt && typeof value === "number") {
          const shown = String(byKey.benefitsFormatted?.[r + 1]?.[i] ?? "").trim(), asShown = Number(shown.replace(/[%,\s]/g, ""));
          if (/%\s*$/.test(shown) && Math.abs(asShown - value * 100) < 1e-6) value = Math.round(value * 10000) / 100;
        }
        if (value !== "") record[name] = value;
      });
      return record;
    });
  }
  return { format: FORMAT, schema: SCHEMA, revision, updatedAt: updatedAt ?? new Date().toISOString(), source, tables, columns };
}

// A tab's header row as written, without the empty cells after its last heading.
function headerOf(values) {
  const header = (values[0] ?? []).map((h) => String(h ?? ""));
  while (header.length && !header.at(-1).trim()) header.pop();
  return header;
}

// Cells a record cannot hold, because their column has no heading of its own
// or repeats one further left. fromSheet leaves them out, so whoever calls it
// asks here first and says so. [{ key, column (1 = A), heading, cells }]
export function unstored(byKey) {
  const out = [];
  for (const key of KEYS) {
    const values = byKey[key];
    if (!Array.isArray(values) || !values.length) continue;
    const header = headerOf(values).map((h) => h.trim()), count = new Map();
    for (const cells of values.slice(1)) if (Array.isArray(cells)) cells.forEach((c, i) => {
      const name = header[i] ?? "";
      if (String(c ?? "").trim() !== "" && (!name || header.indexOf(name) !== i)) count.set(i, (count.get(i) ?? 0) + 1);
    });
    for (const [i, cells] of [...count].sort((a, b) => a[0] - b[0])) out.push({ key, column: i + 1, heading: header[i] ?? "", cells });
  }
  return out;
}

const monthOf = (record) => { const d = Object.entries(record).find(([k]) => /^date$/i.test(k.trim()))?.[1]; return typeof d === "string" && /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : ""; };
const counts = (doc, key) => { const out = new Map(); for (const r of doc.tables[key] ?? []) { const m = monthOf(r); if (m) out.set(m, (out.get(m) ?? 0) + 1); } return out; };

// Reasons a newer copy should not replace the last good one. The refresh
// rewrites the file, so the app checks that history was not lost on the way.
export function regressions(previous, next, today) {
  if (!previous) return [];
  const out = [];
  if (next.revision < previous.revision) out.push(`The file went back from revision ${previous.revision} to ${next.revision}.`);
  const current = String(today ?? "").slice(0, 7);
  for (const key of ["transactions", "inTransactions", "zolve"]) {
    const before = counts(previous, key), after = counts(next, key);
    // Months already over do not lose records in a normal refresh.
    for (const [month, n] of before) if (month < current && (after.get(month) ?? 0) < n) out.push(`${month} had ${n} ${key === "transactions" ? "transactions" : `${key} records`} and now has ${after.get(month) ?? 0}.`);
  }
  for (const key of REQUIRED) if ((previous.tables[key]?.length ?? 0) > 0 && (next.tables[key]?.length ?? 0) === 0) out.push(`Table "${key}" was emptied.`);
  return out;
}
