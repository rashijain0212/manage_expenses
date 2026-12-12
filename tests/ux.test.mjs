// Synthetic fixtures only: invented institutions, accounts and passphrases.
import test from "node:test";
import assert from "node:assert/strict";
import { TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { accountKind, accountNamer, accountTitle } from "../src/accountnames.mjs";
import { wireVault } from "../src/vaultapp.mjs";
import { fakeDrive } from "./fakedrive.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";
// The Cards page shows one section at a time; these checks read all four.
const allCredit = (c) => ["guide", "payments", "cards", "health"].map((t) => views.credit({ ...c, ui: { ...c.ui, creditTab: t } })).join("");


test("an account is named by its institution and product, from the recorded institution only", () => {
  assert.equal(accountTitle({ name: "Total Checking", institution: "Summit Bank" }), "Summit Bank Total Checking");
  assert.equal(accountTitle({ name: "Summit Rewards", institution: "Summit Bank" }), "Summit Rewards", "a product that carries the name is not doubled");
  assert.equal(accountTitle({ name: "Plain Card", institution: "" }), "Plain Card", "no institution recorded: none is invented");
  assert.equal(accountTitle({ name: "Plain Card", institution: "Plain Card" }), "Plain Card");
  assert.equal(accountKind({ type: "bank", name: "Total Checking" }), "Checking account");
  assert.equal(accountKind({ type: "bank", name: "Rainy Day Savings" }), "Savings account");
  assert.equal(accountKind({ type: "bank", name: "Everyday" }), "Bank account");
  assert.equal(accountKind({ type: "credit", name: "Red Card" }), "Credit card");
  assert.equal(accountKind({ type: "investment", name: "IRA" }), "Retirement account");
  assert.equal(accountKind({ type: "investment", name: "Individual" }), "Brokerage account");
  const m = decode(values());
  const named = accountNamer(m);
  assert.equal(named("Checking"), "Alpha Bank Checking");
  assert.equal(named("Some other label"), "Some other label", "a label that is not a listed account is shown as written");
  assert.equal(m.accounts[0].name, "Checking", "the account's own name is unchanged");
  const ctx = { model: m, today: TODAY, f: formatters(false, "USD"), ui: { month: "2026-12" }, mode: "live", checkedAt: 0, standalone: false };
  const page = views.accounts(ctx);
  assert.match(page, /<strong>Alpha Bank Checking<\/strong><span>Checking account<\/span>/);
  assert.match(page, /<strong>Gamma Invest IRA<\/strong><span>Retirement account<\/span>/);
  assert.match(allCredit(ctx), /Plain Issuer No Limit Card/);
  assert.doesNotMatch(allCredit(ctx), /Red Issuer Red Card/, "Red Card already carries its issuer's name");
});

const vaultPage = (vault) => views.vault({ model: decode(values()), today: TODAY, f: formatters(false, "USD"), ui: {}, mode: "live", vault });
const vui = (extra = {}) => ({ reveal: new Set(), error: null, notice: "", editing: null, draft: null, confirm: null, flow: "create", working: false, ...extra });

test("Vault setup shows one workflow at a time, with live-check hooks and the warnings kept", () => {
  const create = vaultPage({ status: "none", items: [], ui: vui() });
  for (const title of ["Create a new vault", "Already have a vault?", "Restore a backup"]) assert.match(create, new RegExp(`<strong>${title.replace("?", "\\?")}</strong>`));
  assert.match(create, /data-submit="vault-create"/);
  assert.doesNotMatch(create, /data-submit="vault-restore"|data-action="vault-find"/, "only the chosen workflow is drawn");
  assert.match(create, /id="vault-create-btn" type="submit" class="btn primary" disabled/, "Create starts disabled");
  assert.equal((create.match(/data-action="vault-peek"/g) ?? []).length, 2, "each passphrase field has its own Show control");
  assert.match(create, /id="vault-count"[^>]*>0\/14</);
  assert.match(create, /cannot be recovered if forgotten/);
  assert.match(create, /does not by itself make a passphrase strong/);
  assert.match(create, /Never store card security codes, PINs or passwords/);
  assert.equal((create.match(/type="password"/g) ?? []).length, 2);
  const find = vaultPage({ status: "none", items: [], ui: vui({ flow: "find" }) });
  assert.match(find, /data-action="vault-find"/); assert.doesNotMatch(find, /data-submit="vault-create"|data-submit="vault-restore"/);
  const restore = vaultPage({ status: "none", items: [], ui: vui({ flow: "restore" }) });
  assert.match(restore, /data-submit="vault-restore"/); assert.doesNotMatch(restore, /data-submit="vault-create"|data-action="vault-find"/);
  // A closed Google window offers to carry on, and the account is named.
  const stopped = vaultPage({ status: "none", items: [], account: "owner@example.test", ui: vui({ error: { title: "Google access was not finished", text: "The window was closed.", retry: true } }) });
  assert.match(stopped, /data-action="vault-retry">Continue with Google/);
  assert.match(stopped, /Google account<\/span> <strong>owner@example\.test/);
  assert.doesNotMatch(vaultPage({ status: "none", items: [], ui: vui({ error: { title: "x", text: "y" } }) }), /vault-retry/);
});

// A page of the fields the controller reads, and a Google that closes its
// window the first time it is asked.
function harness() {
  const fields = new Map(Object.entries({ "vault-new": { value: "" }, "vault-new2": { value: "" }, "vault-ack": { checked: false }, "vault-pass": { value: "" } }));
  const saved = new Map(), drive = fakeDrive();
  let asked = 0, closeFirst = 1;
  globalThis.fetch = drive.fetchImpl;
  globalThis.google = { accounts: { oauth2: { initTokenClient: (o) => ({ requestAccessToken: () => { asked += 1; queueMicrotask(() => (asked <= closeFirst ? o.error_callback({ type: "popup_closed" }) : o.callback({ access_token: "tok", scope: "https://www.googleapis.com/auth/drive.file", expires_in: 3600 }))); } }) } } };
  const state = { mode: "live", page: "vault", session: null, sheetId: "", masked: false, model: null };
  const app = wireVault({ state, render: () => {}, store: { get: (k) => saved.get(k) ?? "", set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k) }, $: (id) => fields.get(id) ?? null, download: () => {}, explain: (e) => ({ text: e.message }) });
  const submit = async (name) => { app.submit({ target: { dataset: { submit: name } }, preventDefault() {} }); for (let i = 0; i < 400 && (app.context().ui.working || app.context().busy); i += 1) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 20)); };
  return { app, fields, saved, drive, submit, asked: () => asked, state };
}
const PASS = "amber violin tundra forty walrus";

test("closing Google's window keeps the step: Continue with Google finishes it without retyping, and one vault is made", async () => {
  const h = harness();
  h.fields.get("vault-new").value = PASS; h.fields.get("vault-new2").value = PASS; h.fields.get("vault-ack").checked = true;
  await h.submit("vault-create");
  let c = h.app.context();
  assert.equal(c.ui.error.retry, true);
  assert.match(c.ui.error.text, /Nothing was created or changed/);
  assert.equal(h.fields.get("vault-new").value, "", "the field itself is emptied");
  assert.equal([...h.drive.files.values()].length, 0, "nothing was created in Drive");
  assert.ok(![...h.saved.values()].some((v) => String(v).includes("amber")), "the passphrase is not in browser storage");
  assert.doesNotMatch(JSON.stringify(c), /amber violin/, "nor in anything the page is drawn from");
  // Carry on: Google answers this time.
  h.app.actions["vault-retry"]();
  for (let i = 0; i < 400 && h.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.app.status, "open");
  await new Promise((r) => setTimeout(r, 30));
  c = h.app.context();
  assert.equal(c.ui.error, null);
  assert.equal(c.account, "owner@example.test", "the connected Google account is named");
  assert.equal([...h.drive.files.values()].filter((f) => f.name === "vault.enc.json").length, 1);
  assert.ok(![...h.drive.files.values()].some((f) => String(f.text ?? "").includes("amber")), "Drive holds no passphrase");
  // A second retry has nothing to act on.
  h.app.actions["vault-retry"]();
  assert.match(h.app.context().ui.error.text, /no longer held/);
  assert.equal([...h.drive.files.values()].filter((f) => f.name === "vault.enc.json").length, 1, "no second vault");
  h.app.end();
});

test("a held passphrase is dropped on Start over and on leaving the page", async () => {
  for (const leave of [(h) => h.app.actions["vault-cancel"](), (h) => h.app.route("home"), (h) => h.app.end()]) {
    const h = harness();
    h.fields.get("vault-new").value = PASS; h.fields.get("vault-new2").value = PASS; h.fields.get("vault-ack").checked = true;
    await h.submit("vault-create");
    assert.equal(h.app.context().ui.error.retry, true);
    leave(h);
    h.state.page = "vault";
    h.app.actions["vault-retry"]();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(h.asked(), 1, "Google is not asked again, because nothing is held");
    assert.equal([...h.drive.files.values()].length, 0);
    h.app.end();
  }
});

test("a passphrase that fails the rules never reaches Google, whatever the button state", async () => {
  const h = harness();
  for (const [a, b, ack] of [["short", "short", true], [PASS, `${PASS}x`, true], [PASS, PASS, false], ["passwordpassword1", "passwordpassword1", true]]) {
    h.fields.get("vault-new").value = a; h.fields.get("vault-new2").value = b; h.fields.get("vault-ack").checked = ack;
    await h.submit("vault-create");
    assert.equal(h.asked(), 0);
    assert.ok(!h.app.context().ui.error.retry);
  }
  h.app.end();
});
