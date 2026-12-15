// Finance data kept in Google Drive: finding the files, reading them,
// moving the spreadsheet's data into them, and the records entered by hand.
//
// Three files in the MoneySpace folder, each with exactly one writer:
//   finance.json    written by the refresh only; this app only reads it
//                   (and creates it once, when the data is moved)
//   manual.json     written by this app only
//   vault.enc.json  written by this app only (see vaultstore.mjs)
// Drive has no transactions and no conditional write, so no file is ever
// written from two places.

import { createFile, createFolder, driveAccount, fileInfo, findFiles, readText, writeText, FOLDER_NAME } from "./drive.mjs";
import { FINANCE_FILE, MAX_FILE_BYTES, StoreError, fromSheet, parseStore, regressions, toByKey, unstored } from "./datastore.mjs";
import { TABS, decode } from "./schema.mjs";

export const MANUAL_FILE = "manual.json", MANUAL_FORMAT = "moneyspace-manual", MANUAL_SCHEMA = 1;
// Tables a hand-entered record may go to, and the field that identifies it.
const MANUAL_TABLES = { transactions: "Transaction ID", inTransactions: "Transaction ID" };
const MAX_MANUAL = 20_000;

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const scalar = (v) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 4000);
const one = (found, name) => {
  if (found.length > 1) throw new StoreError("several", `There is more than one ${name} that MoneySpace created in this Drive. Move the one you do not use to the Trash in Google Drive.`);
  return found[0]?.id ?? "";
};

// The data files this app can see in the signed-in Drive account.
export async function locate(token, fetchImpl = fetch) {
  const [folders, finance, manual] = await Promise.all([
    findFiles(token, FOLDER_NAME, { folder: true, fetchImpl }), findFiles(token, FINANCE_FILE, { fetchImpl }), findFiles(token, MANUAL_FILE, { fetchImpl }),
  ]);
  return { folderId: folders[0]?.id ?? "", financeId: one(finance, FINANCE_FILE), manualId: one(manual, MANUAL_FILE) };
}

// ---- Records entered by hand ---------------------------------------------------

export const emptyManual = (at) => ({ format: MANUAL_FORMAT, schema: MANUAL_SCHEMA, revision: 1, updatedAt: at, records: [] });

export function parseManual(text) {
  if (typeof text !== "string" || !text.trim()) throw new StoreError("empty", "The manual records file is empty.");
  if (text.length > MAX_FILE_BYTES) throw new StoreError("invalid", "The manual records file is too large to be a MoneySpace file.");
  let doc;
  try { doc = JSON.parse(text); } catch { throw new StoreError("corrupt", "The manual records file is not valid JSON. It may have been cut off while being written."); }
  const bad = (why) => new StoreError("invalid", `The manual records file is not in the expected form: ${why}`);
  if (!plain(doc) || doc.format !== MANUAL_FORMAT) throw bad(`format must be "${MANUAL_FORMAT}".`);
  if (doc.schema !== MANUAL_SCHEMA) throw bad(`schema ${JSON.stringify(doc.schema)} is not supported.`);
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) throw bad("revision must be a whole number, 1 or more.");
  if (!Array.isArray(doc.records) || doc.records.length > MAX_MANUAL) throw bad("records must be a list.");
  doc.records.forEach((r, i) => {
    const names = plain(r?.data) ? Object.keys(r.data) : null;
    if (!plain(r) || typeof r.id !== "string" || !r.id || r.id.length > 200 || !Object.hasOwn(MANUAL_TABLES, r.table) || !names || names.length > 80 || names.some((n) => n.length > 80) || !Object.values(r.data).every(scalar)) throw bad(`record ${i + 1} is malformed.`);
  });
  return doc;
}

// The finance document with the hand-entered records added. A record the
// refresh has since delivered under the same ID is not added a second time.
export function mergeManual(doc, manual) {
  if (!manual?.records.length) return { doc, added: 0, superseded: 0 };
  const tables = { ...doc.tables }; let added = 0, superseded = 0;
  for (const [table, field] of Object.entries(MANUAL_TABLES)) {
    const mine = manual.records.filter((r) => r.table === table);
    if (!mine.length) continue;
    const have = new Set((tables[table] ?? []).map((r) => String(r[field] ?? "")));
    const extra = [];
    for (const r of mine) { if (have.has(r.id)) { superseded += 1; continue; } have.add(r.id); extra.push({ ...r.data, [field]: r.id }); added += 1; }
    if (extra.length) tables[table] = [...(tables[table] ?? []), ...extra];
  }
  return { doc: { ...doc, tables }, added, superseded };
}

// Adds records to manual.json: read, merge by ID, write, read back. This
// app is the file's only writer. Two devices saving in the same second
// could still cross; the read just before the write keeps that window short,
// and the read-back reports it if it happens.
export async function addManual(token, id, records, { fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  const current = parseManual(await readText(token, id, fetchImpl));
  const have = new Set(current.records.map((r) => `${r.table}|${r.id}`));
  const fresh = [];
  for (const r of records) {
    const key = `${r.table}|${r.id}`;
    if (!r.id || !Object.hasOwn(MANUAL_TABLES, r.table) || have.has(key)) continue;
    have.add(key); fresh.push({ id: String(r.id), table: r.table, addedAt: now(), data: r.data });
  }
  if (!fresh.length) return { added: 0, total: current.records.length, revision: current.revision };
  const next = { ...current, revision: current.revision + 1, updatedAt: now(), records: [...current.records, ...fresh] };
  const text = JSON.stringify(parseManual(JSON.stringify(next)), null, 1);
  await writeText(token, id, text, { fetchImpl });
  if (await readText(token, id, fetchImpl) !== text) throw new StoreError("mismatch", "The manual records file changed while it was being saved. Check the records and save again.");
  return { added: fresh.length, total: next.records.length, revision: next.revision };
}

// ---- Reading -------------------------------------------------------------------

// Reads the data for the app. `cache` is what this function returned last
// time: when neither file has changed it is returned as it is, and when the
// newest finance file has lost history the read fails, so the app keeps
// showing the last good copy.
export async function loadData(token, where, cache, { today, fetchImpl = fetch } = {}) {
  if (!where?.financeId) throw new StoreError("missing", "No finance file was found in this Drive account.");
  const [fi, mi] = await Promise.all([fileInfo(token, where.financeId, fetchImpl), where.manualId ? fileInfo(token, where.manualId, fetchImpl) : null]);
  if (fi?.trashed) throw new StoreError("trashed", "finance.json is in the Trash in Google Drive. Put it back to keep using it.");
  // An oversized file is refused before it is downloaded.
  if (Number(fi?.size) > MAX_FILE_BYTES || Number(mi?.size) > MAX_FILE_BYTES) throw new StoreError("invalid", "A MoneySpace file in Drive is far larger than it should be, so it was not read.");
  const mark = (i) => (i && !i.trashed ? `${i.md5Checksum ?? ""}:${i.version ?? ""}:${i.modifiedTime ?? ""}` : "");
  const stamp = `${where.financeId}|${mark(fi)}|${mark(mi)}`;
  if (cache?.stamp === stamp) return cache;
  const doc = parseStore(await readText(token, where.financeId, fetchImpl));
  const lost = regressions(cache?.doc ?? null, doc, today);
  if (lost.length) throw new StoreError("regressed", `The newest finance file has less history than the copy read before, so it was not used. ${lost.slice(0, 2).join(" ")} Reload MoneySpace to accept the new file.`, lost);
  const manual = mark(mi) ? parseManual(await readText(token, where.manualId, fetchImpl)) : null;
  const merged = mergeManual(doc, manual);
  return {
    stamp, doc, byKey: toByKey(merged.doc).byKey,
    info: { revision: doc.revision, updatedAt: doc.updatedAt, source: String(doc.source ?? ""), manual: manual?.records.length ?? 0, manualShown: merged.added },
  };
}

// ---- Moving the spreadsheet's data ---------------------------------------------

const filled = (rows) => (Array.isArray(rows) ? rows.slice(1).filter((r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== "")).length : 0);

// What the move would produce, without touching Drive: a count per table on
// each side, and whether the file reads back as exactly the same data.
export function preview(byKey, { now = () => new Date().toISOString() } = {}) {
  const doc = fromSheet(byKey, { updatedAt: now() });
  const text = JSON.stringify(doc, null, 1);
  const back = toByKey(parseStore(text)).byKey;
  const rows = TABS.filter((t) => filled(byKey[t.key]) || doc.tables[t.key]?.length).map((t) => ({ name: t.name, sheet: filled(byKey[t.key]), file: doc.tables[t.key]?.length ?? 0 }));
  // Filled cells a record cannot hold would be lost, so they stop the move.
  const lost = unstored(byKey).map((u) => ({ tab: TABS.find((t) => t.key === u.key).name, column: u.column, heading: u.heading, cells: u.cells }));
  let identical = !lost.length && rows.every((r) => r.sheet === r.file);
  try { identical = identical && JSON.stringify(decode(back)) === JSON.stringify(decode(byKey)); } catch { identical = false; }
  return { rows, identical, lost, bytes: new TextEncoder().encode(text).length, text };
}

// Creates finance.json (and an empty manual.json) from the spreadsheet's
// data. It never replaces a finance file that exists, and the spreadsheet
// is only read.
export async function migrate(token, byKey, { fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  const plan = preview(byKey, { now });
  if (!plan.identical) throw new StoreError("differs", "The file would not read back as the same data as the spreadsheet, so nothing was created.");
  const where = await locate(token, fetchImpl);
  if (where.financeId) throw new StoreError("exists", "This Drive account already has a finance.json that MoneySpace created. Nothing was changed.");
  const folderId = where.folderId || (await createFolder(token, FOLDER_NAME, fetchImpl)).id;
  const financeId = (await createFile(token, { name: FINANCE_FILE, parent: folderId, text: plan.text }, fetchImpl)).id;
  if (await readText(token, financeId, fetchImpl) !== plan.text) throw new StoreError("mismatch", "The file read back from Drive is not what was written. Delete finance.json in Google Drive and try again.");
  const manualId = where.manualId || (await createFile(token, { name: MANUAL_FILE, parent: folderId, text: JSON.stringify(emptyManual(now()), null, 1) }, fetchImpl)).id;
  const info = await fileInfo(token, financeId, fetchImpl);
  return { financeId, manualId, folderId, rows: plan.rows, bytes: plan.bytes, account: await driveAccount(token, fetchImpl), private: info.shared === false && info.ownedByMe !== false };
}

// ---- Comparing the two sources ---------------------------------------------------

// For the days when the refresh writes both the spreadsheet and finance.json:
// are they the same data? Both sides go through the app's own reader, then
// every record is compared whole. Only counts and names are returned, never amounts.
const SECTIONS = [
  ["Accounts and balances", "accounts", (r) => r.name],
  ["Transactions", "transactions", (r) => `${r.date} ${r.merchant || r.description || ""}`.trim()],
  ["Spending by month and category", "spending", (r) => `${r.month} ${r.category}`],
  ["Payment deadlines", "deadlines", (r) => r.account],
  ["Transfers", "transfers", (r) => `${r.date} ${r.description}`],
  ["Card benefits", "benefits", (r) => `${r.card} ${r.category}`],
  ["Account offers", "offers", (r) => `${r.account} ${r.offer}`],
  ["Investments", "holdings", (r) => String(r.name ?? r.symbol ?? "")],
];
const sum = (rows, pick) => rows.reduce((total, r) => total + (pick(r) ?? 0), 0);

export function compareSources(sheetByKey, driveByKey) {
  const a = decode(sheetByKey), b = decode(driveByKey);
  const rows = SECTIONS.map(([name, key, label]) => {
    const left = Array.isArray(a[key]) ? a[key] : [], right = Array.isArray(b[key]) ? b[key] : [];
    // Records are matched whole, and a record that appears twice must appear twice on the other side.
    const pool = new Map();
    for (const r of right) { const k = JSON.stringify(r); pool.set(k, (pool.get(k) ?? 0) + 1); }
    const onlySheet = [];
    for (const r of left) { const k = JSON.stringify(r); const n = pool.get(k) ?? 0; if (n) pool.set(k, n - 1); else onlySheet.push(r); }
    const leftover = new Map(pool), onlyDrive = [];
    for (const r of right) { const k = JSON.stringify(r); if (leftover.get(k)) { leftover.set(k, leftover.get(k) - 1); onlyDrive.push(r); } }
    return { name, sheet: left.length, drive: right.length, onlySheet: onlySheet.length, onlyDrive: onlyDrive.length, same: !onlySheet.length && !onlyDrive.length, examples: [...onlySheet, ...onlyDrive].slice(0, 3).map((r) => String(label(r)).slice(0, 80)) };
  });
  const totals = [
    ["Total of all balances", (m) => sum(m.accounts ?? [], (r) => r.balance)],
    ["Total of recorded spending", (m) => sum(m.spending ?? [], (r) => r.amount)],
    ["Total of counted transactions", (m) => sum((m.transactions ?? []).filter((r) => r.status === "included"), (r) => r.amount)],
    ["Data checks raised", (m) => m.warnings?.length ?? 0],
  ].map(([name, total]) => ({ name, same: total(a) === total(b) }));
  return { rows, totals, same: rows.every((r) => r.same) && totals.every((t) => t.same) };
}

// Reads finance.json as it is (hand-entered records left out: the
// spreadsheet does not have them) and compares it with the sheet's rows.
export async function compareWithDrive(token, sheetByKey, { fetchImpl = fetch } = {}) {
  const where = await locate(token, fetchImpl);
  if (!where.financeId) throw new StoreError("missing", "This Drive account has no finance.json from MoneySpace to compare with.");
  const doc = parseStore(await readText(token, where.financeId, fetchImpl));
  return { ...compareSources(sheetByKey, toByKey(doc).byKey), revision: doc.revision, updatedAt: doc.updatedAt, source: String(doc.source ?? ""), account: await driveAccount(token, fetchImpl) };
}
