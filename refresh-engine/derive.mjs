// The figures that follow from the verified records, computed by the same
// code the app shows them with. Nothing here is a second set of rules: the
// spending test, the pairing of transfers, the two-day payment target and
// the totals are the app's own functions.
//
// Used to say what the numbers are after a run, and to show where a
// hand-kept summary disagrees with the records. It writes nothing.

import { toByKey } from "../src/datastore.mjs";
import { decode } from "../src/schema.mjs";
import { deadlines, totals, DEFAULT_BUFFER_DAYS } from "../src/calc.mjs";
import { addDays } from "../src/dates.mjs";
import { isSpending, moneyMoved, section, signed } from "../src/ledger.mjs";

// config.countedIn: { "<account name>": "<account whose balance already includes it>" },
// for brokerage cash that is also listed as an account of its own.
// state.positions and state.liabilities: what providers last delivered.
export function derive(doc, today, config = {}, state = {}) {
  const model = decode(toByKey(doc).byKey);
  const rows = model.transactions.filter((r) => r.date && r.amount !== null);

  // Spending by month and category, from the records alone, in cents.
  // Income, transfers, repayments and investment funding are not in it,
  // whatever their sign: the status decides, not the direction.
  const months = {};
  const sections = {};
  for (const r of rows) {
    const month = r.date.slice(0, 7), where = section(r);
    sections[month] = sections[month] ?? { spending: 0, review: 0, repayments: 0, income: 0, transfers: 0, ignored: 0 };
    sections[month][where] += 1;
    if (!isSpending(r)) continue;
    const m = (months[month] = months[month] ?? { netCents: 0, records: 0, categories: {} });
    m.netCents += signed(r); m.records += 1;
    m.categories[r.category || "Uncategorised"] = (m.categories[r.category || "Uncategorised"] ?? 0) + signed(r);
  }

  // Where the summary tab and the records give different figures for a
  // month and category the records cover. Reported, never settled here.
  const summary = new Map();
  for (const r of model.summary ?? []) if (r.month && r.amount !== null) summary.set(`${r.month}|${r.category}`, (summary.get(`${r.month}|${r.category}`) ?? 0) + r.amount);
  const disagreements = [];
  for (const [month, m] of Object.entries(months)) for (const [category, cents] of Object.entries(m.categories)) {
    const listed = summary.get(`${month}|${category}`);
    if (listed !== undefined && listed !== cents) disagreements.push({ month, category, recordsCents: cents, summaryCents: listed });
  }

  // Movements between the owner's own accounts, each counted once.
  const byName = new Map(model.accounts.map((a) => [a.name, a]));
  const accountOf = (r) => byName.get(r.account) ?? null;
  const moved = {};
  for (const month of Object.keys(sections)) {
    const out = {};
    for (const [label, kinds] of [["repayments", ["repayment", "reversal"]], ["transfers", ["transfer", "investment"]]]) {
      const group = rows.filter((r) => kinds.includes(r.kind) && !isSpending(r) && r.status !== "review");
      const m = moneyMoved(group, month, accountOf);
      out[label] = { pairs: m.pairs, matchedCents: m.matched, unpairedOut: m.outOnly.count, unpairedIn: m.inOnly.count, settled: m.settled };
    }
    moved[month] = out;
  }

  // Payments: the issuer's due date and the target two days before it.
  const due = deadlines(model, today).map((d) => ({ account: d.account, due: d.due, payBy: d.payBy, state: d.state, target: d.bufferSource }));

  // Totals. Each listed account counts once; an account listed twice would
  // count twice, so repeats are named.
  const t = totals(model);
  const seen = new Map();
  for (const a of model.accounts) seen.set(a.name, (seen.get(a.name) ?? 0) + 1);
  // An account whose money is already inside another listed account's
  // balance is taken out of the total, by name, so it counts once.
  const inside = Object.keys(config.countedIn ?? {}).filter((name) => byName.has(name) && byName.has(config.countedIn[name]));
  const doubled = inside.reduce((sum, name) => { const a = byName.get(name); return sum + (a.balance === null ? 0 : a.type === "credit" || a.type === "loan" || a.type === "liability" ? -a.balance : a.balance); }, 0);

  // Holdings as last delivered, per account and provider: value, and how much of it is cash.
  const investments = {};
  for (const [key, p] of Object.entries(state.positions ?? {})) {
    const cash = p.holdings.filter((h) => h.cash === true);
    investments[key] = { asOf: p.asOf, positions: p.holdings.length - cash.length, valueCents: p.holdings.reduce((t, h) => t + h.valueCents, 0), cashCents: cash.reduce((t, h) => t + h.valueCents, 0) };
  }
  // Statements as last delivered: the issuer's date and the target two days before it.
  const owed = {};
  for (const [name, l] of Object.entries(state.liabilities ?? {})) owed[name] = { asOf: l.asOf, dueDate: l.dueDate ?? null, payBy: l.dueDate ? addDays(l.dueDate, -DEFAULT_BUFFER_DAYS) : null, minimumCents: l.minimumCents ?? null, statementCents: l.statementCents ?? null };

  return {
    months, sections, disagreements, moved, deadlines: due, bufferDays: DEFAULT_BUFFER_DAYS,
    totals: { cashCents: t.cash, investmentsCents: t.investments, debtCents: t.debt, loansCents: t.loans, netWorthCents: t.netWorth - doubled, countedOnce: inside, partial: t.partial, balancesMissing: t.missing.length },
    investments, statements: owed,
    repeatedAccounts: [...seen].filter(([, n]) => n > 1).map(([name]) => name),
  };
}
