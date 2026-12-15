// The staging contract: what every source delivers, whatever it is.
//
// A delivery is one run (a manifest) and its records. A record carries the
// source's own stable identifier, the account it belongs to, the date the
// source says the value is for, and the value itself as one line of JSON
// text, so a spreadsheet cell cannot reshape it on the way.
//
// Nothing here knows about a provider. Adapters turn a provider's answer
// into this form; the engine reads only this form.

export const KINDS = ["balance", "transaction", "holding", "liability", "report"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const text = (v, max = 400) => typeof v === "string" && v.length > 0 && v.length <= max;
const cents = (v) => Number.isSafeInteger(v);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Dollars as a source gives them (12.34, "12.34") to whole cents, or null
// when the value is not an amount to the cent. Never rounds a third decimal away.
export function toCentsExact(value) {
  const s = typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(6) : "") : String(value ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(2, "0");
  if (/[1-9]/.test(frac.slice(2))) return null;
  const n = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  return Number.isSafeInteger(n) ? (m[1] && n !== 0 ? -n : n) : null;
}

// What a payload of each kind must hold. Returns the reason it does not, or "".
const SHAPES = {
  // outflowCents: money that left the account, or a card purchase, is positive;
  // money that arrived, or a card refund, is negative. What the money was for
  // is a separate matter and is not decided here.
  // Optional: merchant, type, reference, and `evidence` (the provider's own
  // amount, description and identifier, and the rule that turned them into this).
  transaction: (p) => (!day(p.date) ? "date" : !cents(p.outflowCents) ? "outflowCents" : typeof p.description !== "string" || p.description.length > 400 ? "description" : p.pending === true ? "pending records are not staged" : ""),
  // role says which way the balance counts: money held, or money owed.
  balance: (p) => (!cents(p.balanceCents) ? "balanceCents" : p.role !== "asset" && p.role !== "debt" ? "role" : ""),
  holding: (p) => (!text(p.symbol, 40) ? "symbol" : typeof p.quantity !== "string" ? "quantity" : !cents(p.valueCents) ? "valueCents" : ""),
  liability: (p) => (p.dueDate !== undefined && !day(p.dueDate) ? "dueDate" : p.minimumCents !== undefined && !cents(p.minimumCents) ? "minimumCents" : ""),
  report: (p) => (!day(p.date) ? "date" : ""),
};

// One record, checked. Throws nothing: returns { ok, value } or { ok: false, why }.
export function readRecord(record) {
  if (!plain(record)) return { ok: false, why: "not a record" };
  if (!KINDS.includes(record.kind)) return { ok: false, why: "unknown kind" };
  if (!text(record.sourceId, 200)) return { ok: false, why: "no source identifier" };
  if (!text(record.accountId, 200)) return { ok: false, why: "no account identifier" };
  if (!day(record.asOf)) return { ok: false, why: "no source date" };
  if (typeof record.payload !== "string" || record.payload.length > 4000) return { ok: false, why: "payload is not text" };
  let payload;
  try { payload = JSON.parse(record.payload); } catch { return { ok: false, why: "payload is not JSON" }; }
  if (!plain(payload)) return { ok: false, why: "payload is not an object" };
  const wrong = SHAPES[record.kind](payload);
  if (wrong) return { ok: false, why: `${record.kind}: ${wrong}` };
  return { ok: true, value: { kind: record.kind, sourceId: record.sourceId, accountId: record.accountId, asOf: record.asOf, payload } };
}

// Every reason a delivery cannot be used. An empty list means it can.
// A delivery that is cut off, miscounted or not fully paged is refused whole.
export function checkRun(run, records) {
  if (!plain(run)) return ["The run has no manifest."];
  const out = [];
  if (!text(run.runId, 120)) out.push("The run has no identifier.");
  if (!text(run.provider, 40) || !/^[a-z0-9-]+$/.test(run.provider ?? "")) out.push("The run does not name its provider.");
  if (run.complete !== true) out.push("The run was not marked complete, so it may be cut off.");
  if (Number.isNaN(Date.parse(run.finishedAt ?? ""))) out.push("The run has no finish time.");
  if (!Array.isArray(run.accountsExpected) || !Array.isArray(run.accountsReturned)) out.push("The run does not say which accounts it covered.");
  if (!Array.isArray(run.pages) || run.pages.some((p) => !plain(p) || p.reachedEnd !== true || !(p.pages >= 1))) out.push("A paged request did not reach its last page.");
  if (!plain(run.declared)) out.push("The run does not declare its record counts.");
  if (!Array.isArray(records)) return [...out, "The run has no records."];
  const found = {};
  const seen = new Set();
  records.forEach((record, i) => {
    if (record?.runId !== run.runId) { out.push(`Record ${i + 1} belongs to another run.`); return; }
    const read = readRecord(record);
    if (!read.ok) { out.push(`Record ${i + 1}: ${read.why}.`); return; }
    // Every figure here is US dollars to the cent. A record that names its
    // currency must name that one; nothing is converted or assumed.
    const currency = read.value?.payload?.currency;
    if (currency !== undefined && currency !== "USD") { out.push(`Record ${i + 1} is not in US dollars.`); return; }
    const key = `${record.kind}|${record.accountId}|${record.sourceId}`;
    if (seen.has(key)) out.push(`Record ${i + 1} repeats an identifier in the same run.`);
    seen.add(key);
    found[record.kind] = (found[record.kind] ?? 0) + 1;
  });
  if (plain(run.declared)) for (const kind of KINDS) if ((run.declared[kind] ?? 0) !== (found[kind] ?? 0)) out.push(`The run declared ${run.declared[kind] ?? 0} ${kind} records and holds ${found[kind] ?? 0}.`);
  return out.slice(0, 20);
}

// A staged record from its parts. Adapters use this so every source writes the same form.
export const stage = (runId, kind, accountId, sourceId, asOf, payload) => ({ runId, kind, accountId: String(accountId), sourceId: String(sourceId), asOf, payload: JSON.stringify(payload) });

// The manifest for records already staged: counts are taken from the records themselves.
export function manifest({ runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped = 0, pending = {}, removedBySource = [] }, records) {
  const declared = {};
  for (const r of records) declared[r.kind] = (declared[r.kind] ?? 0) + 1;
  return { runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped, pending, removedBySource, declared, complete: true };
}

// Rows as they sit in the two staging tabs, back to a run and its records.
export const RUN_COLUMNS = ["run_id", "provider", "source", "started_at", "finished_at", "accounts_expected", "accounts_returned", "pages", "pending_skipped", "pending_by_account", "removed_by_source", "declared", "complete"];
export const RECORD_COLUMNS = ["run_id", "kind", "account_id", "source_id", "as_of", "payload"];
const json = (v, fallback) => { try { return JSON.parse(String(v)); } catch { return fallback; } };
export function runFromRow(row) {
  const get = (name) => row[RUN_COLUMNS.indexOf(name)];
  return { runId: String(get("run_id") ?? ""), provider: String(get("provider") ?? ""), source: String(get("source") ?? ""), startedAt: String(get("started_at") ?? ""), finishedAt: String(get("finished_at") ?? ""), accountsExpected: json(get("accounts_expected"), null), accountsReturned: json(get("accounts_returned"), null), pages: json(get("pages"), null), pendingSkipped: Number(get("pending_skipped") ?? 0) || 0, pending: json(get("pending_by_account"), {}), removedBySource: json(get("removed_by_source"), []), declared: json(get("declared"), null), complete: String(get("complete") ?? "").trim().toLowerCase() === "true" };
}
export const runToRow = (run) => [run.runId, run.provider, run.source ?? "", run.startedAt ?? "", run.finishedAt, JSON.stringify(run.accountsExpected), JSON.stringify(run.accountsReturned), JSON.stringify(run.pages), String(run.pendingSkipped ?? 0), JSON.stringify(run.pending ?? {}), JSON.stringify(run.removedBySource ?? []), JSON.stringify(run.declared), "true"];
export const recordFromRow = (row) => ({ runId: String(row[0] ?? ""), kind: String(row[1] ?? ""), accountId: String(row[2] ?? ""), sourceId: String(row[3] ?? ""), asOf: String(row[4] ?? ""), payload: String(row[5] ?? "") });
export const recordToRow = (r) => [r.runId, r.kind, r.accountId, r.sourceId, r.asOf, r.payload];
