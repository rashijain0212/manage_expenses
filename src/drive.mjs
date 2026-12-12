// Google Drive as a private file store. Uses the `drive.file` permission,
// which reaches only files this app created (or that the user opened with
// it), never the rest of the Drive. No dependencies.
//
// Drive is a file store, not a database: replacing a file's content is
// atomic for that one file, and nothing more. There are no transactions
// across files and no conditional writes, so each file here has exactly
// one writer.

import { request, SheetsError } from "./sheets.mjs";

const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,version,modifiedTime,size,md5Checksum,trashed,shared,ownedByMe,parents";
const ABOUT = "https://www.googleapis.com/drive/v3/about";
const ID = /^[\w-]{10,}$/;

export const FOLDER_NAME = "MoneySpace";
const bad = (message) => new SheetsError("bad_response", message);
const checkId = (id) => { if (!ID.test(String(id ?? ""))) throw new SheetsError("not_found", "The Drive file is not set."); return id; };
// Names go into a search expression, so quotes and backslashes are escaped.
const quoted = (s) => `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

// Files this app can see with a given name, newest first. Trashed files are left out.
export async function findFiles(token, name, { folder = false, parent = "", fetchImpl = fetch } = {}) {
  const url = new URL(API);
  url.searchParams.set("q", [`name = ${quoted(name)}`, "trashed = false", `mimeType ${folder ? "=" : "!="} '${FOLDER_TYPE}'`, parent ? `${quoted(checkId(parent))} in parents` : ""].filter(Boolean).join(" and "));
  url.searchParams.set("fields", `files(${FIELDS})`);
  url.searchParams.set("orderBy", "modifiedTime desc");
  url.searchParams.set("pageSize", "20");
  url.searchParams.set("spaces", "drive");
  const data = await request(url, token, fetchImpl);
  return (data?.files ?? []).filter((f) => ID.test(f.id ?? "") && f.name === name && !f.trashed);
}

// The Google account this Drive access belongs to. Another program sees the
// app's files only if it is connected to this same account.
export async function driveAccount(token, fetchImpl = fetch) {
  const url = new URL(ABOUT);
  url.searchParams.set("fields", "user(emailAddress)");
  return String((await request(url, token, fetchImpl))?.user?.emailAddress ?? "");
}

export async function createFolder(token, name = FOLDER_NAME, fetchImpl = fetch) {
  const url = new URL(API);
  url.searchParams.set("fields", FIELDS);
  const made = await request(url, token, fetchImpl, undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: FOLDER_TYPE }) });
  if (!ID.test(made?.id ?? "")) throw bad("Google did not return the new folder.");
  return made;
}

// Creates a file with its content in one request. New files are private to
// the signed-in account: nothing here ever adds a permission.
export async function createFile(token, { name, parent, text, mimeType = "application/json" }, fetchImpl = fetch) {
  const boundary = `moneyspace-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const meta = { name, mimeType, ...(parent ? { parents: [checkId(parent)] } : {}) };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
  const url = new URL(UPLOAD);
  url.searchParams.set("uploadType", "multipart");
  url.searchParams.set("fields", FIELDS);
  const made = await request(url, token, fetchImpl, undefined, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
  if (!ID.test(made?.id ?? "")) throw bad("Google did not return the new file.");
  return made;
}

export async function fileInfo(token, id, fetchImpl = fetch) {
  const url = new URL(`${API}/${encodeURIComponent(checkId(id))}`);
  url.searchParams.set("fields", FIELDS);
  return request(url, token, fetchImpl);
}

// The file's content as text. `request` parses JSON, so the text is
// fetched with a reader of its own that keeps the same error handling.
export async function readText(token, id, fetchImpl = fetch, maxBytes = 25_000_000) {
  const url = new URL(`${API}/${encodeURIComponent(checkId(id))}`);
  url.searchParams.set("alt", "media");
  let text = null;
  const capture = async (u, init) => {
    const response = await fetchImpl(u, init);
    if (!response.ok) return response;
    // Nothing this app stores comes near the limit: more is not ours to read.
    if (Number(response.headers?.get?.("content-length")) > maxBytes) throw bad("The file in Drive is far larger than a MoneySpace file.");
    text = await response.text();
    if (text.length > maxBytes) throw bad("The file in Drive is far larger than a MoneySpace file.");
    return new Response("{}", { status: 200 });
  };
  await request(url, token, capture);
  if (text === null) throw bad("Google returned no file content.");
  return text;
}

// Replaces the file's content and keeps its ID. Atomic for this one file.
export async function writeText(token, id, text, { mimeType = "application/json", fetchImpl = fetch } = {}) {
  const url = new URL(`${UPLOAD}/${encodeURIComponent(checkId(id))}`);
  url.searchParams.set("uploadType", "media");
  url.searchParams.set("fields", FIELDS);
  return request(url, token, fetchImpl, undefined, { method: "PATCH", headers: { "Content-Type": `${mimeType}; charset=UTF-8` }, body: text });
}
