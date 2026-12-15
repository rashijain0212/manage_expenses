// SnapTrade's answers, turned into the staging form. Written from the field
// names in SnapTrade's published API description (account transactions,
// positions, balances v2). It has not yet been run against SnapTrade's
// Sandbox: until it has, treat every shape here as unconfirmed.
//
// Read-only by construction: this file only reshapes data it is handed.
// Connections are to be made with connectionType "read" and nothing else.

import { manifest, stage, toCentsExact } from "../staging.mjs";

// Decimal text times decimal text, to whole cents, half away from zero. No floating point.
export function valueCents(units, price) {
  const parse = (v) => { const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v ?? "").trim()); return m ? { n: BigInt((m[1] ?? "") + m[2] + (m[3] ?? "")), scale: (m[3] ?? "").length } : null; };
  const a = parse(units), b = parse(price);
  if (!a || !b) return null;
  const scale = a.scale + b.scale, product = a.n * b.n * 100n, unit = 10n ** BigInt(scale);
  const negative = product < 0n, size = negative ? -product : product;
  const cents = (size + unit / 2n) / unit;
  const out = Number(negative ? -cents : cents);
  return Number.isSafeInteger(out) ? out : null;
}

// A currency may arrive as a code or as an object holding one.
const codeOf = (c) => String((c && typeof c === "object" ? c.code : c) ?? "").toUpperCase();
// Nothing is converted. A figure that is not stated to be US dollars is left out and reported.
const dollars = (c) => codeOf(c) === "USD";
const symbolOf = (instrument) => String(instrument?.symbol ?? instrument?.raw_symbol ?? instrument?.code ?? "").slice(0, 40);

// One brokerage account. balances: balances v2 response. positions: list of positions.
// transactions: { data, pages, reachedEnd }. Returns { run, records, problems }.
export function fromSnapTrade({ runId, accountId, balances, positions, transactions, startedAt, finishedAt }) {
  const problems = [], records = [];
  const day = String(finishedAt).slice(0, 10);
  const net = toCentsExact(balances?.net_value?.amount);
  if (balances?.net_value && net === null) problems.push("The account's value is not an amount to the cent.");
  const foreign = (what) => problems.push(`${what} is not stated in US dollars and was left out.`);
  if (net !== null && !dollars(balances.net_value.currency)) foreign("The account's value");
  else if (net !== null) records.push(stage(runId, "balance", accountId, `value:${accountId}:${day}`, day, { balanceCents: net, role: "asset", currency: "USD" }));
  for (const c of balances?.cash ?? []) {
    const cents = toCentsExact(c.amount);
    if (cents === null) { problems.push("A cash balance is not an amount to the cent."); continue; }
    if (!dollars(c.currency)) { foreign("A cash balance"); continue; }
    records.push(stage(runId, "holding", accountId, `cash:${accountId}:USD:${day}`, day, { symbol: "CASH USD", quantity: String(c.amount), valueCents: cents, cash: true, currency: "USD" }));
  }
  (positions ?? []).forEach((p, i) => {
    const symbol = symbolOf(p.instrument), cents = valueCents(p.units, p.price);
    if (!symbol || cents === null) { problems.push(`Position ${i + 1} has no symbol or no value.`); return; }
    if (!dollars(p.currency)) { foreign(`Position ${i + 1}`); return; }
    records.push(stage(runId, "holding", accountId, `position:${accountId}:${symbol}:${day}`, day, { symbol, quantity: String(p.units), valueCents: cents, cash: p.cash_equivalent === true || p.instrument?.kind === "cash", price: String(p.price), currency: "USD", valuation: "units times price, to the nearest cent" }));
  });
  for (const t of transactions?.data ?? []) {
    if (!t.transaction_id) { problems.push("A transaction has no stable identifier and was left out."); continue; }
    const amount = toCentsExact(t.amount);
    if (amount === null) { problems.push(`Amount of transaction ${String(t.transaction_id).slice(0, 8)} is not an amount to the cent.`); continue; }
    if (!dollars(t.currency ?? t.priced_in)) { foreign(`Transaction ${String(t.transaction_id).slice(0, 8)}`); continue; }
    const date = String(t.date ?? "").slice(0, 10);
    // SnapTrade: an amount that adds to the account's cash is positive. Here money in is negative.
    records.push(stage(runId, "transaction", accountId, t.transaction_id, date, {
      date, outflowCents: amount === 0 ? 0 : -amount, description: String(t.description ?? t.type ?? "").slice(0, 400), currency: "USD", type: String(t.type ?? ""),
      symbol: symbolOf(t.instrument), units: String(t.units ?? ""), price: String(t.price ?? ""), fee: String(t.fee ?? ""),
      evidence: { id: String(t.transaction_id), amount: String(t.amount), type: String(t.type ?? ""), rule: "snaptrade: a positive amount adds to the account's cash" },
    }));
  }
  const run = manifest({ runId, provider: "snaptrade", source: "snaptrade account", startedAt, finishedAt, accountsExpected: [accountId], accountsReturned: [accountId], pages: [{ request: "accounts/transactions", pages: transactions?.pages ?? 0, reachedEnd: transactions?.reachedEnd === true }] }, records);
  return { run, records, problems };
}
