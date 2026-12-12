import test from "node:test";
import { REGIONS } from "../src/schema.mjs";
import assert from "node:assert/strict";
import { AuthError, isExpired, parseRedirect, SCOPE_DRIVE_LOOKUP, SCOPE_SHEETS, toSession } from "../src/auth.mjs";
import { createRefresher, BASE_INTERVAL, MAX_INTERVAL } from "../src/refresh.mjs";
import { discoverSheets, parseSheetId, readSheet, SheetsError } from "../src/sheets.mjs";
import { values } from "./fixtures.mjs";

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status, error = {}) => ({ ok: false, status, json: async () => ({ error }) });
const ranges = (v, keys) => ({ valueRanges: keys.map((k) => ({ values: v[k] })) });
const INDIA = ["inAccounts", "inSpending", "inDeadlines", "inTransfers", "inHoldings", "inTransactions", "inCashFlow"];
const US = ["accounts", "spending", "deadlines", "transfers", "settings", "zolve", "benefits", "offers", "transactions", "household", "merchants"];
const ALL = US;
const WITH_INDIA = ["accounts", "spending", "deadlines", "transfers", "settings", "zolve", "benefits", "offers", ...INDIA, "transactions", "household", "merchants"];

test("session expires, and expiry is detected", () => {
  const s = toSession({ access_token: "t", scope: SCOPE_SHEETS, expires_in: 3600 }, 1000);
  assert.equal(s.expiresAt, 1000 + 3540 * 1000);
  assert.equal(isExpired(s, 2000), false);
  assert.equal(isExpired(s, s.expiresAt), true);
  assert.equal(isExpired(null), true);
  assert.equal(s.canLookup, false);
  assert.equal(toSession({ access_token: "t", scope: `${SCOPE_SHEETS} ${SCOPE_DRIVE_LOOKUP}` }).canLookup, true);
});

test("sign-in without Sheets permission, or cancelled, is refused", () => {
  assert.throws(() => toSession({ access_token: "t", scope: "openid" }), (e) => e instanceof AuthError && e.code === "missing_scope");
  assert.throws(() => toSession({ error: "access_denied" }), (e) => e.code === "access_denied");
  assert.throws(() => toSession(null), AuthError);
});

test("redirect response must carry the state this device created", () => {
  const hash = `#access_token=abc&state=good&scope=${encodeURIComponent(SCOPE_SHEETS)}&expires_in=3600`;
  assert.equal(parseRedirect(hash, "good", 0).token, "abc");
  assert.throws(() => parseRedirect(hash, "other"), (e) => e.code === "state_mismatch");
  assert.throws(() => parseRedirect(hash, null), (e) => e.code === "state_mismatch");
  assert.equal(parseRedirect("#/credit", "good"), null);
  assert.equal(parseRedirect("#sheet=abcdefghijklmnopqrstuvwxyz", "good"), null);
});

test("sheet reads classify every failure", async () => {
  const cases = [[401, {}, "expired"], [403, { status: "PERMISSION_DENIED" }, "forbidden"], [403, { message: "Google Sheets API has not been used in project 1 before or it is disabled" }, "api_disabled"], [404, {}, "not_found"], [429, {}, "quota"], [503, {}, "server"]];
  for (const [status, error, code] of cases) {
    await assert.rejects(readSheet("t", "x".repeat(30), async () => fail(status, error)), (e) => e instanceof SheetsError && e.code === code, `${status} -> ${code}`);
  }
  await assert.rejects(readSheet("t", "x".repeat(30), async () => { throw new TypeError("offline"); }), (e) => e.code === "network");
  await assert.rejects(readSheet("t", "x".repeat(30), async () => ok({ nope: 1 })), (e) => e.code === "bad_response");
});

test("requests are authorized, uncached, and never carry cookies", async () => {
  let seen;
  await readSheet("tok", "x".repeat(30), async (url, init) => { seen = { url: String(url), init }; return ok(ranges(values(), ALL)); });
  assert.equal(seen.init.headers.Authorization, "Bearer tok");
  assert.equal(seen.init.cache, "no-store");
  assert.equal(seen.init.credentials, "omit");
  assert.ok(seen.url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/"));
  assert.doesNotMatch(seen.url, /tok/);
});

test("a sheet without the Zolve Activity tab still loads", async () => {
  let calls = 0;
  const result = await readSheet("t", "x".repeat(30), async () => (++calls === 1 ? fail(400, { message: "Unable to parse range: 'Zolve Activity'!A1:Z2000" }) : ok(ranges(values(), ALL.filter((k) => k !== "zolve")))));
  // One failed read, one good read, and Card Benefits as displayed.
  assert.equal(calls, 3);
  assert.equal(result.byKey.zolve, undefined);
  // Both optional tabs missing: one is dropped per attempt.
  calls = 0;
  const bare = await readSheet("t", "x".repeat(30), async () => (++calls === 1 ? fail(400, { message: "Unable to parse range: 'Card Benefits'!A1:Z500" }) : calls === 2 ? fail(400, { message: "Unable to parse range: 'Zolve Activity'!A1:Z2000" }) : calls === 3 ? fail(400, { message: "Unable to parse range: 'Account Offers'!A1:Z500" }) : ok(ranges(values(), [...ALL.slice(0, 5), "transactions", "household", "merchants"]))));
  assert.equal(calls, 4);
  assert.equal(bare.byKey.benefits, undefined);
  await assert.rejects(readSheet("t", "x".repeat(30), async () => fail(400, { message: "Unable to parse range: Accounts!A1:Z1000" })), (e) => e.code === "structure");
});

test("lookup returns every MoneySpace candidate instead of guessing", async () => {
  const files = [{ id: "a".repeat(30), name: "money space", modifiedTime: "2026-12-10T00:00:00Z", ownedByMe: true }, { id: "b".repeat(30), name: "MoneySpace backup", modifiedTime: "2026-11-01T00:00:00Z" }, { id: "c".repeat(30), name: "Money diary" }];
  const found = await discoverSheets("t", async () => ok({ files }));
  assert.deepEqual(found.map((f) => f.name), ["money space", "MoneySpace backup"]);
  await assert.rejects(discoverSheets("t", async () => fail(403, { message: "Google Drive API has not been used in project" })), (e) => e.code === "api_disabled");
});

test("sheet IDs come from links, bookmarks or bare IDs, and junk is refused", () => {
  const id = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
  assert.equal(parseSheetId(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`), id);
  assert.equal(parseSheetId(`https://example.test/app/?v=5#sheet=${id}`), id);
  assert.equal(parseSheetId(id), id);
  assert.equal(parseSheetId("javascript:alert(1)"), null);
  assert.equal(parseSheetId(""), null);
});

function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

test("refresh: one request at a time", async () => {
  const d = deferred(); let loads = 0; const seen = [];
  const r = createRefresher({ load: () => { loads++; return d.promise; }, onData: (x) => seen.push(x.fingerprint), onError: () => {} });
  const a = r.run(), b = r.run();
  assert.equal(loads, 1);
  d.resolve({ fingerprint: "v1" });
  assert.deepEqual(await Promise.all([a, b]), ["changed", "changed"]);
  assert.deepEqual(seen, ["v1"]);
});

test("refresh: a response from before sign-out is discarded", async () => {
  const first = deferred(), second = deferred(); const queue = [first, second]; const seen = [];
  const r = createRefresher({ load: () => queue.shift().promise, onData: (x) => seen.push(x.fingerprint), onError: () => seen.push("error") });
  const old = r.run();
  r.reset();
  const fresh = r.run();
  second.resolve({ fingerprint: "new" });
  assert.equal(await fresh, "changed");
  first.resolve({ fingerprint: "old" });
  assert.equal(await old, "discarded");
  assert.deepEqual(seen, ["new"], "old data never overwrites newer data");
  const failing = deferred(); const r2 = createRefresher({ load: () => failing.promise, onData: () => {}, onError: () => seen.push("error") });
  const p = r2.run(); r2.reset(); failing.reject(new Error("late")); assert.equal(await p, "discarded");
  assert.deepEqual(seen, ["new"]);
});

test("refresh: unchanged data does not re-render, failures back off, success resets", async () => {
  let next = { fingerprint: "same" }, fail = false, renders = 0, checks = 0, errors = 0;
  const r = createRefresher({ load: async () => { if (fail) throw new SheetsError("network", "x"); return next; }, onData: () => renders++, onChecked: () => checks++, onError: () => errors++ });
  assert.equal(await r.run(), "changed");
  assert.equal(await r.run(), "unchanged");
  assert.deepEqual([renders, checks], [1, 1]);
  assert.equal(r.nextDelay(), BASE_INTERVAL);
  fail = true;
  await r.run(); assert.equal(r.nextDelay(), 2 * BASE_INTERVAL);
  await r.run(); assert.equal(r.nextDelay(), 4 * BASE_INTERVAL);
  for (let i = 0; i < 10; i++) await r.run();
  assert.equal(r.nextDelay(), MAX_INTERVAL);
  assert.equal(errors, 12);
  fail = false; next = { fingerprint: "changed" };
  assert.equal(await r.run(), "changed");
  assert.equal(r.nextDelay(), BASE_INTERVAL);
  assert.equal(r.nextDelay({ code: "quota" }), 2 * BASE_INTERVAL);
});

test("missing India tabs are dropped once and not asked for again", async () => {
  // India is off: its tabs are not requested at all.
  let asked = "";
  await readSheet("t", "u".repeat(30), async (u) => { asked = decodeURIComponent(String(u)); return ok(ranges(values(), US)); });
  assert.doesNotMatch(asked, /India/);
  // Switched on, the tabs are read, and missing ones are remembered.
  REGIONS.india = true;
  try {
  const id = "i".repeat(30);
  let calls = 0;
  const names = ["'India Accounts'", "'India Spending'"];
  const first = await readSheet("t", id, async () => (++calls <= 2 ? fail(400, { message: `Unable to parse range: ${names[calls - 1]}!A1:Z1000` }) : ok(ranges(values(), WITH_INDIA.filter((k) => !["inAccounts", "inSpending"].includes(k))))));
  assert.equal(calls, 4);
  assert.equal(first.byKey.inAccounts, undefined);
  let url = "";
  await readSheet("t", id, async (u) => { const asked = decodeURIComponent(String(u)).replace(/\+/g, " "); if (!/=FORMATTED_VALUE/.test(asked)) url = asked; return ok(ranges(values(), WITH_INDIA.filter((k) => !["inAccounts", "inSpending"].includes(k)))); });
  assert.doesNotMatch(url, /India Accounts|India Spending/, "the second read does not ask for them");
  assert.match(url, /India Investments/);
  } finally { REGIONS.india = false; }
});
