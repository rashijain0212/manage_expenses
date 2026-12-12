// The vault's state: locked or open, what is stored, and every change to it.
// The passphrase is used once to derive a key and is not kept. The key and
// the decrypted items live in this object only, and lock() drops both.

import { VaultError, checkSettings, deriveKey, fromBackup, fromRows, newSettings, open, passphraseProblem, seal, toBackup, toRows, vaultError } from "./vaultcrypto.mjs";

// What an item may hold. There is deliberately no field for a card's
// security code, a PIN, a password or a recovery code.
export const FIELDS = [
  ["bankAccount", "Bank account number", 40],
  ["routing", "Routing number", 20],
  ["card", "Card number", 40],
  ["virtualCard", "Virtual card number", 40],
  ["expiry", "Expiry (MM/YY)", 10],
  ["notes", "Notes", 600],
];
const MAX_ITEMS = 200;

const conflict = () => new VaultError("conflict", "The stored vault changed since it was opened, probably on another device. Lock and unlock to load the newer copy, then make the change again.");
const notOpen = () => new VaultError("locked", "The vault is locked.");

// Keeps only known fields, as trimmed strings within their limits.
export function cleanItem(item) {
  const fields = {};
  for (const [key, , max] of FIELDS) { const v = String(item?.fields?.[key] ?? "").trim().slice(0, max); if (v) fields[key] = v; }
  return { id: String(item?.id ?? "").slice(0, 200), account: String(item?.account ?? "").slice(0, 200), label: String(item?.label ?? "").trim().slice(0, 80), fields };
}

export function createVault({ now = () => new Date().toISOString(), onChange = () => {} } = {}) {
  let storage = null, key = null, settings = null, envelope = null, data = null;
  const v = {
    // idle: nothing loaded. none: storage is empty. locked / open: a vault exists.
    status: "idle", busy: false,
    get items() { return data ? data.items : []; },
    get rev() { return envelope?.header.rev ?? 0; },
    get attached() { return !!storage; },

    attach(next) { v.lock(); storage = next; envelope = null; v.status = "idle"; onChange(); },
    detach() { v.lock(); storage = null; envelope = null; v.status = "idle"; onChange(); },

    // Drops the key and everything decrypted. Safe to call at any time.
    lock() {
      if (data) for (const item of data.items) for (const k of Object.keys(item.fields ?? {})) item.fields[k] = "";
      key = null; data = null; settings = null;
      if (v.status === "open") v.status = "locked";
      onChange();
    },

    async load() {
      if (!storage) throw notOpen();
      v.lock();
      envelope = fromRows(await storage.read());
      v.status = envelope ? "locked" : "none";
      onChange();
      return v.status;
    },

    async create(passphrase) {
      if (!storage) throw notOpen();
      const problem = passphraseProblem(passphrase);
      if (problem) throw new VaultError("weak", problem);
      // Never replaces a vault that is already there.
      if (fromRows(await storage.read())) { await v.load(); throw new VaultError("exists", "A vault is already stored here. Unlock it instead."); }
      settings = newSettings(); key = await deriveKey(passphrase, settings); data = { items: [] }; envelope = null;
      await write(1);
      v.status = "open"; onChange();
    },

    async unlock(passphrase) {
      if (!storage) throw notOpen();
      // Always the newest stored copy, so a second device's changes are seen.
      const stored = fromRows(await storage.read());
      if (!stored) { envelope = null; v.status = "none"; onChange(); throw vaultError("format"); }
      const k = await deriveKey(passphrase, stored.header);
      const plain = await open(k, stored);
      if (!plain || !Array.isArray(plain.items)) throw vaultError("format");
      envelope = stored; key = k; settings = pick(stored.header);
      data = { items: plain.items.slice(0, MAX_ITEMS).map((i) => ({ ...cleanItem(i), updated: String(i.updated ?? "") })) };
      v.status = "open"; onChange();
    },

    async put(item) {
      if (v.status !== "open") throw notOpen();
      const clean = { ...cleanItem(item), updated: now() };
      if (!clean.id) throw new VaultError("format", "The item has no ID.");
      if (!clean.account && !clean.label) throw new VaultError("format", "Give the item a name.");
      const items = data.items.filter((i) => i.id !== clean.id);
      if (items.length >= MAX_ITEMS) throw vaultError("size");
      await commit({ items: [...items, clean] });
    },

    async remove(id) {
      if (v.status !== "open") throw notOpen();
      await commit({ items: data.items.filter((i) => i.id !== id) });
    },

    async changePassphrase(current, next) {
      if (v.status !== "open") throw notOpen();
      const problem = passphraseProblem(next);
      if (problem) throw new VaultError("weak", problem);
      // The current passphrase is checked against what is stored, not assumed.
      await open(await deriveKey(current, envelope.header), envelope);
      const before = { key, settings };
      settings = newSettings(); key = await deriveKey(next, settings);
      // If the outcome is unknown the vault is already locked: nothing is put back.
      try { await commit(data); } catch (error) { if (error.code !== "unknown") { key = before.key; settings = before.settings; } throw error; }
    },

    // The stored ciphertext, for the user to keep as a file. Works when locked.
    backup() {
      if (!envelope) throw notOpen();
      return toBackup(envelope);
    },

    // Puts a backup back. It must open with the passphrase given, and it
    // replaces what is stored only once that has been shown.
    async restore(text, passphrase) {
      if (!storage) throw notOpen();
      const incoming = fromBackup(text);
      const k = await deriveKey(passphrase, incoming.header);
      const plain = await open(k, incoming);
      if (!plain || !Array.isArray(plain.items)) throw vaultError("format");
      // A stored file too damaged to read does not block the way back from
      // it. The caller asks before replacing anything that is stored.
      let stored = null;
      try { stored = fromRows(await storage.read()); } catch (error) { if (error.code !== "format") throw error; }
      const before = { key, settings, data, envelope };
      key = k; settings = pick(incoming.header);
      data = { items: plain.items.slice(0, MAX_ITEMS).map((i) => ({ ...cleanItem(i), updated: String(i.updated ?? "") })) };
      envelope = stored;
      // Numbered after whichever copy is newer, so other devices notice.
      // A restore that did not reach storage leaves this device as it was.
      try { await write(Math.max(stored?.header.rev ?? 0, incoming.header.rev) + 1); }
      catch (error) { if (error.code !== "unknown") ({ key, settings, data, envelope } = before); throw error; }
      v.status = "open"; onChange();
    },
  };

  const pick = (h) => checkSettings({ format: h.format, v: h.v, kdf: h.kdf, iterations: h.iterations, salt: h.salt, cipher: h.cipher });

  // Saves a new version only if what is stored is still the version that
  // was read, then reads it back to be sure it arrived whole.
  async function commit(next) {
    const stored = fromRows(await storage.read());
    if (!stored || stored.header.rev !== envelope.header.rev || stored.header.nonce !== envelope.header.nonce) throw conflict();
    const before = data;
    data = next;
    try { await write(envelope.header.rev + 1); } catch (error) { if (error.code !== "unknown") data = before; throw error; }
    onChange();
  }

  async function write(rev) {
    v.busy = true; onChange();
    try {
      const sealed = await seal(key, settings, data, rev);
      await storage.write(toRows(sealed));
      // From here the new version may be what is stored. If it cannot be
      // read back, the outcome is unknown: saying "not saved" would be a
      // guess, so the vault locks and the next unlock reads what is there.
      let back;
      try { back = fromRows(await storage.read()); }
      catch { v.lock(); envelope = null; v.status = "locked"; throw new VaultError("unknown", "The vault was sent, but MoneySpace could not confirm that it was stored. It is locked now. Unlock it again to see what is stored. If you were changing the passphrase, the new one may already be in effect: try it first, then the old one."); }
      if (!back || back.body !== sealed.body || back.header.nonce !== sealed.header.nonce) throw new VaultError("verify", "The vault was sent but what is stored does not match. Nothing was lost on this device: try saving again.");
      envelope = sealed;
    } finally { v.busy = false; onChange(); }
  }

  return v;
}
