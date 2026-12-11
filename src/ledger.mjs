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

// Which section of the Spending page a row belongs to. Every row is in
// exactly one, so a repayment or a transfer can never be read as spending.
export function section(row) {
  if (row.status === "review") return "review";
  if (isSpending(row)) return "spending";
  if (row.kind === "repayment" || row.kind === "reversal") return "repayments";
  if (row.kind === "income") return "income";
  return "transfers";
}

// One set of monthly spending rows from two sources, chosen by coverage and
// never by which figure is larger: a refund or a correction can rightly
// make the ledger smaller than an older summary.
//
// - An account is covered by the ledger from the month of its first ledger
//   row to the month of its last, whatever those rows are. Inside that span
//   the ledger is the only source for it, even for a month with no rows.
// - A summary row that names an account (Account ID) is used only for
//   months outside that account's span.
// - A summary row that names no account cannot be matched to anything. It
//   is used only for a month the ledger does not touch at all; otherwise it
//   is left out and reported, never added to transactions.
// The two sources are never added together for the same account and month.
export function mergeSpending(summary, transactions) {
  const basis = new Map();
  const all = (transactions ?? []).filter((r) => r.status && r.date);
  const ledger = all.filter((r) => isSpending(r) && r.amount !== null);
  if (!all.length) return { spending: summary, basis };
  const span = new Map(), touched = new Set();
  const who = (r) => flat(r.accountId) || `name:${flat(r.account)}`;
  for (const r of all) {
    const month = r.date.slice(0, 7), s = span.get(who(r));
    touched.add(month);
    span.set(who(r), s ? { first: month < s.first ? month : s.first, last: month > s.last ? month : s.last } : { first: month, last: month });
  }
  const covered = (id, month) => { const s = span.get(flat(id)); return Boolean(s) && month >= s.first && month <= s.last; };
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
  const spending = [];
  const total = (list) => list.reduce((t, r) => t + r.amount, 0);
  const ledgerHas = new Set(ledger.map((r) => `${r.date.slice(0, 7)}|${flat(r.accountId)}`));
  for (const month of new Set([...touched, ...sum.keys()])) {
    const rows = summary.filter((r) => r.month === month);
    const named = rows.filter((r) => r.accountId), unnamed = rows.filter((r) => !r.accountId);
    const kept = named.filter((r) => !covered(r.accountId, month));
    // A named summary inside its account's span, for a month where that
    // account has no spending in the ledger: the two disagree.
    const conflict = named.filter((r) => covered(r.accountId, month) && r.amount !== 0 && !ledgerHas.has(`${month}|${flat(r.accountId)}`));
    const fromSummary = touched.has(month) ? kept : [...kept, ...unnamed];
    const whole = !touched.has(month) && kept.length === named.length;
    basis.set(month, { basis: whole ? "summary" : "ledger", ledger: touched.has(month) ? led.get(month) ?? 0 : null, summary: sum.has(month) ? sum.get(month) : null, count: count.get(month) ?? 0, kept: whole ? 0 : total(fromSummary), unallocated: touched.has(month) ? total(unnamed) : 0, conflict: total(conflict) });
    spending.push(...[...cells.values()].filter((c) => c.month === month), ...fromSummary);
  }
  return { spending, basis };
}
