// Reading a reference file into the Vault. The file is made by the offline
// credential vault from an archive: it holds reference details only, in the
// Vault's own record shape, encrypted with its own passphrase. It is opened
// here in memory, previewed by name, and nothing is saved until the owner
// says so. Nothing stored is replaced unless the owner chooses that record.

import { VaultError } from "./vaultcrypto.mjs";
import { checkItem, readItem } from "./vaultrecords.mjs";

export const BUNDLE = "moneyspace-reference-bundle";
const BLOCK = 4096, MAX_TEXT = 8_000_000;
const enc = new TextEncoder();
const bad = (text = "That is not a MoneySpace reference file, or it is damaged.") => new VaultError("format", text);
function b64(value, length) {
  const s = String(value ?? "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4) throw bad();
  let bytes;
  try { bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { throw bad(); }
  if (length && bytes.length !== length) throw bad();
  return bytes;
}

// Decrypts a reference file and returns its records as Vault items.
export async function openBundle(text, passphrase) {
  const raw = String(text ?? "");
  if (raw.length > MAX_TEXT) throw bad("The file is too large.");
  let file;
  try { file = JSON.parse(raw); } catch { throw bad(); }
  const h = file?.header;
  if (h?.format === "moneyspace-credential-vault" || h?.format === "moneyspace-private-archive") throw bad("That file holds sign-in secrets. It is opened only in the offline credential vault, never here. Nothing was read.");
  if (!h || h.format !== BUNDLE || h.version !== 1 || h.kdf !== "PBKDF2-HMAC-SHA256" || h.cipher !== "AES-256-GCM" || !Number.isInteger(h.iterations) || h.iterations < 600_000 || h.iterations > 4_000_000 || typeof file.body !== "string") throw bad();
  const salt = b64(h.salt, 16), nonce = b64(h.nonce, 12), sealed = b64(file.body);
  if (sealed.length < 16 + BLOCK || (sealed.length - 16) % BLOCK) throw bad();
  let plain;
  try {
    const material = await crypto.subtle.importKey("raw", enc.encode(String(passphrase ?? "")), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: h.iterations }, material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const bound = enc.encode([h.format, h.version, h.kdf, h.iterations, h.salt, h.cipher, h.nonce].join("|"));
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: bound, tagLength: 128 }, key, sealed));
  } catch { throw new VaultError("wrong", "The passphrase is wrong, or the file has been altered."); }
  let data;
  try {
    const n = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
    if (n > plain.length - 4 || plain.subarray(4 + n).some((b) => b !== 0)) throw bad();
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain.subarray(4, 4 + n)));
  } catch { throw bad(); } finally { plain.fill(0); }
  if (data?.schemaVersion !== 1 || !Array.isArray(data.items)) throw bad();
  return { created: String(data.created ?? ""), items: data.items.map(readItem) };
}

const body = (i) => JSON.stringify([i.kind, i.institution, i.country, i.owner, i.label, Object.entries(i.fields).sort(([a], [b]) => (a < b ? -1 : 1)), i.custom.map((c) => [c.label, c.type, c.value])]);
const norm = (s) => String(s ?? "").trim().toLowerCase();
// Everything stored about a record except when it was last saved.
const whole = (i) => JSON.stringify([i.id, i.account, i.favorite === true, body(i), i.custom.map((c) => c.id)]);
// Account and card numbers as compared for likely duplicates: spaces,
// hyphens and dots are ignored and letters compared without case. Only
// the comparison uses this; stored values are never rewritten.
const plainNumber = (v) => String(v ?? "").replace(/[\s.\-\u2010-\u2015]/g, "").toLowerCase();
const numbers = (i) => ["bankAccount", "card", "virtualCard", "loanNumber", "policyNumber", "dematId"].map((k) => (Object.hasOwn(i.fields, k) ? plainNumber(i.fields[k]) : "")).filter(Boolean);

// What bringing each record in would do. Asking changes nothing.
//   new      nothing like it is stored
//   same     stored already under this identifier with identical contents: skipped
//   differs  stored under this identifier with other contents: the owner chooses
//   likely   another stored record at the same institution has the same account or card number: the owner chooses
//   refused  the Vault's rules do not allow it as it is: left out, with the reason
export function planBundle(stored, incoming) {
  const byId = new Map(stored.map((i) => [i.id, i])), seen = new Set();
  return incoming.map((item) => {
    const row = { id: item.id, label: item.label, institution: item.institution, kind: item.kind, details: Object.keys(item.fields).length + item.custom.length, state: "new", why: "", match: "" };
    try { checkItem(item); } catch (error) { return { ...row, state: "refused", why: error.message }; }
    if (!item.id || seen.has(item.id)) return { ...row, state: "refused", why: item.id ? "The file holds this identifier twice." : "The record has no identifier." };
    seen.add(item.id);
    const held = byId.get(item.id);
    if (held) return { ...row, state: body(held) === body(item) ? "same" : "differs", match: held.label || held.institution };
    const twin = stored.find((s) => norm(s.institution) === norm(item.institution) && numbers(s).some((n) => numbers(item).includes(n)));
    if (twin) return { ...row, state: "likely", match: twin.label || twin.institution };
    return row;
  });
}

// The records to save for the owner's choices, and what was left alone.
// choices[id]: for "differs": "keep" (default), "replace" or "both"; for
// "likely": "skip" (default) or "add". The list is saved in one step by
// the Vault: all of it, or none.
export function resolveBundle(stored, incoming, choices = {}) {
  // An identifier made for a "both" copy must be free among the stored records and the incoming ones.
  const plan = planBundle(stored, incoming), ids = new Set([...stored, ...incoming].map((i) => i.id));
  const held = (id) => stored.find((s) => s.id === id);
  const save = [], done = { added: 0, replaced: 0, both: 0, same: 0, kept: 0, skipped: 0, refused: 0 };
  plan.forEach((p, n) => {
    const item = incoming[n], choice = choices[p.id];
    if (p.state === "refused") done.refused += 1;
    else if (p.state === "same") done.same += 1;
    else if (p.state === "new" || (p.state === "likely" && choice === "add")) { save.push(item); ids.add(item.id); done.added += 1; }
    else if (p.state === "likely") done.skipped += 1;
    else if (choice === "replace") { save.push({ ...item, favorite: held(item.id)?.favorite ?? false, account: item.account || held(item.id)?.account || "" }); done.replaced += 1; }
    else if (choice === "both") { let k = 2; while (ids.has(`${item.id}~${k}`)) k += 1; save.push({ ...item, id: `${item.id}~${k}` }); ids.add(`${item.id}~${k}`); done.both += 1; }
    else done.kept += 1;
  });
  return { save, done, plan };
}

// After saving: every record that was to be saved is stored whole as it was
// previewed (identifier, linked account, owner, favourite, every detail and
// added field), and every other stored record is exactly as it was,
// including when it was last saved.
export function verifyBundle(before, after, saved) {
  const now = new Map(after.map((i) => [i.id, i])), wrote = new Set(saved.map((i) => i.id));
  if (new Set(after.map((i) => i.id)).size !== after.length) return "Two stored records share an identifier.";
  for (const item of saved) if (!now.has(item.id) || whole(now.get(item.id)) !== whole(readItem(item))) return `“${item.label || item.id}” did not read back as previewed.`;
  for (const old of before) if (!wrote.has(old.id) && (!now.has(old.id) || whole(now.get(old.id)) !== whole(old) || now.get(old.id).updated !== old.updated)) return `“${old.label || old.id}”, which was already stored, is not as it was.`;
  if (after.length !== before.filter((o) => !wrote.has(o.id)).length + saved.length) return "The Vault holds a different number of records than expected.";
  return "";
}
