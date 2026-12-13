// The credential vault's logic: opening and sealing encrypted files,
// reading a MoneySpace private archive, and splitting it into reference
// details (for the Drive-synced Vault) and everything else (kept here).
//
// This file imports nothing and touches no network, storage or page. The
// build step places it, unchanged except for its "export" words, inside the
// single HTML file that is the offline application.

const enc = new TextEncoder();
const BLOCK = 4096, MAX_BYTES = 8_000_000;

export class CvError extends Error {
  constructor(code, message) { super(message); this.name = "CvError"; this.code = code; }
}
const bad = (text = "This is not a file this application can read, or it is damaged.") => new CvError("format", text);

export const ARCHIVE = "moneyspace-private-archive";
export const VAULT = "moneyspace-credential-vault";
export const BUNDLE = "moneyspace-reference-bundle";
const KDF = "PBKDF2-HMAC-SHA256", CIPHER = "AES-256-GCM";
// Rounds written for a new file, and the fewest and most accepted in one that is read.
const ROUNDS = { [ARCHIVE]: [600_000, 600_000, 4_000_000], [VAULT]: [1_000_000, 1_000_000, 4_000_000], [BUNDLE]: [600_000, 600_000, 4_000_000] };
export const MIN_PASSPHRASE = { [VAULT]: 16, [BUNDLE]: 14, [ARCHIVE]: 14 };

export function toB64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
export function fromB64(value) {
  const s = String(value ?? "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4) throw bad();
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { throw bad(); }
}

// A passphrase is used exactly as typed: UTF-8, no normalising, no trimming.
export function passphraseProblem(passphrase, format = VAULT) {
  const p = String(passphrase ?? ""), min = MIN_PASSPHRASE[format] ?? 16;
  if ([...p].length < min) return `Use at least ${min} characters. Several unrelated words work well.`;
  if (new Set(p.toLowerCase()).size < 6) return "That passphrase repeats too few characters. Use several unrelated words.";
  return "";
}

function checkHeader(h, format) {
  if (!h || typeof h !== "object" || h.format !== format || h.version !== 1 || h.kdf !== KDF || h.cipher !== CIPHER) throw bad();
  const [, least, most] = ROUNDS[format];
  if (!Number.isInteger(h.iterations) || h.iterations < least || h.iterations > most) throw bad();
  if (fromB64(h.salt).length !== 16 || fromB64(h.nonce).length !== 12) throw bad();
  return h;
}
// Everything in the header is bound to the ciphertext, so none of it can be altered or swapped.
const bound = (h) => enc.encode([h.format, h.version, h.kdf, h.iterations, h.salt, h.cipher, h.nonce].join("|"));

async function keyFor(passphrase, h, use) {
  const material = await crypto.subtle.importKey("raw", enc.encode(String(passphrase ?? "")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: fromB64(h.salt), iterations: h.iterations }, material, { name: "AES-GCM", length: 256 }, false, [use]);
}

// Which of the three kinds of file a text is, without opening it.
export function fileFormat(text) {
  try { const f = JSON.parse(String(text ?? ""))?.header?.format; return [ARCHIVE, VAULT, BUNDLE].includes(f) ? f : ""; } catch { return ""; }
}

// Opens an encrypted file of the given kind. A wrong passphrase and an
// altered file are told apart from a file of the wrong kind, but not from
// each other: the cipher cannot tell them apart either.
export async function openFile(text, passphrase, format) {
  const raw = String(text ?? "");
  if (raw.length > MAX_BYTES * 2) throw bad("The file is too large.");
  let file;
  try { file = JSON.parse(raw); } catch { throw bad(); }
  const h = checkHeader(file?.header, format);
  if (typeof file.body !== "string") throw bad();
  const sealed = fromB64(file.body);
  if (sealed.length < 16 + BLOCK || (sealed.length - 16) % BLOCK) throw bad();
  let plain;
  try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(h.nonce), additionalData: bound(h), tagLength: 128 }, await keyFor(passphrase, h, "decrypt"), sealed)); }
  catch { throw new CvError("wrong", "The passphrase is wrong, or the file has been altered."); }
  try {
    const n = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
    if (n > plain.length - 4 || plain.subarray(4 + n).some((b) => b !== 0)) throw bad();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain.subarray(4, 4 + n)));
  } catch (error) { throw error instanceof CvError ? error : bad(); }
  finally { plain.fill(0); }
}

// Encrypts `data` as a file of the given kind, then opens what it made and
// compares it with what went in. A file that does not read back is not returned.
export async function sealFile(format, data, passphrase) {
  const problem = passphraseProblem(passphrase, format);
  if (problem) throw new CvError("weak", problem);
  const json = enc.encode(JSON.stringify(data));
  const plain = new Uint8Array(Math.ceil((json.length + 4) / BLOCK) * BLOCK);
  if (plain.length > MAX_BYTES) throw bad("There is too much to store in one file.");
  new DataView(plain.buffer).setUint32(0, json.length);
  plain.set(json, 4);
  const h = { format, version: 1, kdf: KDF, iterations: ROUNDS[format][0], salt: toB64(crypto.getRandomValues(new Uint8Array(16))), cipher: CIPHER, nonce: toB64(crypto.getRandomValues(new Uint8Array(12))) };
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: fromB64(h.nonce), additionalData: bound(h), tagLength: 128 }, await keyFor(passphrase, h, "encrypt"), plain));
  plain.fill(0);
  const text = JSON.stringify({ header: h, body: toB64(sealed) }, null, 2);
  if (JSON.stringify(await openFile(text, passphrase, format)) !== JSON.stringify(data)) throw new CvError("verify", "The file did not read back as written. Nothing was saved.");
  return text;
}

// The identity of one exact file: the full SHA-256 of every byte of it,
// header and ciphertext together. It reveals nothing of the contents.
export async function fingerprint(text) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(text ?? ""))));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- Reading an archive ----------------------------------------------------

// The only archive fields that may leave for the Drive-synced Vault, and
// the Vault detail each becomes. Names are compared without case, spaces
// or punctuation. Anything not listed stays in the credential vault.
// Built without a prototype, so a field called "constructor" or "__proto__" finds nothing here.
const REFERENCE = Object.assign(Object.create(null), {
  accountholder: "holder", holder: "holder", accountholdername: "holder",
  accountnumber: "bankAccount", bankaccount: "bankAccount", bankaccountnumber: "bankAccount",
  accounttype: "accountType",
  routingnumber: "routing", routing: "routing", achrouting: "achRouting", achroutingnumber: "achRouting", wirerouting: "wireRouting", wireroutingnumber: "wireRouting",
  ifsc: "ifsc", ifsccode: "ifsc", micr: "micr", micrcode: "micr", swift: "swift", swiftbic: "swift", bic: "swift", iban: "iban",
  branch: "branch", branchname: "branch", branchaddress: "branchAddress",
  customerid: "customerId", cif: "customerId", customeridcif: "customerId",
  registeredemail: "regEmail", regemail: "regEmail", registeredphone: "regPhone", registeredmobile: "regPhone", registeredmobilenumber: "regPhone", regphone: "regPhone",
  cardholder: "cardholder", cardholdername: "cardholder", network: "network", cardnetwork: "network",
  cardnumber: "card", card: "card", expiry: "expiry", expirydate: "expiry", expiration: "expiry", expirationdate: "expiry",
  virtualcard: "virtualCard", virtualcardnumber: "virtualCard", virtualexpiry: "virtualExpiry", virtualcardexpiry: "virtualExpiry",
  billingaddress: "billingAddress",
  loginurl: "loginUrl", url: "loginUrl", website: "loginUrl", username: "username", loginid: "username", userid: "username", loginemail: "loginEmail",
  upiid: "upiId", recoveryemail: "recoveryEmail", recoveryphone: "recoveryPhone",
  dematid: "dematId", dpid: "dematId", policynumber: "policyNumber", loannumber: "loanNumber",
  support: "support", customerservice: "support", customerservicenumber: "support", customersupport: "support",
});
// The longest value the Vault accepts for each detail. A test holds this equal to the Vault's own list.
export const VAULT_LIMITS = {
  holder: 120, bankAccount: 40, accountType: 60, customerId: 60, routing: 20, achRouting: 20, wireRouting: 20, ifsc: 20, micr: 20, upiId: 120, swift: 20, iban: 50,
  branch: 120, branchAddress: 300, regEmail: 120, regPhone: 40, cardholder: 120, network: 30, card: 40, expiry: 10, virtualCard: 40, virtualExpiry: 10, billingAddress: 300,
  loginUrl: 300, username: 120, loginEmail: 120, recoveryEmail: 120, recoveryPhone: 40, dematId: 60, policyNumber: 60, loanNumber: 60, support: 200, notes: 2000,
};
const KIND = Object.assign(Object.create(null), { bank: "bank", checking: "bank", savings: "bank", card: "card", creditcard: "card", debitcard: "card", login: "login", investment: "investment", brokerage: "investment", demat: "investment", loan: "loan", insurance: "insurance", other: "other" });
const flat = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// A name that means a sign-in secret. Such a field can never be marked as reference.
const SECRET = /pass|pwd|pin|cvv|cvc|csc|securitycode|otp|onetime|secret|answer|question|recovery|backupcode|token|code$|credential/;
export const isSecretName = (key) => { const f = flat(key); return SECRET.test(f) && !REFERENCE[f]; };
// A name that means a temporary one-time code. These are never stored, by
// import, by paste or by hand. Recovery and backup codes are not one-time
// codes in this sense and are stored as secrets.
const ONE_TIME = /otp|onetime|verificationcode|smscode|textcode|authcode|authenticationcode|2facode|twofactorcode|mfacode|logincode/;
export const isOneTimeName = (key) => ONE_TIME.test(flat(key)) && !REFERENCE[flat(key)];
const httpsLink = (value) => { try { const u = new URL(String(value).trim()); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; } };

// How one field of one record is treated:
//   reference    listed above and fits the Vault: may go to the reference file; a copy stays here
//   secret       its name means a sign-in secret: stays here, and can never be marked reference
//   unclassified anything else, free-text notes included: stays here until the user decides
export function classifyField(key, value) {
  const to = REFERENCE[flat(key)], v = String(value);
  if (!to) return isSecretName(key) ? { class: "secret", why: "" } : { class: "unclassified", why: "Not a known reference detail." };
  if (!v.trim()) return { class: "unclassified", why: "Empty." };
  if (v.length > VAULT_LIMITS[to]) return { class: "unclassified", why: `Longer than the Vault allows for this detail (${VAULT_LIMITS[to]} characters).` };
  if (to === "loginUrl" && !httpsLink(v)) return { class: "unclassified", why: "Not a full https:// address." };
  return { class: "reference", why: "" };
}
// Whether the user may mark this field as safe to sync.
export const canBeReference = (key, value) => !isSecretName(key) && Boolean(String(value).trim()) && String(value).length <= 2000 && String(key).length <= 60;

const text = (v) => (typeof v === "string" ? v : v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

// Turns an opened archive into credential-vault records. Nothing is
// dropped: every field of every record is kept under its original name
// with its exact value, and anything found where the format does not expect
// it is kept too and reported in `problems`.
export function splitArchive(plain, source = "") {
  if (!plain || typeof plain !== "object" || !Array.isArray(plain.institutions)) throw bad("The archive opened, but it does not hold a list of institutions.");
  const records = [], problems = [], excluded = [], used = new Set();
  // Every identifier the archive itself gives. One made here (for a record
  // with none, or with one already used) must not be any of these.
  const own = new Set(plain.institutions.flatMap((inst) => (Array.isArray(inst?.records) ? inst.records.map((rec) => text(rec?.id)) : [])).filter(Boolean));
  const free = (base, first) => { let id = first ? base : `${base}~2`; for (let n = first ? 2 : 3; used.has(id) || (id !== base && own.has(id)) || (first && own.has(id)); n += 1) id = `${base}~${n}`; return id; };
  plain.institutions.forEach((inst, i) => {
    const institution = text(inst?.institution) || `Institution ${i + 1}`, country = text(inst?.country), owner = text(inst?.owner);
    const instExtra = Object.entries(inst && typeof inst === "object" ? inst : {}).filter(([k]) => !["institution", "country", "owner", "records"].includes(k));
    for (const [k] of instExtra) problems.push(`${institution}: the institution carries “${k}”. It is kept with each of its records as “institution.${k}”.`);
    if (!Array.isArray(inst?.records)) { problems.push(`${institution}: no list of records.`); return; }
    inst.records.forEach((rec, j) => {
      let id = text(rec?.id);
      if (!id) { id = free(`${institution}#${j + 1}`, true); problems.push(`${institution}: record ${j + 1} has no identifier. It is called “${id}”.`); }
      else if (used.has(id)) { const next = free(id, false); problems.push(`Two records share the identifier “${id}”. The later one is kept as “${next}”.`); id = next; }
      used.add(id);
      const all = [];
      if (rec?.fields && typeof rec.fields === "object" && !Array.isArray(rec.fields)) all.push(...Object.entries(rec.fields));
      else if (rec?.fields != null) { all.push(["fields", rec.fields]); problems.push(`${institution} / ${id}: “fields” is not a set of named values. It is kept whole.`); }
      for (const [k, v] of Object.entries(rec && typeof rec === "object" ? rec : {})) if (!["id", "type", "label", "fields"].includes(k)) { all.push([`record.${k}`, v]); problems.push(`${institution} / ${id}: the record carries “${k}” outside its fields. It is kept as “record.${k}”.`); }
      for (const [k, v] of instExtra) all.push([`institution.${k}`, v]);
      // One-time codes are not stored. Each one left out is named, never dropped unseen.
      const keep = all.filter(([key]) => { if (!isOneTimeName(key)) return true; excluded.push({ id, institution, key: String(key) }); return false; });
      records.push({ id, institution, country, owner, type: text(rec?.type), label: text(rec?.label), source, fields: keep.map(([key, raw]) => { const value = text(raw); return { key: String(key), value, class: classifyField(key, value).class }; }) });
    });
  });
  const extra = Object.keys(plain).filter((k) => !["schemaVersion", "createdDate", "updatedDate", "institutions", "notes"].includes(k));
  for (const k of extra) problems.push(`The archive carries “${k}” at the top. It is kept as a note.`);
  const notes = [...(text(plain.notes) ? [{ source, label: "Archive notes", text: text(plain.notes) }] : []), ...extra.map((k) => ({ source, label: `Archive: ${k}`, text: text(plain[k]) }))];
  return { records, notes, problems, excluded };
}

// The reference-only copy of one record, in the shape the MoneySpace Vault
// stores. Only fields classed "reference" are in it. `left` counts the
// fields that stay behind; `problems` names anything the Vault would refuse.
export function referenceItem(record) {
  const fields = {}, custom = [], problems = [];
  const add = (label, value) => custom.push({ id: `a${custom.length + 1}`, label, type: "text", value });
  let left = 0;
  for (const f of record.fields) {
    if (f.class !== "reference" || isSecretName(f.key)) { left += 1; continue; }
    const to = REFERENCE[flat(f.key)], fits = to && f.value.length <= VAULT_LIMITS[to] && (to !== "loginUrl" || httpsLink(f.value));
    if (fits && !Object.hasOwn(fields, to)) fields[to] = f.value;
    else if (canBeReference(f.key, f.value)) add(f.key, f.value);
    else { left += 1; problems.push(`“${f.key}” cannot be stored in the Vault as it is. It stays in the credential vault.`); }
  }
  const kind = KIND[flat(record.type)] ?? "";
  if (record.type && !kind) add("Kind in the archive", record.type);
  const country = ["US", "IN"].includes(record.country) ? record.country : "";
  if (record.country && !country) add("Country in the archive", record.country);
  const label = record.label || record.id;
  if (label.length > 80 || record.institution.length > 80 || record.owner.length > 60) problems.push("A name is longer than the Vault allows. The Vault will refuse this record until the name is shortened there.");
  if (custom.length > 40) problems.push("More than 40 added fields. The Vault will refuse this record.");
  return { item: { id: `m:${record.id}`, account: "", label, kind: kind || "other", institution: record.institution, country, owner: record.owner, favorite: false, fields, custom }, left, problems };
}

// ---- The credential vault's own contents ------------------------------------

export const emptyVault = () => ({ schemaVersion: 1, oneTimeLeftOut: 0, updated: "", records: [], notes: [], imports: [] });

export function readVault(data) {
  if (!data || typeof data !== "object" || data.schemaVersion !== 1 || !Array.isArray(data.records)) throw bad("The file opened, but it is not a credential vault this version can read.");
  const records = data.records.map((r) => ({ ...r, id: text(r?.id), institution: text(r?.institution), country: text(r?.country), owner: text(r?.owner), type: text(r?.type), label: text(r?.label), source: text(r?.source),
    fields: (Array.isArray(r?.fields) ? r.fields : []).map((f) => ({ ...f, key: text(f?.key), value: text(f?.value), class: ["reference", "secret", "unclassified"].includes(f?.class) && !(f.class === "reference" && isSecretName(f?.key)) ? f.class : isSecretName(f?.key) ? "secret" : "unclassified" })) }));
  // A file made by hand could carry a one-time code; it is not loaded.
  let oneTime = 0;
  for (const r of records) { const n = r.fields.length; r.fields = r.fields.filter((f) => !isOneTimeName(f.key)); oneTime += n - r.fields.length; }
  return { ...data, schemaVersion: 1, oneTimeLeftOut: oneTime, updated: text(data.updated), records, notes: Array.isArray(data.notes) ? data.notes : [], imports: Array.isArray(data.imports) ? data.imports : [] };
}

const shape = (r) => JSON.stringify([r.institution, r.country, r.owner, r.type, r.label, r.fields.map((f) => [f.key, f.value])]);

// What bringing these records in would do, record by record: "new",
// "same" (already here with identical contents) or "differs" (same
// identifier, other contents). Asking changes nothing.
export function planImport(vault, incoming) {
  const byId = new Map(vault.records.map((r) => [r.id, r]));
  return incoming.map((r) => ({ id: r.id, state: !byId.has(r.id) ? "new" : shape(byId.get(r.id)) === shape(r) ? "same" : "differs" }));
}

// Brings records in and returns a new vault; the one passed in is not
// changed. `choices[id]` says what to do with a record that differs from
// the stored one: "keep" (the default: the stored one stays), "replace",
// or "both" (the incoming one is added under a new identifier). A record
// that is already here unchanged is left alone, so running the same import
// again is safe.
export function applyImport(vault, incoming, choices = {}, { source = "", date = "", notes = [] } = {}) {
  const records = [...vault.records], ids = new Set(records.map((r) => r.id));
  // An identifier made for a "both" copy must be free among the stored records and the incoming ones.
  const taken = new Set([...ids, ...incoming.map((r) => r.id)]);
  const done = { added: 0, same: 0, kept: 0, replaced: 0, both: 0 };
  planImport(vault, incoming).forEach((plan, i) => {
    const r = incoming[i];
    if (plan.state === "new") { if (ids.has(r.id)) throw bad(`The import holds “${r.id}” twice.`); records.push(r); ids.add(r.id); done.added += 1; }
    else if (plan.state === "same") done.same += 1;
    else if (choices[r.id] === "replace") { records[records.findIndex((x) => x.id === r.id)] = r; done.replaced += 1; }
    else if (choices[r.id] === "both") { let n = 2; while (taken.has(`${r.id}~${n}`)) n += 1; records.push({ ...r, id: `${r.id}~${n}` }); ids.add(`${r.id}~${n}`); taken.add(`${r.id}~${n}`); done.both += 1; }
    else done.kept += 1;
  });
  const known = new Set(vault.notes.map((n) => JSON.stringify([n.source, n.label, n.text])));
  const next = { ...vault, updated: date, records, notes: [...vault.notes, ...notes.filter((n) => !known.has(JSON.stringify([n.source, n.label, n.text])))], imports: [...vault.imports, { source, date, ...done, referenceFile: "" }] };
  return { vault: next, done };
}

// Changes one record and returns a new vault. `work` receives a copy.
export function editRecord(vault, id, work, date = "") {
  const at = vault.records.findIndex((r) => r.id === id);
  if (at < 0) throw bad("That record is no longer here.");
  const copy = { ...vault.records[at], fields: vault.records[at].fields.map((f) => ({ ...f })) };
  work(copy);
  for (const f of copy.fields) if (f.class === "reference" && !canBeReference(f.key, f.value)) throw new CvError("refused", `“${f.key}” cannot be marked as a reference detail: ${isSecretName(f.key) ? "its name means a sign-in secret" : "it is empty or too long for the Vault"}.`);
  if (new Set(copy.fields.map((f) => f.key)).size !== copy.fields.length) throw new CvError("refused", "Two fields of one record cannot share a name.");
  if (copy.fields.some((f) => !f.key.trim())) throw new CvError("refused", "Give every field a name.");
  const once = copy.fields.find((f) => isOneTimeName(f.key));
  if (once) throw new CvError("refused", `“${once.key}” reads as a one-time code. One-time codes are not stored.`);
  const records = [...vault.records]; records[at] = copy;
  return { ...vault, updated: date, records };
}

// Reads pasted text into fields: one "name: value" (or "name = value", or
// name, tab, value) per line. A line without a separator is returned in
// `unread`, never guessed at. Values keep every character after the first
// separator and one optional space.
export function parsePaste(pasted) {
  const fields = [], unread = [], excluded = [], names = new Set();
  for (const line of String(pasted ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^([^:=\t]{1,60}?)\s*(?::|=|\t) ?(.*)$/.exec(line);
    if (!m || !m[1].trim() || m[2] === "") { unread.push(line); continue; }
    if (isOneTimeName(m[1])) { excluded.push(m[1].trim()); continue; }
    let key = m[1].trim(); const base = key;
    for (let n = 2; names.has(key); n += 1) key = `${base} ${n}`;
    names.add(key);
    fields.push({ key, value: m[2], class: classifyField(key, m[2]).class });
  }
  return { fields, unread, excluded };
}

// The reference file handed to MoneySpace: reference items only.
export function referenceBundle(vault, date = "") {
  const made = vault.records.map((r) => referenceItem(r));
  return { schemaVersion: 1, created: date, items: made.map((m) => m.item), stayed: made.reduce((n, m) => n + m.left, 0) };
}
