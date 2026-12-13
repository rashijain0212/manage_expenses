// Connects the vault to the page: what each button does, when the vault
// locks, and which Drive file it is stored in. Passphrases are read from
// their fields at the moment of use, cleared from the page, and never kept.

import { requestVaultWrite } from "./auth.mjs";
import { openBundle, resolveBundle, verifyBundle } from "./vaultimport.mjs";
import { createVault } from "./vault.mjs";
import { MIN_PASSPHRASE, VaultError, passphraseLength, passphraseProblem } from "./vaultcrypto.mjs";
import { driveAccount } from "./drive.mjs";
import { createVaultFile, driveVaultStorage, findVault, memoryStorage } from "./vaultstore.mjs";

export const KEY_VAULT = "moneyspace.vault";
// The highest version of the vault this device has opened. Not secret: it
// lets the device notice when the stored file was swapped for an older one.
export const KEY_VAULT_REV = "moneyspace.vault.rev";
// Without use, the vault locks. Hidden values hide again sooner.
export const LOCK_AFTER = 5 * 60_000, LOCK_HIDDEN = 2 * 60_000, REVEAL_FOR = 30_000, CLIPBOARD_FOR = 60_000;

export function wireVault({ state, render, store, $, download, explain, now = () => Date.now() }) {
  const fresh = () => ({ error: null, notice: "", editing: null, draft: null, confirm: null, reveal: new Map(), saving: false, loading: false, working: false, flow: "create", filter: {}, incoming: null });
  // A passphrase whose step stopped at Google's window. Held in this
  // variable only, for two minutes at most, so the step can be carried on.
  // It is dropped on lock, on leaving the page, when the tab is hidden, on
  // sign-out and once used. It is never written anywhere.
  let pending = null, account = "";
  const HOLD_FOR = 2 * 60_000;
  const EXPIRED = "The passphrase was held for two minutes and has now been cleared. Type it again.";
  const drop = () => { if (pending) clearTimeout(pending.timer); pending = null; };
  // The limit is a fixed moment, checked again when the passphrase is asked
  // for: a timer alone can fire late after the device slept.
  const hold = (name, pass) => { drop(); pending = { name, pass, until: now() + HOLD_FOR, timer: setTimeout(() => { pending = null; if (ui.error?.retry) ui.error = { title: ui.error.title, text: EXPIRED }; redraw(); }, HOLD_FOR) }; };
  // Every step that waits on Google or on the vault belongs to one stretch
  // of use. `epoch` moves on whenever that stretch ends: the vault locks,
  // the page is left, Start over is pressed, the workflow is switched, the
  // session ends or the app sat in the background past its limit. A step
  // that comes back afterwards finds a different number and stops: it keeps
  // no passphrase, takes no Drive access, creates nothing and opens nothing.
  // `era` moves on only when the Google account may have changed.
  let epoch = 0, era = 0, awayAt = 0;
  class Stale extends Error {}
  // A vault that is not open has nothing to keep, so its own waiting steps
  // are ended as well: none of them can open it afterwards.
  const invalidate = () => { epoch += 1; ui.working = false; ui.saving = false; if (vault.status !== "open") vault.lock(); };
  // Past the time allowed in the background, by the clock. Asked when a
  // step comes back and at every check inside the vault itself, so it holds
  // even when the timer that enforces it has not fired.
  const away = () => { if (!(awayAt && now() - awayAt >= LOCK_HIDDEN)) return false; awayAt = 0; lock("Locked while MoneySpace was in the background."); return true; };
  let ui = fresh(), write = null, idleTimer = null, hiddenTimer = null, clipTimer = null, sample = null, attachedTo = "", lastUse = now();
  const vault = createVault({ expired: () => away() });
  const isSample = () => state.mode === "sample";
  const onPage = () => state.page === "vault";
  const redraw = () => { if (onPage()) render(); };

  // The vault's Drive file, remembered on this device. On a new device it
  // is found by name among the files this app created.
  function vaultId() {
    const id = store.get(KEY_VAULT);
    return /^[\w-]{10,}$/.test(id) && id !== state.sheetId ? id : "";
  }

  const driveToken = async () => {
    if (!write || now() >= write.expiresAt) throw new VaultError("write", "Access to Google Drive ran out. Press the button again and allow access when Google asks.");
    return write.token;
  };
  // Drive's answers in the vault's own words: these are files, not the spreadsheet.
  const DRIVE = {
    not_found: "The vault file was not found in your Drive. It may have been deleted or moved to the Trash. Put it back from the Trash in Google Drive, or restore an encrypted backup here.",
    forbidden: "This Google account cannot open the vault file. Sign in with the account that created it.",
    api_disabled: "Google Drive is not switched on for MoneySpace yet. The Google Drive API has to be enabled once in the MoneySpace Cloud project.",
  };
  const drive = async (work) => {
    try { return await work(); }
    catch (error) {
      // The remembered file turned out not to be this app's vault: the hint is dropped, the file left alone.
      if (error?.code === "wrong_file") { store.remove(KEY_VAULT); store.remove(KEY_VAULT_REV); }
      if (!(error instanceof VaultError) && DRIVE[error?.code]) throw new VaultError(error.code, DRIVE[error.code]); throw error;
    }
  };
  const liveStorage = (id) => { const inner = driveVaultStorage(driveToken, id); return { read: () => drive(inner.read), write: (rows) => drive(() => inner.write(rows)) }; };

  // Asks Google for access to the files this app created in Drive, and to
  // nothing else there. It must be the first thing a button does, or the
  // browser blocks Google's window. The finance data is out of reach.
  async function needWrite() {
    if (isSample()) return;
    const mine = epoch, when = era;
    if (!(write && now() < write.expiresAt - 30_000)) {
      // Signed in to Drive already: the vault lives in that same account.
      if (state.session?.drive && now() < state.session.expiresAt - 30_000) write = { token: state.session.token, expiresAt: state.session.expiresAt };
      // Otherwise Google shows its account list the first time, so the
      // vault's account is chosen on purpose.
      else {
        const granted = await requestVaultWrite(now(), { choose: !write });
        // Google answered after this stretch of use ended: its access is not kept.
        if (mine !== epoch) throw new Stale();
        write = granted;
      }
    }
    // Which Google account the vault is in, said on the page once known. An
    // answer that arrives after sign-out or for another token is dropped.
    const token = write.token;
    if (!account) driveAccount(token).then((email) => { if (when !== era || write?.token !== token) return; account = email; redraw(); }).catch(() => {});
  }

  function fail(title, error) {
    const known = error instanceof VaultError;
    ui.error = known ? { title, text: error.message } : { title, text: explain(error).text || "Try again in a moment." };
    // Google's window was closed or blocked: nothing was created or read.
    if (pending) ui.error = { title: "Google access was not finished", text: `${ui.error.text} Nothing was created or changed. Your passphrase is held in memory for two minutes so you can carry on.`, retry: true };
  }
  // Asks Google for access on behalf of a step that already holds a
  // passphrase. If Google's window is closed, the passphrase waits.
  async function gate(name, pass, still) {
    const mine = epoch;
    try { await needWrite(); }
    catch (error) { if (error?.name === "AuthError" && mine === epoch) hold(name, pass); throw error; }
    still();
  }

  function clearSecrets() {
    for (const r of ui.reveal.values()) clearTimeout(r.timer);
    // A draft's values are blanked before it is let go.
    if (ui.draft) { for (const c of ui.draft.custom ?? []) c.value = ""; for (const k of Object.keys(ui.draft)) if (typeof ui.draft[k] === "string") ui.draft[k] = ""; }
    ui.reveal = new Map(); ui.editing = null; ui.draft = null; ui.confirm = null; ui.saving = false;
    // A reference file that was opened and not yet saved is let go as well.
    ui.incoming = null;
    // Nothing typed into the record form waits in the page either.
    if (typeof document !== "undefined") for (const el of document.querySelectorAll('[data-input="vault-draft"]')) if ("value" in el && el.tagName !== "SELECT") el.value = "";
    drop(); if (ui.error?.retry) ui.error = null;
    // A passphrase typed but not sent does not wait in its field.
    if (typeof document !== "undefined") for (const el of document.querySelectorAll("input[data-hold]")) el.value = "";
  }

  function lock(notice = "") {
    clearTimeout(idleTimer); clearTimeout(hiddenTimer);
    invalidate();
    clearSecrets();
    const was = vault.status === "open";
    vault.lock();
    if (was && notice) ui.notice = notice;
    return was;
  }

  // The time limit is checked when something is done, not only when a timer
  // fires: a timer can run late after the device slept.
  function overdue() {
    if (vault.status !== "open" || now() - lastUse < LOCK_AFTER) return false;
    lock("Locked after 5 minutes without use."); redraw();
    return true;
  }
  const guarded = (table) => Object.fromEntries(Object.entries(table).map(([name, fn]) => [name, (...args) => (overdue() ? undefined : fn(...args))]));

  // Remembers the newest version this device has seen of this vault, and
  // says so when what is stored is older than that.
  function noteRevision() {
    const id = vaultId(), rev = vault.rev;
    if (isSample() || !id || !rev) return;
    const [seenId, seenRev] = String(store.get(KEY_VAULT_REV)).split(":");
    const seen = seenId === id ? Number(seenRev) || 0 : 0;
    if (rev < seen) ui.notice = `This is an older version of the vault (${rev}) than this device last opened (${seen}). If you did not restore a backup, the file in Drive may have been replaced. Check your items before saving anything.`;
    else store.set(KEY_VAULT_REV, `${id}:${rev}`);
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
    // Reading the stored vault needs Drive access, which is asked for when
    // Unlock is pressed. Until then the page shows the locked form.
    if (!isSample() && !(write && now() < write.expiresAt - 30_000)) return;
    ui.loading = true;
    queueMicrotask(async () => {
      try { await vault.load(); ui.error = null; }
      // Overtaken by a later step: that one reports for itself.
      catch (error) { if (error?.code !== "stale") fail("The stored vault could not be read", error); }
      ui.loading = false; redraw();
    });
  }

  // Reads a passphrase field and empties it straight away.
  const take = (id) => { const el = $(id); const value = el?.value ?? ""; if (el) el.value = ""; return value; };

  // `work` is given `still`, which it calls after each wait and before each
  // step that creates, opens or writes, and before it sets any notice. If
  // the stretch of use it started in has ended, the step stops there. A
  // stopped step changes nothing that belongs to what came after it: it
  // does not lock the vault, set or clear a notice or an error, or restart
  // the idle clock. The vault itself already refuses to be opened by it.
  let runs = 0;
  async function run(title, work) {
    const mine = epoch, shown = ui, turn = (runs += 1);
    const still = () => { if (mine === epoch) away(); if (mine !== epoch) throw new Stale(); };
    ui.error = null; ui.notice = ""; ui.working = true; redraw();
    try { await work(still); still(); return true; }
    catch (error) {
      if (error instanceof Stale || mine !== epoch || error?.code === "stale") {
        // A save that had already been sent cannot be called off, and this
        // is said, unless something newer is already in use: a later step,
        // another session, or a vault opened since, which shows what is
        // stored for itself.
        if (error?.code === "unknown" && shown === ui && turn === runs && vault.status !== "open") { ui.error = { title: "A save may have gone through", text: error.message }; redraw(); }
        return false;
      }
      fail(title, error); return false;
    }
    finally {
      if (mine === epoch) {
        ui.saving = false; ui.working = false;
        if (vault.status === "open" && !ui.notice.startsWith("This is an older version")) noteRevision();
        armIdle(); redraw();
      }
    }
  }

  // The Drive file for a first save: the known one, one found by name, or a
  // new one. A vault that already exists is never replaced by a new one.
  async function place({ existingIsError = false, still = () => {} } = {}) {
    if (isSample() || vaultId()) return;
    const found = await drive(() => findVault(write.token));
    still();
    if (found.count > 1) throw new VaultError("several", "There is more than one vault.enc.json that MoneySpace created in your Drive. Move the one you do not use to the Trash in Google Drive, then try again.");
    const id = found.id || await drive(() => createVaultFile(write.token));
    // Signed out meanwhile: this device does not remember the file.
    still();
    store.set(KEY_VAULT, id);
    attachedTo = id;
    vault.attach(liveStorage(id));
    if (!found.id || !existingIsError) return;
    // A file left empty by an interrupted first save is filled; a real vault is kept.
    if (await vault.load() === "locked") throw new VaultError("exists", "You already have a vault in your Drive. Unlock it with its passphrase.");
  }

  const submits = {
    // `held` is a passphrase that already passed these checks and was
    // waiting for Google's window.
    "vault-create": async (held) => {
      if (ui.working) return;
      const pass = held ?? take("vault-new"), again = held ?? take("vault-new2"), ack = held ? true : $("vault-ack")?.checked;
      const problem = passphraseProblem(pass) || (pass !== again ? "The two passphrases are not the same. Type them again." : !ack ? "Tick the box to confirm that a forgotten passphrase cannot be recovered." : "");
      if (problem) { ui.error = { title: "The vault was not created", text: problem }; ui.notice = ""; redraw(); return; }
      await run("The vault was not created", async (still) => { await gate("vault-create", pass, still); await place({ existingIsError: true, still }); still(); await vault.create(pass); still(); ui.notice = "Vault created and unlocked. Download an encrypted backup once you have added your details."; });
    },
    "vault-unlock": async (held) => {
      if (ui.working) return;
      const pass = held ?? take("vault-pass");
      if (!pass) return;
      await run("The vault did not open", async (still) => {
        await gate("vault-unlock", pass, still);
        if (vault.status !== "locked" && await vault.load() === "none") throw new VaultError("none", "This vault file is empty. Create the vault below.");
        still();
        await vault.unlock(pass);
        still();
        noteRevision();
      });
    },
    "vault-save": async () => {
      const id = ui.editing, draft = ui.draft ?? {};
      if (!id) return;
      ui.saving = true;
      await run("The change was not saved", async (still) => {
        await needWrite(); still();
        const existing = vault.items.find((i) => i.id === id);
        const fields = Object.fromEntries(Object.entries(draft).filter(([k]) => k !== "label" && k !== "custom" && !k.startsWith("@")));
        const linked = id.startsWith("a:");
        // An account's own record takes its kind and institution from the
        // account; a record added by hand carries them itself.
        const about = { kind: linked ? existing?.kind ?? "" : draft["@kind"] || "bank", institution: linked ? existing?.institution ?? "" : draft["@institution"] ?? "", country: draft["@country"] ?? "", owner: draft["@owner"] ?? "", favorite: existing?.favorite ?? false, custom: (draft.custom ?? []).map((c) => ({ ...c })) };
        const item = id === "new"
          ? { id: `x:${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("")}`, account: "", label: draft.label ?? "", fields, ...about }
          // An account's item also records the account's name as it is now,
          // inside the encrypted vault, so a later mix-up of accounts shows.
          : { id, account: linked ? id.slice(2) : "", label: linked ? (state.model?.accounts ?? []).find((a) => `a:${a.id || a.name}` === id)?.name ?? existing?.label ?? "" : draft.label ?? existing?.label ?? "", fields, ...about };
        const empty = !Object.values(fields).some((x) => String(x ?? "").trim()) && !about.custom.some((c) => String(c.value ?? "").trim());
        if (empty && id.startsWith("a:")) { if (existing) await vault.remove(id); }
        else await vault.put(item);
        still();
        clearSecrets(); ui.notice = "Encrypted and saved.";
      });
    },
    // A reference file from the offline credential vault: opened in memory
    // and previewed. Nothing is saved by this step.
    "vault-ref-open": async () => {
      const pass = take("vault-ref-pass"), file = $("vault-ref-file")?.files?.[0];
      if (vault.status !== "open") return;
      if (!file || !pass) { ui.error = { title: "The reference file was not read", text: "Choose the reference file and type the passphrase it was made with." }; redraw(); return; }
      await run("The reference file was not read", async (still) => {
        const text = await file.text(); still();
        const bundle = await openBundle(text, pass); still();
        ui.incoming = { name: file.name, items: bundle.items, choices: {} };
        ui.notice = `Read ${bundle.items.length} record${bundle.items.length === 1 ? "" : "s"} from the file. Nothing is saved yet: check the list below.`;
      });
    },
    "vault-restore": async () => {
      const pass = take("vault-restore-pass"), file = $("vault-file")?.files?.[0];
      if (!file || !pass) { ui.error = { title: "The backup was not restored", text: "Choose the backup file and type its passphrase." }; redraw(); return; }
      await run("The backup was not restored", async (still) => {
        await needWrite(); still(); const text = await file.text(); await place({ still });
        // What is stored is looked at first, so nothing is replaced unasked.
        let damaged = false;
        if (vault.status !== "open") { try { await vault.load(); } catch (error) { if (error.code !== "format") throw error; damaged = true; } }
        if (damaged ? !window.confirm("The vault file stored in Drive is damaged and cannot be read.\n\nReplace it with this backup?") : vault.status !== "none" && !window.confirm("Replace the stored vault with this backup?\n\nWhat is stored now will be overwritten.")) return;
        still();
        await vault.restore(text, pass); still(); ui.notice = "Backup restored and unlocked.";
      });
    },
    "vault-change": async () => {
      const current = take("vault-old"), next = take("vault-next"), again = take("vault-next2");
      const problem = passphraseProblem(next) || (next !== again ? "The two new passphrases are not the same." : "");
      if (problem) { ui.error = { title: "The passphrase was not changed", text: problem }; redraw(); return; }
      await run("The passphrase was not changed", async (still) => { await needWrite(); still(); await vault.changePassphrase(current, next); still(); ui.notice = "Passphrase changed. Download a new encrypted backup."; });
    },
  };

  // A value by its reference: a record's ID, then a detail's key or "c:" and an added field's ID.
  const find = (ref) => {
    const text = String(ref ?? ""), cut = text.lastIndexOf("|"), item = vault.items.find((i) => i.id === text.slice(0, cut)), key = text.slice(cut + 1);
    if (!item || cut < 0) return "";
    return key.startsWith("c:") ? item.custom?.find((c) => c.id === key.slice(2))?.value ?? "" : Object.hasOwn(item.fields, key) ? item.fields[key] : "";
  };
  const newId = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

  const actions = {
    "vault-lock": () => { lock("Locked."); redraw(); },
    // One way in at a time: create, find or restore.
    "vault-flow": (el) => { invalidate(); clearSecrets(); ui.flow = el.dataset.value; ui.error = null; ui.notice = ""; redraw(); },
    // Show or hide what is typed in one passphrase field.
    "vault-peek": (el) => {
      const field = $(el.dataset.for); if (!field) return;
      // A multi-line value is hidden by its style, a single line by its type.
      const area = field.tagName === "TEXTAREA", show = area ? field.classList.contains("masked") : field.type === "password";
      if (area) field.classList.toggle("masked", !show); else field.type = show ? "text" : "password";
      el.setAttribute("aria-pressed", String(show)); el.textContent = show ? "Hide" : "Show";
    },
    // Carries on a step that stopped at Google's window. This click is what
    // lets the browser open that window again.
    "vault-retry": () => {
      const p = pending; drop(); ui.error = null;
      // Held past its limit, whatever the timer did: cleared, not used.
      if (p && now() < p.until && onPage()) submits[p.name](p.pass);
      else { ui.error = { title: "Start again", text: p ? EXPIRED : "The passphrase is no longer held. Type it again." }; redraw(); }
    },
    "vault-forget": () => { lock(); era += 1; store.remove(KEY_VAULT); vault.detach(); attachedTo = ""; write = null; account = ""; ui = fresh(); ui.flow = "find"; ensure(); redraw(); },
    "vault-edit": (el) => { const item = vault.items.find((i) => i.id === el.dataset.id); clearSecrets(); ui.editing = el.dataset.id; ui.draft = { ...(item?.fields ?? {}), label: item?.label ?? "", "@kind": item?.kind ?? "", "@institution": item?.institution ?? "", "@country": item?.country ?? "", "@owner": item?.owner ?? "", custom: (item?.custom ?? []).map((c) => ({ ...c })) }; ui.error = null; armIdle(); redraw(); },
    "vault-add": () => { clearSecrets(); ui.editing = "new"; ui.draft = { "@kind": "bank", custom: [] }; ui.error = null; armIdle(); redraw(); $("vault-f-institution")?.focus(); },
    "vault-custom-add": () => { if (!ui.draft) return; const id = newId(); ui.draft.custom = [...(ui.draft.custom ?? []), { id, label: "", type: "text", value: "" }]; armIdle(); redraw(); $(`vault-c-${id}-label`)?.focus(); },
    "vault-custom-remove": (el) => { if (!ui.draft) return; const gone = (ui.draft.custom ?? []).find((c) => c.id === el.dataset.cid); if (gone) gone.value = ""; ui.draft.custom = (ui.draft.custom ?? []).filter((c) => c.id !== el.dataset.cid); armIdle(); redraw(); },
    // Which records are listed. Nothing stored is read or changed by it.
    "vault-ref-choice": (el) => { if (!ui.incoming) return; ui.incoming.choices = { ...ui.incoming.choices, [el.dataset.id]: el.dataset.value }; armIdle(); redraw(); },
    "vault-ref-cancel": () => { ui.incoming = null; ui.error = null; ui.notice = "Nothing was imported."; armIdle(); redraw(); },
    // Saves the chosen records in one step, then reads the vault back and
    // compares: the imported records with what was previewed, and every
    // other record with what it was before.
    "vault-ref-apply": async () => {
      const inc = ui.incoming;
      if (!inc || vault.status !== "open") return;
      await run("Nothing was imported", async (still) => {
        await needWrite(); still();
        const before = vault.items.map((i) => ({ ...i, fields: { ...i.fields }, custom: i.custom.map((c) => ({ ...c })) }));
        const { save, done } = resolveBundle(before, inc.items, inc.choices);
        if (save.length) await vault.putAll(save);
        still();
        const problem = save.length ? verifyBundle(before, vault.items, save) : "";
        ui.incoming = null;
        if (problem) { ui.error = { title: "The import needs checking", text: `${problem} Compare the record with the file before relying on it.` }; return; }
        const left = done.same + done.kept + done.skipped;
        ui.notice = `Imported and read back: ${done.added} added, ${done.replaced} replaced, ${done.both} kept alongside the stored one. ${left} left as stored${done.refused ? `, ${done.refused} refused` : ""}. Encrypted and saved. You can delete the reference file now.`;
      });
    },
    "vault-filter": (el) => { ui.filter = { ...ui.filter, [el.dataset.key]: el.dataset.value }; armIdle(); redraw(); },
    "vault-fav": async (el) => {
      const item = vault.items.find((i) => i.id === el.dataset.id);
      if (!item) return;
      await run("The change was not saved", async (still) => { await needWrite(); still(); await vault.put({ ...item, fields: { ...item.fields }, custom: (item.custom ?? []).map((c) => ({ ...c })), favorite: !item.favorite }); still(); ui.notice = item.favorite ? "Unpinned." : "Pinned to the top of its institution."; });
    },
    "vault-cancel": () => { invalidate(); clearSecrets(); armIdle(); redraw(); },
    "vault-ask-delete": (el) => { ui.confirm = el.dataset.id; armIdle(); redraw(); },
    "vault-delete": async (el) => { const id = el.dataset.id; await run("Nothing was deleted", async (still) => { await needWrite(); still(); await vault.remove(id); still(); clearSecrets(); ui.notice = "Deleted."; }); },
    "vault-reveal": (el) => {
      const ref = el.dataset.id;
      if (ui.reveal.has(ref)) { clearTimeout(ui.reveal.get(ref).timer); ui.reveal.delete(ref); }
      else if (find(ref)) ui.reveal.set(ref, { until: now() + REVEAL_FOR, timer: setTimeout(() => { ui.reveal.delete(ref); redraw(); }, REVEAL_FOR) });
      armIdle(); redraw();
    },
    "vault-copy": async (el) => {
      const value = find(el.dataset.id);
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        ui.notice = "Copied. MoneySpace will try to clear the clipboard in a minute; clear it yourself if you paste elsewhere first.";
        clearTimeout(clipTimer);
        clipTimer = setTimeout(() => { clipTimer = null; navigator.clipboard.writeText("").catch(() => {}); }, CLIPBOARD_FOR);
      } catch { ui.notice = "Copy was blocked by the browser. Press Reveal and copy it by hand."; }
      armIdle(); redraw();
    },
    "vault-backup": async () => {
      await run("No backup was made", async (still) => {
        // A locked vault has not been read yet: fetch the stored form first.
        if (vault.status !== "open" && !isSample()) { await needWrite(); await vault.load(); }
        still();
        download(`moneyspace-vault-backup-${new Date().toISOString().slice(0, 10)}.json`, vault.backup());
        ui.notice = "Encrypted backup saved as a file on this device.";
      });
    },
    // On a new device: look for the vault among the files this app created.
    "vault-find": async () => {
      await run("No vault was found", async (still) => {
        await needWrite(); still();
        const found = await drive(() => findVault(write.token));
        still();
        if (found.count > 1) throw new VaultError("several", "There is more than one vault.enc.json that MoneySpace created in your Drive. Move the one you do not use to the Trash in Google Drive, then try again.");
        if (!found.id) throw new VaultError("none", "MoneySpace has not created a vault in this Google account's Drive. Check that you signed in with the same account, or create a vault here.");
        store.set(KEY_VAULT, found.id); ensure();
      });
    },
  };

  if (typeof document !== "undefined") {
    for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => { if (!overdue()) lastUse = now(); }, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => {
      // A passphrase typed but not sent does not wait in a hidden tab.
      if (document.hidden) { for (const el of document.querySelectorAll("input[data-hold]")) el.value = ""; if (pending) { drop(); ui.error = null; redraw(); } awayAt = now(); }
      // Back after the background limit: whatever was waiting no longer
      // counts. A shorter absence is left alone, because on a phone Google's
      // own window puts this page in the background while it is open.
      else if (awayAt && now() - awayAt >= LOCK_HIDDEN) {
        const waiting = ui.working;
        awayAt = 0;
        invalidate();
        if (waiting) { ui.error = { title: "Stopped while in the background", text: "MoneySpace was in the background for more than two minutes, so the step was stopped. If a save was already being sent, it may have been stored: unlock the vault to see what is there, then start again." }; redraw(); }
      }
      if (!document.hidden) awayAt = 0;
      if (vault.status !== "open") return;
      if (document.hidden) {
        // Revealed values do not wait in a hidden tab.
        for (const r of ui.reveal.values()) clearTimeout(r.timer);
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
    // The page is redrawn too, so no value stays in a field of the kept page.
    window.addEventListener("pagehide", () => { lock(); redraw(); });
  }
  let lastHidden = 0;

  const live = { ...actions, ...guarded(Object.fromEntries(["vault-edit", "vault-add", "vault-ask-delete", "vault-delete", "vault-reveal", "vault-copy", "vault-fav", "vault-custom-add", "vault-custom-remove"].map((n) => [n, actions[n]]))) };
  const liveSubmits = { ...submits, ...guarded({ "vault-save": submits["vault-save"], "vault-change": submits["vault-change"] }) };

  return {
    actions: live,
    // The Drive token the vault holds apart from the session's, if any.
    get token() { return write?.token ?? ""; },
    submit(event) {
      const handler = liveSubmits[event.target?.dataset?.submit];
      if (!handler) return false;
      event.preventDefault();
      handler();
      return true;
    },
    // Live checks on the setup form. They read the fields and write only
    // counters and messages; no passphrase is copied into any state.
    sync() {
      // The same live checks on both forms that set a passphrase.
      const forms = [
        { first: "vault-new", second: "vault-new2", meter: "vault-meter", count: "vault-count", len: "vault-len", match: "vault-match", button: "vault-create-btn", ready: () => Boolean($("vault-ack")?.checked) },
        { first: "vault-next", second: "vault-next2", meter: "vault-next-meter", count: "vault-next-count", len: "vault-next-len", match: "vault-next-match", button: "vault-change-btn", ready: () => Boolean($("vault-old")?.value) },
      ];
      for (const form of forms) {
        const first = $(form.first), second = $(form.second), button = $(form.button);
        if (!first || !second || !button) continue;
        const n = passphraseLength(first.value), enough = n >= MIN_PASSPHRASE, problem = enough ? passphraseProblem(first.value) : "";
        const set = (id, text, tone) => { const el = $(id); if (el) { el.textContent = text; el.dataset.tone = tone; } };
        $(form.count).textContent = `${n}/${MIN_PASSPHRASE}`;
        const meter = $(form.meter); meter.value = Math.min(n, MIN_PASSPHRASE); meter.dataset.tone = enough ? "ok" : "";
        set(form.len, !enough ? `${MIN_PASSPHRASE - n} more character${MIN_PASSPHRASE - n === 1 ? "" : "s"} needed.` : problem || `\u2713 At least ${MIN_PASSPHRASE} characters`, !enough ? "" : problem ? "warn" : "ok");
        const same = first.value === second.value;
        set(form.match, !second.value ? "" : same ? "\u2713 Passphrases match" : "Not the same yet.", !second.value ? "" : same ? "ok" : "warn");
        button.disabled = ui.working || !enough || Boolean(problem) || !same || !form.ready();
      }
    },
    input(el) {
      if (el.dataset.input === "vault-setup") { this.sync(); return; }
      if (el.dataset.input !== "vault-draft" || !ui.draft) return;
      const field = String(el.dataset.field ?? "");
      // An added field: "c:", its ID, then which part of it.
      if (field.startsWith("c:")) {
        const [, id, part] = field.split(":"), c = (ui.draft.custom ?? []).find((x) => x.id === id);
        if (c && ["label", "type", "value"].includes(part)) c[part] = el.value;
        if (part === "type") redraw();
        return;
      }
      ui.draft[field] = el.value;
      // The kind and the country decide which details the form offers.
      if (field === "@kind" || field === "@country") redraw();
    },
    // Leaving the Vault page locks it.
    route(page) { if (page !== "vault") { if (lock()) ui.notice = ""; ui.error = null; } },
    // The session ended or the account changed: nothing of the vault stays.
    end() {
      lock();
      // A copied value does not outlive the session on the clipboard.
      if (clipTimer) { clearTimeout(clipTimer); clipTimer = null; globalThis.navigator?.clipboard?.writeText("").catch(() => {}); }
      era += 1;
      vault.detach(); write = null; sample = null; attachedTo = ""; ui = fresh(); account = "";
    },
    context() {
      ensure();
      const id = isSample() ? "" : vaultId();
      return { status: vault.status, items: vault.items, busy: vault.busy, loading: ui.loading, sample: isSample(), known: Boolean(id), account: isSample() ? "" : account, ui: { ...ui, reveal: new Set([...ui.reveal].filter(([, r]) => r.until > now()).map(([ref]) => ref)) }, link: id && !state.masked ? `https://drive.google.com/file/d/${id}/view` : "" };
    },
    get status() { return vault.status; },
  };
}
