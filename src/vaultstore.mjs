// Where the encrypted vault is kept: one file, `vault.enc.json`, in a
// MoneySpace folder in the user's own Google Drive. Only ciphertext and
// its settings are ever sent there.
//
// The app reaches Drive with the `drive.file` permission, so it can read
// and write the files it created and nothing else in the Drive. The
// finance refresh never opens this file, and could not read it if it did.

import { createFile, createFolder, findFiles, readText, writeText, FOLDER_NAME } from "./drive.mjs";
import { SheetsError } from "./sheets.mjs";
import { fromBackup, fromRows, toBackup, toRows } from "./vaultcrypto.mjs";

export const VAULT_FILE = "vault.enc.json";
const ID = /^[\w-]{10,}$/;

// The vault file this app can already see, if any. With two, nothing is
// guessed: the caller is told, and the user decides.
export async function findVault(token, fetchImpl = fetch) {
  const found = await findFiles(token, VAULT_FILE, { fetchImpl });
  return { id: found.length === 1 ? found[0].id : "", count: found.length };
}

// Creates the folder if this app has none yet, then an empty vault file in it.
export async function createVaultFile(token, fetchImpl = fetch) {
  const folders = await findFiles(token, FOLDER_NAME, { folder: true, fetchImpl });
  const folder = folders[0] ?? await createFolder(token, FOLDER_NAME, fetchImpl);
  const file = await createFile(token, { name: VAULT_FILE, parent: folder.id, text: "" }, fetchImpl);
  return file.id;
}

// Storage for the vault's state: reads and writes the stored form. An
// empty file is an empty vault; anything else must be a vault.
export function driveVaultStorage(getToken, id, fetchImpl = fetch) {
  if (!ID.test(id ?? "")) throw new SheetsError("not_found", "The vault file is not set.");
  return {
    async read() {
      const text = await readText(await getToken(), id, fetchImpl, 3_000_000);
      return text.trim() ? toRows(fromBackup(text)) : [];
    },
    async write(rows) {
      const envelope = fromRows(rows);
      if (!envelope) throw new SheetsError("bad_response", "There is nothing to store.");
      await writeText(await getToken(), id, toBackup(envelope), { fetchImpl });
    },
  };
}

// Storage in memory, for the sample-data demonstration and for tests.
export function memoryStorage(initial = null) {
  let rows = initial;
  return { read: async () => (rows ? rows.map((r) => [...r]) : []), write: async (next) => { rows = next.map((r) => [...r]); }, peek: () => rows };
}
