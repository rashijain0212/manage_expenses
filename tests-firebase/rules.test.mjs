// Security rules, checked against the Firestore emulator. Invented data only.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, clear, del, get, groupQuery, list, put, token } from "./helpers.mjs";

const OWNER = "owner-1", STRANGER = "stranger-1", OTHER = "other-owner", BOT = "bot-1";
const owner = token(OWNER), bot = token(BOT, "password");
const base = `users/${OWNER}`;
const VAULT = { format: "moneyspace-vault", header: "{}", body: "AAAA", rev: 1 };
const ok = (r, what) => assert.equal(r.status, 200, `${what}: expected allowed, got ${r.status} ${r.body?.error?.status ?? ""}`);
const denied = (r, what) => assert.equal(r.status, 403, `${what}: expected denied, got ${r.status}`);

before(async () => {
  await clear();
  await put(`owners/${OWNER}`, { enabled: true }, ADMIN);
  await put("owners/owner-off", { enabled: false }, ADMIN);
  await put(`owners/${OTHER}`, { enabled: true }, ADMIN);
  await put(`automation/${BOT}`, { enabled: true, owner: OWNER }, ADMIN);
  await put("automation/bot-off", { enabled: false, owner: OWNER }, ADMIN);
  await put("automation/bot-elsewhere", { enabled: true, owner: OTHER }, ADMIN);
  await put(`${base}/accounts/acct-1`, { schema: 1, name: "Everyday Checking", balanceCents: 123456 }, ADMIN);
  await put(`${base}/months/2026-01`, { schema: 1, month: "2026-01", rows: [] }, ADMIN);
  await put(`${base}/vault/main`, VAULT, ADMIN);
  await put(`${base}/imports/batch-0`, { schema: 1, batch: "batch-0", digest: "x" }, ADMIN);
  await put(`users/${OTHER}/accounts/acct-9`, { schema: 1, name: "Someone else" }, ADMIN);
  await put(`users/${OTHER}/vault/main`, VAULT, ADMIN);
});

test("nobody signed in reads or writes anything", async () => {
  for (const path of [`${base}/accounts/acct-1`, `${base}/vault/main`, `${base}/imports/batch-0`, `owners/${OWNER}`, `automation/${BOT}`]) denied(await get(path, null), `get ${path}`);
  for (const path of [`${base}/accounts`, `${base}/vault`, "owners", "automation"]) denied(await list(path, null), `list ${path}`);
  denied(await put(`${base}/accounts/acct-1`, { schema: 1 }, null), "write");
  denied(await del(`${base}/vault/main`, null), "delete");
});

test("the owner reads finance data and the import history, and cannot write either", async () => {
  ok(await get(`${base}/accounts/acct-1`, owner), "get account");
  ok(await list(`${base}/accounts`, owner), "list accounts");
  ok(await get(`${base}/months/2026-01`, owner), "get month");
  ok(await get(`${base}/imports/batch-0`, owner), "get import");
  denied(await put(`${base}/accounts/acct-1`, { schema: 1, name: "changed" }, owner), "owner write to finance");
  denied(await del(`${base}/accounts/acct-1`, owner), "owner delete of finance");
  denied(await put(`${base}/imports/batch-x`, { schema: 1, batch: "batch-x" }, owner), "owner write to imports");
});

test("the owner, and only the owner, reads and writes the Vault", async () => {
  ok(await get(`${base}/vault/main`, owner), "get");
  ok(await list(`${base}/vault`, owner), "list");
  ok(await put(`${base}/vault/main`, { ...VAULT, rev: 2 }, owner), "update");
  ok(await put(`${base}/vault/second`, VAULT, owner), "create");
  ok(await del(`${base}/vault/second`, owner), "delete");
  denied(await put(`${base}/vault/main`, { ...VAULT, card: "4111 1111 1111 1111" }, owner), "an extra readable field");
  denied(await put(`${base}/vault/main`, { ...VAULT, format: "other" }, owner), "wrong format");
  denied(await put(`${base}/vault/main`, { ...VAULT, rev: 0 }, owner), "bad revision");
  denied(await put(`${base}/vault/main`, { ...VAULT, body: 5 }, owner), "body not text");
  denied(await put(`${base}/vault/main`, { ...VAULT, body: "A".repeat(900_001) }, owner), "oversized body");
});

test("the owner's access needs Google sign-in, a verified email and an enabled record", async () => {
  denied(await get(`${base}/accounts/acct-1`, token(OWNER, "password")), "owner UID through password sign-in");
  denied(await get(`${base}/vault/main`, token(OWNER, "password")), "vault through password sign-in");
  denied(await get(`${base}/accounts/acct-1`, token(OWNER, "google.com", { verified: false })), "unverified email");
  denied(await get(`${base}/accounts/acct-1`, token(OWNER, "anonymous")), "anonymous");
  denied(await get("users/owner-off/accounts/a", token("owner-off")), "owner record with enabled false");
  denied(await put("users/owner-off/vault/main", VAULT, token("owner-off")), "disabled owner writing a vault");
});

test("a Google account that is not listed gets nothing, even under its own UID", async () => {
  const stranger = token(STRANGER);
  denied(await get(`users/${STRANGER}/accounts/a`, stranger), "own path, read");
  denied(await put(`users/${STRANGER}/vault/main`, VAULT, stranger), "own path, vault write");
  denied(await put(`users/${STRANGER}/accounts/a`, { schema: 1 }, stranger), "own path, finance write");
  denied(await get(`${base}/accounts/acct-1`, stranger), "the owner's data");
  denied(await put(`owners/${STRANGER}`, { enabled: true }, stranger), "adding itself as an owner");
  denied(await put(`automation/${STRANGER}`, { enabled: true, owner: OWNER }, stranger), "adding itself as automation");
});

test("one owner cannot reach another owner's data", async () => {
  denied(await get(`users/${OTHER}/accounts/acct-9`, owner), "finance");
  denied(await get(`users/${OTHER}/vault/main`, owner), "vault");
  denied(await list(`users/${OTHER}/vault`, owner), "vault list");
});

test("the automation reads and writes the finance collections of its own owner", async () => {
  ok(await get(`${base}/accounts/acct-1`, bot), "get");
  ok(await list(`${base}/accounts`, bot), "list");
  ok(await put(`${base}/accounts/acct-2`, { schema: 1, name: "Rainy Day Savings" }, bot), "create");
  ok(await put(`${base}/accounts/acct-2`, { schema: 1, name: "Rainy Day Savings", balanceCents: 5 }, bot), "update");
  ok(await del(`${base}/accounts/acct-2`, bot), "delete");
  ok(await put(`${base}/months/2026-02`, { schema: 1, month: "2026-02", rows: [{ id: "t1", date: "2026-02-01", amountCents: 100, status: "included" }] }, bot), "month");
  ok(await put(`${base}/meta/state`, { schema: 1, version: 1 }, bot), "version marker");
  for (const c of ["spending", "deadlines", "transfers", "benefits", "offers", "holdings", "cashflow", "coverage", "settings", "archive"]) ok(await put(`${base}/${c}/x`, { schema: 1, v: 1 }, bot), c);
});

test("the automation's writes are checked", async () => {
  denied(await put(`${base}/accounts/bad`, { name: "no schema" }, bot), "missing schema");
  denied(await put(`${base}/accounts/bad`, { schema: 2 }, bot), "wrong schema");
  denied(await put(`${base}/accounts/bad`, Object.fromEntries([["schema", 1], ...Array.from({ length: 60 }, (_, i) => [`f${i}`, i])]), bot), "too many fields");
  denied(await put(`${base}/months/2026-03`, { schema: 1, month: "2026-04", rows: [] }, bot), "month that does not match its name");
  denied(await put(`${base}/months/march`, { schema: 1, month: "march", rows: [] }, bot), "month name that is not a month");
  denied(await put(`${base}/months/2026-03`, { schema: 1, month: "2026-03", rows: "none" }, bot), "rows that are not a list");
  denied(await put(`${base}/secrets/x`, { schema: 1 }, bot), "a collection that is not listed");
  denied(await put(`${base}/accounts/a/deeper/x`, { schema: 1 }, bot), "a nested path");
});

test("the automation cannot get, list, create, update or delete anything in the Vault", async () => {
  denied(await get(`${base}/vault/main`, bot), "get");
  denied(await list(`${base}/vault`, bot), "list");
  denied(await put(`${base}/vault/new`, VAULT, bot), "create");
  denied(await put(`${base}/vault/main`, { ...VAULT, rev: 9 }, bot), "update");
  denied(await del(`${base}/vault/main`, bot), "delete");
  denied(await groupQuery("vault", bot), "a query across every vault collection");
  denied(await put(`${base}/vault/main/copy/x`, VAULT, bot), "a path under the vault");
  const still = await get(`${base}/vault/main`, ADMIN);
  assert.equal(still.body.fields.rev.integerValue, "2", "the vault is exactly as the owner left it");
});

test("an import record is written once and never changed or removed", async () => {
  ok(await put(`${base}/imports/batch-1`, { schema: 1, batch: "batch-1", appliedAt: "2026-01-01T00:00:00Z", ops: 1, digest: "abc", undo: "[]" }, bot), "create");
  denied(await put(`${base}/imports/batch-1`, { schema: 1, batch: "batch-1", appliedAt: "2026-01-02T00:00:00Z", ops: 1, digest: "changed", undo: "[]" }, bot), "rewrite");
  denied(await del(`${base}/imports/batch-1`, bot), "delete");
  denied(await put(`${base}/imports/batch-2`, { schema: 1, batch: "different" }, bot), "name and content disagree");
  denied(await put(`${base}/imports/batch-3`, { schema: 1, batch: "batch-3", extra: "field" }, bot), "an unknown field");
  ok(await get(`${base}/imports/batch-1`, bot), "read");
});

test("the automation is limited to its own owner, its own sign-in type and an enabled record", async () => {
  denied(await get(`users/${OTHER}/accounts/acct-9`, bot), "another owner's finance data");
  denied(await put(`users/${OTHER}/accounts/acct-9`, { schema: 1 }, bot), "writing another owner's data");
  denied(await get(`${base}/accounts/acct-1`, token("bot-off", "password")), "a disabled automation");
  denied(await get(`${base}/accounts/acct-1`, token("bot-elsewhere", "password")), "an automation that belongs to another owner");
  denied(await get(`${base}/accounts/acct-1`, token("bot-unlisted", "password")), "a password account that is not listed");
  denied(await get(`${base}/accounts/acct-1`, token(BOT, "google.com")), "the automation's UID through Google sign-in");
  denied(await get(`${base}/accounts/acct-1`, token(BOT, "anonymous")), "the automation's UID signed in anonymously");
  denied(await put(`automation/${BOT}`, { enabled: true, owner: OTHER }, bot), "changing its own record");
  denied(await put(`owners/${BOT}`, { enabled: true }, bot), "making itself an owner");
  denied(await get(`owners/${OWNER}`, bot), "reading the owner list");
});

test("turning a record off in the console revokes access at once", async () => {
  await put("owners/owner-temp", { enabled: true }, ADMIN);
  await put("users/owner-temp/accounts/a", { schema: 1 }, ADMIN);
  ok(await get("users/owner-temp/accounts/a", token("owner-temp")), "before");
  await put("owners/owner-temp", { enabled: false }, ADMIN);
  denied(await get("users/owner-temp/accounts/a", token("owner-temp")), "after enabled is set to false");
  await put("automation/bot-temp", { enabled: true, owner: OWNER }, ADMIN);
  ok(await get(`${base}/accounts/acct-1`, token("bot-temp", "password")), "automation before");
  await del("automation/bot-temp", ADMIN);
  denied(await get(`${base}/accounts/acct-1`, token("bot-temp", "password")), "automation after its record is deleted");
});
