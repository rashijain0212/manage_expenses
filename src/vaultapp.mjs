// Connects the vault to the page: what each button does, when the vault
// locks, and which spreadsheet it is stored in. Passphrases are read from
// their fields at the moment of use, cleared from the page, and never kept.

import { requestVaultWrite } from "./auth.mjs";
import { setting } from "./schema.mjs";
import { parseSheetId } from "./sheets.mjs";
import { createVault } from "./vault.mjs";
import { VaultError, passphraseProblem } from "./vaultcrypto.mjs";
import { createVaultSheet, memoryStorage, readVaultRows, writeVaultRows } from "./vaultstore.mjs";

export const KEY_VAULT = "moneyspace.vault";
// Without use, the vault locks. Hidden values hide again sooner.
export const LOCK_AFTER = 5 * 60_000, LOCK_HIDDEN = 2 * 60_000, REVEAL_FOR = 30_000, CLIPBOARD_FOR = 60_000;

export function wireVault({ state, render, store, $, download, explain, now = () => Date.now() }) {
  const fresh = () => ({ error: null, notice: "", editing: null, draft: null, confirm: null, reveal: new Map(), saving: false, loading: false });
  let ui = fresh(), write = null, idleTimer = null, hiddenTimer = null, clipTimer = null, sample = null, attachedTo = "", lastUse = now();
  const vault = createVault();
  const isSample = () => state.mode === "sample";
  const onPage = () => state.page === "vault";
  const redraw = () => { if (onPage()) render(); };

  // The vault's spreadsheet: remembered on this device, else named in the
  // finance sheet's Settings tab ("Vault sheet"). Never the finance sheet.
  function vaultId() {
    const id = parseSheetId(store.get(KEY_VAULT)) || (state.model ? parseSheetId(String(setting(state.model, "Vault sheet", "Vault sheet ID", "Vault sheet link", "Vault link") ?? "")) : "") || "";
    return id && id !== state.sheetId ? id : "";
  }

  const liveStorage = (id) => ({
    read: () => readVaultRows(state.session?.token ?? "", id),
    write: (rows) => {
      if (!write || now() >= write.expiresAt) throw new VaultError("write", "Permission to save ran out. Press the button again and allow access when Google asks.");
      return writeVaultRows(write.token, id, rows, { never: state.sheetId });
    },
  });

  // Asks Google for permission to edit files this app created. It must be
  // the first thing a button does, or the browser blocks Google's window.
  async function needWrite() {
    if (isSample() || (write && now() < write.expiresAt - 30_000)) return;
    write = await requestVaultWrite();
  }

  function fail(title, error) {
    const known = error instanceof VaultError;
    ui.error = known ? { title, text: error.message } : { title, text: explain(error).text || "Try again in a moment." };
  }

  function clearSecrets() {
    for (const t of ui.reveal.values()) clearTimeout(t);
    ui.reveal = new Map(); ui.editing = null; ui.draft = null; ui.confirm = null; ui.saving = false;
  }

  function lock(notice = "") {
    clearTimeout(idleTimer); clearTimeout(hiddenTimer);
    clearSecrets();
    const was = vault.status === "open";
    vault.lock();
    if (was && notice) ui.notice = notice;
    return was;
  }

  function armIdle() {
    clearTimeout(idleTimer);
    lastUse = now();
    if (vault.status !== "open") return;
    idleTimer = setTimeout(function check() {
      if (vault.status !== "open") return;
      const left = LOCK_AFTER - (now() - lastUse);
      if (left > 0) { idleTimer = setTimeout(check, left); return; }
      lock("Locked after 5 minutes without use."); redraw();
    }, LOCK_AFTER);
  }

  // Points the vault at its storage and reads what is there. Does nothing
  // when that has already been done for the same place.
  function ensure() {
    if (!onPage() || (!isSample() && state.mode !== "live")) return;
    const key = isSample() ? "sample" : vaultId();
    if (key === attachedTo) return;
    attachedTo = key;
    lock();
    if (!key) { vault.detach(); return; }
    if (isSample() && !sample) sample = memoryStorage();
    vault.attach(isSample() ? sample : liveStorage(key));
    ui.loading = true;
    queueMicrotask(async () => {
      try { await vault.load(); ui.error = null; }
      catch (error) { fail("The stored vault could not be read", error); }
      ui.loading = false; redraw();
    });
  }

  // Reads a passphrase field and empties it straight away.
  const take = (id) => { const el = $(id); const value = el?.value ?? ""; if (el) el.value = ""; return value; };

  async function run(title, work) {
    ui.error = null; ui.notice = "";
    try { await work(); return true; }
    catch (error) { fail(title, error); return false; }
    finally { ui.saving = false; armIdle(); redraw(); }
  }

  // The stored spreadsheet for a first save: the known one, or a new one.
  async function place() {
    if (isSample()) return;
    if (vaultId()) return;
    const id = await createVaultSheet(write.token);
    store.set(KEY_VAULT, id);
    attachedTo = id;
    vault.attach(liveStorage(id));
  }

  const submits = {
    "vault-create": async () => {
      const pass = take("vault-new"), again = take("vault-new2"), ack = $("vault-ack")?.checked;
      const problem = passphraseProblem(pass) || (pass !== again ? "The two passphrases are not the same. Type them again." : !ack ? "Tick the box to confirm that a forgotten passphrase cannot be recovered." : "");
      if (problem) { ui.error = { title: "The vault was not created", text: problem }; ui.notice = ""; redraw(); return; }
      await run("The vault was not created", async () => { await needWrite(); await place(); await vault.create(pass); ui.notice = "Vault created and unlocked. Download an encrypted backup once you have added your details."; });
    },
    "vault-unlock": async () => {
      const pass = take("vault-pass");
      if (!pass) return;
      await run("The vault did not open", () => vault.unlock(pass));
    },
    "vault-link": async () => {
      const id = parseSheetId($("vault-link")?.value ?? "");
      if (!id || id === state.sheetId) { ui.error = { title: "That is not a vault link", text: id ? "That is your finance spreadsheet. The vault is kept in a separate one." : "Paste the full link to the MoneySpace Vault spreadsheet." }; redraw(); return; }
      store.set(KEY_VAULT, id); ui.error = null; ensure(); redraw();
    },
    "vault-save": async () => {
      const id = ui.editing, draft = ui.draft ?? {};
      if (!id) return;
      ui.saving = true;
      await run("The change was not saved", async () => {
        await needWrite();
        const existing = vault.items.find((i) => i.id === id);
        const fields = Object.fromEntries(Object.entries(draft).filter(([k]) => k !== "label"));
        const item = id === "new"
          ? { id: `x:${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("")}`, account: "", label: draft.label ?? "", fields }
          : { id, account: id.startsWith("a:") ? id.slice(2) : "", label: id.startsWith("a:") ? "" : draft.label ?? existing?.label ?? "", fields };
        const empty = !Object.values(fields).some((x) => String(x ?? "").trim());
        if (empty && id.startsWith("a:")) { if (existing) await vault.remove(id); }
        else await vault.put(item);
        clearSecrets(); ui.notice = "Encrypted and saved.";
      });
    },
    "vault-restore": async () => {
      const pass = take("vault-restore-pass"), file = $("vault-file")?.files?.[0];
      if (!file || !pass) { ui.error = { title: "The backup was not restored", text: "Choose the backup file and type its passphrase." }; redraw(); return; }
      if (vault.status !== "none" && vault.status !== "idle" && !window.confirm("Replace the stored vault with this backup?\n\nWhat is stored now will be overwritten.")) return;
      await run("The backup was not restored", async () => { await needWrite(); const text = await file.text(); await place(); await vault.restore(text, pass); ui.notice = "Backup restored and unlocked."; });
    },
    "vault-change": async () => {
      const current = take("vault-old"), next = take("vault-next"), again = take("vault-next2");
      const problem = passphraseProblem(next) || (next !== again ? "The two new passphrases are not the same." : "");
      if (problem) { ui.error = { title: "The passphrase was not changed", text: problem }; redraw(); return; }
      await run("The passphrase was not changed", async () => { await needWrite(); await vault.changePassphrase(current, next); ui.notice = "Passphrase changed. Download a new encrypted backup."; });
    },
  };

  const find = (ref) => { const [id, key] = String(ref ?? "").split("|"); return vault.items.find((i) => i.id === id)?.fields[key] ?? ""; };

  const actions = {
    "vault-lock": () => { lock("Locked."); redraw(); },
    "vault-forget": () => { lock(); store.remove(KEY_VAULT); vault.detach(); attachedTo = ""; write = null; ui = fresh(); ensure(); redraw(); },
    "vault-edit": (el) => { const item = vault.items.find((i) => i.id === el.dataset.id); clearSecrets(); ui.editing = el.dataset.id; ui.draft = { ...(item?.fields ?? {}), label: item?.label ?? "" }; ui.error = null; armIdle(); redraw(); },
    "vault-add": () => { clearSecrets(); ui.editing = "new"; ui.draft = {}; ui.error = null; armIdle(); redraw(); $("vault-f-label")?.focus(); },
    "vault-cancel": () => { clearSecrets(); armIdle(); redraw(); },
    "vault-ask-delete": (el) => { ui.confirm = el.dataset.id; armIdle(); redraw(); },
    "vault-delete": async (el) => { const id = el.dataset.id; await run("Nothing was deleted", async () => { await needWrite(); await vault.remove(id); clearSecrets(); ui.notice = "Deleted."; }); },
    "vault-reveal": (el) => {
      const ref = el.dataset.id;
      if (ui.reveal.has(ref)) { clearTimeout(ui.reveal.get(ref)); ui.reveal.delete(ref); }
      else if (find(ref)) ui.reveal.set(ref, setTimeout(() => { ui.reveal.delete(ref); redraw(); }, REVEAL_FOR));
      armIdle(); redraw();
    },
    "vault-copy": async (el) => {
      const value = find(el.dataset.id);
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        ui.notice = "Copied. MoneySpace will try to clear the clipboard in a minute; clear it yourself if you paste elsewhere first.";
        clearTimeout(clipTimer);
        clipTimer = setTimeout(() => { navigator.clipboard.writeText("").catch(() => {}); }, CLIPBOARD_FOR);
      } catch { ui.notice = "Copy was blocked by the browser. Press Reveal and copy it by hand."; }
      armIdle(); redraw();
    },
    "vault-backup": () => {
      try { download(`moneyspace-vault-backup-${new Date().toISOString().slice(0, 10)}.json`, vault.backup()); ui.notice = "Encrypted backup saved as a file on this device."; ui.error = null; }
      catch (error) { fail("No backup was made", error); }
      redraw();
    },
  };

  if (typeof document !== "undefined") {
    for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => { lastUse = now(); }, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => {
      if (vault.status !== "open") return;
      if (document.hidden) {
        // Revealed values and half-typed edits do not wait in a hidden tab.
        for (const t of ui.reveal.values()) clearTimeout(t);
        ui.reveal = new Map();
        redraw();
        clearTimeout(hiddenTimer);
        const since = now();
        hiddenTimer = setTimeout(() => { lock("Locked while MoneySpace was in the background."); redraw(); }, LOCK_HIDDEN);
        lastHidden = since;
      } else {
        clearTimeout(hiddenTimer);
        if (now() - lastHidden >= LOCK_HIDDEN) { lock("Locked while MoneySpace was in the background."); redraw(); }
      }
    });
    // A page kept by the browser for the Back button holds no open vault.
    window.addEventListener("pagehide", () => { lock(); });
  }
  let lastHidden = 0;

  return {
    actions,
    submit(event) {
      const handler = submits[event.target?.dataset?.submit];
      if (!handler) return false;
      event.preventDefault();
      handler();
      return true;
    },
    input(el) {
      if (el.dataset.input !== "vault-draft" || !ui.draft) return;
      ui.draft[el.dataset.field] = el.value;
    },
    // Leaving the Vault page locks it.
    route(page) { if (page !== "vault") { if (lock()) ui.notice = ""; ui.error = null; } },
    // The session ended or the account changed: nothing of the vault stays.
    end() { lock(); clearTimeout(clipTimer); vault.detach(); write = null; sample = null; attachedTo = ""; ui = fresh(); },
    context() {
      ensure();
      const id = isSample() ? "" : vaultId();
      return { status: vault.status, items: vault.items, busy: vault.busy, loading: ui.loading, sample: isSample(), ui: { ...ui, reveal: new Set(ui.reveal.keys()) }, link: id && !state.masked ? `https://docs.google.com/spreadsheets/d/${id}` : "" };
    },
    get status() { return vault.status; },
  };
}
