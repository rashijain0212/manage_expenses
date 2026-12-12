// Vault encryption. Everything confidential is encrypted in the browser
// before it is stored; the sheet only ever holds what this file produces.
//
// - Key: PBKDF2-HMAC-SHA-256 over the passphrase with a random 16-byte salt,
//   600,000 rounds, giving a 256-bit AES key the browser will not export.
// - Cipher: AES-256-GCM with a fresh random 12-byte nonce for every save.
// - The whole vault is one ciphertext, padded to a fixed block size, so the
//   stored form shows neither how many items there are nor which changed.
// - The header (format, version, key settings, revision) is authenticated
//   with the ciphertext: changing any of it makes decryption fail.
//
// There is no recovery: without the passphrase the data cannot be read.

export const FORMAT = "moneyspace-vault";
export const VERSION = 1;
// Version 2 holds records an earlier release could not read whole. A vault
// stays at version 1 until such a record is saved, and an earlier release
// refuses a version 2 vault rather than opening it and losing details.
export const VERSIONS = [1, 2];
export const KDF = "PBKDF2-HMAC-SHA256";
export const CIPHER = "AES-256-GCM";
export const ITERATIONS = 600_000;
// Stored settings outside these bounds are refused: fewer rounds would make
// guessing cheap, and an absurd number would freeze the device.
export const MIN_ITERATIONS = 600_000, MAX_ITERATIONS = 2_000_000;
export const MIN_PASSPHRASE = 14;
const BLOCK = 4096, CHUNK = 40_000, MAX_BYTES = 1_000_000;

export class VaultError extends Error {
  constructor(code, message) { super(message); this.name = "VaultError"; this.code = code; }
}

const MESSAGES = {
  unsupported: "This browser cannot encrypt. Use a current version of Safari or Chrome over https.",
  weak: `Use a passphrase of at least ${MIN_PASSPHRASE} characters. Four or five unrelated words work well.`,
  wrong: "That passphrase did not open the vault. If it is correct, the stored vault has been changed or damaged: restore your encrypted backup.",
  format: "What is stored is not a MoneySpace vault this version can read.",
  size: "The vault is too large to store.",
};
export const vaultError = (code) => new VaultError(code, MESSAGES[code] ?? "The vault could not be opened.");

const subtle = () => { const s = globalThis.crypto?.subtle; if (!s) throw vaultError("unsupported"); return s; };
const utf8 = new TextEncoder(), text = new TextDecoder("utf-8", { fatal: true });

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4) throw vaultError("format");
  const s = atob(value), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}
export const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

// The same passphrase typed on a phone and a Mac must give the same key.
const normal = (passphrase) => String(passphrase ?? "").normalize("NFKC");

// A floor, not a meter: length plus a refusal of the most obvious choices.
// Length as the rule counts it: characters after normalising, not bytes.
export const passphraseLength = (passphrase) => [...normal(passphrase)].length;

export function passphraseProblem(passphrase) {
  const p = normal(passphrase);
  if ([...p].length < MIN_PASSPHRASE) return MESSAGES.weak;
  if (new Set(p.toLowerCase()).size < 6) return "That passphrase repeats too few characters. Use several unrelated words.";
  if (/^(.{1,4})\1+$/.test(p) || /^\d+$/.test(p)) return "Use words, not only digits or a repeated pattern.";
  if (/moneyspace|password|passphrase|qwerty|123456|letmein/i.test(p)) return "That passphrase contains a very common word or pattern. Choose unrelated words.";
  return "";
}

export function newSettings() {
  return { format: FORMAT, v: VERSION, kdf: KDF, iterations: ITERATIONS, salt: toBase64(randomBytes(16)), cipher: CIPHER };
}

// Checks stored settings before any key work is done with them.
export function checkSettings(h) {
  if (!h || typeof h !== "object" || h.format !== FORMAT || !VERSIONS.includes(h.v) || h.kdf !== KDF || h.cipher !== CIPHER) throw vaultError("format");
  if (!Number.isInteger(h.iterations) || h.iterations < MIN_ITERATIONS || h.iterations > MAX_ITERATIONS) throw vaultError("format");
  if (fromBase64(h.salt).length !== 16) throw vaultError("format");
  return h;
}

export async function deriveKey(passphrase, settings) {
  checkSettings(settings);
  const material = await subtle().importKey("raw", utf8.encode(normal(passphrase)), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: fromBase64(settings.salt), iterations: settings.iterations }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// Everything in the header that is not the nonce, in a fixed order. It is
// bound to the ciphertext, so none of it can be altered or swapped.
const bound = (h) => utf8.encode([h.format, h.v, h.kdf, h.iterations, h.salt, h.cipher, h.rev].join("|"));

function pad(bytes) {
  const out = new Uint8Array(Math.ceil((bytes.length + 4) / BLOCK) * BLOCK);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
}
function unpad(bytes) {
  if (bytes.length < 4 || bytes.length % BLOCK) throw vaultError("format");
  const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  if (n > bytes.length - 4) throw vaultError("format");
  return bytes.subarray(4, 4 + n);
}

// Encrypts the whole vault. `rev` counts saves, so a reader can tell that
// what is stored has changed since it was last read.
export async function seal(key, settings, data, rev) {
  if (!Number.isInteger(rev) || rev < 1) throw vaultError("format");
  const plain = pad(utf8.encode(JSON.stringify(data)));
  if (plain.length > MAX_BYTES) throw vaultError("size");
  const nonce = randomBytes(12);
  const header = { ...checkSettings(settings), rev, nonce: toBase64(nonce) };
  const sealed = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: bound(header), tagLength: 128 }, key, plain));
  plain.fill(0);
  return { header, body: toBase64(sealed) };
}

export async function open(key, envelope) {
  const header = checkSettings(envelope?.header);
  if (!Number.isInteger(header.rev) || header.rev < 1) throw vaultError("format");
  const nonce = fromBase64(header.nonce), sealed = fromBase64(envelope.body);
  if (nonce.length !== 12 || sealed.length < 16 || sealed.length > MAX_BYTES + 16) throw vaultError("format");
  let plain;
  try { plain = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: nonce, additionalData: bound(header), tagLength: 128 }, key, sealed)); }
  catch { throw vaultError("wrong"); }
  try { return JSON.parse(text.decode(unpad(plain))); }
  catch { throw vaultError("format"); }
  finally { plain.fill(0); }
}

// The stored form: a marker and the header in the first row, then the
// ciphertext in pieces small enough for a spreadsheet cell.
export function toRows(envelope) {
  const rows = [[FORMAT, JSON.stringify(envelope.header)]];
  for (let i = 0; i < envelope.body.length; i += CHUNK) rows.push([envelope.body.slice(i, i + CHUNK), ""]);
  return rows;
}

// Returns null when nothing is stored, and refuses anything else that is
// not a vault, so a wrong sheet is never mistaken for an empty one.
export function fromRows(rows) {
  const filled = (rows ?? []).filter((r) => (r ?? []).some((c) => c !== "" && c != null));
  if (!filled.length) return null;
  if (String(filled[0][0]) !== FORMAT) throw vaultError("format");
  let header;
  try { header = JSON.parse(String(filled[0][1] ?? "")); } catch { throw vaultError("format"); }
  checkSettings(header);
  return { header, body: filled.slice(1).map((r) => String(r[0] ?? "")).join("") };
}

// A backup is the stored form itself: ciphertext and settings, nothing readable.
export const toBackup = (envelope) => JSON.stringify({ backup: FORMAT, header: envelope.header, body: envelope.body });
export function fromBackup(textValue) {
  let parsed;
  try { parsed = JSON.parse(String(textValue ?? "")); } catch { throw vaultError("format"); }
  // The size is checked before any key work or decoding is done.
  if (parsed?.backup !== FORMAT || typeof parsed.body !== "string" || parsed.body.length > MAX_BYTES * 2) throw vaultError("format");
  checkSettings(parsed.header);
  return { header: parsed.header, body: parsed.body };
}
