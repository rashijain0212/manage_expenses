// Applies a batch of finance changes to Firestore.
//
// A batch is applied completely or not at all, and never twice: the same
// atomic commit that writes the changes also creates `imports/<batch>`,
// which can only be created once. A batch that is sent again is reported
// as already applied and changes nothing. Each change is checked against
// the copy that was read, so a concurrent change causes a retry, not a
// lost update. What each batch replaced is recorded so it can be undone.

import { RelayError, toFields } from "./firestore.mjs";

export const SCHEMA = 1;
// Collections a batch may write. The Vault and the import record are not here.
export const COLLECTIONS = ["accounts", "spending", "deadlines", "transfers", "benefits", "offers", "holdings", "cashflow", "coverage", "settings", "archive"];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/, BATCH = /^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/, MONTH = /^\d{4}-(0[1-9]|1[0-2])$/, DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const STATUSES = ["included", "excluded", "review"];
const MAX_OPS = 400, MAX_ROWS = 2000, MAX_UNDO = 600_000;

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function storable(v, depth = 0) {
  if (v === null || ["string", "boolean"].includes(typeof v)) return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (depth >= 4) return false;
  if (Array.isArray(v)) return v.every((x) => storable(x, depth + 1));
  return plain(v) && Object.entries(v).every(([k, x]) => k.length <= 60 && storable(x, depth + 1));
}

// Returns a list of problems; an empty list means the batch may be applied.
export function validate(batch) {
  const errors = [];
  if (!plain(batch)) return ["The batch is not an object."];
  if (batch.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}.`);
  if (!BATCH.test(String(batch.batch ?? ""))) errors.push("batch must be 6 to 80 letters, digits, dots, dashes or underscores.");
  if (!Array.isArray(batch.ops) || !batch.ops.length) return [...errors, "ops must be a non-empty list."];
  if (batch.ops.length > MAX_OPS) errors.push(`At most ${MAX_OPS} ops per batch.`);
  const seen = new Set();
  batch.ops.forEach((op, i) => {
    const at = `op ${i + 1}`;
    if (!plain(op)) { errors.push(`${at}: not an object.`); return; }
    if (op.op === "set" || op.op === "delete") {
      if (!COLLECTIONS.includes(op.collection)) errors.push(`${at}: collection "${String(op.collection).slice(0, 30)}" is not a finance collection.`);
      if (!ID.test(String(op.id ?? ""))) errors.push(`${at}: id is missing or malformed.`);
      const key = `${op.collection}/${op.id}`;
      if (seen.has(key)) errors.push(`${at}: ${key} appears twice in the batch.`);
      seen.add(key);
      if (op.op === "set") {
        if (!plain(op.data) || !storable(op.data)) errors.push(`${at}: data must be an object of plain values.`);
        else if (Object.keys(op.data).length > 58) errors.push(`${at}: too many fields.`);
        else if ("schema" in op.data) errors.push(`${at}: data must not set schema.`);
      }
    } else if (op.op === "rows") {
      if (!MONTH.test(String(op.month ?? ""))) { errors.push(`${at}: month must be YYYY-MM.`); return; }
      if (seen.has(`months/${op.month}`)) errors.push(`${at}: month ${op.month} appears twice in the batch.`);
      seen.add(`months/${op.month}`);
      const upsert = op.upsert ?? [], remove = op.remove ?? [];
      if (!Array.isArray(upsert) || !Array.isArray(remove) || upsert.length + remove.length === 0) { errors.push(`${at}: upsert or remove must list something.`); return; }
      const ids = new Set();
      upsert.forEach((row, r) => {
        const where = `${at} row ${r + 1}`;
        if (!plain(row) || !storable(row)) { errors.push(`${where}: not an object of plain values.`); return; }
        if (!ID.test(String(row.id ?? ""))) errors.push(`${where}: id is missing or malformed.`);
        if (ids.has(row.id)) errors.push(`${where}: id ${row.id} appears twice.`);
        ids.add(row.id);
        if (!DATE.test(String(row.date ?? "")) || !String(row.date).startsWith(op.month)) errors.push(`${where}: date must be a day in ${op.month}.`);
        // Money is whole cents. A missing amount is an error, never zero.
        if (!Number.isSafeInteger(row.amountCents)) errors.push(`${where}: amountCents must be a whole number of cents.`);
        if (!STATUSES.includes(row.status)) errors.push(`${where}: status must be included, excluded or review.`);
        if (Object.keys(row).length > 30) errors.push(`${where}: too many fields.`);
      });
      remove.forEach((id, r) => { if (!ID.test(String(id ?? ""))) errors.push(`${at} remove ${r + 1}: id is malformed.`); if (ids.has(id)) errors.push(`${at}: id ${id} is both upserted and removed.`); });
    } else errors.push(`${at}: op must be set, delete or rows.`);
  });
  return errors;
}

// Keys in a fixed order, so equal content always has the same digest.
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : plain(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
export async function digest(ops) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(ops))));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const bySort = (a, b) => (a.date === b.date ? String(a.id).localeCompare(String(b.id)) : a.date.localeCompare(b.date));
const same = (a, b) => canonical(a) === canonical(b);

// Works out the writes for a batch from the documents as they are now,
// and the ops that would put everything back.
function plan(db, uid, batch, current, meta, record) {
  const writes = [], undo = [];
  const when = (doc) => (doc ? { updateTime: doc.updateTime } : { exists: false });
  const put = (path, data, doc) => writes.push({ update: { name: db.name(path), fields: toFields(data) }, currentDocument: when(doc) });
  for (const op of batch.ops) {
    if (op.op === "rows") {
      const path = `users/${uid}/months/${op.month}`, doc = current.get(path);
      const before = new Map((doc?.data.rows ?? []).map((r) => [r.id, r])), after = new Map(before);
      const back = { op: "rows", month: op.month, upsert: [], remove: [] };
      for (const row of op.upsert ?? []) { const was = before.get(row.id); if (was && same(was, row)) continue; was ? back.upsert.push(was) : back.remove.push(row.id); after.set(row.id, row); }
      for (const id of op.remove ?? []) { const was = before.get(id); if (!was) continue; back.upsert.push(was); after.delete(id); }
      if (!back.upsert.length && !back.remove.length) continue;
      if (after.size > MAX_ROWS) throw new RelayError("rejected", `Month ${op.month} would hold more than ${MAX_ROWS} rows.`);
      put(path, { schema: SCHEMA, month: op.month, rows: [...after.values()].sort(bySort) }, doc);
      if (!back.upsert.length) delete back.upsert; if (!back.remove.length) delete back.remove;
      undo.push(back);
    } else {
      const path = `users/${uid}/${op.collection}/${op.id}`, doc = current.get(path);
      const { schema, ...was } = doc?.data ?? {};
      if (op.op === "set") {
        if (doc && same(was, op.data)) continue;
        put(path, { schema: SCHEMA, ...op.data }, doc);
        undo.push(doc ? { op: "set", collection: op.collection, id: op.id, data: was } : { op: "delete", collection: op.collection, id: op.id });
      } else if (doc) {
        writes.push({ delete: db.name(path), currentDocument: when(doc) });
        undo.push({ op: "set", collection: op.collection, id: op.id, data: was });
      }
    }
  }
  // One small document the app can poll to learn that something changed.
  const metaPath = `users/${uid}/meta/state`, changed = writes.length;
  if (changed) put(metaPath, { schema: SCHEMA, version: (meta?.data.version ?? 0) + 1, updatedAt: record.appliedAt, lastBatch: batch.batch }, meta);
  const undoText = JSON.stringify(undo);
  writes.push({ update: { name: db.name(`users/${uid}/imports/${batch.batch}`), fields: toFields({ ...record, ops: batch.ops.length, undo: undoText.length <= MAX_UNDO ? undoText : "" }) }, currentDocument: { exists: false } });
  return { writes, changed, undoKept: undoText.length <= MAX_UNDO };
}

// Applies one batch. Returns { status: "applied" | "already", changed }.
export async function apply(batch, { db, uid, now = () => new Date().toISOString(), retries = 3, undoes = "" }) {
  const errors = validate(batch);
  if (errors.length) throw new RelayError("invalid", `Batch refused: ${errors.slice(0, 5).join(" ")}`, errors.join("\n"));
  const sum = await digest(batch.ops);
  for (let attempt = 0; ; attempt += 1) {
    const done = await db.get(`users/${uid}/imports/${batch.batch}`);
    if (done) {
      // The same name with different content is a mistake, not a retry.
      if (done.data.digest !== sum) throw new RelayError("reused", `Batch ${batch.batch} was already applied with different content.`);
      return { status: "already", changed: 0 };
    }
    const paths = [...new Set(batch.ops.map((op) => (op.op === "rows" ? `users/${uid}/months/${op.month}` : `users/${uid}/${op.collection}/${op.id}`)))];
    const current = new Map();
    for (const path of paths) current.set(path, await db.get(path));
    const meta = await db.get(`users/${uid}/meta/state`);
    const record = { schema: SCHEMA, batch: batch.batch, appliedAt: now(), digest: sum, ...(undoes ? { undoes } : {}) };
    const { writes, changed, undoKept } = plan(db, uid, batch, current, meta, record);
    try { await db.commit(writes); return { status: "applied", changed, undoKept }; }
    catch (error) {
      // Something changed between reading and writing: read again and retry.
      if (error.code !== "conflict" || attempt >= retries) throw error;
    }
  }
}

// Puts back what a batch replaced, as a new recorded batch of its own.
export async function rollback(batchId, ctx) {
  const done = await ctx.db.get(`users/${ctx.uid}/imports/${batchId}`);
  if (!done) throw new RelayError("not_found", `Batch ${batchId} was never applied.`);
  if (!done.data.undo) throw new RelayError("rejected", `Batch ${batchId} kept no undo record.`);
  const ops = JSON.parse(done.data.undo);
  if (!ops.length) return { status: "already", changed: 0 };
  return apply({ schema: SCHEMA, batch: `undo-${batchId}`.slice(0, 80), ops }, { ...ctx, undoes: batchId });
}
