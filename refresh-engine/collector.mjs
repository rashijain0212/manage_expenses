// Collection from a provider's SANDBOX, as one careful step:
//
//   ask the provider -> check the whole answer -> stage it in one write ->
//   read the staging back -> only then move the cursor.
//
// It is written to run inside Google Apps Script (no awaits, no network of
// its own): everything it touches is handed in, so the tests can stand in
// for Google and for the provider.
//
//   http(url, body)  -> { status, text }     one POST, redirects not followed
//   props            -> { get, set, del }    private settings (Script Properties)
//   staged(runId)    -> rows | null          the delivery as it sits in the staging tabs:
//                                            every run row with that name, then its record rows
//   stage(run, records)                      one write: all of it or none
//   sleep(ms), now() -> ISO time, clock() -> milliseconds, hash(text)
//
// Sandbox only. The address is fixed here and the setting "collect.env"
// must say "sandbox"; there is no other environment to fall back to.
// Nothing here logs. What it returns is states and counts, never a key, a
// token or anything a provider sent.

import { fromPlaid } from "./adapters/plaid.mjs";
import { checkRun, runToRow, recordToRow, RUN_COLUMNS } from "./staging.mjs";

// Every address collection may call. Anything else is refused before a
// request is made. The manifest's urlFetchWhitelist holds the same list, so
// Google refuses it too.
export const ORIGIN = "https://sandbox.plaid.com";
export const PATHS = ["/sandbox/public_token/create", "/item/public_token/exchange", "/transactions/sync", "/accounts/get"];
export const WHITELIST = PATHS.map((p) => ORIGIN + p);
// Requests that ask a provider to fetch on demand can be billed. They are
// not in the list above, and are named here so a test can say so.
export const NEVER = ["/transactions/refresh", "/investments/refresh", "/accounts/balance/get", "/sandbox/item/fire_webhook"];

export function allowed(url) {
  // https, the exact host, an exact path; no port, user, query or fragment.
  const m = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9_\/-]*)$/.exec(String(url));
  return m !== null && `https://${m[1]}` === ORIGIN && PATHS.includes(m[2]);
}

export const KEYS = {
  env: "collect.env", disabled: "collect.disabled", budget: "collect.budget", fresh: "collect.freshness",
  clientId: "plaid.sandbox.client_id", secret: "plaid.sandbox.secret", token: "plaid.sandbox.access_token", item: "plaid.sandbox.item_id",
  cursor: "plaid.sandbox.cursor", pending: "plaid.sandbox.pending",
};
export const LIMITS = { requestsPerDay: 120, runMs: 240000, pages: 50, retries: 3, restarts: 3, firstWaitMs: 2000 };
const MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";

// A delivery as the text of its rows: the run row first, then every record
// row in order. This is what is written, what is read back, and what the
// mark is taken over, so "staged whole" means every cell, not a count.
export const rowsOf = (run, records) => [runToRow(run), ...records.map(recordToRow)].map((r) => r.map((c) => String(c == null ? "" : c)));
const TIMES = [RUN_COLUMNS.indexOf("started_at"), RUN_COLUMNS.indexOf("finished_at")];
// The same answer fetched twice differs only in when it was fetched.
const timeless = (rows) => rows.map((r, i) => (i === 0 ? r.filter((_, c) => !TIMES.includes(c)) : r));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

class Stop extends Error { constructor(status, why) { super(why); this.status = status; } }
const json = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
const list = (v) => Array.isArray(v);

// The part shared by setup and collection: settings, the budget, one request.
function open(d, limits) {
  const P = d.props, started = d.clock(), day = d.now().slice(0, 10);
  // Asked again before every request and before staging, so a stop takes
  // effect inside a run that has already started.
  const halt = () => { if (P.get(KEYS.disabled) === "true") throw new Stop("DISABLED", "Collection is switched off."); };
  halt();
  if (P.get(KEYS.env) !== "sandbox") throw new Stop("REFUSED", "Collection runs against the Sandbox only, and this script is not set to it.");
  const clientId = P.get(KEYS.clientId), secret = P.get(KEYS.secret);
  if (!clientId || !secret) throw new Stop("NOT SET UP", "The Sandbox key is not in the script's private settings.");
  const kept = json(P.get(KEYS.budget), null);
  const budget = kept && kept.day === day ? kept : { day, requests: 0 };
  const post = (path, body) => {
    const url = ORIGIN + path;
    if (!allowed(url)) throw new Stop("REFUSED", "Not an approved address.");
    for (let tries = 0; ; tries += 1) {
      if (budget.requests >= limits.requestsPerDay) throw new Stop("BUDGET", "Today's limit on requests is used up.");
      if (d.clock() - started > limits.runMs) throw new Stop("BUDGET", "The run reached its time limit.");
      halt();
      // The request is counted, and the count stored, before it is made: a
      // run that is cut off cannot have made a request that was not counted.
      budget.requests += 1; P.set(KEYS.budget, JSON.stringify(budget));
      const res = d.http(url, { client_id: clientId, secret, ...body });
      if (res.status >= 300 && res.status < 400) throw new Stop("FAILED", "The provider answered with a redirect, which is not followed.");
      const data = json(res.text, null);
      if (res.status === 200 && data !== null && typeof data === "object") return data;
      // The provider's error code only: a full error body can echo what was sent.
      const named = typeof data?.error_code === "string" && /^[A-Z0-9_]{1,60}$/.test(data.error_code) ? data.error_code : String(res.status);
      if (named === MUTATION) throw new Stop(MUTATION, "");
      const again = res.status === 429 || res.status >= 500 || named === "RATE_LIMIT_EXCEEDED" || named === "INTERNAL_SERVER_ERROR";
      if (!again || tries >= limits.retries) throw new Stop("FAILED", `The provider refused ${path}: ${named}.`);
      d.sleep(limits.firstWaitMs * 2 ** tries);
    }
  };
  return { P, post, halt };
}

// The record of how collection is going, apart from the engine's own
// health: when it last tried, when it last worked, and when each account
// was last in an answer.
function note(d, status, accounts) {
  const at = d.now(), was = json(d.props.get(KEYS.fresh), null) ?? { accounts: {} };
  const next = { attemptAt: at, status, successAt: accounts ? at : was.successAt ?? "", accounts: { ...was.accounts } };
  for (const id of accounts ?? []) next.accounts[id] = at;
  d.props.set(KEYS.fresh, JSON.stringify(next));
}

// One Sandbox connection, made once and used again every time after.
export function setupSandbox(d, { limits = LIMITS, institution = "ins_109508" } = {}) {
  let o;
  try {
    o = open(d, limits);
    if (o.P.get(KEYS.token)) return { status: "ALREADY SET UP" };
    const made = o.post("/sandbox/public_token/create", { institution_id: institution, initial_products: ["transactions"] });
    if (typeof made.public_token !== "string") throw new Stop("FAILED", "The provider's answer is incomplete.");
    const got = o.post("/item/public_token/exchange", { public_token: made.public_token });
    if (typeof got.access_token !== "string" || typeof got.item_id !== "string") throw new Stop("FAILED", "The provider's answer is incomplete.");
    o.P.set(KEYS.item, got.item_id); o.P.set(KEYS.cursor, JSON.stringify({ at: "" })); o.P.set(KEYS.token, got.access_token);
    return { status: "READY" };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return { status: e.status, why: e.message };
  }
}

// collectPlaid(d) -> { status, ... counts }
export function collectPlaid(d, { limits = LIMITS } = {}) {
  let o;
  try {
    o = open(d, limits);
    const P = o.P, token = P.get(KEYS.token), itemId = P.get(KEYS.item);
    if (!token || !itemId) throw new Stop("NOT SET UP", "No Sandbox connection has been made yet.");

    // A run that staged its delivery and then could not store the cursor
    // left a note. If the delivery is there, whole, the cursor moves now. If
    // it is not there, the note is dropped and the same ground is covered again.
    const from = json(P.get(KEYS.cursor), null);
    if (!from || typeof from.at !== "string") throw new Stop("FAILED", "The stored cursor cannot be read. Collection waits until it has been looked at.");
    const noteText = P.get(KEYS.pending);
    if (noteText) {
      // A note that cannot be read, or that is not about the stored cursor, is
      // not guessed at: collection stops until a person has looked.
      const left = json(noteText, null);
      if (!left || typeof left.runId !== "string" || typeof left.from !== "string" || typeof left.next !== "string" || typeof left.mark !== "string" || left.from !== from.at) throw new Stop("FAILED", "The note left by an interrupted run cannot be read. Collection waits until it has been looked at.");
      const there = d.staged(left.runId);
      if (there && d.hash(JSON.stringify(there)) !== left.mark) throw new Stop("FAILED", "A delivery is in the staging tabs but is not what was written. Collection waits until it has been looked at.");
      if (there) { P.set(KEYS.cursor, JSON.stringify({ at: left.next })); from.at = left.next; }
      P.del(KEYS.pending);
    }

    // Every page, or nothing. If the provider says its data moved while
    // being paged, everything read so far is dropped and paging starts
    // again from the stored cursor.
    let sync, next;
    for (let restarts = 0; ; restarts += 1) {
      sync = { added: [], modified: [], removed: [], pages: 0, reachedEnd: false }; next = from.at;
      try {
        while (!sync.reachedEnd) {
          if (sync.pages >= limits.pages) throw new Stop("FAILED", "The provider kept sending pages past the limit.");
          const page = o.post("/transactions/sync", { access_token: token, cursor: next, count: 500 });
          if (!list(page.added) || !list(page.modified) || !list(page.removed) || typeof page.next_cursor !== "string" || typeof page.has_more !== "boolean") throw new Stop("FAILED", "The provider's answer is incomplete.");
          if (page.has_more && page.next_cursor === next) throw new Stop("FAILED", "The provider's paging did not move.");
          sync.pages += 1;
          sync.added.push(...page.added); sync.modified.push(...page.modified); sync.removed.push(...page.removed);
          next = page.next_cursor; sync.reachedEnd = !page.has_more;
        }
        break;
      } catch (e) {
        if (!(e instanceof Stop) || e.status !== MUTATION) throw e;
        if (restarts >= limits.restarts) throw new Stop("FAILED", "The provider's data kept moving while it was being paged.");
      }
    }
    const got = o.post("/accounts/get", { access_token: token });
    if (!list(got.accounts) || !got.accounts.length) throw new Stop("FAILED", "The provider's answer is incomplete.");

    // The delivery is named after what it holds, so the same answer staged
    // twice is one delivery, and a different answer is a different one.
    const startedAt = d.now(), shape = (runId) => fromPlaid({ runId, itemId, accounts: got.accounts, sync, startedAt, finishedAt: startedAt });
    const draft = shape("-");
    const runId = `plaid-${d.hash(JSON.stringify([itemId, from.at, next, draft.records.map((r) => [r.kind, r.accountId, r.sourceId, r.asOf, r.payload]), draft.run.removedBySource])).slice(0, 24)}`;
    const out = shape(runId);
    // A record the adapter had to leave out would be lost for good once the
    // cursor moved past it. So nothing is staged and the cursor stays.
    if (out.problems.length) throw new Stop("HELD", `The answer holds ${out.problems.length} record(s) that cannot be staged as they are. Nothing was staged and the cursor did not move.`);
    if (checkRun(out.run, out.records).length) throw new Stop("FAILED", "The delivery did not pass its own checks. Nothing was staged.");

    const counts = { records: out.records.length, pages: sync.pages, removed: sync.removed.length, pendingSkipped: out.run.pendingSkipped, accounts: got.accounts.length };
    const rows = rowsOf(out.run, out.records), before = d.staged(runId);
    // The same answer already staged: it must be the same in every cell but the two times.
    if (before && !same(timeless(before), timeless(rows))) throw new Stop("FAILED", "A delivery is in the staging tabs but is not what was written. Collection waits until it has been looked at.");
    if (!before) {
      o.halt();
      P.set(KEYS.pending, JSON.stringify({ runId, from: from.at, next, mark: d.hash(JSON.stringify(rows)) }));
      d.stage(out.run, out.records);
      // Read back and compared cell for cell with what was sent.
      if (!same(d.staged(runId), rows)) throw new Stop("FAILED", "The staged delivery was not read back as it was written. The cursor did not move.");
    }
    P.set(KEYS.cursor, JSON.stringify({ at: next }));
    P.del(KEYS.pending);
    note(d, before ? "NOTHING NEW" : "STAGED", got.accounts.map((a) => String(a.account_id)));
    return { status: before ? "NOTHING NEW" : "STAGED", runId, ...counts };
  } catch (e) {
    if (!(e instanceof Stop)) { try { note(d, "FAILED"); } catch { /* the first fault is the one to report */ } throw e; }
    if (e.status !== "DISABLED") note(d, e.status);
    return { status: e.status, why: e.message };
  }
}

// How collection is going, for a person or the watchdog: times and counts.
export function freshness(d, { staleHours = 13 } = {}) {
  const f = json(d.props.get(KEYS.fresh), null), now = Date.parse(d.now());
  const old = (at) => !at || now - Date.parse(at) > staleHours * 3600000;
  const accounts = Object.values(f?.accounts ?? {});
  return { disabled: d.props.get(KEYS.disabled) === "true", lastAttemptAt: f?.attemptAt ?? "", lastSuccessAt: f?.successAt ?? "", lastStatus: f?.status ?? "", stale: old(f?.successAt), accounts: accounts.length, accountsStale: accounts.filter(old).length };
}

// What the watchdog says about collection, or null when there is nothing
// to say. Only once collection has been set up; times and states, no data.
export function watchdogNote(d, { staleHours = 13 } = {}) {
  if (d.props.get(KEYS.env) !== "sandbox" || !d.props.get(KEYS.token)) return null;
  const f = freshness(d, { staleHours });
  if (f.disabled) return { state: "collection stopped", message: "Collection is switched off. The last verified data is still in place." };
  if (f.stale) return { state: "collection overdue", message: `Nothing has been collected for more than ${staleHours} hours. The last try ended as: ${f.lastStatus || "never tried"}.` };
  if (f.lastStatus !== "STAGED" && f.lastStatus !== "NOTHING NEW" && f.lastStatus !== "BUSY") return { state: `collection ${f.lastStatus.toLowerCase()}`, message: `The last collection ended as: ${f.lastStatus}. Nothing was lost; the cursor did not move.` };
  if (f.accountsStale > 0) return { state: "collection partial", message: `${f.accountsStale} of ${f.accounts} accounts were not in a recent answer.` };
  return null;
}
