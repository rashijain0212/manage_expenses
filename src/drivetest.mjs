// A connection test for Drive storage. It works on one file of invented
// data, `finance.test.json` in a `MoneySpace-Test` folder, and never on the
// finance data or the vault. It shows that this app can create, read and
// replace a private Drive file, and that it sees changes made to that file
// from elsewhere (the refresh).

import { createFile, createFolder, driveAccount, fileInfo, findFiles, readText, writeText } from "./drive.mjs";
import { FORMAT, SCHEMA, StoreError, parseStore } from "./datastore.mjs";

export const TEST_FOLDER = "MoneySpace-Test", TEST_FILE = "finance.test.json";

// Invented records only.
export const testDocument = (at) => ({
  format: FORMAT, schema: SCHEMA, revision: 1, updatedAt: at, source: "MoneySpace app",
  tables: {
    accounts: [{ Account: "Test Checking", Type: "Bank", "Balance USD": 100 }],
    spending: [], deadlines: [], transfers: [], settings: [],
    transactions: [{ "Transaction ID": "app-1", Date: "2026-12-01", "Amount USD": 5, Merchant: "Test Shop", "Spending status": "Included" }],
  },
});

const summary = (doc, info, extra = {}) => ({
  fileId: info.id, folderId: info.parents?.[0] ?? "", revision: doc.revision, updatedAt: doc.updatedAt, source: String(doc.source ?? ""),
  records: doc.tables.transactions?.length ?? 0, ids: (doc.tables.transactions ?? []).map((r) => String(r["Transaction ID"] ?? "")).slice(-6),
  private: info.shared === false && info.ownedByMe !== false, owned: info.ownedByMe === true, inFolder: Boolean(info.parents?.length), ...extra,
});

// Finds the test file, or creates it on first use, and reads it.
export async function openTest(token, { fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  const folders = await findFiles(token, TEST_FOLDER, { folder: true, fetchImpl });
  const folder = folders[0] ?? await createFolder(token, TEST_FOLDER, fetchImpl);
  const files = await findFiles(token, TEST_FILE, { parent: folder.id, fetchImpl });
  if (files.length > 1) throw new StoreError("several", `There is more than one ${TEST_FILE} in ${TEST_FOLDER}. Move the extra one to the Trash in Google Drive.`);
  let created = false, id = files[0]?.id;
  if (!id) { id = (await createFile(token, { name: TEST_FILE, parent: folder.id, text: JSON.stringify(testDocument(now()), null, 1) }, fetchImpl)).id; created = true; }
  const doc = parseStore(await readText(token, id, fetchImpl));
  return summary(doc, await fileInfo(token, id, fetchImpl), { created, account: await driveAccount(token, fetchImpl) });
}

// Reads the file, adds one invented record, writes it back under the same
// ID, then reads it again and checks that what is stored is what was sent.
export async function writeTest(token, id, { fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  const before = parseStore(await readText(token, id, fetchImpl));
  // Only ever the test file: its one invented account says so.
  if (before.tables.accounts.length !== 1 || before.tables.accounts[0].Account !== "Test Checking") throw new StoreError("not_test", "This is not the MoneySpace test file, so it was not changed.");
  const revision = before.revision + 1;
  const next = { ...before, revision, updatedAt: now(), source: "MoneySpace app", tables: { ...before.tables, transactions: [...(before.tables.transactions ?? []), { "Transaction ID": `app-${revision}`, Date: "2026-12-02", "Amount USD": revision, Merchant: "Test Cafe", "Spending status": "Included" }] } };
  const text = JSON.stringify(next, null, 1);
  await writeText(token, id, text, { fetchImpl });
  const stored = await readText(token, id, fetchImpl);
  if (stored !== text) throw new StoreError("mismatch", "The file read back from Drive is not what was written.");
  return summary(parseStore(stored), await fileInfo(token, id, fetchImpl), { written: true, was: before.revision, account: await driveAccount(token, fetchImpl) });
}
