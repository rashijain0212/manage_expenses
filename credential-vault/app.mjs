// The credential vault's screens. One page, no network, no browser
// storage: the vault is an encrypted file the owner keeps on disk, opened
// and saved by hand. Everything decrypted lives in this page's memory and
// is gone when the page locks or closes.
import * as cv from "./core.mjs";

const IDLE_MS = 2 * 60 * 1000, REVEAL_MS = 20 * 1000;
const WARN = "A bank's terms may forbid recording a password or PIN, and doing so can affect who bears a loss. A PIN, security answer or recovery code can be enough on its own to move money or take over an account. Store only what you have decided to store.";
const CLASS = { reference: "Reference", secret: "Secret", unclassified: "Not classified" };

const fresh = () => ({ version: 0, unconfirmed: null, vault: null, pass: "", sealed: "", name: "", handle: null, dirty: false, saved: "", revealed: new Map(), open: new Set(), edit: null, query: "", incoming: null, paste: null, note: "", error: "", tab: "records", busy: "" });
let st = fresh();
// Every lock, and every time the window is hidden, starts a new epoch. A
// step that began in an earlier epoch may finish its work, but what it
// produced is thrown away: it can never put decrypted state back.
let epoch = 0, locking = false, lastUse = Date.now();

const root = document.getElementById("app");
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list" && k !== "form") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const today = () => new Date().toISOString().slice(0, 10);
const dots = (value) => "•".repeat(Math.min(Math.max(value.length, 4), 12));
const say = (note, error = "") => { st.note = note; st.error = error; };
const readText = (file) => new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.onerror = () => fail(new cv.CvError("format", "The file could not be read.")); r.readAsText(file); });
const val = (id) => document.getElementById(id)?.value ?? "";

// Idle time is measured on the clock, not by a timer alone, so two minutes
// that pass while the Mac sleeps still lock the vault at the first chance.
const idleFor = () => Date.now() - lastUse;
function arm() {
  if (st.vault && idleFor() >= IDLE_MS) { lock("Locked after two minutes without use."); return false; }
  lastUse = Date.now();
  return true;
}
setInterval(() => { if (st.vault && idleFor() >= IDLE_MS) lock("Locked after two minutes without use."); }, 5000);

// Runs a step that takes time. The step changes nothing itself: it returns
// a function that applies its result, and that function is called only if
// the vault has not been locked and the window not hidden since the step
// began. A failure is shown and leaves everything as it was. The step is
// given `live`, which it asks immediately before anything that leaves the
// page (a file write, a download): after a lock, nothing is written.
async function run(label, work) {
  if (st.busy || locking) return;
  const mine = epoch;
  st.busy = label; st.error = ""; draw();
  let apply = null, error = "";
  try { apply = await work(() => mine === epoch); } catch (e) { error = e instanceof cv.CvError ? e.message : "That did not work. Nothing was changed."; }
  if (mine !== epoch) return;
  st.busy = "";
  if (error) st.error = error; else if (typeof apply === "function") apply();
  arm(); draw();
}

// ---- Lock and unlock ---------------------------------------------------------

// Locking drops everything decrypted before it waits for anything. Unsaved
// work is then encrypted from a private copy and held as ciphertext, so an
// automatic lock never loses an edit. Safe to call at any time and twice.
async function lock(why = "Locked.") {
  epoch += 1;
  if (locking) return;
  if (!st.vault) {
    // Nothing is open, but a step may be on its way (an unlock, say): it has just been cancelled.
    if (st.busy) { st.busy = ""; say("Cancelled because the window was hidden or the vault locked. Nothing was opened."); draw(); }
    return;
  }
  const { vault, pass, dirty, name, handle, saved } = st;
  for (const t of st.revealed.values()) clearTimeout(t);
  st = { ...fresh(), name, handle, saved };
  locking = true;
  root.replaceChildren(h("p", { class: "note", role: "status" }, "Locking…"));
  let sealed = "";
  if (dirty) { try { sealed = await cv.sealFile(cv.VAULT, vault, pass); } catch { sealed = ""; } }
  locking = false;
  st = { ...fresh(), sealed, name, handle, saved, dirty: Boolean(sealed), note: sealed ? `${why} Unsaved changes are held encrypted in this page until you unlock and save. Closing the page discards them.` : dirty ? `${why} The unsaved changes could not be kept.` : why };
  draw();
}

function unlockWith(getText, pass, extra = {}) {
  return run("Opening…", async () => {
    const text = await getText();
    if (cv.fileFormat(text) !== cv.VAULT) throw new cv.CvError("format", "That file is not a credential vault. An archive is imported after a vault is open.");
    const vault = cv.readVault(await cv.openFile(text, pass, cv.VAULT)), mark = await cv.fingerprint(text);
    return () => {
      st = { ...fresh(), ...extra, vault, pass, saved: mark };
      lastUse = Date.now();
      say(`Open: ${vault.records.length} record${vault.records.length === 1 ? "" : "s"}.${vault.oneTimeLeftOut ? ` ${vault.oneTimeLeftOut} one-time code field${vault.oneTimeLeftOut === 1 ? " was" : "s were"} in the file and not loaded.` : ""}`);
    };
  });
}

// Every change to an open vault goes through here. With no vault open
// (locked a moment ago, say) it does nothing.
function change(next, note) {
  if (!st.vault || locking) return false;
  st.vault = next; st.dirty = true; st.version += 1; say(note);
  return true;
}

// ---- Saving ------------------------------------------------------------------

function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = h("a", { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function holdsPassphrase(vault, pass) {
  for (const r of vault.records) for (const f of r.fields) if (f.value === pass) return `${r.label || r.id}: “${f.key}” holds this vault's own passphrase. Remove it before saving.`;
  return "";
}

// Saving writes ciphertext only. Where the browser lets the page write the
// file itself, the file is read back and compared, and only then is the
// vault called saved. Otherwise the file is handed to the browser as a
// download, which the page cannot see: the vault stays "not confirmed"
// until the owner chooses the saved file and it matches.
const save = (copy = false) => run("Encrypting…", async (live) => {
  const held = holdsPassphrase(st.vault, st.pass);
  if (held) throw new cv.CvError("refused", held);
  const version = st.version, vault = { ...st.vault, updated: today() };
  const text = await cv.sealFile(cv.VAULT, vault, st.pass), mark = await cv.fingerprint(text);
  const name = `MoneySpace-credential-vault-${today()}.json`;
  let handle = copy ? null : st.handle, written = false;
  if (!copy && window.showSaveFilePicker) {
    try {
      if (!live()) return null;
      handle ??= await window.showSaveFilePicker({ suggestedName: name, types: [{ description: "Encrypted vault", accept: { "application/json": [".json"] } }] });
      if (!live()) return null;
      const w = await handle.createWritable();
      if (!live()) { await w.abort().catch(() => {}); return null; }
      await w.write(text); await w.close();
      if ((await (await handle.getFile()).text()) !== text) throw new cv.CvError("verify", "The file on disk does not match what was written. Save again, or save a copy.");
      written = true;
    } catch (e) { if (e instanceof cv.CvError) throw e; if (e?.name === "AbortError") return () => say("Not saved."); handle = null; }
  }
  return () => {
    if (!written) download(text, name);
    if (written) { st.handle = handle; st.saved = mark; st.unconfirmed = null; if (st.version === version) st.dirty = false; say(`Saved to ${handle.name} and read back. File mark ${mark}.`); return; }
    if (copy) { say(`A backup copy named ${name} was handed to the browser. This page cannot see whether the browser saved it. Check your downloads folder. File mark ${mark}.`); return; }
    st.handle = null; st.unconfirmed = { mark, version, name };
    say(`An encrypted file named ${name} was handed to the browser. This page cannot see whether it was saved. Confirm it below.`);
  };
});

const confirmSaved = (file) => run("Checking the file…", async () => {
  const mark = await cv.fingerprint(await readText(file)), want = st.unconfirmed;
  return () => {
    if (!want || mark !== want.mark) { say("", "That is not the file that was just made. Choose the newest file, or save again."); return; }
    st.saved = mark; st.unconfirmed = null;
    if (st.version === want.version) st.dirty = false;
    say(st.dirty ? `That file is on disk (mark ${mark}), but the vault has changed since. Save again.` : `Confirmed on disk: ${file.name}, file mark ${mark}.`);
  };
});

// ---- Start screen --------------------------------------------------------------

function passInput(id, label, more = {}) {
  return h("label", { class: "field" }, h("span", {}, label), h("input", { id, type: "password", autocomplete: "off", spellcheck: false, autocapitalize: "off", ...more }));
}

function startScreen() {
  const openForm = h("form", { class: "card", onsubmit: (e) => {
    e.preventDefault();
    const file = document.getElementById("open-file")?.files?.[0], pass = val("open-pass");
    if (st.sealed) { const sealed = st.sealed; return unlockWith(async () => sealed, pass, { name: st.name, handle: st.handle, dirty: true }); }
    if (!file) { say("", "Choose the vault file first."); return draw(); }
    return unlockWith(() => readText(file), pass, { name: file.name });
  } },
    h("h2", {}, st.sealed ? "Unlock" : "Open a vault file"),
    st.sealed ? h("p", { class: "hint" }, "This page still holds your unsaved changes, encrypted.") : h("label", { class: "field" }, h("span", {}, "Vault file"), h("input", { id: "open-file", type: "file", accept: ".json,application/json" })),
    passInput("open-pass", "Passphrase", { autofocus: true }),
    h("button", { class: "primary", type: "submit" }, st.sealed ? "Unlock" : "Open"));
  const createForm = h("form", { class: "card", onsubmit: (e) => {
    e.preventDefault();
    const a = val("new-pass"), b = val("new-pass2");
    const problem = cv.passphraseProblem(a, cv.VAULT) || (a !== b ? "The two passphrases do not match." : "") || (!document.getElementById("new-ok")?.checked ? "Tick the box to confirm you have read the warning." : "");
    if (problem) { say("", problem); return draw(); }
    st = { ...fresh(), vault: cv.emptyVault(), pass: a, dirty: true };
    lastUse = Date.now();
    say("New vault made in this page. It is not on disk until you save it."); draw();
  } },
    h("h2", {}, "Make a new vault"),
    h("p", { class: "hint" }, "Use a passphrase of 16 or more characters that you use nowhere else: not your MoneySpace Vault passphrase, not a Google or bank password. It is never stored. If it is forgotten, the vault cannot be opened by anyone."),
    passInput("new-pass", "New passphrase"), passInput("new-pass2", "The same passphrase again"),
    h("p", { class: "warn" }, WARN),
    h("label", { class: "check" }, h("input", { id: "new-ok", type: "checkbox" }), h("span", {}, "I have read this and choose to store credentials here.")),
    h("button", { type: "submit" }, "Make the vault"));
  return [openForm, st.sealed ? h("div", { class: "card" }, h("button", { onclick: () => { if (window.confirm("Discard the unsaved changes held in this page?")) { st = fresh(); draw(); } } }, "Discard unsaved changes")) : createForm, about()];
}

function about() {
  return h("details", { class: "card" }, h("summary", {}, "What this is, and its limits"),
    h("ul", {},
      h("li", {}, "This page is one file on your Mac. It loads nothing from the internet and its rules forbid it any network connection."),
      h("li", {}, "Your vault is a separate encrypted file that you save and keep. Nothing is stored in the browser, in Google Drive or in Google Sheets."),
      h("li", {}, "Keep a second copy of the vault file somewhere you control. There is no other way back from a lost file or a forgotten passphrase."),
      h("li", {}, "While the vault is open, software on this Mac that can read the browser (malware, a hostile browser extension, screen sharing or recording) can read what is shown. Open it in a browser window without extensions when you can."),
      h("li", {}, "Copied values stay on the clipboard, in clipboard history tools and on other devices that share your clipboard. This page cannot clear them."),
      h("li", {}, "One-time codes are not stored here. This is not certified or audited software and makes no promise of protection beyond what is described.")));
}

// ---- Records -------------------------------------------------------------------

function reveal(key) {
  clearTimeout(st.revealed.get(key));
  st.revealed.set(key, setTimeout(() => { st.revealed.delete(key); draw(); }, REVEAL_MS));
}
function hide(key) { clearTimeout(st.revealed.get(key)); st.revealed.delete(key); }

function fieldRow(rec, f, where = "v") {
  const key = `${where}|${rec.id}|${f.key}`, shown = st.revealed.has(key), editing = st.edit === key;
  if (editing) {
    return h("form", { class: "row edit", onsubmit: (e) => {
      e.preventDefault();
      const name = val("e-key"), value = val("e-val"), cls = val("e-class");
      try {
        change(cv.editRecord(st.vault, rec.id, (r) => { const t = r.fields.find((x) => x.key === f.key); t.key = name; t.value = value; t.class = cls; }, today()), "Changed. Not saved to disk yet.");
        st.edit = null;
      } catch (err) { st.error = err.message; }
      draw();
    } },
      h("input", { id: "e-key", value: f.key, "aria-label": "Field name", spellcheck: false }),
      h("input", { id: "e-val", type: "password", value: f.value, "aria-label": "Value", autocomplete: "off", spellcheck: false }),
      h("button", { type: "button", onclick: (e) => { const i = document.getElementById("e-val"); i.type = i.type === "password" ? "text" : "password"; e.target.textContent = i.type === "password" ? "Show" : "Hide"; } }, "Show"),
      h("select", { id: "e-class", "aria-label": "Kind of value" }, Object.entries(CLASS).filter(([c]) => c !== "reference" || cv.canBeReference(f.key, f.value)).map(([c, t]) => h("option", { value: c, selected: c === f.class }, t))),
      h("button", { class: "primary", type: "submit" }, "Keep"), h("button", { type: "button", onclick: () => { st.edit = null; draw(); } }, "Cancel"),
      h("button", { type: "button", class: "danger", onclick: () => { if (!window.confirm(`Remove “${f.key}” from this record?`)) return; change(cv.editRecord(st.vault, rec.id, (r) => { r.fields = r.fields.filter((x) => x.key !== f.key); }, today()), "Field removed. Not saved to disk yet."); st.edit = null; draw(); } }, "Remove"));
  }
  return h("div", { class: "row" },
    h("span", { class: "k" }, f.key), h("span", { class: `tag ${f.class}` }, CLASS[f.class]),
    h("span", { class: `v${shown ? " shown" : ""}` }, shown ? f.value : dots(f.value)),
    h("button", { onclick: () => { shown ? hide(key) : reveal(key); arm(); draw(); } }, shown ? "Hide" : "Reveal"),
    where === "v" && h("button", { onclick: async () => { try { await navigator.clipboard.writeText(f.value); say("Copied. The clipboard keeps it until something else is copied; this page cannot clear it."); } catch { say("", "The browser did not allow copying. Reveal the value instead."); } arm(); draw(); } }, "Copy"),
    where === "v" && h("button", { onclick: () => { st.edit = key; arm(); draw(); } }, "Edit"));
}

function recordBlock(rec) {
  const count = (c) => rec.fields.filter((f) => f.class === c).length;
  return h("details", { class: "rec", open: st.open.has(rec.id), ontoggle: (e) => { e.target.open ? st.open.add(rec.id) : st.open.delete(rec.id); } },
    h("summary", {}, h("strong", {}, rec.label || rec.id), h("span", { class: "muted" }, [rec.type, rec.country, rec.owner].filter(Boolean).join(" · ")), h("span", { class: "muted" }, `${count("secret")} secret, ${count("reference")} reference, ${count("unclassified")} not classified`)),
    rec.fields.map((f) => fieldRow(rec, f)),
    h("div", { class: "acts" },
      h("button", { onclick: () => { let n = 1; while (rec.fields.some((f) => f.key === `New field ${n}`)) n += 1; const name = `New field ${n}`; change(cv.editRecord(st.vault, rec.id, (r) => { r.fields.push({ key: name, value: "", class: "unclassified" }); }, today()), "Field added. Name it and type its value."); st.edit = `v|${rec.id}|${name}`; draw(); } }, "Add a field"),
      h("button", { class: "danger", onclick: () => { if (!window.confirm(`Delete “${rec.label || rec.id}” and its ${rec.fields.length} fields from this vault?`)) return; change({ ...st.vault, records: st.vault.records.filter((r) => r.id !== rec.id), updated: today() }, "Record deleted. Not saved to disk yet. The last saved file still holds it."); draw(); } }, "Delete record")));
}

function recordsTab() {
  const q = st.query.trim().toLowerCase();
  // Search reads names only: institution, record name, kind, owner. Never a value.
  const list = st.vault.records.filter((r) => !q || [r.institution, r.label, r.type, r.owner, r.country].join(" ").toLowerCase().includes(q));
  const groups = new Map();
  for (const r of list) groups.set(r.institution || "No institution", [...(groups.get(r.institution || "No institution") ?? []), r]);
  return [
    h("div", { class: "bar" }, h("input", { id: "q", type: "search", placeholder: "Search names", value: st.query, "aria-label": "Search by institution or record name", oninput: (e) => { st.query = e.target.value; arm(); draw("q"); } }),
      h("button", { onclick: () => { st.tab = "paste"; draw(); } }, "Add a record")),
    st.vault.records.length === 0 && h("p", { class: "hint" }, "No records yet. Import an archive, or add a record by pasting or typing its details."),
    [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, recs]) => h("section", { class: "group" }, h("h3", {}, name), recs.map(recordBlock))),
    st.vault.notes.length > 0 && h("details", { class: "card" }, h("summary", {}, `Notes kept from imports (${st.vault.notes.length})`), st.vault.notes.map((n) => h("p", {}, h("strong", {}, `${n.label}: `), n.text))),
  ];
}

// ---- Import an archive ---------------------------------------------------------

function importTab() {
  const inc = st.incoming;
  const pick = h("form", { class: "card", onsubmit: (e) => {
    e.preventDefault();
    const file = document.getElementById("imp-file")?.files?.[0], pass = val("imp-pass");
    if (!file) { say("", "Choose the archive file first."); return draw(); }
    run("Opening the archive…", async () => {
      const text = await readText(file);
      if (cv.fileFormat(text) !== cv.ARCHIVE) throw new cv.CvError("format", "That file is not a MoneySpace private archive.");
      const source = await cv.fingerprint(text), split = cv.splitArchive(await cv.openFile(text, pass, cv.ARCHIVE), source);
      return () => {
        if (!st.vault) return;
        st.incoming = { ...split, source, name: file.name, choices: {} };
        say(`Archive opened in this page only: ${split.records.length} records. Nothing has been added yet.`);
      };
    });
  } },
    h("h2", {}, "Import an archive"),
    h("p", { class: "hint" }, "The archive is opened here, in this page's memory. Its passphrase is used once and not kept."),
    h("label", { class: "field" }, h("span", {}, "Archive file"), h("input", { id: "imp-file", type: "file", accept: ".json,application/json" })),
    passInput("imp-pass", "Archive passphrase"), h("button", { class: "primary", type: "submit" }, "Open and preview"));
  if (!inc) return [pick, importLog()];
  const plan = cv.planImport(st.vault, inc.records);
  const tally = (s) => plan.filter((p) => p.state === s).length;
  return [
    h("div", { class: "card" },
      h("h2", {}, `Preview: ${inc.name}`),
      h("p", {}, `${inc.records.length} records in ${new Set(inc.records.map((r) => r.institution)).size} institutions. ${tally("new")} new, ${tally("same")} already here unchanged, ${tally("differs")} different from the stored record.`),
      inc.excluded.length > 0 && h("div", { class: "warn" }, h("strong", {}, "One-time codes are not stored. Left out of the import:"), h("ul", {}, inc.excluded.map((x) => h("li", {}, `${x.institution} / ${x.id}: “${x.key}”`)))),
      inc.problems.length > 0 && h("div", { class: "warn" }, h("strong", {}, "Found where the format does not expect it, and kept:"), h("ul", {}, inc.problems.map((p) => h("li", {}, p)))),
      h("p", { class: "hint" }, "Reference fields can later go to MoneySpace in a separate file. Secret and not-classified fields never leave this vault. Free-text notes are never assumed safe.")),
    inc.records.map((rec, i) => h("details", { class: "rec" },
      h("summary", {}, h("strong", {}, `${rec.institution} / ${rec.label || rec.id}`), h("span", { class: "muted" }, [rec.type, rec.country, rec.owner].filter(Boolean).join(" · ")),
        h("span", { class: `tag ${plan[i].state}` }, { new: "New", same: "Already here", differs: "Differs" }[plan[i].state])),
      plan[i].state === "differs" && h("label", { class: "field" }, h("span", {}, "A record with this identifier is stored with other contents"),
        h("select", { onchange: (e) => { inc.choices[rec.id] = e.target.value; arm(); } }, [["keep", "Keep the stored record, skip this one"], ["both", "Keep both"], ["replace", "Replace the stored record"]].map(([v, t]) => h("option", { value: v, selected: (inc.choices[rec.id] ?? "keep") === v }, t)))),
      rec.fields.map((f) => fieldRow(rec, f, "i")))),
    h("div", { class: "card acts" },
      h("button", { class: "primary", onclick: () => run("Adding…", async () => {
        const { vault, done } = cv.applyImport(st.vault, inc.records, inc.choices, { source: inc.source, date: today(), notes: inc.notes });
        // Checked before anything is kept: every incoming field is present with its exact value.
        const want = new Map(vault.records.map((r) => [r.id, r]));
        for (const [i, r] of inc.records.entries()) { const p = plan[i]; if (p.state === "differs" && (inc.choices[r.id] ?? "keep") !== "replace") continue; if (JSON.stringify(want.get(r.id)?.fields) !== JSON.stringify(r.fields)) throw new cv.CvError("verify", `“${r.id}” did not read back as previewed. Nothing was added.`); }
        return () => { if (change(vault, `Added ${done.added}, replaced ${done.replaced}, kept both for ${done.both}, left ${done.same + done.kept} as they were. Save the vault now. Keep the archive file until the vault is saved and, if you make one, the reference file has been imported in MoneySpace.`)) { st.incoming = null; st.tab = "records"; } };
      }) }, "Add to this vault"),
      h("button", { onclick: () => { st.incoming = null; say("Import cancelled. Nothing was added."); draw(); } }, "Cancel")),
  ];
}

function importLog() {
  const list = st.vault.imports;
  return list.length > 0 && h("div", { class: "card" }, h("h2", {}, "Imports so far"),
    h("ul", {}, list.map((m) => h("li", {}, `${m.date || "Undated"}: archive mark ${m.source || "none"}: added ${m.added}, replaced ${m.replaced}, kept both ${m.both}, unchanged ${m.same + m.kept}.`))),
    h("p", { class: "hint" }, "Running the same import again is safe: records already here unchanged are left alone."));
}

// ---- Paste or type a record ----------------------------------------------------

function pasteTab() {
  const p = st.paste;
  const form = h("form", { class: "card", onsubmit: (e) => {
    e.preventDefault();
    const meta = { institution: val("p-inst"), label: val("p-label"), type: val("p-type"), country: val("p-country"), owner: val("p-owner") };
    if (!meta.institution.trim() && !meta.label.trim()) { say("", "Give the record an institution or a name."); return draw(); }
    st.paste = { ...meta, ...cv.parsePaste(val("p-text")) };
    say("Read in this page only. Check the fields, then add the record."); draw();
  } },
    h("h2", {}, "Add a record"),
    h("p", { class: "hint" }, "One detail per line, as “name: value”. Text copied from a card or letter with your Mac's or phone's Live Text can be pasted here. Nothing is sent anywhere."),
    h("div", { class: "grid" },
      h("label", { class: "field" }, h("span", {}, "Institution"), h("input", { id: "p-inst", value: p?.institution ?? "" })),
      h("label", { class: "field" }, h("span", {}, "Record name"), h("input", { id: "p-label", value: p?.label ?? "" })),
      h("label", { class: "field" }, h("span", {}, "Kind"), h("select", { id: "p-type" }, ["bank", "card", "login", "investment", "loan", "insurance", "other"].map((t) => h("option", { value: t, selected: (p?.type ?? "bank") === t }, t)))),
      h("label", { class: "field" }, h("span", {}, "Country"), h("select", { id: "p-country" }, [["", "Not set"], ["US", "United States"], ["IN", "India"]].map(([v, t]) => h("option", { value: v, selected: (p?.country ?? "") === v }, t)))),
      h("label", { class: "field" }, h("span", {}, "Owner"), h("input", { id: "p-owner", value: p?.owner ?? "" }))),
    h("label", { class: "field" }, h("span", {}, "Details"), h("textarea", { id: "p-text", class: "masked", rows: 7, spellcheck: false, autocomplete: "off", placeholder: "Account number: …" })),
    h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => document.getElementById("p-text").classList.toggle("masked", !e.target.checked) }), h("span", {}, "Show what I type")),
    h("p", { class: "warn" }, WARN),
    h("button", { class: "primary", type: "submit" }, "Read the details"));
  if (!p) return [form];
  const rec = { id: "(new)", ...p };
  return [form, h("div", { class: "card" },
    h("h2", {}, `${p.fields.length} field${p.fields.length === 1 ? "" : "s"} read`),
    p.excluded.length > 0 && h("div", { class: "warn" }, `One-time codes are not stored. Left out: ${p.excluded.join(", ")}.`),
    p.unread.length > 0 && h("div", { class: "warn" }, h("strong", {}, `${p.unread.length} line${p.unread.length === 1 ? " was" : "s were"} not understood and will not be added. Fix and read again, or add after as fields:`), h("ul", {}, p.unread.map((l) => h("li", {}, `Line of ${l.length} characters starting “${l.slice(0, 12)}…”`)))),
    p.fields.map((f) => fieldRow(rec, f, "p")),
    h("div", { class: "acts" }, h("button", { class: "primary", onclick: () => {
      const ids = new Set(st.vault.records.map((r) => r.id)); const base = `${p.institution || "record"}/${p.label || "new"}`; let id = base;
      for (let n = 2; ids.has(id); n += 1) id = `${base}~${n}`;
      change({ ...st.vault, updated: today(), records: [...st.vault.records, { id, institution: p.institution, country: p.country, owner: p.owner, type: p.type, label: p.label, source: "typed", fields: p.fields }] }, "Record added. Not saved to disk yet.");
      st.paste = null; st.tab = "records"; st.open.add(id); draw();
    } }, "Add this record"), h("button", { onclick: () => { st.paste = null; say("Nothing was added."); draw(); } }, "Discard")))];
}

// ---- Reference file for MoneySpace ----------------------------------------------

function referenceTab() {
  const made = st.vault.records.map((r) => ({ r, ...cv.referenceItem(r) }));
  return [h("form", { class: "card", onsubmit: (e) => {
    e.preventDefault();
    const a = val("r-pass"), b = val("r-pass2");
    const problem = cv.passphraseProblem(a, cv.BUNDLE) || (a !== b ? "The two passphrases do not match." : "") || (a === st.pass ? "Use a different passphrase from this vault's. The reference file leaves this Mac." : "");
    if (problem) { say("", problem); return draw(); }
    run("Encrypting…", async () => {
      const text = await cv.sealFile(cv.BUNDLE, cv.referenceBundle(st.vault, today()), a), mark = await cv.fingerprint(text);
      const name = `MoneySpace-reference-${today()}.json`;
      // The file is handed over only here, which runs only if the vault was not locked meanwhile.
      return () => { download(text, name); change({ ...st.vault, imports: st.vault.imports.map((m, i, all) => (i === all.length - 1 ? { ...m, referenceFile: mark } : m)) }, `A reference file named ${name} (mark ${mark}) was handed to the browser. This page cannot see whether it was saved: check your downloads folder. In MoneySpace, open the Vault and choose “Import a reference file”. Delete the file after MoneySpace confirms the import.`); };
    });
  } },
    h("h2", {}, "Make a reference file for MoneySpace"),
    h("p", { class: "hint" }, "Only fields marked Reference go into this file. Secrets and not-classified fields stay here. The file is encrypted with a passphrase you choose now and type once more in MoneySpace."),
    h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Record"), h("th", {}, "Goes to MoneySpace"), h("th", {}, "Stays here"))),
      h("tbody", {}, made.map((m) => h("tr", {}, h("td", {}, `${m.r.institution} / ${m.r.label || m.r.id}`), h("td", {}, [...Object.keys(m.item.fields), ...m.item.custom.map((c) => c.label)].join(", ") || "Nothing"), h("td", {}, `${m.left} field${m.left === 1 ? "" : "s"}${m.problems.length ? `. ${m.problems.join(" ")}` : ""}`))))),
    passInput("r-pass", "Passphrase for the reference file (14 or more characters)"), passInput("r-pass2", "The same passphrase again"),
    h("button", { class: "primary", type: "submit", disabled: made.length === 0 }, "Make the file"))];
}

// ---- Frame ---------------------------------------------------------------------

function draw(keepFocus = "") {
  const at = keepFocus && document.getElementById(keepFocus)?.selectionStart;
  // Opened from disk only. Any web address, a local server included, is refused.
  const blocked = location.protocol !== "file:";
  const kids = [h("header", {}, h("h1", {}, "MoneySpace credential vault"), h("p", { class: "muted" }, "Offline. One file. No network."))];
  if (blocked) kids.push(h("p", { class: "warn" }, "This page is meant to be opened from a file on your own computer, not from a website. It will not open a vault here. Download the file and open it from disk."));
  else if (!window.crypto?.subtle) kids.push(h("p", { class: "warn" }, "This browser does not offer encryption to a page opened from disk. Open the file in Chrome or Safari."));
  else {
    if (locking) { root.replaceChildren(h("p", { class: "note", role: "status" }, "Locking…")); return; }
    if (st.busy) kids.push(h("p", { class: "note", role: "status" }, st.busy));
    if (st.error) kids.push(h("p", { class: "warn", role: "alert" }, st.error));
    if (st.note) kids.push(h("p", { class: "note", role: "status" }, st.note));
    if (!st.vault) kids.push(...startScreen());
    else {
      const tabs = [["records", "Records"], ["import", "Import an archive"], ["paste", "Add a record"], ["reference", "Reference file"]];
      kids.push(h("div", { class: "bar top" },
        h("span", { class: st.dirty ? "tag differs" : "tag same" }, st.unconfirmed ? "Not confirmed on disk" : st.dirty ? "Unsaved changes" : "Saved"),
        h("button", { class: "primary", onclick: () => save() }, "Save"), h("button", { onclick: () => save(true) }, "Save a backup copy"), h("button", { onclick: () => lock("Locked.") }, "Lock")),
        st.unconfirmed && h("div", { class: "card" }, h("h2", {}, "Confirm the saved file"), h("p", { class: "hint" }, `Choose ${st.unconfirmed.name} where the browser saved it. The page compares it with what it made. Until then the vault is treated as not saved.`),
          h("input", { id: "confirm-file", type: "file", accept: ".json,application/json", "aria-label": "The saved vault file", onchange: (e) => { const f = e.target.files?.[0]; if (f) confirmSaved(f); } })),
        h("nav", { class: "tabs" }, tabs.map(([id, t]) => h("button", { class: st.tab === id ? "on" : "", "aria-current": st.tab === id ? "page" : null, onclick: () => { st.tab = id; st.edit = null; arm(); draw(); } }, t))),
        ...[].concat({ records: recordsTab, import: importTab, paste: pasteTab, reference: referenceTab }[st.tab]()).filter(Boolean), about());
    }
  }
  root.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  if (keepFocus) { const el = document.getElementById(keepFocus); el?.focus(); if (at != null) el?.setSelectionRange?.(at, at); }
}

document.addEventListener("visibilitychange", () => { if (document.hidden) lock("Locked because the window was hidden."); else arm(); });
window.addEventListener("pagehide", () => lock("Locked."));
window.addEventListener("focus", () => arm());
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, arm, { passive: true });
window.addEventListener("beforeunload", (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ""; } });
draw();
