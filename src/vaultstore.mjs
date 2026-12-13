// Where the encrypted vault is kept: one file, `vault.enc.json`, in a
// MoneySpace folder in the user's own Google Drive. Only ciphertext and
// its settings are ever sent there.
//
// The app reaches Drive with the `drive.file` permission, so it can read
// and write the files it created and nothing else in the Drive. The
// finance refresh never opens this file, and could not read it if it did.

import { createFile, createFolder, fileInfo, findFiles, readText, writeText, FOLDER_NAME } from "./drive.mjs";
import { SheetsError } from "./sheets.mjs";
import { VaultError, fromBackup, fromRows, toBackup, toRows } from "./vaultcrypto.mjs";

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

// Asks Drive what a file is before it is used as the vault. A file ID
// remembered on this device is only a hint: the file must be named
// `vault.enc.json`, must not be in the Trash, and must sit in a folder
// named MoneySpace. Anything else is refused and left untouched, so a
// stale or foreign ID (another copy of the app at the same address, say)
// can never be read as the vault or written over.
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const wrongFile = (why) => new VaultError("wrong_file", `The file this device remembers as the vault ${why}. Nothing was read or changed, and this device no longer remembers that file. Reload the page, then choose “Already have a vault?” to find yours.`);
export async function checkVaultFile(token, id, fetchImpl = fetch) {
  const info = await fileInfo(token, id, fetchImpl);
  if (info?.id !== id) throw wrongFile("is not the file Drive returned");
  if (info.name !== VAULT_FILE) throw wrongFile(`is not named ${VAULT_FILE}`);
  if (info.trashed) throw wrongFile("is in the Drive Trash");
  if (info.mimeType === FOLDER_TYPE) throw wrongFile("is a folder");
  const parent = Array.isArray(info.parents) && info.parents.length === 1 ? info.parents[0] : "";
  if (!parent) throw wrongFile(`is not in the ${FOLDER_NAME} folder`);
  let folder;
  try { folder = await fileInfo(token, parent, fetchImpl); }
  catch (error) { if (error?.code === "not_found") throw wrongFile(`is not in the ${FOLDER_NAME} folder`); throw error; }
  if (folder?.name !== FOLDER_NAME || folder.mimeType !== FOLDER_TYPE || folder.trashed) throw wrongFile(`is not in the ${FOLDER_NAME} folder`);
  return info;
}

// Storage for the vault's state: reads and writes the stored form. An
// empty file is an empty vault; anything else must be a vault. The file
// is checked with Drive immediately before every read and every write.
export function driveVaultStorage(getToken, id, fetchImpl = fetch) {
  if (!ID.test(id ?? "")) throw new SheetsError("not_found", "The vault file is not set.");
  return {
    async read() {
      const token = await getToken();
      await checkVaultFile(token, id, fetchImpl);
      const text = await readText(token, id, fetchImpl, 3_000_000);
      return text.trim() ? toRows(fromBackup(text)) : [];
    },
    async write(rows) {
      const envelope = fromRows(rows);
      if (!envelope) throw new SheetsError("bad_response", "There is nothing to store.");
      const token = await getToken();
      await checkVaultFile(token, id, fetchImpl);
      await writeText(token, id, toBackup(envelope), { fetchImpl });
    },
  };
}

// Storage in memory, for the sample-data demonstration and for tests.
export function memoryStorage(initial = null) {
  let rows = initial;
  return { read: async () => (rows ? rows.map((r) => [...r]) : []), write: async (next) => { rows = next.map((r) => [...r]); }, peek: () => rows };
}
