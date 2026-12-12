// The vault's state: locked or open, what is stored, and every change to it.
// The passphrase is used once to derive a key and is not kept. The key and
// the decrypted items live in this object only, and lock() drops both.

import { VaultError, checkSettings, deriveKey, fromBackup, fromRows, newSettings, open, passphraseProblem, seal, toBackup, toRows, vaultError } from "./vaultcrypto.mjs";
import { MAX_ITEMS, checkItem, fitsEarlierRelease, readItem } from "./vaultrecords.mjs";

// The details a record held before kinds of record existed. The full list
// is in vaultrecords.mjs. There is deliberately no detail for a card's
// security code, a PIN, a password or a recovery code: those are refused.
export const FIELDS = [
  ["bankAccount", "Bank account number", 40],
  ["routing", "Routing number", 20],
  ["card", "Card number", 40],
  ["virtualCard", "Virtual card number", 40],
  ["expiry", "Expiry (MM/YY)", 10],
  ["notes", "Notes", 600],
];

const conflict = () => new VaultError("conflict", "The stored vault changed since it was opened, probably on another device. Lock and unlock to load the newer copy, then make the change again.");
const notOpen = () => new VaultError("locked", "The vault is locked.");

// A record as an earlier release kept it: only the six original details,
// trimmed, within their limits. Kept to tell which records such a release
// could still read; nothing is saved through it any more.
export function cleanItem(item) {
  const fields = {};
  for (const [key, , max] of FIELDS) { const v = String(item?.fields?.[key] ?? "").trim().slice(0, max); if (v) fields[key] = v; }
  return { id: String(item?.id ?? "").slice(0, 200), account: String(item?.account ?? "").slice(0, 200), label: String(item?.label ?? "").trim().slice(0, 80), fields };
}

// Every step that waits (a read, a key derivation, encryption, a write)
// belongs to the stretch of use it started in. lock(), attach() and detach()
// end that stretch. A step that comes back afterwards finds it over and
// stops: it sets no key, no decrypted data, no stored copy and no status,
// and it does not lock or otherwise disturb whatever is in use by then.
// State is set in one place, after the last wait, and only by a step whose
// stretch is still the current one; nothing is set early and put back.
const stale = () => new VaultError("stale", "That step was stopped because the vault was locked or the session changed before it finished. It sent nothing to storage.");
// A write that had already been sent cannot be called off. Whether it was
// stored is not known to this step, and it does not pretend otherwise.
const sentThenStale = () => new VaultError("unknown", "A save was already on its way when the vault was locked or the session changed. It may have been stored. Unlock the vault again and check what is stored before changing anything.");
const busy = () => new VaultError("busy", "Another change to the vault is still being saved. Wait for it to finish, then try again.");

// `expired()` is asked at every such check whether the time allowed in the
// background has run out. It is answered by the clock, so a limit that
// passed while the device slept counts even though no timer has fired. An
// expired step locks the vault and stops like any other stale one.
export function createVault({ now = () => new Date().toISOString(), onChange = () => {}, expired = () => false } = {}) {
  let storage = null, key = null, settings = null, envelope = null, data = null;
  let stretch = 0, writing = 0, changing = null;
  // What a step holds on to: the stretch and the storage it began with.
  const begin = () => ({ stretch, storage });
  const same = (t) => t.stretch === stretch && t.storage === storage;
  const current = (t) => { if (same(t) && expired()) v.lock(); return same(t); };
  const check = (t) => { if (!current(t)) throw stale(); };
  const v = {
    // idle: nothing loaded. none: storage is empty. locked / open: a vault exists.
    status: "idle", busy: false,
    get items() { return data ? data.items : []; },
    get rev() { return envelope?.header.rev ?? 0; },
    get attached() { return !!storage; },

    // Another storage cannot be harmed by a write still on its way to the old one.
    attach(next) { v.lock(); storage = next; envelope = null; changing = null; v.status = "idle"; onChange(); },
    detach() { v.lock(); storage = null; envelope = null; changing = null; v.status = "idle"; onChange(); },

    // Drops the key and everything decrypted, and ends the current stretch
    // of use so that nothing still waiting can bring them back. Safe to
    // call at any time.
    lock() {
      stretch += 1;
      if (data) for (const item of data.items) { for (const k of Object.keys(item.fields ?? {})) item.fields[k] = ""; for (const c of item.custom ?? []) c.value = ""; }
      key = null; data = null; settings = null;
      if (v.status === "open") v.status = "locked";
      onChange();
    },

    async load() {
      if (!storage) throw notOpen();
      v.lock();
      const t = begin();
      const rows = await t.storage.read();
      check(t);
      envelope = fromRows(rows);
      v.status = envelope ? "locked" : "none";
      onChange();
      return v.status;
    },

    create(passphrase) {
      return change(async (t) => {
        const problem = passphraseProblem(passphrase);
        if (problem) throw new VaultError("weak", problem);
        // Never replaces a vault that is already there.
        const there = fromRows(await t.storage.read());
        check(t);
        if (there) { await v.load(); throw new VaultError("exists", "A vault is already stored here. Unlock it instead."); }
        const s = newSettings(), k = await deriveKey(passphrase, s);
        check(t);
        await write(t, 1, k, s, { items: [] });
        v.status = "open"; onChange();
      });
    },

    async unlock(passphrase) {
      if (!storage) throw notOpen();
      if (changing) throw busy();
      const t = begin();
      // Always the newest stored copy, so a second device's changes are seen.
      const stored = fromRows(await t.storage.read());
      check(t);
      if (!stored) { envelope = null; v.status = "none"; onChange(); throw vaultError("format"); }
      const k = await deriveKey(passphrase, stored.header);
      check(t);
      const plain = await open(k, stored);
      // Decrypted, but the vault was locked meanwhile: nothing is kept.
      check(t);
      if (!plain || !Array.isArray(plain.items)) throw vaultError("format");
      envelope = stored; key = k; settings = pick(stored.header);
      // Every stored record is kept as it is, whatever this version knows of it.
      data = { items: plain.items.map(readItem) };
      v.status = "open"; onChange();
    },

    async put(item) {
      if (v.status !== "open") throw notOpen();
      await v.putAll([item]);
    },

    // Saves several records in one step: all of them, or none. A record
    // with the ID of a stored one replaces it; the caller decides that.
    async putAll(list) {
      if (v.status !== "open") throw notOpen();
      const stamp = now();
      const clean = list.map((item) => ({ ...checkItem(item), updated: stamp }));
      const ids = new Set(clean.map((i) => i.id));
      if (ids.size !== clean.length) throw new VaultError("refused", "Two of the records have the same ID. Nothing was saved.");
      const items = [...data.items.filter((i) => !ids.has(i.id)), ...clean];
      if (items.length > MAX_ITEMS) throw vaultError("size");
      await change((t) => commit(t, { items }));
    },

    async remove(id) {
      if (v.status !== "open") throw notOpen();
      const items = data.items.filter((i) => i.id !== id);
      await change((t) => commit(t, { items }));
    },

    async changePassphrase(current_, next) {
      if (v.status !== "open") throw notOpen();
      const problem = passphraseProblem(next);
      if (problem) throw new VaultError("weak", problem);
      await change(async (t) => {
        const held = envelope, items = data;
        // The current passphrase is checked against what is stored, not assumed.
        const old = await deriveKey(current_, held.header);
        check(t);
        await open(old, held);
        check(t);
        const s = newSettings(), k = await deriveKey(next, s);
        check(t);
        // The new key takes effect only once the vault is stored under it.
        await commit(t, items, k, s);
      });
    },

    // The stored ciphertext, for the user to keep as a file. Works when locked.
    backup() {
      if (!envelope) throw notOpen();
      return toBackup(envelope);
    },

    // Puts a backup back. It must open with the passphrase given, and it
    // replaces what is stored only once that has been shown.
    restore(text, passphrase) {
      return change(async (t) => {
        const incoming = fromBackup(text);
        const k = await deriveKey(passphrase, incoming.header);
        check(t);
        const plain = await open(k, incoming);
        check(t);
        if (!plain || !Array.isArray(plain.items)) throw vaultError("format");
        // A stored file too damaged to read does not block the way back from
        // it. The caller asks before replacing anything that is stored.
        let stored = null;
        try { stored = fromRows(await t.storage.read()); } catch (error) { if (error.code !== "format") throw error; }
        check(t);
        const items = plain.items.map(readItem);
        // Numbered after whichever copy is newer, so other devices notice.
        // A restore that did not reach storage leaves this device as it was.
        await write(t, Math.max(stored?.header.rev ?? 0, incoming.header.rev) + 1, k, pick(incoming.header), { items });
        v.status = "open"; onChange();
      });
    },
  };

  const pick = (h) => checkSettings({ format: h.format, v: h.v, kdf: h.kdf, iterations: h.iterations, salt: h.salt, cipher: h.cipher });

  // One change to the stored vault at a time. A second one is refused, not
  // queued: it was worked out from a copy the first is about to replace.
  // This holds across a lock too, while an earlier save is still on its way.
  async function change(work) {
    if (!storage) throw notOpen();
    if (changing) throw busy();
    const t = begin();
    changing = t;
    try { return await work(t); }
    finally { if (changing === t) changing = null; }
  }

  // Saves a new version only if what is stored is still the version that
  // was read, then reads it back to be sure it arrived whole.
  async function commit(t, next, k = key, s = settings) {
    const held = envelope;
    const stored = fromRows(await t.storage.read());
    check(t);
    if (!stored || stored.header.rev !== held.header.rev || stored.header.nonce !== held.header.nonce) throw conflict();
    await write(t, held.header.rev + 1, k, s, next);
    onChange();
  }

  // Encrypts and stores `next` under key `k`. The key, the settings, the
  // decrypted items and the stored copy are set here, together, after the
  // last wait, and only when the step's stretch of use is still current.
  async function write(t, rev, k, s, next) {
    check(t);
    // The first record an earlier release could not read whole moves the
    // vault to version 2, which that release refuses to open or replace.
    if (s.v < 2 && next.items.some((i) => !fitsEarlierRelease(readItem(i)))) s = { ...s, v: 2 };
    writing += 1; v.busy = true; onChange();
    try {
      const sealed = await seal(k, s, next, rev);
      // Last point at which the step can still be called off cleanly.
      check(t);
      try { await t.storage.write(toRows(sealed)); }
      catch (error) { if (!current(t)) throw sentThenStale(); throw error; }
      if (!current(t)) throw sentThenStale();
      // From here the new version may be what is stored. If it cannot be
      // read back, the outcome is unknown: saying "not saved" would be a
      // guess, so the vault locks and the next unlock reads what is there.
      let back, unread = false;
      try { back = fromRows(await t.storage.read()); } catch { unread = true; }
      if (!current(t)) throw sentThenStale();
      if (unread) { v.lock(); envelope = null; v.status = "locked"; throw new VaultError("unknown", "The vault was sent, but MoneySpace could not confirm that it was stored. It is locked now. Unlock it again to see what is stored. If you were changing the passphrase, the new one may already be in effect: try it first, then the old one."); }
      if (!back || back.body !== sealed.body || back.header.nonce !== sealed.header.nonce) throw new VaultError("verify", "The vault was sent but what is stored does not match. Nothing was lost on this device: try saving again.");
      key = k; settings = s; data = next; envelope = sealed;
    } finally { writing -= 1; v.busy = writing > 0; onChange(); }
  }

  return v;
}
