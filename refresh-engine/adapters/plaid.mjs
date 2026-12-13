// Plaid's answers, turned into the staging form. Shapes follow Plaid's
// documented /accounts/get and /transactions/sync responses. Only invented
// and sandbox data has been through this file.

import { manifest, stage, toCentsExact } from "../staging.mjs";

const DEBT = new Set(["credit", "loan"]);

// accounts: /accounts/get `accounts`. sync: { added, modified, removed, pages, reachedEnd }.
// Returns { run, records, problems }. A value that cannot be read exactly is a problem, not a guess.
export function fromPlaid({ runId, itemId, accounts, sync, startedAt, finishedAt, expected }) {
  const problems = [];
  const records = [];
  const asOfDay = String(finishedAt).slice(0, 10);
  for (const a of accounts ?? []) {
    const value = a.balances?.current;
    if (value === null || value === undefined) continue; // unknown stays unknown
    const balanceCents = toCentsExact(value);
    if (balanceCents === null) { problems.push(`Balance of account ${String(a.account_id).slice(0, 8)} is not an amount to the cent.`); continue; }
    if (a.balances?.iso_currency_code !== "USD") { problems.push(`Balance of account ${String(a.account_id).slice(0, 8)} is not in US dollars and was left out.`); continue; }
    records.push(stage(runId, "balance", a.account_id, `balance:${a.account_id}:${asOfDay}`, asOfDay, { balanceCents, role: DEBT.has(a.type) ? "debt" : "asset", currency: a.balances?.iso_currency_code ?? "" }));
  }
  let pendingSkipped = 0;
  const pending = {};
  // Plaid sends a changed transaction under `modified` with the same identifier.
  for (const t of [...(sync?.added ?? []), ...(sync?.modified ?? [])]) {
    const outflowCents = toCentsExact(t.amount); // Plaid: positive when money moves out of the account
    if (outflowCents === null) { problems.push(`Amount of transaction ${String(t.transaction_id).slice(0, 8)} is not an amount to the cent.`); continue; }
    if (t.iso_currency_code !== "USD") { problems.push(`Transaction ${String(t.transaction_id).slice(0, 8)} is not in US dollars and was left out.`); continue; }
    if (t.pending === true) {
      // Not staged as a record, but its size is kept: it can explain a balance.
      pendingSkipped += 1;
      const at = pending[t.account_id] ?? (pending[t.account_id] = { count: 0, outflowCents: 0 });
      at.count += 1; at.outflowCents += outflowCents;
      continue;
    }
    records.push(stage(runId, "transaction", t.account_id, t.transaction_id, t.date, {
      date: t.date, outflowCents, description: String(t.name ?? "").slice(0, 400), merchant: String(t.merchant_name ?? "").slice(0, 200),
      reference: String(t.payment_meta?.reference_number ?? "").slice(0, 80), currency: t.iso_currency_code ?? "", replaces: t.pending_transaction_id ?? "",
      evidence: { id: String(t.transaction_id), amount: String(t.amount), name: String(t.name ?? "").slice(0, 400), rule: "plaid: a positive amount is money out of the account" },
    }));
  }
  const run = manifest({
    runId, provider: "plaid", source: `plaid item ${String(itemId ?? "").slice(0, 8)}`, startedAt, finishedAt,
    accountsExpected: expected ?? (accounts ?? []).map((a) => a.account_id), accountsReturned: (accounts ?? []).map((a) => a.account_id),
    pages: [{ request: "transactions/sync", pages: sync?.pages ?? 0, reachedEnd: sync?.reachedEnd === true }],
    pendingSkipped, pending, removedBySource: (sync?.removed ?? []).map((r) => r.transaction_id),
  }, records);
  return { run, records, problems };
}

// A trial plan gives ten connections and never gives one back, so a second
// link to an institution already linked is refused before any token is exchanged.
// linked: [{ institutionId, accounts: [{ name, mask }] }]. candidate: Link's onSuccess metadata.
export function linkGuard(linked, candidate, { limit = 10 } = {}) {
  const id = candidate?.institution?.institution_id;
  if (!id) return { ok: false, why: "The link result does not name its institution." };
  const same = (linked ?? []).find((l) => l.institutionId === id);
  if (same) {
    const shared = (candidate.accounts ?? []).filter((a) => same.accounts.some((b) => b.name === a.name && b.mask === a.mask)).length;
    return { ok: false, why: shared ? `This institution is already linked, with ${shared} of the same accounts.` : "This institution is already linked. Add accounts to the existing link instead of making a second one." };
  }
  if ((linked ?? []).length >= limit) return { ok: false, why: "Every connection on the plan is in use." };
  return { ok: true, remaining: limit - linked.length - 1 };
}
