// Vault: full account and card details, encrypted in the browser.
//
// This page only draws what the vault's state holds. Nothing confidential
// is placed in the page unless the vault is open, and even then each value
// is drawn as dots until its own Reveal is pressed.

import { avatar, esc, icon, panel } from "../html.mjs";
import { FIELDS } from "../../vault.mjs";
import { MIN_PASSPHRASE } from "../../vaultcrypto.mjs";
import { accountKind, accountTitle } from "../../accountnames.mjs";

const KIND = { bank: "Bank accounts", credit: "Credit cards", investment: "Investment accounts", loan: "Loans" };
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
  <li>Do not store card security codes, PINs, one-time codes, passwords or recovery codes here. There is no field for them.</li>
</ul>`;

const restoreForm = `<form data-submit="vault-restore" class="vault-form">
    <label class="field block"><span>Backup file</span><input id="vault-file" type="file" accept=".json,application/json"></label>
    ${secret("vault-restore-pass", "Passphrase the backup was made with")}
    <p class="hint">The backup replaces what is stored now. It is only written once it opens with this passphrase.</p>
    <div class="actions"><button type="submit" class="btn">Restore backup</button></div>
  </form>`;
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

function fieldRow(item, [key, label], ui) {
  const value = item.fields[key];
  if (!value) return "";
  const id = `${item.id}|${key}`, shown = ui.reveal?.has(id);
  return `<div class="vault-field"><span class="meta">${esc(label.replace(/ \(.*/, ""))}</span><span class="vault-value num${key === "notes" ? " notes" : ""}">${shown ? esc(value) : DOTS}</span>
    <span class="vault-buttons"><button type="button" class="btn quiet" data-action="vault-reveal" data-id="${esc(id)}" aria-pressed="${shown ? "true" : "false"}">${shown ? "Hide" : "Reveal"}</button><button type="button" class="btn quiet" data-action="vault-copy" data-id="${esc(id)}">Copy</button></span></div>`;
}

function editor(item, title, ui, custom) {
  const d = ui.draft ?? {};
  return `<form data-submit="vault-save" class="vault-form vault-edit" data-id="${esc(item.id)}">
    <strong>${esc(title)}</strong>
    ${custom ? `<label class="field block"><span>Name</span><input id="vault-f-label" type="text" data-input="vault-draft" data-field="label" maxlength="80" autocomplete="off" value="${esc(d.label ?? "")}"></label>` : ""}
    ${FIELDS.map(([key, label, max]) => key === "notes"
      ? `<label class="field block"><span>${label}</span><textarea id="vault-f-${key}" rows="3" data-input="vault-draft" data-field="${key}" maxlength="${max}" autocomplete="off" spellcheck="false">${esc(d[key] ?? "")}</textarea></label>`
      : `<label class="field block"><span>${label}</span><input id="vault-f-${key}" type="text" data-input="vault-draft" data-field="${key}" maxlength="${max}" inputmode="${key === "expiry" ? "text" : "numeric"}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(d[key] ?? "")}"></label>`).join("")}
    <p class="hint">Leave out the card's security code, PINs and passwords. Get the security code from the card or the issuer when you need it.</p>
    <div class="actions"><button type="submit" class="btn primary"${ui.saving ? " disabled" : ""}>${ui.saving ? "Encrypting and saving" : "Encrypt and save"}</button><button type="button" class="btn" data-action="vault-cancel">Cancel</button></div>
  </form>`;
}

function itemBlock(item, title, sub, last4, ui, custom) {
  if (ui.editing === item.id) return `<li class="vault-item">${editor(item, title, ui, custom)}</li>`;
  const rows = FIELDS.map((f) => fieldRow(item, f, ui)).join("");
  const asking = ui.confirm === item.id;
  return `<li class="vault-item" data-search="${esc(`${title} ${sub}`.toLowerCase())}">
    <div class="vault-head"><div class="vault-main"><strong>${esc(title)}</strong><span class="meta">${esc(sub)}</span></div>
      <div class="vault-num num">${last4 ? esc(last4) : ""}</div>
      <div class="vault-buttons"><button type="button" class="btn" data-action="vault-edit" data-id="${esc(item.id)}">${rows ? "Edit" : "Add details"}</button>${rows || custom ? `<button type="button" class="btn quiet" data-action="vault-ask-delete" data-id="${esc(item.id)}">Delete</button>` : ""}</div></div>
    ${asking ? `<div class="alert warn" role="alert"><div><strong>Delete the stored details for ${esc(title)}?</strong><p>This cannot be undone except from a backup.</p></div><span class="vault-buttons"><button type="button" class="btn" data-action="vault-delete" data-id="${esc(item.id)}">Delete</button><button type="button" class="btn quiet" data-action="vault-cancel">Keep</button></span></div>` : ""}
    ${rows ? `<div class="vault-fields">${rows}</div>` : '<p class="meta vault-none">No details stored yet</p>'}
  </li>`;
}

// The details were saved under an account name. If the account now carries
// another name, both are shown: the numbers may belong to the earlier one.
const savedFor = (item, a) => (item?.label && item.label !== a.name ? `${accountKind(a)} · saved when this account was named ${item.label}` : accountKind(a));

function unlocked(v, model) {
  const ui = v.ui;
  const byId = new Map(v.items.map((i) => [i.id, i]));
  const list = (model.accounts ?? []).filter((a) => !a.derived);
  const groups = new Map();
  for (const a of list) { const key = a.institution || a.name; groups.set(key, [...(groups.get(key) ?? []), a]); }
  const blank = (id, account) => ({ id, account, label: "", fields: {} });
  const body = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([name, rows]) => `<section class="vault-group"><h3>${avatar(name)}<span>${esc(name)}</span><span class="meta">${esc(rows.map((a) => KIND[a.type] ?? a.typeLabel).filter((x, i, all) => all.indexOf(x) === i).join(", "))}</span></h3>
    <ul class="vault-list">${rows.map((a) => itemBlock(byId.get(accountKey(a)) ?? blank(accountKey(a), a.id || a.name), accountTitle(a), savedFor(byId.get(accountKey(a)), a), a.number, ui, false)).join("")}</ul></section>`).join("");
  const known = new Set(list.map(accountKey));
  const extra = v.items.filter((i) => !known.has(i.id));
  const adding = ui.editing === "new";
  const stored = v.items.filter((i) => Object.keys(i.fields).length).length;
  return `<section class="panel vault"><header class="panel-head"><h2>Vault</h2><span class="meta">Unlocked · ${stored} item${stored === 1 ? "" : "s"} stored${v.sample ? " · demonstration" : ""}</span></header>
    ${alertBox(ui)}${accountLine(v)}
    <div class="tx-tools vault-tools"><label class="field search"><span class="sr">Search the vault</span><input id="merchant-search" type="search" placeholder="Search accounts and cards" data-input="search" autocomplete="off"></label>
      <button type="button" class="btn" data-action="vault-lock">Lock now</button></div>
    ${body}
    <section class="vault-group"><h3><span>Other items</span><span class="meta">Not tied to one of your accounts</span></h3>
      <ul class="vault-list">${extra.map((i) => itemBlock(i, i.label || "Unnamed item", "Added by you", "", ui, true)).join("")}${adding ? `<li class="vault-item">${editor({ id: "new" }, "New item", ui, true)}</li>` : ""}</ul>
      ${adding ? "" : '<div class="actions"><button type="button" class="btn" data-action="vault-add">Add an item</button></div>'}</section>
    <p class="hint" id="search-empty" hidden>Nothing in the vault matches that search.</p>
    <p class="hint">Values stay hidden until you press Reveal, and hide again after 30 seconds. The vault locks after 5 minutes without use, when you leave this page and when you sign out.</p>
  </section>
  <section class="panel"><header class="panel-head"><h2>Backup and passphrase</h2></header>
    <div class="actions"><button type="button" class="btn" data-action="vault-backup">Download encrypted backup</button>${v.link ? `<a class="btn quiet" href="${esc(v.link)}" target="_blank" rel="noopener noreferrer">Show the encrypted file in Drive</a>` : ""}</div>
    <p class="hint">The backup file holds the same scrambled text as the file in your Drive. It is useless without your passphrase, and it is the way back if that file is deleted or damaged. Keep a copy outside Google Drive.</p>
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
