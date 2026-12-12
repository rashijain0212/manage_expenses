// The relay end to end against the emulators: a real emulator sign-in for
// the automation account, the real security rules, real atomic commits.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, signIn } from "../relay/firestore.mjs";
import { apply, rollback } from "../relay/relay.mjs";
import { ADMIN, AUTH, FIRESTORE, PROJECT, get, put, token } from "./helpers.mjs";

const OWNER = "relay-owner", EMAIL = "automation@example.test", PASSWORD = "synthetic-password-for-the-emulator";
const row = (id, date, amountCents) => ({ id, date, amountCents, status: "included", merchant: "Corner Grocer", accountId: "acct-1" });
let db, botUid;

before(async () => {
  const made = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }) })).json();
  botUid = made.localId;
  await put(`owners/${OWNER}`, { enabled: true }, ADMIN);
  await put(`automation/${botUid}`, { enabled: true, owner: OWNER }, ADMIN);
  await put(`users/${OWNER}/vault/main`, { format: "moneyspace-vault", header: "{}", body: "AAAA", rev: 1 }, ADMIN);
  const session = await signIn({ apiKey: "fake-key", email: EMAIL, password: PASSWORD, authHost: AUTH });
  assert.equal(session.uid, botUid);
  db = client({ project: PROJECT, token: session.token, host: FIRESTORE });
});

test("a signed-in automation applies a batch under the rules, once", async () => {
  const batch = { schema: 1, batch: "2026-01-daily-01", ops: [{ op: "set", collection: "accounts", id: "acct-1", data: { name: "Everyday Checking", balanceCents: 123456 } }, { op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 1250), row("t2", "2026-01-06", 300)] }] };
  assert.equal((await apply(batch, { db, uid: OWNER })).status, "applied");
  assert.equal((await apply(batch, { db, uid: OWNER })).status, "already");
  const month = await db.get(`users/${OWNER}/months/2026-01`);
  assert.deepEqual(month.data.rows.map((r) => [r.id, r.amountCents]), [["t1", 1250], ["t2", 300]]);
  assert.equal((await db.get(`users/${OWNER}/meta/state`)).data.version, 1);
  // The owner's browser can read what the automation wrote.
  assert.equal((await get(`users/${OWNER}/accounts/acct-1`, token(OWNER))).status, 200);
});

test("the same batch name with different content is refused and changes nothing", async () => {
  await assert.rejects(() => apply({ schema: 1, batch: "2026-01-daily-01", ops: [{ op: "rows", month: "2026-01", upsert: [row("t1", "2026-01-05", 9999)] }] }, { db, uid: OWNER }), (e) => e.code === "reused");
  assert.equal((await db.get(`users/${OWNER}/months/2026-01`)).data.rows[0].amountCents, 1250);
});

test("rollback restores the earlier state through the same rules", async () => {
  await apply({ schema: 1, batch: "2026-01-daily-02", ops: [{ op: "set", collection: "accounts", id: "acct-1", data: { name: "Everyday Checking", balanceCents: 1 } }, { op: "rows", month: "2026-01", upsert: [row("t3", "2026-01-09", 50)], remove: ["t2"] }] }, { db, uid: OWNER });
  assert.equal((await rollback("2026-01-daily-02", { db, uid: OWNER })).status, "applied");
  assert.equal((await db.get(`users/${OWNER}/accounts/acct-1`)).data.balanceCents, 123456);
  assert.deepEqual((await db.get(`users/${OWNER}/months/2026-01`)).data.rows.map((r) => r.id), ["t1", "t2"]);
});

test("the relay's own sign-in cannot touch the Vault, and cannot rewrite its history", async () => {
  await assert.rejects(() => db.get(`users/${OWNER}/vault/main`), (e) => e.code === "denied");
  await assert.rejects(() => db.commit([{ delete: db.name(`users/${OWNER}/vault/main`) }]), (e) => e.code === "denied");
  await assert.rejects(() => db.commit([{ delete: db.name(`users/${OWNER}/imports/2026-01-daily-01`) }]), (e) => e.code === "denied");
  // One forbidden write in a commit stops the whole commit.
  await assert.rejects(() => db.commit([{ update: { name: db.name(`users/${OWNER}/accounts/sneak`), fields: { schema: { integerValue: "1" } } } }, { delete: db.name(`users/${OWNER}/vault/main`) }]), (e) => e.code === "denied");
  assert.equal(await db.get(`users/${OWNER}/accounts/sneak`), null);
  assert.equal((await get(`users/${OWNER}/vault/main`, ADMIN)).status, 200, "the vault is still there");
});

test("a wrong password signs nobody in", async () => {
  await assert.rejects(() => signIn({ apiKey: "fake-key", email: EMAIL, password: "wrong", authHost: AUTH }), (e) => e.code === "auth" && !/wrong|synthetic/.test(e.message));
});

test("the command the Action runs applies a folder and prints no batch content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inbox-"));
  writeFileSync(join(dir, "001.json"), JSON.stringify({ schema: 1, batch: "cli-batch-001", ops: [{ op: "rows", month: "2026-02", upsert: [row("c1", "2026-02-03", 4242)] }] }));
  writeFileSync(join(dir, "002.json"), JSON.stringify({ schema: 1, batch: "cli-batch-002", ops: [{ op: "set", collection: "vault", id: "main", data: { body: "x" } }] }));
  const env = { ...process.env, FIREBASE_PROJECT: PROJECT, FIREBASE_API_KEY: "fake-key", OWNER_UID: OWNER, AUTOMATION_EMAIL: EMAIL, AUTOMATION_PASSWORD: PASSWORD, FIRESTORE_EMULATOR_HOST: FIRESTORE.replace("http://", ""), FIREBASE_AUTH_EMULATOR_HOST: AUTH.replace("http://", "") };
  let out = "", code = 0;
  try { out = execFileSync(process.execPath, ["relay/run.mjs", dir], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (error) { code = error.status; out = `${error.stdout}${error.stderr}`; }
  assert.equal(code, 1, "a refused batch fails the run");
  assert.match(out, /001\.json: applied, 1 document changed/);
  assert.match(out, /002\.json: FAILED \(invalid\)/);
  assert.doesNotMatch(out, /4242|Corner Grocer|acct-1|synthetic-password|automation@/, "no amount, merchant, account or credential in the log");
  assert.equal((await db.get(`users/${OWNER}/months/2026-02`)).data.rows[0].amountCents, 4242);
});
