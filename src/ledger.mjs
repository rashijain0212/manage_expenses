// The transaction ledger: what counts as spending, how a row is signed, what
// kind of movement it is, and how the ledger and the monthly summaries make
// one set of spending figures without ever adding the two together.
// No imports, so every other module can use it.

const NOT_SPENDING = /invest|transfer|card payment|repay|remittance/i;
const flat = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();

// Purchases and their refunds are spending. Repayments, transfers, deposits
// and investment purchases are not, whatever store they name.
// A row the sheet marks Excluded or Review is never spending; one it marks
// Included is, and that covers fees and interest too, whatever their type.
export const isSpending = (row) => (row.status ? row.status === "included" : (row.type === "purchase" || row.type === "refund") && !NOT_SPENDING.test(row.category));

// Purchases count up, refunds count down, whatever sign the sheet used.
// A row the sheet classified keeps its own sign: money out is positive.
export const signed = (row) => (row.amount === null ? 0 : row.type === "refund" ? -Math.abs(row.amount) : row.status && row.type !== "purchase" ? row.amount : Math.abs(row.amount));

// What kind of movement a row is. Finer than its type, and used only to
// show and group rows: a fee, a purchase, a refund, a card repayment, a
// payment reversal, income, money put into investments, or a transfer.
export const KINDS = { purchase: "Purchase", fee: "Fee or interest", refund: "Refund", repayment: "Card repayment", reversal: "Payment reversal", income: "Income", investment: "Investment funding", transfer: "Transfer", other: "Other" };

export function activityKind(rawType, category, type, status = "") {
  const own = flat(rawType), cat = flat(category);
  if (/revers|returned|bounced/.test(own) && /payment|repay/.test(`${own} ${cat}`)) return "reversal";
  if (/payment|repay/.test(own)) return "repayment";
  if (/\bfees?\b|finance charge|interest (charge|expense|paid)/.test(own)) return "fee";
  if (/\brefund|\breversal|\breturn(ed|s)?\b|\bchargeback|^credit$|statement credit|\bcredit (adjustment|memo|voucher)/.test(own)) return "refund";
  if (/invest|brokerage|contribution/.test(own)) return "investment";
  if (/transfer|remit|p2p|peer|zelle|venmo|wire/.test(own)) return /invest|brokerage|retirement/.test(cat) ? "investment" : "transfer";
  if (/income|salary|payroll|paycheck|interest|dividend|deposit/.test(own)) return "income";
  // A row the sheet keeps out of spending says what it is in its category.
  if (status && status !== "included") {
    if (/revers|returned payment/.test(cat)) return "reversal";
    if (/card payment|repay|credit card/.test(cat)) return "repayment";
    if (/invest|brokerage|retirement/.test(cat)) return "investment";
    if (/income|salary|payroll|paycheck|interest|dividend/.test(cat)) return "income";
    if (/transfer|remit|family|p2p|peer|zelle|venmo|wire|sent|internal/.test(cat)) return "transfer";
  }
  if (type === "payment") return "repayment";
  if (type === "transfer") return /invest/.test(cat) ? "investment" : "transfer";
  if (type === "deposit") return "income";
  if (type === "refund") return "refund";
  if (type === "purchase") return /\bfees?\b|interest charge/.test(cat) && !/bank fees? waiv/.test(cat) ? "fee" : "purchase";
  return "other";
}

// An unidentified record under one dollar is a minor adjustment: not worth a
// review, never spending. It is only set aside here; the source record is
// kept as written and can still be listed. A purchase, refund, fee or
// interest charge the source classified is never minor, whatever its size.
export const MINOR_CENTS = 100;
export const isMinor = (row) => row.status === "review" && row.amount !== null && Math.abs(row.amount) < MINOR_CENTS;

// Which group of activity a row belongs to. Every row is in exactly one, so
// a repayment or a transfer can never be read as spending.
export function section(row) {
  if (isMinor(row)) return "ignored";
  if (row.status === "review") return "review";
  if (isSpending(row)) return "spending";
  if (row.kind === "repayment" || row.kind === "reversal") return "repayments";
  if (row.kind === "income") return "income";
  return "transfers";
}

// A card repayment or a move between the user's own accounts is often
// recorded twice: once leaving one account, once arriving in the other.
// Two records are one movement only when the evidence says so: the same
// kind of record, the same amount in opposite directions, two different
// listed accounts, and dates no more than PAIR_DAYS apart. A repayment must
// also leave an account that is not a card and arrive on one that is. An
// equal amount alone never pairs two records, and a record whose account is
// not known is never paired. A reversed payment is counted on its own and is
// not taken off anything.
//
// The records carry no shared payment reference, so a pair is inferred, not
// confirmed, and it is made only when it is the single possibility: the
// record leaving has exactly one record that could be its arrival, and that
// one has no other record it could belong to. Where two or more could fit,
// none is chosen, by date or otherwise; the records stay apart and each
// side is reported as recorded.
//
// `rows` is every record of the group, across months, so a movement that
// leaves on the last day of a month still finds its other side. A pair is
// counted in the month its money left. `accountOf(row)` gives the listed
// account, or null when it cannot be told.
export const PAIR_DAYS = 5;
export function moneyMoved(rows, month, accountOf = () => null) {
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const known = rows.filter((r) => r.date && r.amount !== null && r.amount !== 0);
  const reversed = known.filter((r) => r.kind === "reversal"), plain = known.filter((r) => r.kind !== "reversal");
  const outs = plain.filter((r) => r.amount > 0).sort((a, b) => a.date.localeCompare(b.date)), ins = plain.filter((r) => r.amount < 0);
  const fits = (o, i) => {
    if (-i.amount !== o.amount || i.kind !== o.kind || Math.abs(day(i.date) - day(o.date)) > PAIR_DAYS) return false;
    const from = accountOf(o), to = accountOf(i);
    if (!from || !to || to === from) return false;
    return o.kind !== "repayment" || (to.type === "credit" && from.type !== "credit");
  };
  const pairs = [];
  for (const o of outs) {
    const could = ins.filter((i) => fits(o, i));
    if (could.length === 1 && outs.filter((x) => fits(x, could[0])).length === 1) pairs.push([o, could[0]]);
  }
  const paired = new Set(pairs.flat()), here = (r) => r.date.startsWith(month);
  const sum = (list) => list.reduce((t, r) => t + Math.abs(r.amount), 0);
  const both = pairs.filter(([o]) => here(o)).map(([o]) => o);
  const outOnly = outs.filter((r) => here(r) && !paired.has(r)), inOnly = ins.filter((r) => here(r) && !paired.has(r));
  const back = reversed.filter(here);
  return {
    pairs: both.length, matched: sum(both), outOnly: { count: outOnly.length, total: sum(outOnly) }, inOnly: { count: inOnly.length, total: sum(inOnly) },
    reversed: { count: back.length, total: sum(back) },
    // Each side as recorded, for when the two cannot be told apart.
    out: sum(both) + sum(outOnly), in: sum(both) + sum(inOnly),
    records: both.length * 2 + outOnly.length + inOnly.length,
    // One figure is sound only when no record is left over on both sides at once.
    settled: !outOnly.length || !inOnly.length,
    total: sum(both) + sum(outOnly) + sum(inOnly),
  };
}

// One set of monthly spending rows from two sources, chosen by what is
// recorded and never by which figure is larger: a refund or a correction
// can rightly make the ledger smaller than an older summary.
//
// Coverage is only what the ledger actually holds. An account is covered
// for a month when the ledger has at least one row for that account in
// that month. Nothing is inferred for the months in between: rows in
// January and March say nothing about February.
//
// - An account and month the ledger holds: the ledger is the only source.
// - A summary row that names an account (Account ID) is used for every
//   month the ledger holds nothing for that account.
// - A summary row that names no account cannot be matched to anything. It
//   is used only for a month the ledger does not touch at all; otherwise it
//   is left out and reported, never added to transactions.
// The two sources are never added together for the same account and month.
export function mergeSpending(summary, transactions) {
  const basis = new Map();
  const all = (transactions ?? []).filter((r) => r.status && r.date);
  const ledger = all.filter((r) => isSpending(r) && r.amount !== null);
  if (!all.length) return { spending: summary, basis };
  const touched = new Set(), held = new Set();
  for (const r of all) {
    const month = r.date.slice(0, 7);
    touched.add(month);
    if (r.accountId) held.add(`${month}|${flat(r.accountId)}`);
  }
  const covered = (id, month) => held.has(`${month}|${flat(id)}`);
  const cells = new Map(), led = new Map(), sum = new Map(), count = new Map();
  for (const r of ledger) {
    const month = r.date.slice(0, 7), category = r.category || "Needs review", amount = signed(r);
    const key = `${month}|${category}|${r.account}`;
    const cell = cells.get(key) ?? { month, category, amount: 0, source: r.account || "Transactions", accountId: r.accountId || "", fromLedger: true };
    cell.amount += amount;
    cells.set(key, cell);
    led.set(month, (led.get(month) ?? 0) + amount);
    count.set(month, (count.get(month) ?? 0) + 1);
  }
  for (const r of summary) sum.set(r.month, (sum.get(r.month) ?? 0) + r.amount);
  const total = (list) => list.reduce((t, r) => t + r.amount, 0);
  const spending = [];
  for (const month of new Set([...touched, ...sum.keys()])) {
    const rows = summary.filter((r) => r.month === month);
    if (!touched.has(month)) {
      basis.set(month, { basis: "summary", ledger: null, summary: sum.get(month) ?? null, count: 0, kept: 0, unallocated: 0 });
      spending.push(...rows);
      continue;
    }
    const kept = rows.filter((r) => r.accountId && !covered(r.accountId, month));
    const unnamed = rows.filter((r) => !r.accountId);
    basis.set(month, { basis: "ledger", ledger: led.get(month) ?? 0, summary: sum.has(month) ? sum.get(month) : null, count: count.get(month) ?? 0, kept: total(kept), unallocated: total(unnamed) });
    spending.push(...[...cells.values()].filter((c) => c.month === month), ...kept);
  }
  return { spending, basis };
}
