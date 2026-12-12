// The vault core under interruption. Each test stops a step at a chosen
// point (a storage read, a key derivation, encryption, decryption, a storage
// write), locks or detaches the vault, lets the step go on, and checks that
// it changed nothing it should not. Invented passphrases and items only.
import test from "node:test";
import assert from "node:assert/strict";
import { createVault } from "../src/vault.mjs";
import { memoryStorage } from "../src/vaultstore.mjs";
import { fromRows } from "../src/vaultcrypto.mjs";
import { LOCK_AFTER, wireVault } from "../src/vaultapp.mjs";
import { fakeDrive } from "./fakedrive.mjs";

const PASS = "amber violin tundra forty walrus", NEXT = "copper lantern orbit seven meadow";
const ITEM = { id: "x:1", label: "Test item", fields: { notes: "invented note" } };

// A point a step stops at until the test lets it go on. `reached` settles
// when the step has arrived there.
function stop() {
  let go, arrived;
  const wait = new Promise((r) => { go = r; }), reached = new Promise((r) => { arrived = r; });
  return { wait, reached, arrived, go };
}
// Storage whose next read or write can be held.
function heldStorage() {
  const inner = memoryStorage(); const holds = { read: null, write: null };
  return {
    read: async () => { const h = holds.read; if (h) { holds.read = null; h.arrived(); await h.wait; } return inner.read(); },
    write: async (rows) => { const h = holds.write; if (h) { holds.write = null; h.arrived(); await h.wait; } return inner.write(rows); },
    hold: (what) => (holds[what] = stop()),
    rev: () => (inner.peek() ? fromRows(inner.peek()).header.rev : 0),
  };
}
// Holds the nth call of one crypto primitive from now on.
function holdCrypto(name, nth = 1) {
  const s = globalThis.crypto.subtle, real = s[name].bind(s), h = stop(); let calls = 0;
  s[name] = async (...args) => { calls += 1; if (calls === nth) { delete s[name]; h.arrived(); await h.wait; } return real(...args); };
  return h;
}
const failsWith = async (promise, code) => { try { await promise; } catch (error) { assert.equal(error.code, code, error.message); return error; } assert.fail(`expected a ${code} error`); };
async function opened(extra = null) {
  const storage = heldStorage(), vault = createVault();
  vault.attach(storage);
  await vault.create(PASS);
  if (extra) await vault.put(extra);
  return { storage, vault };
}

test("unlock stopped at a read, at key derivation or at decryption opens nothing after a lock", async () => {
  for (const point of [(s) => s.hold("read"), () => holdCrypto("deriveKey"), () => holdCrypto("decrypt")]) {
    const { storage, vault } = await opened(ITEM);
    vault.lock();
    const h = point(storage), step = vault.unlock(PASS);
    await h.reached;
    vault.lock();
    h.go();
    await failsWith(step, "stale");
    assert.deepEqual([vault.status, vault.items.length], ["locked", 0], "no key and nothing decrypted came back");
    await failsWith(vault.put(ITEM), "locked");
  }
});

test("an unlock overtaken by a change of storage leaves the new session alone", async () => {
  const { storage, vault } = await opened(ITEM);
  vault.lock();
  const h = holdCrypto("decrypt"), step = vault.unlock(PASS);
  await h.reached;
  // The session changed: another account's storage is attached.
  const other = heldStorage();
  vault.detach(); vault.attach(other);
  await vault.load();
  h.go();
  await failsWith(step, "stale");
  assert.deepEqual([vault.status, vault.items.length, vault.rev], ["none", 0, 0], "the new session shows its own, empty, storage");
  assert.equal(other.rev(), 0); assert.equal(storage.rev(), 2);
});

test("an older unlock cannot lock or replace a newer one", async () => {
  const { vault } = await opened(ITEM);
  vault.lock();
  const h = holdCrypto("decrypt"), first = vault.unlock(PASS);
  await h.reached;
  vault.lock();
  await vault.unlock(PASS);
  assert.equal(vault.status, "open");
  h.go();
  await failsWith(first, "stale");
  assert.deepEqual([vault.status, vault.items.map((i) => i.label)], ["open", ["Test item"]], "the newer session is untouched");
});

test("create stopped before its write stores nothing after a lock or a detach", async () => {
  for (const [point, end] of [[(s) => s.hold("read"), (v) => v.lock()], [() => holdCrypto("deriveKey"), (v) => v.lock()], [() => holdCrypto("encrypt"), (v) => v.detach()]]) {
    const storage = heldStorage(), vault = createVault();
    vault.attach(storage);
    const h = point(storage), step = vault.create(PASS);
    await h.reached;
    end(vault);
    h.go();
    await failsWith(step, "stale");
    assert.equal(storage.rev(), 0, "nothing was written");
    assert.notEqual(vault.status, "open");
    assert.equal(vault.busy, false);
  }
});

test("a save or a removal stopped before its write changes nothing after a lock", async () => {
  for (const act of [(v) => v.put({ id: "x:2", label: "Second", fields: { notes: "n" } }), (v) => v.remove("x:1")]) {
    for (const point of [(s) => s.hold("read"), () => holdCrypto("encrypt")]) {
      const { storage, vault } = await opened(ITEM);
      const h = point(storage), step = act(vault);
      await h.reached;
      vault.lock();
      h.go();
      await failsWith(step, "stale");
      assert.equal(storage.rev(), 2, "the stored vault is the version before the step");
      assert.deepEqual([vault.status, vault.items.length], ["locked", 0]);
      await vault.unlock(PASS);
      assert.deepEqual(vault.items.map((i) => i.label), ["Test item"]);
    }
  }
});

test("a save already on its way when the vault locks is reported as possibly stored, never as cancelled", async () => {
  const { storage, vault } = await opened(ITEM);
  const h = storage.hold("write"), step = vault.put({ id: "x:2", label: "Second", fields: { notes: "n" } });
  await h.reached;
  vault.lock();
  // Until that save settles, no other change may start, and the vault
  // cannot be opened on a copy that is about to be replaced.
  await failsWith(vault.unlock(PASS), "busy");
  h.go();
  const error = await failsWith(step, "unknown");
  assert.match(error.message, /may have been stored/);
  assert.doesNotMatch(error.message, /nothing was|not saved|cancel/i);
  assert.deepEqual([vault.status, vault.items.length, vault.busy], ["locked", 0, false], "the step put nothing back on this device");
  // Checking is the way to know: the save did arrive.
  await vault.unlock(PASS);
  assert.deepEqual([storage.rev(), vault.items.map((i) => i.label).sort()], [3, ["Second", "Test item"]]);
});

test("two changes cannot run at once", async () => {
  const { storage, vault } = await opened();
  const h = storage.hold("write"), first = vault.put(ITEM);
  await h.reached;
  await failsWith(vault.put({ id: "x:2", label: "Second", fields: { notes: "n" } }), "busy");
  await failsWith(vault.remove("x:1"), "busy");
  await failsWith(vault.changePassphrase(PASS, NEXT), "busy");
  h.go();
  await first;
  assert.deepEqual([storage.rev(), vault.items.map((i) => i.label)], [2, ["Test item"]]);
  await vault.put({ id: "x:2", label: "Second", fields: { notes: "n" } });
  assert.equal(storage.rev(), 3, "once the first is done the next goes through");
});

test("a passphrase change stopped before its write leaves the old passphrase in force", async () => {
  // The second derivation of the step is the new key; the first checks the current passphrase.
  const { storage, vault } = await opened(ITEM);
  const h = holdCrypto("deriveKey", 2), step = vault.changePassphrase(PASS, NEXT);
  await h.reached;
  vault.lock();
  h.go();
  await failsWith(step, "stale");
  assert.equal(storage.rev(), 2);
  await failsWith(vault.unlock(NEXT), "wrong");
  await vault.unlock(PASS);
  assert.equal(vault.status, "open");
});

test("a passphrase change already sent when the vault locks is reported as possibly in effect", async () => {
  const { storage, vault } = await opened(ITEM);
  const h = storage.hold("write"), step = vault.changePassphrase(PASS, NEXT);
  await h.reached;
  vault.lock();
  h.go();
  await failsWith(step, "unknown");
  assert.equal(vault.status, "locked");
  await vault.unlock(NEXT);
  assert.deepEqual([vault.status, storage.rev()], ["open", 3], "it had been stored, as the message warned it might");
});

test("restore and load stopped part-way set nothing after a lock or a detach", async () => {
  const made = await opened(ITEM);
  const backup = made.vault.backup();
  // Restore into empty storage, stopped at its read, then locked.
  const storage = heldStorage(), vault = createVault();
  vault.attach(storage);
  let h = storage.hold("read"), step = vault.restore(backup, PASS);
  await h.reached; vault.lock(); h.go();
  await failsWith(step, "stale");
  assert.deepEqual([storage.rev(), vault.status, vault.items.length], [0, "idle", 0]);
  // Stopped at decryption, then detached.
  h = holdCrypto("decrypt"); step = vault.restore(backup, PASS);
  await h.reached; vault.detach(); h.go();
  await failsWith(step, "stale");
  assert.equal(storage.rev(), 0);
  // Load stopped at its read, then the storage is swapped.
  vault.attach(made.storage);
  h = made.storage.hold("read"); step = vault.load();
  await h.reached; vault.detach(); h.go();
  await failsWith(step, "stale");
  assert.deepEqual([vault.status, vault.attached], ["idle", false], "the old storage's answer did not set a status");
});

// ---- The page's controller ----------------------------------------------------

function harness({ withDocument = false } = {}) {
  const fields = new Map(Object.entries({ "vault-new": { value: "" }, "vault-new2": { value: "" }, "vault-ack": { checked: false }, "vault-pass": { value: "" } }));
  const saved = new Map(), drive = fakeDrive(), waiting = [], handlers = {};
  let asked = 0, clock = Date.parse("2026-12-11T10:00:00Z"), holdWrite = null;
  globalThis.fetch = async (input, init = {}) => { const h = holdWrite; if (h && (init.method ?? "GET") !== "GET") { holdWrite = null; h.arrived(); await h.wait; } return drive.fetchImpl(input, init); };
  globalThis.google = { accounts: { oauth2: { initTokenClient: (o) => ({ requestAccessToken: () => { asked += 1; waiting.push(o); } }) } } };
  if (withDocument) { globalThis.document = { hidden: false, addEventListener: (type, fn) => { handlers[type] = fn; }, querySelectorAll: () => [] }; globalThis.window = { addEventListener() {} }; }
  const state = { mode: "live", page: "vault", session: null, sheetId: "", masked: false, model: null };
  const app = wireVault({ state, render: () => {}, store: { get: (k) => saved.get(k) ?? "", set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k) }, $: (id) => fields.get(id) ?? null, download: () => {}, explain: (e) => ({ text: e.message }), now: () => clock });
  const settle = () => new Promise((r) => setTimeout(r, 60));
  return {
    app, fields, drive, state, settle, asked: () => asked, handlers,
    fill: () => { fields.get("vault-new").value = PASS; fields.get("vault-new2").value = PASS; fields.get("vault-ack").checked = true; },
    press: (name) => app.submit({ target: { dataset: { submit: name } }, preventDefault() {} }),
    grant: () => waiting.shift().callback({ access_token: "tok", scope: "https://www.googleapis.com/auth/drive.file", expires_in: 3600 }),
    advance: (ms) => { clock += ms; },
    grantLast: () => waiting.pop().callback({ access_token: "tok", scope: "https://www.googleapis.com/auth/drive.file", expires_in: 3600 }),
    holdWrite: () => (holdWrite = stop()),
    open: async function () { this.fill(); this.press("vault-create"); await settle(); this.grant(); for (let i = 0; i < 400 && app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10)); assert.equal(app.status, "open"); },
    done: () => { app.end(); delete globalThis.document; delete globalThis.window; },
  };
}
const vaults = (h) => [...h.drive.files.values()].filter((f) => f.name === "vault.enc.json").length;

test("the background limit is enforced by the clock when a step comes back, without waiting for a timer", async () => {
  const h = harness({ withDocument: true });
  h.fill(); h.press("vault-create");
  await h.settle();
  assert.equal(h.asked(), 1);
  // The page goes to the background and the device sleeps past the limit.
  // No timer fires and the page is not brought forward again.
  document.hidden = true; h.handlers.visibilitychange();
  h.advance(2 * 60_000 + 1);
  h.grant();
  await h.settle();
  assert.equal(vaults(h), 0, "the step did not go on to create a vault");
  assert.equal(h.drive.files.size, 0);
  assert.notEqual(h.app.status, "open");
  // Inside the limit the same step goes through.
  const g = harness({ withDocument: true });
  g.fill(); g.press("vault-create");
  await g.settle();
  document.hidden = true; g.handlers.visibilitychange();
  g.advance(60_000);
  g.grant();
  for (let i = 0; i < 400 && g.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(vaults(g), 1);
  h.done(); g.done();
});

test("leaving while a save is being sent does not say nothing changed", async () => {
  const h = harness();
  await h.open();
  h.app.actions["vault-add"]();
  h.app.input({ dataset: { input: "vault-draft", field: "label" }, value: "Test item" });
  h.app.input({ dataset: { input: "vault-draft", field: "notes" }, value: "invented note" });
  const w = h.holdWrite();
  h.press("vault-save");
  await w.reached;
  // The page is left while Drive is still taking the save.
  h.state.page = "home"; h.app.route("home");
  w.go();
  await h.settle(); await h.settle();
  h.state.page = "vault";
  const ui = h.app.context().ui;
  assert.equal(ui.error?.title, "A save may have gone through");
  assert.match(ui.error.text, /may have been stored/);
  assert.doesNotMatch(`${ui.error.text} ${ui.notice}`, /Encrypted and saved|Nothing was/);
  assert.notEqual(h.app.status, "open", "and the vault stays locked");
  h.done();
});

test("a step that comes back late leaves a newer open session exactly as it was", async () => {
  const h = harness();
  await h.open();
  // Lock, let the Drive access run out, and start an unlock that waits on Google.
  h.app.actions["vault-lock"]();
  h.advance(2 * 3_600_000);
  h.fields.get("vault-pass").value = PASS; h.press("vault-unlock");
  await h.settle();
  assert.equal(h.asked(), 2);
  // Start over, then unlock again. The second request is answered first.
  h.app.actions["vault-cancel"]();
  h.fields.get("vault-pass").value = PASS; h.press("vault-unlock");
  await h.settle();
  assert.equal(h.asked(), 3);
  h.grantLast();
  for (let i = 0; i < 400 && h.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
  await h.settle();
  assert.equal(h.app.status, "open", "the newer session is open");
  const before = h.app.context().ui;
  // Almost five minutes pass with no use. Then the first request is answered.
  h.advance(LOCK_AFTER - 1000);
  h.grant();
  await h.settle(); await h.settle();
  const after = h.app.context().ui;
  assert.equal(h.app.status, "open", "the late step did not lock the newer session");
  assert.deepEqual([after.notice, after.error, after.working], [before.notice, before.error, before.working], "nor touch its notice or error");
  // The idle clock was not restarted by it: two seconds later the five
  // minutes are up, and the next use finds the vault locked.
  h.advance(2000);
  h.app.actions["vault-add"]();
  assert.equal(h.app.status, "locked");
  assert.match(h.app.context().ui.notice, /Locked after 5 minutes without use/);
  h.done();
});

test("inside the vault, a background limit that ran out during key derivation or encryption stops the step", async () => {
  let out = false;
  const storage = heldStorage(), vault = createVault({ expired: () => out });
  vault.attach(storage);
  await vault.create(PASS); await vault.put(ITEM);
  vault.lock();
  // During key derivation.
  let h = holdCrypto("deriveKey"), step = vault.unlock(PASS);
  await h.reached; out = true; h.go();
  await failsWith(step, "stale");
  assert.deepEqual([vault.status, vault.items.length], ["locked", 0]);
  out = false;
  await vault.unlock(PASS);
  // During encryption: checked again immediately before the write.
  h = holdCrypto("encrypt"); step = vault.put({ id: "x:2", label: "Second", fields: { notes: "n" } });
  await h.reached; out = true; h.go();
  await failsWith(step, "stale");
  assert.equal(storage.rev(), 2, "the write was never started");
  assert.deepEqual([vault.status, vault.items.length], ["locked", 0], "and the vault is locked");
  // Run out while the write is on its way: possibly stored, and said so.
  out = false;
  await vault.unlock(PASS);
  h = storage.hold("write"); step = vault.put({ id: "x:2", label: "Second", fields: { notes: "n" } });
  await h.reached; out = true; h.go();
  assert.match((await failsWith(step, "unknown")).message, /may have been stored/);
  assert.equal(vault.status, "locked");
});

test("on the page, the limit running out during encryption or key derivation stops the step though no timer fired", async () => {
  // Saving: the page goes to the background while the item is encrypted.
  const h = harness({ withDocument: true });
  await h.open();
  const file = () => [...h.drive.files.values()].find((f) => f.name === "vault.enc.json");
  const stored = String(file().text);
  h.app.actions["vault-add"]();
  h.app.input({ dataset: { input: "vault-draft", field: "label" }, value: "Test item" });
  h.app.input({ dataset: { input: "vault-draft", field: "notes" }, value: "invented note" });
  let c = holdCrypto("encrypt");
  h.press("vault-save");
  await c.reached;
  document.hidden = true; h.handlers.visibilitychange();
  h.advance(2 * 60_000 + 1);
  c.go();
  await h.settle(); await h.settle();
  assert.equal(String(file().text), stored, "nothing was written to Drive");
  assert.equal(h.app.status, "locked");
  assert.match(h.app.context().ui.notice, /Locked while MoneySpace was in the background/);
  h.done();
  // Creating: the limit runs out while the key is derived.
  const g = harness({ withDocument: true });
  g.fill(); g.press("vault-create");
  await g.settle();
  c = holdCrypto("deriveKey");
  g.grant();
  await c.reached;
  const empty = String([...g.drive.files.values()].find((f) => f.name === "vault.enc.json")?.text ?? "");
  document.hidden = true; g.handlers.visibilitychange();
  g.advance(2 * 60_000 + 1);
  c.go();
  await g.settle(); await g.settle();
  assert.notEqual(g.app.status, "open", "no vault was opened");
  assert.equal(String([...g.drive.files.values()].find((f) => f.name === "vault.enc.json")?.text ?? ""), empty, "and no vault was written");
  g.done();
});
