// Vault: full account and card details, encrypted in the browser.
//
// This page only draws what the vault's state holds. Nothing confidential
// is placed in the page unless the vault is open, and even then each value
// is drawn as dots until its own Reveal is pressed.

import { avatar, esc, icon, panel } from "../html.mjs";
import { planBundle } from "../../vaultimport.mjs";
import { CATALOG, COUNTRIES, CUSTOM_TYPES, KINDS, fieldLabel, isMasked, kindLabel, safeLink, searchText, sectionsFor } from "../../vaultrecords.mjs";
import { MIN_PASSPHRASE } from "../../vaultcrypto.mjs";
import { accountKind, accountTitle } from "../../accountnames.mjs";

const DOTS = "••••••••";
// The key an account's item is stored under: its stable ID, else its name.
export const accountKey = (a) => `a:${a.id || a.name}`;

const secret = (id, label, { hint = "", auto = "off" } = {}) => `<label class="field block"><span>${label}</span><input id="${id}" type="password" data-hold="1" autocomplete="${auto}" autocapitalize="off" autocorrect="off" spellcheck="false">${hint ? `<span class="meta">${hint}</span>` : ""}</label>`;
// A failed step says what happened. When Google's window was closed, the
// step can be carried on from here without typing everything again.
const alertBox = (ui) => `${ui.error ? `<div class="alert bad vault-alert" role="alert"><div><strong>${esc(ui.error.title)}</strong><p>${esc(ui.error.text)}</p></div>${ui.error.retry ? `<span class="vault-buttons"><button type="button" class="btn primary" data-action="vault-retry">Continue with Google</button><button type="button" class="btn quiet" data-action="vault-cancel">Start over</button></span>` : ""}</div>` : ""}<p class="hint vault-note" id="vault-note" role="status">${esc(ui.notice ?? "")}</p>`;
const accountLine = (v) => (v.account ? `<p class="vault-account"><span class="meta">Google account</span> <strong>${esc(v.account)}</strong></p>` : "");

// A passphrase field with its own Show and Hide control.
const peekField = (id, label, extra = "") => `<div class="field block pass-field"><label for="${id}">${label}</label>
  <div class="pass-wrap"><input id="${id}" type="password" data-hold="1" data-input="vault-setup" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"><button type="button" class="btn quiet" data-action="vault-peek" data-for="${id}" aria-pressed="false" aria-label="Show ${label.toLowerCase()}">Show</button></div>${extra}</div>`;

const RISK = `<ul class="plain">
  <li>Everything is encrypted on this device with your passphrase before it is stored. The file in your Drive holds only scrambled text.</li>
  <li>A forgotten passphrase cannot be recovered by anyone. Without it the vault cannot be read. Keep a written copy somewhere safe.</li>
  <li>This vault is for reference details. Card security codes, PINs, one-time codes, passwords and recovery codes are not kept here and are refused if entered.</li>
</ul>`;

const restoreForm = `<form data-submit="vault-restore" class="vault-form">
    <label class="field block"><span>Backup file</span><input id="vault-file" type="file" accept=".json,application/json"></label>
    ${secret("vault-restore-pass", "Passphrase the backup was made with")}
    <p class="hint">The backup replaces what is stored now. It is only written once it opens with this passphrase.</p>
    <div class="actions"><button type="submit" class="btn">Restore backup</button></div>
  </form>`;
// A reference file from the offline credential vault. The preview shows
// names and counts only; no value from the file is drawn before it is saved.
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const STATE_TEXT = { new: "New", same: "Already stored, identical", differs: "Stored with other details", likely: "Looks like a stored record", refused: "Cannot be stored" };
function referenceImport(v) {
  const inc = v.ui.incoming, busy = v.busy || v.ui.working;
  if (!inc) return `<details class="vault-more" data-keep="vault-ref"><summary>Import a reference file</summary>
    <form data-submit="vault-ref-open" class="vault-form">
      <p class="hint">A reference file is made by the offline credential vault from your archive. It holds account and card details only, never passwords or PINs.</p>
      <label class="field block"><span>Reference file</span><input id="vault-ref-file" type="file" accept=".json,application/json"></label>
      ${secret("vault-ref-pass", "Passphrase the reference file was made with")}
      <div class="actions"><button type="submit" class="btn"${busy ? " disabled" : ""}>Open and preview</button></div>
    </form></details>`;
  const plan = planBundle(v.items, inc.items), count = (s) => plan.filter((p) => p.state === s).length;
  const pick = (p, options, chosen) => `<span class="seg" role="group" aria-label="What to do with ${esc(p.label || p.id)}">${options.map(([value, text]) => `<button type="button" data-action="vault-ref-choice" data-id="${esc(p.id)}" data-value="${value}" aria-pressed="${chosen === value}">${text}</button>`).join("")}</span>`;
  const row = (p) => `<li class="ref-row"><span class="ref-main"><strong>${esc(p.institution ? `${p.institution} · ` : "")}${esc(p.label || p.id)}</strong><span class="meta">${esc(kindLabel(p.kind))} · ${plural(p.details, "detail")}</span></span>
    <span class="ref-state ref-${p.state}">${STATE_TEXT[p.state]}${p.match && p.state !== "same" ? `: ${esc(p.match)}` : ""}</span>
    ${p.state === "differs" ? pick(p, [["keep", "Keep stored"], ["both", "Keep both"], ["replace", "Replace"]], inc.choices[p.id] ?? "keep") : ""}${p.state === "likely" ? pick(p, [["skip", "Skip"], ["add", "Add anyway"]], inc.choices[p.id] ?? "skip") : ""}
    ${p.why ? `<span class="hint">${esc(p.why)}</span>` : ""}</li>`;
  const toSave = plan.filter((p) => p.state === "new" || (p.state === "differs" && ["replace", "both"].includes(inc.choices[p.id])) || (p.state === "likely" && inc.choices[p.id] === "add")).length;
  return `<div class="vault-ref" id="vault-ref-preview"><h3>Import preview: ${esc(inc.name)}</h3>
    <p>${plural(plan.length, "record")} in the file: ${count("new")} new, ${count("same")} already stored, ${count("differs")} stored with other details, ${count("likely")} that look like a stored record${count("refused") ? `, ${count("refused")} that cannot be stored` : ""}.</p>
    <p class="hint">Nothing stored is replaced unless you choose Replace for that record. Records already stored and identical are skipped.</p>
    <ul class="ref-list">${plan.map(row).join("")}</ul>
    <div class="actions"><button type="button" class="btn primary" data-action="vault-ref-apply"${busy ? " disabled" : ""}>${toSave ? `Import ${plural(toSave, "record")}` : "Finish without importing"}</button><button type="button" class="btn quiet" data-action="vault-ref-cancel">Cancel</button></div></div>`;
}

const restoreBlock = (open) => `<details class="vault-more" data-keep="vault-restore"${open ? " open" : ""}><summary>Restore from an encrypted backup file</summary>${restoreForm}</details>`;

// Three ways in, one shown at a time.
const FLOWS = [["create", "Create a new vault", "Set up your private encrypted storage"], ["find", "Already have a vault?", "Find your vault from another device"], ["restore", "Restore a backup", "Recover from an encrypted backup file"]];

function setup(v) {
  const flows = FLOWS.filter(([key]) => !(v.sample && key === "find"));
  const flow = flows.some(([key]) => key === v.ui.flow) ? v.ui.flow : "create";
  const busy = v.busy || v.ui.working;
  const options = `<div class="vault-options" role="group" aria-label="Vault options">${flows.map(([key, title, text]) => `<button type="button" class="vault-option" data-action="vault-flow" data-value="${key}" aria-pressed="${key === flow}"><strong>${title}</strong><span class="meta">${text}</span></button>`).join("")}</div>`;
  const create = `<form data-submit="vault-create" class="vault-form" novalidate>
      ${peekField("vault-new", "Choose a passphrase", `<div class="pass-meter"><progress id="vault-meter" max="${MIN_PASSPHRASE}" value="0" aria-hidden="true"></progress><span id="vault-count" class="num meta">0/${MIN_PASSPHRASE}</span></div>
        <p id="vault-len" class="pass-msg" role="status">${MIN_PASSPHRASE} more characters needed.</p>
        <p class="hint">Four or five unrelated words work well. Reaching the minimum length does not by itself make a passphrase strong.</p>`)}
      ${peekField("vault-new2", "Confirm passphrase", '<p id="vault-match" class="pass-msg" role="status"></p>')}
      <label class="check"><input id="vault-ack" type="checkbox" data-input="vault-setup"><span>I understand that my passphrase cannot be recovered if forgotten, and the vault would be lost.</span></label>
      <div class="actions"><button id="vault-create-btn" type="submit" class="btn primary" disabled>${busy ? "Working" : "Create encrypted vault"}</button></div>
      <p class="hint">Never store card security codes, PINs or passwords here.${v.sample ? "" : " Google will ask for permission to see and edit only the files MoneySpace itself creates in your Drive."}</p>
    </form>`;
  const find = `<p class="hint">MoneySpace looks for the vault file it created in this Google account's Drive. Choose the Google account you used when you set the vault up.</p>
      <div class="actions"><button type="button" class="btn primary" data-action="vault-find"${busy ? " disabled" : ""}>${busy ? "Looking" : "Find my vault"}</button></div>`;
  return `<section class="panel vault vault-setup"><header class="vault-title"><span class="vault-badge">${icon("vault")}</span><div><h2>Secure Vault</h2><p class="meta">${v.sample ? "Demonstration. Nothing is saved; use invented details." : "Private. Encrypted. Only you can open it."}</p></div></header>
    ${options}
    ${alertBox(v.ui)}${accountLine(v)}
    <div class="vault-flow" data-flow="${flow}">${flow === "create" ? create : flow === "find" ? find : restoreForm}</div>
    <ul class="vault-points"><li>Encrypted on your device</li><li>${v.sample ? "Kept in this tab only" : "Stored privately in your Google Drive"}</li></ul>
    <details class="vault-more" data-keep="vault-how"><summary>How the vault is protected</summary>${RISK}${v.sample ? "" : '<p class="hint">MoneySpace creates one encrypted file, vault.enc.json, in a MoneySpace folder in your Google Drive. Your finance data is not touched.</p>'}</details>
  </section>`;
}

function locked(v) {
  return `<section class="panel vault"><header class="panel-head"><h2>Vault locked</h2><span class="meta">Encrypted</span></header>
    <p class="vault-lede"><strong>Your details are encrypted.</strong> Enter your passphrase to read them on this device. It is not sent anywhere and not saved.</p>
    ${alertBox(v.ui)}${accountLine(v)}
    <form data-submit="vault-unlock" class="vault-form">
      ${secret("vault-pass", "Passphrase", { auto: "off" })}
      <div class="actions"><button type="submit" class="btn primary"${v.busy || v.ui.working ? " disabled" : ""}>${v.busy || v.ui.working ? "Unlocking" : "Unlock"}</button></div>
    </form>
    <div class="actions"><button type="button" class="btn quiet" data-action="vault-backup">Download encrypted backup</button>${v.sample ? "" : '<button type="button" class="btn quiet" data-action="vault-forget">Use a different vault</button>'}</div>
    ${restoreBlock(false)}
  </section>`;
}

// One stored value: dots until its own Reveal is pressed, unless it is a
// detail that is not confidential (a branch name, a card network).
function valueRow(ref, label, value, masked, ui, { notes = false, link = "" } = {}) {
  const shown = !masked || ui.reveal?.has(ref);
  return `<div class="vault-field"><span class="meta">${esc(label)}</span><span class="vault-value num${notes ? " notes" : ""}">${shown ? esc(value) : DOTS}</span>
    <span class="vault-buttons">${link ? `<a class="btn quiet" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open site</a>` : ""}${masked ? `<button type="button" class="btn quiet" data-action="vault-reveal" data-id="${esc(ref)}" aria-pressed="${shown ? "true" : "false"}">${shown ? "Hide" : "Reveal"}</button>` : ""}<button type="button" class="btn quiet" data-action="vault-copy" data-id="${esc(ref)}">Copy</button></span></div>`;
}

// Every stored detail of a record, in the order of its form, then the fields the user added.
function rowsOf(item, kind, ui) {
  const out = [];
  for (const [, keys] of sectionsFor({ ...item, kind })) for (const key of keys) {
    const value = item.fields[key];
    if (!value) continue;
    out.push(valueRow(`${item.id}|${key}`, fieldLabel(key).replace(/ \(.*/, ""), value, isMasked(key), ui, { notes: CATALOG[key]?.[3] === "multiline", link: key === "loginUrl" ? safeLink(value) : "" }));
  }
  for (const c of item.custom ?? []) if (c.value) out.push(valueRow(`${item.id}|c:${c.id}`, c.label, c.value, c.type !== "url", ui, { notes: c.type === "multiline", link: c.type === "url" ? safeLink(c.value) : "" }));
  return out.join("");
}

// A card drawn as a card. The number shows only while its own row is revealed.
function cardFace(item, inst, last4, ui) {
  if (!item.fields.card) return "";
  const open = (key) => ui.reveal?.has(`${item.id}|${key}`);
  return `<div class="vault-card" aria-hidden="true"><span class="vault-card-name">${esc(inst)}${item.fields.network ? `<span>${esc(item.fields.network)}</span>` : ""}</span>
    <span class="vault-card-num num">${open("card") ? esc(item.fields.card) : `•••• •••• •••• ${esc(last4 || "••••")}`}</span>
    <span class="vault-card-meta"><span>${esc(item.fields.cardholder ?? "")}</span><span class="num">${item.fields.expiry ? (open("expiry") ? esc(item.fields.expiry) : "••/••") : ""}</span></span></div>`;
}

const optionList = (pairs, chosen) => pairs.map(([value, label]) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`).join("");
const textInput = (id, field, label, value, extra = "") => `<label class="field block"><span>${label}</span><input id="${id}" type="text" data-input="vault-draft" data-field="${esc(field)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(value)}"${extra}></label>`;
// A confidential value stays hidden while it is typed, with its own Show.
const hiddenInput = (id, field, label, value, mode = "text") => `<div class="field block pass-field"><label for="${id}">${esc(label)}</label>
  <div class="pass-wrap"><input id="${id}" type="password" data-input="vault-draft" data-field="${esc(field)}" inputmode="${mode}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" value="${esc(value)}"><button type="button" class="btn quiet" data-action="vault-peek" data-for="${id}" aria-pressed="false" aria-label="Show ${esc(label.toLowerCase())}">Show</button></div></div>`;
const hiddenArea = (id, field, label, value) => `<div class="field block pass-field"><label for="${id}">${esc(label)}</label>
  <div class="pass-wrap"><textarea id="${id}" rows="3" class="masked" data-input="vault-draft" data-field="${esc(field)}" autocomplete="off" spellcheck="false">${esc(value)}</textarea><button type="button" class="btn quiet" data-action="vault-peek" data-for="${id}" aria-pressed="false" aria-label="Show ${esc(label.toLowerCase())}">Show</button></div></div>`;

function fieldInput(key, d) {
  const [label, , masked, mode] = CATALOG[key] ?? [key, 0, true, "text"], id = `vault-f-${key}`, value = d[key] ?? "";
  if (mode === "multiline") return masked ? hiddenArea(id, key, label, value) : `<label class="field block"><span>${esc(label)}</span><textarea id="${id}" rows="2" data-input="vault-draft" data-field="${esc(key)}" autocomplete="off" spellcheck="false">${esc(value)}</textarea></label>`;
  if (!masked) return textInput(id, key, esc(label), value, mode === "url" ? ' inputmode="url" placeholder="https://"' : "");
  return hiddenInput(id, key, label, value, mode === "numeric" ? "numeric" : mode === "email" ? "email" : mode === "tel" ? "tel" : "text");
}

// The form for one record: who and what it is, then its details in
// sections that open one at a time, then any fields the user adds.
function editor(rec, ui, lists) {
  const d = ui.draft ?? {}, linked = rec.linked;
  const kind = linked ? rec.kind : d["@kind"] || "bank";
  const held = Object.fromEntries(Object.entries(d).filter(([k, v]) => k !== "label" && k !== "custom" && !k.startsWith("@") && String(v ?? "") !== ""));
  const sections = sectionsFor({ kind, country: d["@country"] ?? "", fields: held });
  const datalist = (id, values) => `<datalist id="${id}">${values.map((x) => `<option value="${esc(x)}"></option>`).join("")}</datalist>`;
  const who = `${linked ? "" : `<label class="field block"><span>Kind of record</span><select id="vault-f-kind" data-input="vault-draft" data-field="@kind">${optionList(KINDS, kind)}</select></label>
      ${textInput("vault-f-institution", "@institution", "Institution", d["@institution"] ?? "", ' list="vault-institutions"')}${datalist("vault-institutions", lists.institutions)}
      ${textInput("vault-f-label", "label", "Name for this record", d.label ?? "")}`}
    <div class="vault-pair"><label class="field block"><span>Country</span><select id="vault-f-country" data-input="vault-draft" data-field="@country">${optionList([["", "Not set"], ...COUNTRIES], d["@country"] ?? "")}</select></label>
      ${textInput("vault-f-owner", "@owner", "Whose it is", d["@owner"] ?? "", ' list="vault-owners" placeholder="Me"')}${datalist("vault-owners", lists.owners)}</div>`;
  const body = sections.map(([title, keys], i) => `<details class="vault-sec" data-keep="ve:${esc(title)}"${i === 0 || keys.some((k) => held[k]) ? " open" : ""}><summary>${esc(title)}</summary>${keys.map((k) => fieldInput(k, d)).join("")}</details>`).join("");
  const custom = (d.custom ?? []).map((c) => `<div class="vault-custom"><div class="vault-pair">${textInput(`vault-c-${esc(c.id)}-label`, `c:${c.id}:label`, "Field name", c.label)}
      <label class="field block"><span>Kind</span><select id="vault-c-${esc(c.id)}-type" data-input="vault-draft" data-field="c:${esc(c.id)}:type">${optionList(CUSTOM_TYPES, c.type)}</select></label></div>
      ${c.type === "multiline" ? hiddenArea(`vault-c-${c.id}-value`, `c:${c.id}:value`, "Value", c.value) : c.type === "url" ? textInput(`vault-c-${esc(c.id)}-value`, `c:${c.id}:value`, "Value", c.value, ' inputmode="url" placeholder="https://"') : hiddenInput(`vault-c-${c.id}-value`, `c:${c.id}:value`, c.type === "date" ? "Value (YYYY-MM-DD)" : "Value", c.value, c.type === "number" ? "decimal" : "text")}
      <button type="button" class="btn quiet" data-action="vault-custom-remove" data-cid="${esc(c.id)}">Remove field</button></div>`).join("");
  return `<form data-submit="vault-save" class="vault-form vault-edit" data-id="${esc(rec.item.id)}" novalidate>
    <strong>${esc(rec.title)}</strong>
    ${who}${body}
    <details class="vault-sec" data-keep="ve:added"${(d.custom ?? []).length ? " open" : ""}><summary>Fields you add</summary>${custom}<div class="actions"><button type="button" class="btn" data-action="vault-custom-add">Add a field</button></div></details>
    <p class="hint">Values are saved exactly as typed. Passwords, PINs, card security codes and recovery codes are not kept in this vault and are refused if entered.</p>
    <div class="actions"><button type="submit" class="btn primary"${ui.saving ? " disabled" : ""}>${ui.saving ? "Encrypting and saving" : "Encrypt and save"}</button><button type="button" class="btn" data-action="vault-cancel">Cancel</button></div>
  </form>`;
}

function itemBlock(rec, ui, lists) {
  const { item, title, sub, last4, linked, kind, inst } = rec;
  if (ui.editing === item.id) return `<li class="vault-item">${editor(rec, ui, lists)}</li>`;
  const rows = rowsOf(item, kind, ui);
  const asking = ui.confirm === item.id;
  const open = asking || [...(ui.reveal ?? [])].some((ref) => ref.startsWith(`${item.id}|`));
  return `<li class="vault-item" data-search="${esc(searchText({ ...item, kind, institution: inst }, `${title} ${sub}`))}"><details class="vault-rec" data-keep="vr:${esc(item.id)}"${open ? " open" : ""}>
    <summary class="vault-head"><span class="vault-main"><strong>${esc(title)}</strong><span class="meta">${esc(sub)}</span></span>
      <span class="vault-num num">${item.favorite ? '<span class="tag">Pinned</span> ' : ""}${last4 ? esc(last4) : rows ? "" : '<span class="meta">No details yet</span>'}</span></summary>
    <div class="vault-buttons vault-acts"><button type="button" class="btn" data-action="vault-edit" data-id="${esc(item.id)}">${rows ? "Edit" : "Add details"}</button>${rows ? `<button type="button" class="btn quiet" data-action="vault-fav" data-id="${esc(item.id)}" aria-pressed="${item.favorite ? "true" : "false"}">${item.favorite ? "Unpin" : "Pin to top"}</button>` : ""}${rows || !linked ? `<button type="button" class="btn quiet" data-action="vault-ask-delete" data-id="${esc(item.id)}">Delete</button>` : ""}</div>
    ${asking ? `<div class="alert warn" role="alert"><div><strong>Delete the stored details for ${esc(title)}?</strong><p>This cannot be undone except from a backup.</p></div><span class="vault-buttons"><button type="button" class="btn" data-action="vault-delete" data-id="${esc(item.id)}">Delete</button><button type="button" class="btn quiet" data-action="vault-cancel">Keep</button></span></div>` : ""}
    ${kind === "card" ? cardFace(item, inst, last4, ui) : ""}
    ${rows ? `<div class="vault-fields">${rows}</div>` : '<p class="meta vault-none">No details stored yet</p>'}
  </details></li>`;
}

// The details were saved under an account name. If the account now carries
// another name, both are shown: the numbers may belong to the earlier one.
const savedFor = (item, a) => (item?.label && item.label !== a.name ? `${accountKind(a)} · saved when this account was named ${item.label}` : accountKind(a));
const TYPE_KIND = { bank: "bank", credit: "card", investment: "investment", loan: "loan" };
const countryName = (c) => COUNTRIES.find(([k]) => k === c)?.[1] ?? c;
const OTHER = "Other records";

function unlocked(v, model) {
  const ui = v.ui, filter = ui.filter ?? {};
  const byId = new Map(v.items.map((i) => [i.id, i]));
  const list = (model.accounts ?? []).filter((a) => !a.derived);
  const known = new Set(list.map(accountKey));
  const blank = (id, account) => ({ id, account, label: "", kind: "", institution: "", country: "", owner: "", favorite: false, fields: {}, custom: [] });
  const tail = (item) => `${item.owner ? ` · ${item.owner}` : ""}${item.country ? ` · ${countryName(item.country)}` : ""}`;
  // One list of records: the user's accounts, each with what is stored for
  // it, then the records added by hand. Both sit under their institution.
  const records = [
    ...list.map((a) => { const item = byId.get(accountKey(a)) ?? blank(accountKey(a), a.id || a.name); return { item, title: accountTitle(a), sub: `${savedFor(byId.get(accountKey(a)), a)}${tail(item)}`, last4: a.number, linked: true, kind: item.kind || TYPE_KIND[a.type] || "other", inst: a.institution || a.name }; }),
    ...v.items.filter((i) => !known.has(i.id)).map((item) => ({ item, title: item.label || kindLabel(item.kind), sub: `${item.kind ? kindLabel(item.kind) : "Added by you"}${tail(item)}`, last4: "", linked: false, kind: item.kind, inst: item.institution || OTHER })),
  ];
  const lists = { institutions: [...new Set(records.map((r) => r.inst).filter((x) => x !== OTHER))].sort(), owners: [...new Set(["Me", ...v.items.map((i) => i.owner).filter(Boolean)])] };
  const countries = COUNTRIES.filter(([c]) => v.items.some((i) => i.country === c)), owners = [...new Set(v.items.map((i) => i.owner).filter(Boolean))].sort(), pinned = v.items.some((i) => i.favorite);
  const passes = (r) => r.item.id === ui.editing || ((!filter.country || r.item.country === filter.country) && (!filter.owner || r.item.owner === filter.owner) && (!filter.pinned || r.item.favorite));
  const seg = (key, label, options) => `<div class="seg" role="group" aria-label="${label}">${options.map(([value, text]) => `<button type="button" data-action="vault-filter" data-key="${key}" data-value="${esc(value)}" aria-pressed="${(filter[key] ?? "") === value}">${esc(text)}</button>`).join("")}</div>`;
  const filters = [countries.length ? seg("country", "Country", [["", "All countries"], ...countries]) : "", owners.length ? seg("owner", "Owner", [["", "Everyone"], ...owners.map((o) => [o, o])]) : "", pinned ? seg("pinned", "Pinned", [["", "All records"], ["1", "Pinned"]]) : ""].filter(Boolean).join("");
  const groups = new Map();
  for (const r of records.filter(passes)) groups.set(r.inst, [...(groups.get(r.inst) ?? []), r]);
  const order = [...groups].sort((a, b) => (a[0] === OTHER) - (b[0] === OTHER) || a[0].localeCompare(b[0]));
  const body = order.map(([name, rows]) => {
    const sorted = [...rows].sort((a, b) => Number(b.item.favorite) - Number(a.item.favorite));
    const kinds = sorted.map((r) => kindLabel(r.kind)).filter((x, i, all) => all.indexOf(x) === i).join(", ");
    return `<section class="vault-group" data-search="${esc(sorted.map((r) => searchText({ ...r.item, kind: r.kind, institution: name }, `${r.title} ${r.sub}`)).join(" "))}"><h3>${avatar(name)}<span>${esc(name)}</span><span class="meta">${esc(kinds)}</span></h3>
    <ul class="vault-list">${sorted.map((r) => itemBlock(r, ui, lists)).join("")}</ul></section>`;
  }).join("");
  const adding = ui.editing === "new";
  const stored = v.items.filter((i) => Object.keys(i.fields).length || i.custom?.length).length;
  const filtered = Boolean(filter.country || filter.owner || filter.pinned);
  return `<section class="panel vault"><header class="panel-head"><h2>Vault</h2><span class="meta">Unlocked · ${stored} item${stored === 1 ? "" : "s"} stored${v.sample ? " · demonstration" : ""}</span></header>
    ${alertBox(ui)}${accountLine(v)}
    <div class="tx-tools vault-tools"><label class="field search"><span class="sr">Search the vault</span><input id="merchant-search" type="search" placeholder="Search institutions and records" data-input="search" autocomplete="off"></label>
      ${adding ? "" : '<button type="button" class="btn primary" data-action="vault-add">Add a record</button>'}<button type="button" class="btn" data-action="vault-lock">Lock now</button></div>
    ${filters ? `<div class="vault-filters">${filters}</div>` : ""}
    ${adding ? `<ul class="vault-list vault-new"><li class="vault-item">${editor({ item: { id: "new" }, title: "New record", linked: false, kind: "" }, ui, lists)}</li></ul>` : ""}
    ${body || `<p class="hint">${filtered ? "No record matches these filters." : "Nothing is stored yet. Add a record to begin."}</p>`}
    <p class="hint" id="search-empty" hidden>Nothing in the vault matches that search.</p>
    <p class="hint">Search looks at names only, never at stored values. Values stay hidden until you press Reveal, and hide again after 30 seconds. The vault locks after 5 minutes without use, when you leave this page and when you sign out.</p>
  </section>
  <section class="panel"><header class="panel-head"><h2>Backup and passphrase</h2></header>
    <div class="actions"><button type="button" class="btn" data-action="vault-backup">Download encrypted backup</button>${v.link ? `<a class="btn quiet" href="${esc(v.link)}" target="_blank" rel="noopener noreferrer">Show the encrypted file in Drive</a>` : ""}</div>
    <p class="hint">The backup file holds the same scrambled text as the file in your Drive. It is useless without your passphrase, and it is the way back if that file is deleted or damaged. Keep a copy outside Google Drive.</p>
    ${referenceImport(v)}
    ${restoreBlock(false)}
    <details class="vault-more" data-keep="vault-change"><summary>Change passphrase</summary>
      <form data-submit="vault-change" class="vault-form">
        ${peekField("vault-old", "Current passphrase")}
        ${peekField("vault-next", "New passphrase", `<div class="pass-meter"><progress id="vault-next-meter" max="${MIN_PASSPHRASE}" value="0" aria-hidden="true"></progress><span id="vault-next-count" class="num meta">0/${MIN_PASSPHRASE}</span></div>
          <p id="vault-next-len" class="pass-msg" role="status">${MIN_PASSPHRASE} more characters needed.</p>
          <p class="hint">Four or five unrelated words work well. Reaching the minimum length does not by itself make a passphrase strong.</p>`)}
        ${peekField("vault-next2", "Confirm new passphrase", '<p id="vault-next-match" class="pass-msg" role="status"></p>')}
        <p class="hint">Backups made before the change still need the old passphrase.</p>
        <div class="actions"><button id="vault-change-btn" type="submit" class="btn" disabled>Change passphrase</button></div>
      </form></details>
  </section>${panel("What to keep in mind", RISK)}`;
}

export function vault(ctx) {
  const v = ctx.vault;
  if (!v) return panel("Vault", '<p class="hint">The vault is not available.</p>');
  if (v.status === "open") return unlocked(v, ctx.model);
  // A vault known on this device is shown locked before it has been read.
  if (v.status === "locked" || (v.status === "idle" && v.known && !v.loading)) return locked(v);
  if (v.status === "idle" && v.loading) return `<section class="panel vault"><header class="panel-head"><h2>Vault</h2></header>${alertBox(v.ui)}<p class="hint">Looking for your encrypted vault.</p></section>`;
  return setup(v);
}
