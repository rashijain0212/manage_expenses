// Synthetic fixtures only. Expected figures are worked out by hand in the
// comments beside them, not copied from the code's output.
import test from "node:test";
import assert from "node:assert/strict";
import { TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { analyze, observations, recurring, samePeriod } from "../src/analytics.mjs";
import { isMinor, section } from "../src/ledger.mjs";
import { displayLabel } from "../src/labels.mjs";
import { monthSpending } from "../src/calc.mjs";
import { LEDGER_HEADER } from "../src/importer.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const tx = (o) => LEDGER_HEADER.map((h) => o[h] ?? "");
const ledgerModel = (rows) => { const v = values({ transactions: [LEDGER_HEADER, ...rows.map(tx)], spending: [["Month", "Category", "Net USD", "Source"]] }); return decode(v); };
const row = (id, date, description, amount, category, type, account, status, more = {}) => ({ "Transaction ID": id, Date: date, Description: description, Merchant: description, "Amount USD": amount, Category: category, Type: type, Account: account, "Spending status": status, Currency: "USD", ...more });
const ctx = (m, ui = {}, masked = false) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });

// TODAY is 2026-12-11. December is in progress; November is complete.
const ROWS = [
  row("R1", "2026-12-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
  row("R2", "2026-12-02", "Gadget Barn", 300, "Shopping", "Purchase", "Red Card", "Included", { Subcategory: "electronics" }),
  row("R3", "2026-12-03", "Big Box", 40, "Shopping", "Purchase", "Red Card", "Included", { Subcategory: "superstores" }),
  row("R4", "2026-12-04", "Big Box", -40, "Shopping", "Refund", "Red Card", "Included", { Subcategory: "superstores" }),
  row("R5", "2026-12-05", "Tiny Togs", 20, "Shopping", "Purchase", "Red Card", "Included", { Subcategory: "clothing accessories" }),
  row("R6", "2026-12-06", "Tiny Togs", -5, "Shopping", "Refund", "Red Card", "Included", { Subcategory: "clothing accessories" }),
  row("R7", "2026-12-07", "Noodle Cart", 25, "Dining", "Purchase", "Blue Card", "Included", { Subcategory: "delivery" }),
  row("R8", "2026-12-08", "Monthly fee", 0.5, "Financial", "Fee", "Checking", "Included", { Subcategory: "other bank fees" }),
  row("R9", "2026-12-05", "Red Card payment", 400, "Card payment", "Card repayment", "Checking", "Excluded"),
  row("R10", "2026-12-05", "Payment received", -400, "Card payment", "Card repayment", "Red Card", "Excluded"),
  row("R11", "2026-12-06", "Brokerage funding", 300, "Investment", "Transfer", "Checking", "Excluded"),
  row("R12", "2026-12-07", "Employer payroll", -3000, "Salary", "Income", "Checking", "Excluded"),
  row("R13", "2026-12-08", "Adjustment", 0.11, "", "Adjustment", "Red Card", "Review"),
  row("R14", "2026-12-08", "Adjustment", -0.14, "", "Adjustment", "Red Card", "Review"),
  row("R15", "2026-12-09", "Unknown debit", 42, "", "Adjustment", "Red Card", "Review"),
  // November: 1,500 rent; 100 by the 10th; 60 on the 20th.
  row("N1", "2026-11-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
  row("N2", "2026-11-10", "Gadget Barn", 100, "Shopping", "Purchase", "Red Card", "Included"),
  row("N3", "2026-11-20", "Noodle Cart", 60, "Dining", "Purchase", "Blue Card", "Included"),
];
// December: 1,500 + 300 + 40 − 40 + 20 − 5 + 25 + 0.50 = 1,840.50.
// Gross 1,885.50, refunds 45.00. Everyday (no housing) 340.50.

test("an unidentified record under $1 is a minor adjustment: kept, set aside, never spending or review", () => {
  const m = ledgerModel(ROWS);
  const a = analyze(m, { months: ["2026-12"] });
  assert.deepEqual(a.sections.ignored.map((r) => r.id).sort(), ["R13", "R14"]);
  assert.deepEqual(a.sections.review.map((r) => r.id), ["R15"], "an unidentified record of $1 or more still waits for review");
  assert.equal(monthSpending(m, "2026-12").total, 184050, "the total is what it was without them");
  // A classified fee under $1 is counted as before.
  assert.equal(section(m.transactions.find((r) => r.id === "R8")), "spending");
  assert.equal(isMinor({ status: "review", amount: 100 }), false, "exactly $1 is not under $1");
  assert.equal(isMinor({ status: "review", amount: null }), false, "an unreadable amount is not minor");
  assert.equal(isMinor({ status: "included", amount: 5 }), false);
  assert.equal(m.transactions.filter((r) => /^R1[34]$/.test(r.id)).length, 2, "the source records are still there");
  assert.deepEqual(analyze(m, { months: ["2026-12"], type: "ignored" }).rows.map((r) => r.id).sort(), ["R13", "R14"]);
  assert.equal(analyze(m, { months: ["2026-12"], type: "review" }).rows.length, 1);
  const page = views.spending(ctx(m));
  assert.match(page, /1 record needs review/);
  assert.match(views.home(ctx(m)), /1 record needs review/);
});

test("totals are the same under every view and filter", () => {
  const m = ledgerModel(ROWS);
  const spend = analyze(m, { months: ["2026-12"], type: "spending" });
  assert.deepEqual([spend.total, spend.gross, spend.refunds, spend.count, spend.refundCount], [184050, 188550, 4500, 6, 2]);
  assert.equal(spend.gross - spend.refunds, spend.total);
  // Purchases and refunds filters split the same rows and add back up.
  const buys = analyze(m, { months: ["2026-12"], type: "purchase" }), back = analyze(m, { months: ["2026-12"], type: "refund" });
  assert.equal(buys.total + back.total, spend.total);
  // Categories add up to the total; so do merchants; so do accounts.
  assert.equal(spend.categories.reduce((t, c) => t + c.total, 0), spend.total);
  assert.equal(spend.merchants.reduce((t, x) => t + x.total, 0), spend.total);
  for (const c of spend.categories) assert.equal(analyze(m, { months: ["2026-12"], type: "spending", category: c.category }).total, c.total, c.category);
  // Without housing: 340.50 everywhere.
  const every = analyze(m, { months: ["2026-12"], type: "spending", noHousing: true });
  assert.equal(every.total, 34050);
  assert.equal(monthSpending(m, "2026-12").excludingHousing, 34050);
  const html = views.spending(ctx(m));
  assert.match(html, /<strong class="figure num">\$1,840\.50<\/strong>/);
  assert.match(html, /Everyday spending<\/dt><dd class="num">\$340\.50/);
  assert.match(html, /6 purchases<\/dt><dd class="num">\$1,885\.50[\s\S]*?2 refunds<\/dt><dd class="num good-text">−\$45\.00[\s\S]*?Net<\/dt><dd class="num">\$1,840\.50/);
  const off = views.spending(ctx(m, { noHousing: true }));
  assert.match(off, /<strong class="figure num">\$340\.50<\/strong>/);
  assert.doesNotMatch(off, /Lakeview|>Housing</);
  assert.match(views.spending(ctx(m, { noHousing: true, spendTab: "transactions" })), /Net spending<\/dt><dd class="num ">\$340\.50/);
  assert.doesNotMatch(views.spending(ctx(m, { noHousing: true, spendTab: "insights" })), /Lakeview/);
  // Repayments, transfers and income are in no spending figure.
  for (const type of ["repayment", "transfer", "income"]) assert.equal(analyze(m, { months: ["2026-12"], type }).total, 0, type);
});

test("labels are shown clean and the source names are kept", () => {
  assert.equal(displayLabel("clothing accessories"), "Clothing & Accessories");
  assert.equal(displayLabel("digital other services"), "Digital Services");
  assert.equal(displayLabel("other bank fees"), "Bank Fees");
  assert.equal(displayLabel("superstores"), "General Merchandise");
  assert.equal(displayLabel("delivery"), "Food Delivery");
  assert.equal(displayLabel("Food delivery"), "Food Delivery");
  assert.equal(displayLabel("department stores"), "Department Stores");
  assert.equal(displayLabel("Software & AI"), "Software & AI", "a name already written as a label is left alone");
  const m = ledgerModel(ROWS);
  assert.equal(m.transactions.find((r) => r.id === "R5").subcategory, "clothing accessories", "the record keeps its own wording");
  const out = views.transactionExport(ctx(m, { spendTab: "transactions" }));
  assert.ok(out.rows.some((r) => r[4] === "clothing accessories"), "and so does the exported file");
  const html = views.spending(ctx(m));
  assert.match(html, /Clothing &amp; Accessories/);
  assert.match(html, /General Merchandise <span class="meta">net<\/span>/, "a subcategory refunded in full shows as net zero");
  assert.doesNotMatch(html, /clothing accessories|superstores|other bank fees/);
  // Filtering by the shown label finds the rows.
  assert.equal(analyze(m, { months: ["2026-12"], type: "spending", subcategory: "General Merchandise" }).rows.length, 2);
});

test("a month in progress is set against the same days of the month before, or not at all", () => {
  // Every account needs records from before November began, or its
  // November is not known to be whole: without them there is no comparison.
  assert.equal(samePeriod(ledgerModel(ROWS), "2026-12", TODAY).available, false);
  const m = ledgerModel([...ROWS, row("O1", "2026-10-15", "Gadget Barn", 10, "Shopping", "Purchase", "Red Card", "Included"), row("O2", "2026-10-16", "Noodle Cart", 10, "Dining", "Purchase", "Blue Card", "Included")]);
  // The data was refreshed on the 10th, so both months run through the
  // 10th: December 1,840.50; November 1,500 + 100 = 1,600.
  const same = samePeriod(m, "2026-12", TODAY);
  assert.deepEqual([same.available, same.current, same.prior, same.delta, same.through], [true, 184050, 160000, 24050, "2026-11-10"]);
  assert.deepEqual([samePeriod(m, "2026-12", TODAY, { noHousing: true }).current, samePeriod(m, "2026-12", TODAY, { noHousing: true }).prior], [34050, 10000]);
  const html = views.spending(ctx(m));
  assert.match(html, /\$240\.50 more than the same days of November \(\$1,600\.00 through Nov 10; data recorded to Dec 10\)/);
  assert.doesNotMatch(html, /\$1,660\.00\)/, "the full earlier month is not the comparison");
  assert.equal(samePeriod(m, "2026-11", TODAY).available, false, "a finished month uses the full-month comparison");
  // A month known only as totals has no dates to cut at.
  const v = values({ transactions: [LEDGER_HEADER, tx(ROWS[1])] });
  const totalsOnly = decode(v);
  assert.equal(samePeriod(totalsOnly, "2026-12", TODAY).available, false);
  assert.match(views.spending(ctx(totalsOnly)), /Still in progress, so it is not set against a full month/);
});

test("insights: zero-net merchants leave the ranking, fees and refunds are named, housing stays out", () => {
  const m = ledgerModel(ROWS);
  const o = observations(m, "2026-12", TODAY);
  assert.equal(o.everyday, 34050);
  assert.deepEqual(o.merchants.map((x) => [x.name, x.total]), [["Gadget Barn", 30000], ["Noodle Cart", 2500], ["Tiny Togs", 1500], ["Monthly fee", 50]]);
  assert.deepEqual(o.zeroNet.map((x) => x.name), ["Big Box"]);
  assert.equal(o.a.merchants.find((x) => x.name === "Big Box").rows.length, 2, "its history is still whole");
  assert.deepEqual([o.fees.count, o.fees.total], [1, 50]);
  assert.deepEqual([o.refunds.count, o.refunds.total], [2, 4500]);
  assert.equal(o.topCategory.category, "Shopping");
  assert.deepEqual(o.movers, [], "no category change is claimed while the month is in progress");
  const html = views.spending(ctx(m, { spendTab: "insights" }));
  assert.match(html, /1 merchant netted to zero/);
  assert.doesNotMatch(html, /Average purchase/);
});

test("recurring: confirmed and pattern-only are kept apart, and only a running monthly charge gets a next date", () => {
  const rows = ["2026-09", "2026-10", "2026-11", "2026-12"].flatMap((mo, i) => [
    row(`S${i}`, `${mo}-04`, "Stream Box", 12, "Subscriptions", "Purchase", "Red Card", "Included"),
    row(`G${i}`, `${mo}-06`, "Yoga Loft", 40, "Health", "Purchase", "Red Card", "Included"),
  ]);
  const m = ledgerModel(rows);
  const list = recurring(m);
  const sub = list.find((r) => r.name === "Stream Box"), maybe = list.find((r) => r.name === "Yoga Loft");
  assert.deepEqual([sub.kind, sub.next, sub.ended], ["confirmed", "2027-01-04", false]);
  assert.equal(maybe.kind, "possible");
  const html = views.spending(ctx(m, { spendTab: "recurring" }));
  assert.match(html, /Active subscriptions[\s\S]*Stream Box[\s\S]*expected around Jan 4/);
  assert.match(html, /Possible subscriptions[\s\S]*Yoga Loft<\/strong><span class="tag check">Pattern only/);
  assert.doesNotMatch(html.split("Possible subscriptions")[1], /expected around/, "no renewal date for a pattern");
});

test("Home holds cash flow apart from spending, and a repayment recorded on both sides is one payment", () => {
  const m = ledgerModel(ROWS);
  const home = views.home(ctx(m));
  const flow = home.split("<h2>Cash flow</h2>")[1].split("</section>")[0];
  assert.match(flow, /Card repayments[\s\S]*?\$400\.00/);
  assert.doesNotMatch(flow, /\$800\.00/, "the two sides of one repayment are not added together");
  assert.match(flow, /Income[\s\S]*?\$3,000\.00/);
  assert.match(flow, /Transfers[\s\S]*?\$300\.00/);
  assert.match(flow, /not added together/);
  const page = views.spending(ctx(m));
  assert.doesNotMatch(page, /Red Card payment|Brokerage funding|Employer payroll/, "none of it is on the Spending overview");
  // Hide amounts covers the new Home panel too.
  assert.doesNotMatch(views.home(ctx(m, {}, true)).split("<h2>Cash flow</h2>")[1].split("</section>")[0], /\$\s?\d/);
});
