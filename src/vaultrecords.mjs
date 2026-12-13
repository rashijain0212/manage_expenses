// What a vault record is: which kinds exist, which details each kind
// offers, how a stored record is read and how one is checked before saving.
//
// Two rules hold throughout.
// - Reading is lossless: a record is never cut, trimmed or stripped of a
//   detail this version does not know. What cannot be shown by name is
//   shown as it is stored.
// - Saving is strict: a value that does not fit is refused with a reason,
//   never shortened, and sign-in secrets are refused here altogether. This
//   vault is synced through Drive; passwords, PINs, security codes and
//   recovery codes belong to the separate credential vault kept on one device.

import { VaultError } from "./vaultcrypto.mjs";

export const KINDS = [
  ["bank", "Bank account"], ["card", "Payment card"], ["login", "Online banking sign-in"],
  ["investment", "Investment account"], ["loan", "Loan"], ["insurance", "Insurance"], ["other", "Other record"],
];
export const COUNTRIES = [["US", "United States"], ["IN", "India"]];
export const CUSTOM_TYPES = [["text", "Text"], ["number", "Number"], ["date", "Date"], ["url", "Web address"], ["multiline", "Notes"]];

// key: [label, longest value, masked until revealed, kind of input]
// Built without a prototype, so a detail called "constructor" finds nothing here.
export const CATALOG = Object.assign(Object.create(null), {
  holder: ["Account holder", 120, false, "text"],
  bankAccount: ["Account number", 40, true, "numeric"],
  accountType: ["Account type", 60, false, "text"],
  customerId: ["Customer ID / CIF", 60, true, "text"],
  routing: ["Routing number", 20, true, "numeric"],
  achRouting: ["ACH routing number", 20, true, "numeric"],
  wireRouting: ["Wire routing number", 20, true, "numeric"],
  ifsc: ["IFSC", 20, true, "text"],
  micr: ["MICR", 20, true, "numeric"],
  upiId: ["UPI ID", 120, true, "text"],
  swift: ["SWIFT / BIC", 20, true, "text"],
  iban: ["IBAN", 50, true, "text"],
  branch: ["Branch", 120, false, "text"],
  branchAddress: ["Branch address", 300, false, "multiline"],
  regEmail: ["Registered email", 120, true, "email"],
  regPhone: ["Registered phone", 40, true, "tel"],
  cardholder: ["Cardholder name", 120, false, "text"],
  network: ["Card network", 30, false, "text"],
  card: ["Card number", 40, true, "numeric"],
  expiry: ["Expiry (MM/YY)", 10, true, "text"],
  virtualCard: ["Virtual card number", 40, true, "numeric"],
  virtualExpiry: ["Virtual card expiry (MM/YY)", 10, true, "text"],
  billingAddress: ["Billing address", 300, true, "multiline"],
  loginUrl: ["Official sign-in website", 300, false, "url"],
  username: ["Username / login ID", 120, true, "text"],
  loginEmail: ["Sign-in email", 120, true, "email"],
  recoveryEmail: ["Recovery email", 120, true, "email"],
  recoveryPhone: ["Recovery phone", 40, true, "tel"],
  dematId: ["Demat DP and client ID", 60, true, "text"],
  policyNumber: ["Policy number", 60, true, "text"],
  loanNumber: ["Loan number", 60, true, "text"],
  support: ["Customer support contact", 200, false, "text"],
  notes: ["Notes", 2000, true, "multiline"],
});
const UNKNOWN_MAX = 2000, MAX_CUSTOM = 40;
export const MAX_ITEMS = 1000;

const TAIL = ["Support and notes", ["support", "notes"]];
const SIGN_IN = ["Sign-in reference", ["loginUrl", "username", "loginEmail"]];
// Sections of the form for each kind. A third entry limits a section to one country.
const SECTIONS = {
  bank: [["Account", ["holder", "bankAccount", "accountType", "customerId"]], ["US routing", ["routing", "achRouting", "wireRouting"], "US"], ["India codes", ["ifsc", "micr", "upiId"], "IN"], ["International", ["swift", "iban"]], ["Debit card", ["card", "expiry", "virtualCard"]], ["Branch", ["branch", "branchAddress"]], ["Contact on file", ["regEmail", "regPhone"]], TAIL],
  card: [["Card", ["cardholder", "network", "card", "expiry"]], ["Virtual card", ["virtualCard", "virtualExpiry"]], ["Billing and contact", ["billingAddress", "regEmail", "regPhone"]], TAIL],
  login: [["Sign-in reference", ["loginUrl", "username", "loginEmail", "customerId"]], ["Recovery contacts", ["recoveryEmail", "recoveryPhone", "regPhone"]], TAIL],
  investment: [["Account", ["holder", "bankAccount", "accountType", "customerId"]], ["India", ["dematId"], "IN"], SIGN_IN, TAIL],
  loan: [["Loan", ["holder", "loanNumber", "accountType", "customerId"]], SIGN_IN, TAIL],
  insurance: [["Policy", ["holder", "policyNumber", "accountType", "customerId"]], SIGN_IN, TAIL],
  other: [["Details", ["notes"]]],
  // A record made before kinds existed keeps the form it was made with.
  "": [["Details", ["bankAccount", "routing", "card", "virtualCard", "expiry", "notes"]]],
};

export const kindLabel = (kind) => KINDS.find(([k]) => k === kind)?.[1] ?? (kind ? "Other record" : "Details");
export const fieldLabel = (key) => CATALOG[key]?.[0] ?? key;
export const isMasked = (key) => CATALOG[key]?.[2] ?? true;

// The form for a record: its kind's sections for its country, then every
// stored detail the sections did not cover, so nothing held is ever hidden.
export function sectionsFor(item) {
  const list = (SECTIONS[item.kind] ?? SECTIONS.other).filter(([, , country]) => !country || !item.country || country === item.country).map(([title, keys]) => [title, keys]);
  const shown = new Set(list.flatMap(([, keys]) => keys));
  const rest = Object.keys(item.fields ?? {}).filter((k) => !shown.has(k));
  return rest.length ? [...list, ["Other stored details", rest]] : list;
}

const str = (v) => (v == null ? "" : String(v));

// A stored record as this version works with it. Nothing is dropped or cut.
export function readItem(raw) {
  const fields = Object.fromEntries(Object.entries(raw?.fields && typeof raw.fields === "object" ? raw.fields : {}).map(([k, v]) => [k, str(v)]).filter(([, v]) => v !== ""));
  const custom = (Array.isArray(raw?.custom) ? raw.custom : []).map((c, i) => ({ id: str(c?.id) || `c${i}`, label: str(c?.label), type: CUSTOM_TYPES.some(([t]) => t === c?.type) ? c.type : "text", value: str(c?.value) }));
  return {
    id: str(raw?.id), account: str(raw?.account), label: str(raw?.label), kind: str(raw?.kind), institution: str(raw?.institution),
    country: COUNTRIES.some(([c]) => c === raw?.country) ? raw.country : str(raw?.country), owner: str(raw?.owner), favorite: raw?.favorite === true,
    fields, custom, updated: str(raw?.updated),
  };
}

// Names that mean a sign-in secret. A detail or a custom field called one
// of these is refused here and pointed to the credential vault.
const SECRET = /\b(cvv2?|cvc2?|security code|pin(?! ?code)|mpin|ipin|tpin|otp|one.?time|pass ?word|pass ?code|pass ?phrase|secret|recovery codes?|backup codes?|security (answers?|questions?))\b/i;
export const namesSecret = (label) => SECRET.test(str(label).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "));

const refuse = (text) => new VaultError("refused", `${text} Nothing was saved.`);
const blank = (v) => !str(v).trim();

// A record about to be saved. Returns it as it will be stored, or throws
// with the reason. Values are kept exactly as typed: no trimming, no cutting.
export function checkItem(item) {
  const it = readItem(item);
  if (!it.id) throw refuse("The record has no ID.");
  if (blank(it.label) && blank(it.account) && blank(it.institution)) throw refuse("Give the record a name or an institution.");
  for (const [name, value, max] of [["The name", it.label, 80], ["The institution", it.institution, 80], ["The owner", it.owner, 60], ["The record's ID", it.id, 200], ["The linked account", it.account, 200]]) if (value.length > max) throw refuse(`${name} is longer than ${max} characters.`);
  if (it.kind && !KINDS.some(([k]) => k === it.kind)) throw refuse("That kind of record is not known.");
  if (it.country && !COUNTRIES.some(([c]) => c === it.country)) throw refuse("That country is not one of the choices.");
  const fields = {};
  for (const [key, value] of Object.entries(it.fields)) {
    if (blank(value)) continue;
    if (key === "__proto__") throw refuse("A detail cannot be named “__proto__”.");
    if (!CATALOG[key] && namesSecret(key)) throw refuse(`“${key}” looks like a sign-in secret. Passwords, PINs, security codes and recovery codes are not kept in this vault.`);
    const max = CATALOG[key]?.[1] ?? UNKNOWN_MAX;
    if (value.length > max) throw refuse(`${fieldLabel(key)} is longer than ${max} characters.`);
    if (key === "loginUrl" && !safeLink(value)) throw refuse("The sign-in website must be a full address that starts with https://.");
    fields[key] = value;
  }
  const custom = [];
  for (const c of it.custom) {
    if (blank(c.label) && blank(c.value)) continue;
    if (blank(c.label)) throw refuse("Give each added field a name.");
    if (c.label.length > 60) throw refuse(`The field name “${c.label.slice(0, 20)}…” is longer than 60 characters.`);
    if (namesSecret(c.label)) throw refuse(`“${c.label}” looks like a sign-in secret. Passwords, PINs, security codes and recovery codes are not kept in this vault.`);
    if (c.value.length > UNKNOWN_MAX) throw refuse(`${c.label} is longer than ${UNKNOWN_MAX} characters.`);
    if (c.type === "url" && !blank(c.value) && !safeLink(c.value)) throw refuse(`${c.label} must be a full address that starts with https://.`);
    custom.push(c);
  }
  if (custom.length > MAX_CUSTOM) throw refuse(`A record can hold ${MAX_CUSTOM} added fields.`);
  return { ...it, fields, custom };
}

// Only a plain https address is ever made into a link.
export function safeLink(value) {
  try { const u = new URL(str(value).trim()); return u.protocol === "https:" && !u.username && !u.password ? u.href : ""; }
  catch { return ""; }
}

// What an earlier release can read without losing anything: the six
// original details, trimmed, within their original lengths.
const LEGACY = [["bankAccount", 40], ["routing", 20], ["card", 40], ["virtualCard", 40], ["expiry", 10], ["notes", 600]];
export function fitsEarlierRelease(item) {
  if (item.kind || item.institution || item.country || item.owner || item.favorite || item.custom?.length) return false;
  if (item.id.length > 200 || item.account.length > 200 || item.label.length > 80 || item.label !== item.label.trim()) return false;
  const max = new Map(LEGACY);
  return Object.entries(item.fields).every(([k, v]) => max.has(k) && v === v.trim() && v.length <= max.get(k));
}

// What search looks through: names only, never a stored value.
export const searchText = (item, extra = "") => [item.institution, item.label, kindLabel(item.kind), item.owner, COUNTRIES.find(([c]) => c === item.country)?.[1] ?? "", extra].filter(Boolean).join(" ").toLowerCase();
