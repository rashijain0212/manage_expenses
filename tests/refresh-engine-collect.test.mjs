// The Sandbox collector, against a stand-in for Plaid and for Google's
// private settings. Mocked: nothing here talks to Plaid or to Google.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { allowed, collectPlaid, setupSandbox, freshness, watchdogNote, rowsOf, KEYS, LIMITS, NEVER, WHITELIST, PATHS } from "../refresh-engine/collector.mjs";
import { fakePlaid, txn } from "./fakeplaid.mjs";

// Settings, staging tabs and a clock, as the collector is handed them.
function world(plaid, { set = true } = {}) {
  const props = new Map(set ? [[KEYS.env, "sandbox"], [KEYS.clientId, "client-x"], [KEYS.secret, "sandbox-secret-x"]] : []);
  const w = { props, runs: [], records: [], slept: [], time: Date.parse("2026-12-13T12:00:00Z"), failStage: 0, failSet: null, events: [], onHttp: null, onStage: null };
  w.d = {
    http: (url, body) => { w.time += 1000; if (w.onHttp) w.onHttp(url); return plaid.http(url, body); },
    props: { get: (k) => props.get(k) ?? null, set: (k, v) => { if (w.failSet === k) { w.failSet = null; throw new Error("Service unavailable"); } props.set(k, v); }, del: (k) => { props.delete(k); } },
    staged: (runId) => { const runs = w.runs.filter((r) => r.runId === runId); if (!runs.length) return null; return [...runs.slice(1).map((r) => rowsOf(r, [])[0]), ...rowsOf(runs[0], w.records.filter((r) => r.runId === runId))]; },
    stage: (run, records) => { w.events.push({ cursor: props.get(KEYS.cursor), pending: props.get(KEYS.pending) }); if (w.failStage > 0) { w.failStage -= 1; throw new Error("Service unavailable"); } w.runs.push(run); w.records.push(...records.map((r) => ({ ...r }))); if (w.onStage) { const f = w.onStage; w.onStage = null; f(); } },
    sleep: (ms) => { w.slept.push(ms); w.time += ms; }, now: () => new Date(w.time).toISOString(), clock: () => w.time,
    hash: (text) => createHash("sha256").update(text).digest("hex"),
  };
  w.cursor = () => JSON.parse(props.get(KEYS.cursor)).at;
  return w;
}
const ready = (script, opts) => { const plaid = fakePlaid({ script, ...opts }), w = world(plaid); assert.equal(setupSandbox(w.d).status, "READY"); return { plaid, w }; };

test("the collector can call four Sandbox addresses and nothing else", () => {
  for (const url of WHITELIST) assert.equal(allowed(url), true, url);
  for (const url of ["http://sandbox.plaid.com/accounts/get", "https://production.plaid.com/accounts/get", "https://sandbox.plaid.com.example.test/accounts/get", "https://sandbox.plaid.com:8443/accounts/get", "https://user@sandbox.plaid.com/accounts/get", "https://sandbox.plaid.com/accounts/get?x=1", "https://sandbox.plaid.com/accounts/get/", "https://sandbox.plaid.com/accounts/get#x", "https://example.com/", "https://SANDBOX.plaid.com/accounts/get", ...NEVER.map((p) => `https://sandbox.plaid.com${p}`)]) assert.equal(allowed(url), false, url);
  // The manifest gives Google the same list, and no wider one.
  const manifest = JSON.parse(readFileSync(new URL("../refresh-engine/apps-script/appsscript.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.urlFetchWhitelist, WHITELIST);
  for (const never of NEVER) assert.ok(!PATHS.includes(never));
});

test("one Sandbox connection is made once and used again; the cursor moves only after the delivery is staged whole", () => {
  const { plaid, w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1", has_more: true }, { added: [txn("t-2", 4)], modified: [txn("t-0", 9.5)], removed: [{ transaction_id: "gone-1" }], next_cursor: "c2" }]);
  assert.equal(setupSandbox(w.d).status, "ALREADY SET UP");
  assert.equal(plaid.calls.filter((c) => c.path === "/sandbox/public_token/create").length, 1, "no second connection");
  const out = collectPlaid(w.d);
  assert.equal(out.status, "STAGED"); assert.equal(out.pages, 2); assert.equal(out.records, 4); assert.equal(out.removed, 1);
  assert.deepEqual(plaid.syncs(), ["", "c1"]);
  // When the staging write happened, the cursor had not moved and the note for recovery was already there.
  assert.equal(JSON.parse(w.events[0].cursor).at, ""); assert.equal(JSON.parse(w.events[0].pending).next, "c2");
  assert.equal(w.cursor(), "c2"); assert.equal(w.props.has(KEYS.pending), false);
  assert.equal(w.runs.length, 1); assert.deepEqual(w.runs[0].removedBySource, ["gone-1"]); assert.equal(w.runs[0].runId, out.runId);
  // Nothing new: the next run starts from the new cursor and stages a second, different delivery only if the answer differs.
  assert.equal(collectPlaid(w.d).status, "STAGED", "balances for the same day and no transactions is a different answer");
  assert.equal(collectPlaid(w.d).status, "NOTHING NEW");
  assert.equal(w.runs.length, 2); assert.deepEqual(plaid.syncs().slice(2), ["c2", "c2"]);
  // No key or token in what comes back, in what is staged, or in any setting but its own.
  const leaked = /sandbox-secret-x|access-sandbox-x|client-x|public-sandbox-x/;
  assert.doesNotMatch(JSON.stringify([out, w.runs, w.records]), leaked);
  for (const [k, v] of w.props) if (![KEYS.clientId, KEYS.secret, KEYS.token].includes(k)) assert.doesNotMatch(v, leaked, k);
});

test("a staging write that fails leaves the cursor where it was, and the next run covers the same ground", () => {
  const { plaid, w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }, { added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  w.failStage = 1;
  assert.throws(() => collectPlaid(w.d), /Service unavailable/);
  assert.equal(w.cursor(), ""); assert.equal(w.runs.length, 0);
  assert.equal(collectPlaid(w.d).status, "STAGED");
  assert.deepEqual(plaid.syncs(), ["", ""]); assert.equal(w.cursor(), "c1"); assert.equal(w.runs.length, 1); assert.equal(w.records.filter((r) => r.kind === "transaction").length, 1);
});

test("staged but the cursor could not be stored: the next run finds the delivery, moves the cursor, and stages nothing twice", () => {
  const { plaid, w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }, { added: [txn("t-2", 3)], next_cursor: "c2" }]);
  w.failSet = KEYS.cursor;
  assert.throws(() => collectPlaid(w.d), /Service unavailable/);
  assert.equal(w.runs.length, 1); assert.equal(w.cursor(), "", "staged, cursor not stored"); assert.ok(w.props.has(KEYS.pending));
  const out = collectPlaid(w.d);
  assert.equal(out.status, "STAGED"); assert.deepEqual(plaid.syncs(), ["", "c1"], "the second run started after the staged delivery");
  assert.equal(w.runs.length, 2); assert.deepEqual(w.records.filter((r) => r.kind === "transaction").map((r) => r.sourceId), ["t-1", "t-2"]);
});

test("staged means every cell: a delivery that was altered, cut or repeated in the tabs is never taken as written", () => {
  // Altered between the write and the read-back: same number of rows, one amount changed.
  const a = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  a.w.onStage = () => { const r = a.w.records.find((x) => x.kind === "transaction"); r.payload = r.payload.replace("2599", "2598"); };
  const out = collectPlaid(a.w.d);
  assert.equal(out.status, "FAILED"); assert.match(out.why, /not read back as it was written/); assert.equal(a.w.cursor(), "", "the cursor did not move");
  // The next run finds the note, finds the delivery is not what the note says, and stops. It does not move the cursor or stage again.
  const calls = a.plaid.calls.length, again = collectPlaid(a.w.d);
  assert.equal(again.status, "FAILED"); assert.match(again.why, /not what was written/); assert.equal(a.w.cursor(), ""); assert.ok(a.w.props.has(KEYS.pending)); assert.equal(a.plaid.calls.length, calls, "no request");
  // Staged whole, cursor not stored, then a record removed, or the run row repeated, before the next run.
  for (const harm of [(w) => w.records.pop(), (w) => w.runs.push({ ...w.runs[0] }), (w) => { w.records[0].asOf = "2026-12-09"; }]) {
    const b = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
    b.w.failSet = KEYS.cursor;
    assert.throws(() => collectPlaid(b.w.d), /Service unavailable/);
    harm(b.w);
    const stuck = collectPlaid(b.w.d);
    assert.equal(stuck.status, "FAILED"); assert.match(stuck.why, /not what was written/); assert.equal(b.w.cursor(), "");
  }
  // The same answer again, but the copy in the tabs has been changed: refused, not counted as "nothing new".
  const c = ready([]);
  assert.equal(collectPlaid(c.w.d).status, "STAGED");
  c.w.records[0].payload = c.w.records[0].payload.replace("87401", "87400");
  const changed = collectPlaid(c.w.d);
  assert.equal(changed.status, "FAILED"); assert.match(changed.why, /not what was written/);
});

test("a note from an interrupted run that cannot be read stops collection; it is not guessed at or cleared", () => {
  for (const bad of ["{", "null", JSON.stringify({ runId: "plaid-x", from: "", next: "c9" }), JSON.stringify({ runId: "plaid-x", from: "other", next: "c9", mark: "m" }), JSON.stringify({ runId: 5, from: "", next: "c9", mark: "m" })]) {
    const { plaid, w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
    w.props.set(KEYS.pending, bad);
    const calls = plaid.calls.length, out = collectPlaid(w.d);
    assert.equal(out.status, "FAILED", bad); assert.match(out.why, /cannot be read/); assert.equal(w.props.get(KEYS.pending), bad); assert.equal(w.cursor(), ""); assert.equal(plaid.calls.length, calls); assert.equal(w.runs.length, 0);
  }
});

test("the stop switch takes effect inside a run: before the next request, and before staging", () => {
  const a = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1", has_more: true }, { added: [txn("t-2", 4)], next_cursor: "c2" }]);
  a.w.onHttp = () => { if (a.plaid.syncs().length === 0) a.w.props.set(KEYS.disabled, "true"); };
  assert.equal(collectPlaid(a.w.d).status, "DISABLED");
  assert.equal(a.plaid.syncs().length, 1, "the second page was never asked for"); assert.equal(a.w.runs.length, 0); assert.equal(a.w.cursor(), ""); assert.equal(a.w.props.has(KEYS.pending), false);
  // Stopped while the last request was in flight: nothing is staged.
  const b = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  b.w.onHttp = (url) => { if (url.endsWith("/accounts/get")) b.w.props.set(KEYS.disabled, "true"); };
  assert.equal(collectPlaid(b.w.d).status, "DISABLED"); assert.equal(b.w.runs.length, 0); assert.equal(b.w.cursor(), ""); assert.equal(b.w.props.has(KEYS.pending), false);
  // Switched on again: the same ground is covered, once.
  b.w.onHttp = null; b.w.props.delete(KEYS.disabled); b.plaid.script.push({ added: [txn("t-1", 25.99)], next_cursor: "c1" });
  assert.equal(collectPlaid(b.w.d).status, "STAGED"); assert.equal(b.w.records.filter((r) => r.kind === "transaction").length, 1);
});

test("a request is counted before it is made, so a run that is cut off cannot have made one that was not counted", () => {
  const { w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  const before = JSON.parse(w.props.get(KEYS.budget)).requests;
  w.onHttp = () => { assert.equal(JSON.parse(w.props.get(KEYS.budget)).requests, before + 1, "already stored when the request goes out"); throw new Error("the script was terminated"); };
  assert.throws(() => collectPlaid(w.d), /terminated/);
  assert.equal(JSON.parse(w.props.get(KEYS.budget)).requests, before + 1);
});

test("the watchdog is told when collection is stopped, overdue or failing, and nothing before it is set up", () => {
  const bare = world(fakePlaid());
  assert.equal(watchdogNote(bare.d), null, "not set up: nothing to say");
  const { w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  assert.equal(watchdogNote(w.d).state, "collection overdue", "set up and never collected");
  collectPlaid(w.d);
  assert.equal(watchdogNote(w.d), null);
  w.props.set(KEYS.pending, "{"); collectPlaid(w.d);
  assert.equal(watchdogNote(w.d).state, "collection failed");
  w.props.delete(KEYS.pending); collectPlaid(w.d);
  assert.equal(watchdogNote(w.d), null);
  w.time += 14 * 3600000;
  const late = watchdogNote(w.d);
  assert.equal(late.state, "collection overdue"); assert.doesNotMatch(late.message, /\d+\.\d\d|chk|t-1/);
  w.props.set(KEYS.disabled, "true");
  assert.equal(watchdogNote(w.d).state, "collection stopped");
});

test("the provider says its data moved while paging: everything read is dropped and paging starts again from the stored cursor", () => {
  const moved = { status: 400, body: { error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" } };
  const { plaid, w } = ready([{ added: [txn("old-1", 1)], next_cursor: "c1", has_more: true }, moved, { added: [txn("t-1", 25.99)], next_cursor: "d1", has_more: true }, { added: [txn("t-2", 4)], next_cursor: "d2" }]);
  assert.equal(collectPlaid(w.d).status, "STAGED");
  assert.deepEqual(plaid.syncs(), ["", "c1", "", "d1"]);
  assert.deepEqual(w.records.filter((r) => r.kind === "transaction").map((r) => r.sourceId), ["t-1", "t-2"], "nothing from the dropped pages");
  assert.equal(w.cursor(), "d2");
  const always = ready(Array.from({ length: 10 }, () => moved));
  const out = collectPlaid(always.w.d);
  assert.equal(out.status, "FAILED"); assert.match(out.why, /kept moving/); assert.equal(always.w.runs.length, 0); assert.equal(always.w.cursor(), "");
  assert.equal(always.plaid.syncs().length, LIMITS.restarts + 1);
});

test("an answer that is cut short, malformed or a redirect is never a delivery", () => {
  for (const bad of [{ added: [txn("t-1", 1)], next_cursor: undefined }, { added: [txn("t-1", 1)], next_cursor: "c1", has_more: "false" }, { added: null, next_cursor: "c1" }, { status: 200, body: "<html>busy</html>" }, { status: 302, body: {} }, { added: [], next_cursor: "", has_more: true }]) {
    const { w } = ready([bad]);
    const out = collectPlaid(w.d);
    assert.equal(out.status, "FAILED", JSON.stringify(bad)); assert.equal(w.runs.length, 0); assert.equal(w.cursor(), "");
  }
  // No accounts in the answer: the same.
  const none = ready([{ added: [txn("t-1", 1)], next_cursor: "c1" }], { accounts: [] });
  assert.equal(collectPlaid(none.w.d).status, "FAILED"); assert.equal(none.w.cursor(), "");
  // Paging that never ends stops at the limit.
  const endless = ready(Array.from({ length: 80 }, (_, i) => ({ next_cursor: `c${i + 1}`, has_more: true })));
  const out = collectPlaid(endless.w.d);
  assert.equal(out.status, "FAILED"); assert.match(out.why, /past the limit/); assert.equal(endless.plaid.syncs().length, LIMITS.pages);
});

test("a record that cannot be staged holds the whole answer back, so the cursor cannot pass it", () => {
  const { w } = ready([{ added: [txn("t-1", 25.99), txn("t-eur", 10, { iso_currency_code: "EUR" })], next_cursor: "c1" }]);
  const out = collectPlaid(w.d);
  assert.equal(out.status, "HELD"); assert.match(out.why, /1 record/); assert.equal(w.runs.length, 0); assert.equal(w.cursor(), "");
});

test("a busy provider is asked again a few times with longer waits; a refusal is not asked again", () => {
  const busy = { status: 429, body: { error_code: "RATE_LIMIT_EXCEEDED" } };
  const { plaid, w } = ready([busy, busy, { added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  assert.equal(collectPlaid(w.d).status, "STAGED");
  assert.deepEqual(w.slept, [2000, 4000]); assert.equal(plaid.syncs().length, 3);
  const down = ready(Array.from({ length: 9 }, () => ({ status: 503, body: "upstream" })));
  const out = collectPlaid(down.w.d);
  assert.equal(out.status, "FAILED"); assert.match(out.why, /503/); assert.equal(down.plaid.syncs().length, LIMITS.retries + 1); assert.deepEqual(down.w.slept, [2000, 4000, 8000]);
  const refused = ready([{ status: 400, body: { error_code: "INVALID_API_KEYS", error_message: "secret sandbox-secret-x is wrong" } }]);
  const no = collectPlaid(refused.w.d);
  assert.equal(no.status, "FAILED"); assert.match(no.why, /INVALID_API_KEYS/); assert.doesNotMatch(no.why, /sandbox-secret-x/); assert.equal(refused.plaid.syncs().length, 1); assert.deepEqual(refused.w.slept, []);
  // An error code that is not a plain code is not repeated either.
  const odd = ready([{ status: 400, body: { error_code: "see sandbox-secret-x" } }]);
  assert.doesNotMatch(collectPlaid(odd.w.d).why, /sandbox-secret-x/);
});

test("requests are counted against a daily limit and a run against a time limit", () => {
  const { plaid, w } = ready([]);
  const limits = { ...LIMITS, requestsPerDay: 5 };
  assert.equal(collectPlaid(w.d, { limits }).status, "STAGED"); // 2 for setup + 2
  const out = collectPlaid(w.d, { limits });
  assert.equal(out.status, "BUDGET"); assert.equal(JSON.parse(w.props.get(KEYS.budget)).requests, 5); assert.equal(plaid.calls.length, 5);
  assert.equal(collectPlaid(w.d, { limits }).status, "BUDGET"); assert.equal(plaid.calls.length, 5, "no request once the day's limit is reached");
  w.time += 24 * 3600000;
  assert.equal(collectPlaid(w.d, { limits }).status, "STAGED", "a new day starts a new count");
  const slow = ready(Array.from({ length: 30 }, (_, i) => ({ next_cursor: `c${i + 1}`, has_more: true })));
  const late = collectPlaid(slow.w.d, { limits: { ...LIMITS, runMs: 5000 } });
  assert.equal(late.status, "BUDGET"); assert.match(late.why, /time limit/); assert.equal(slow.w.runs.length, 0); assert.equal(slow.w.cursor(), "");
});

test("the stop switch and the Sandbox setting are checked before any request", () => {
  const { plaid, w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }]);
  const before = plaid.calls.length, kept = new Map(w.props);
  w.props.set(KEYS.disabled, "true");
  assert.equal(collectPlaid(w.d).status, "DISABLED"); assert.equal(setupSandbox(w.d).status, "DISABLED");
  assert.equal(plaid.calls.length, before);
  for (const [k, v] of kept) assert.equal(w.props.get(k), v, `${k} is left as it was`);
  w.props.delete(KEYS.disabled);
  for (const env of ["production", "development", "", "Sandbox"]) { w.props.set(KEYS.env, env); const out = collectPlaid(w.d); assert.equal(out.status, "REFUSED", env); }
  w.props.delete(KEYS.env);
  assert.equal(collectPlaid(w.d).status, "REFUSED"); assert.equal(plaid.calls.length, before);
  const bare = world(fakePlaid(), { set: false }); bare.props.set(KEYS.env, "sandbox");
  assert.equal(collectPlaid(bare.d).status, "NOT SET UP");
  const noItem = world(fakePlaid());
  assert.equal(collectPlaid(noItem.d).status, "NOT SET UP");
});

test("collection keeps its own record of freshness, per account, apart from the engine's", () => {
  const { w } = ready([{ added: [txn("t-1", 25.99)], next_cursor: "c1" }], { accounts: [{ account_id: "chk", type: "depository", balances: { current: 874.01, iso_currency_code: "USD" } }, { account_id: "red", type: "credit", balances: { current: 12, iso_currency_code: "USD" } }] });
  assert.equal(freshness(w.d).stale, true, "never collected");
  collectPlaid(w.d);
  let f = freshness(w.d);
  assert.equal(f.lastStatus, "STAGED"); assert.equal(f.stale, false); assert.equal(f.accounts, 2); assert.equal(f.accountsStale, 0);
  // A failed try moves the time of the last try and not the time of the last success.
  w.time += 3600000; w.props.set(KEYS.env, "production");
  collectPlaid(w.d); f = freshness(w.d);
  assert.equal(f.lastStatus, "REFUSED"); assert.ok(f.lastAttemptAt > f.lastSuccessAt);
  w.time += 13 * 3600000;
  f = freshness(w.d);
  assert.equal(f.stale, true); assert.equal(f.accountsStale, 2);
});
