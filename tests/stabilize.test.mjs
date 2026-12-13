// Synthetic fixtures only. Expected figures are worked out by hand in the
// comments beside them, not copied from the code's output.
import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY, values } from "./fixtures.mjs";
import { decode, vaultLink } from "../src/schema.mjs";
import { recommend } from "../src/benefits.mjs";
import { analyze } from "../src/analytics.mjs";
import { activityKind, mergeSpending, section } from "../src/ledger.mjs";
import { LEDGER_HEADER, flagDuplicates, parseImport, toCsv, toLedgerRows } from "../src/importer.mjs";
import { monthSpending } from "../src/calc.mjs";
import { createRefresher } from "../src/refresh.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const RULES = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Applies to", "Merchants", "Purchase types", "Payment method", "Activation", "Cap group", "Cap type", "Cap remaining", "Verified", "Excluded merchants"];
const rule = (o) => RULES.map((h) => o[h] ?? "");
const cards = (...rows) => model({ benefits: [RULES, ...rows.map(rule)] });
const pick = (m, query, amount = null, opts = {}) => recommend(m, TODAY, query, amount, opts);
const ctx = (m, ui = {}, masked = false) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });

// A card with a store rate, a wallet rate and a card-number rate, each
// doubled by a promotion that shares one capped allowance of extra cash back.
const fruit = (left, card = "Blue Card") => [
  { Card: card, "Benefit / category": "Fruit store (promotion)", Rate: 6, Unit: "%", Status: "Verified", "Applies to": "Merchants", Merchants: "Fruit", "Cap group": "Promo", "Cap type": "Extra cashback", "Cap remaining": left, Cap: "$100 extra" },
  { Card: card, "Benefit / category": "Phone wallet (promotion)", Rate: 4, Unit: "%", Status: "Verified", "Applies to": "Everyday", "Payment method": "Wallet", "Cap group": "Promo", "Cap type": "Extra cashback", Cap: "$100 extra" },
  { Card: card, "Benefit / category": "Card number (promotion)", Rate: 2, Unit: "%", Status: "Verified", "Applies to": "Everyday", "Payment method": "Card", "Cap group": "Promo", "Cap type": "Extra cashback", Cap: "$100 extra" },
  { Card: card, "Benefit / category": "Fruit store", Rate: 3, Unit: "%", Status: "Verified", "Applies to": "Merchants", Merchants: "Fruit" },
  { Card: card, "Benefit / category": "Phone wallet", Rate: 2, Unit: "%", Status: "Verified", "Applies to": "Everyday", "Payment method": "Wallet" },
  { Card: card, "Benefit / category": "Card number", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday", "Payment method": "Card" },
];

test("a store's own rate is not given to a service that shares its name", () => {
  const m = cards(...fruit(""));
  assert.equal(pick(m, "Fruit").best.named, true);
  // "Fruit Services" is a different merchant: only the everyday rates fit.
  const service = pick(m, "Fruit Services");
  assert.equal(service.best.named, false);
  assert.equal(service.matched, false);
  assert.ok(service.options.every((o) => !/Fruit store/.test(o.rule.category)));
  // The same holds for a rule written in words, in both directions.
  const words = model({ benefits: [["Card", "Benefit / category", "Rate", "Unit", "Status"], ["Red Card", "Fruit Services", 5, "%", "Verified"], ["Red Card", "Fruit and partners", 3, "%", "Verified"], ["Red Card", "Other purchases", 1, "%", "Verified"]] });
  assert.equal(pick(words, "Fruit").best.rate, 3);
  assert.equal(pick(words, "Fruit Services").best.rate, 5);
});

test("what a rule leaves out is left out, structured or not", () => {
  const m = cards(
    { Card: "Red Card", "Benefit / category": "Grocery stores (excluding Bigmart)", Rate: 5, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Groceries" },
    { Card: "Red Card", "Benefit / category": "Clubs", Rate: 4, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Groceries", "Excluded merchants": "Cornerclub, Otherclub" },
    { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" },
  );
  assert.equal(pick(m, "Corner Grocer", null, { category: "Groceries" }).best.rate, 5);
  assert.equal(pick(m, "Bigmart", null, { category: "Groceries" }).best.rate, 4, "the 5% rule names Bigmart as left out");
  assert.equal(pick(m, "Cornerclub", null, { category: "Groceries" }).best.rate, 5, "the 4% rule lists it as excluded; the 5% rule still fits");
});

test("the way of paying rules rates in and out in both directions", () => {
  const m = cards(...fruit("").slice(3));
  // Paying by phone: the wallet rate, and never the card-number rate.
  const wallet = pick(m, "Corner Shop", 10000, { method: "wallet" });
  assert.equal(wallet.best.rate, 2);
  assert.match(wallet.best.rule.category, /Phone wallet/);
  // Whether an unnamed store takes the phone wallet is not known, so the
  // certain answer is the same card paid with its number.
  assert.equal(wallet.best.conditional, true);
  assert.equal(wallet.sure.rate, 1);
  assert.equal(wallet.sure.method, "card");
  // Paying with the card number: the wallet rate is out.
  const card = pick(m, "Corner Shop", 10000, { method: "card" });
  assert.equal(card.best.rate, 1);
  assert.equal(card.best.reward, "$1.00");
  // At the store the card names, paying by phone earns the store's rate.
  assert.equal(pick(m, "Fruit", null, { method: "wallet" }).best.rate, 3);
});

test("a purchase that runs past a cap earns the promotion on part and the standard rate on the rest", () => {
  // $10.00 of extra cash back is left. The promotion adds 3 points (6% over
  // the standard 3%), so $10.00 of extra covers $333.33 of spending.
  // $1,000 earns 3% throughout ($30.00) plus the $10.00: $40.00, 4% in all.
  const part = pick(cards(...fruit(10)), "Fruit", 100000);
  assert.equal(part.best.reward, "$40.00");
  assert.equal(part.best.rateText, "4% on this purchase");
  assert.equal(part.best.fullRate, "6%");
  assert.match(part.best.conditions.join(" "), /Only \$333\.33 of this purchase earns 6% before the cap is reached\. The rest earns 3%/);
  // The other promotional rates are never the fallback: with the wallet the
  // standard rate for this store is still its own 3%, not the 4% promotion.
  assert.equal(pick(cards(...fruit(10)), "Fruit", 100000, { method: "wallet" }).best.reward, "$40.00");
  // A small purchase fits inside the allowance: 6% of $100.
  assert.equal(pick(cards(...fruit(10)), "Fruit", 10000).best.reward, "$6.00");
  // Used up: the whole promotion is gone, for every rule that shares it.
  const none = pick(cards(...fruit(0)), "Fruit", 100000);
  assert.equal(none.best.rate, 3);
  assert.equal(none.best.reward, "$30.00");
  assert.equal(pick(cards(...fruit(0)), "Corner Shop", 10000, { method: "card" }).best.rate, 1);
  // Not recorded: the promotion is shown as possible, the standard rate as certain.
  const unknown = pick(cards(...fruit("")), "Fruit", 100000);
  assert.equal(unknown.best.rate, 6);
  assert.equal(unknown.best.conditional, true);
  assert.equal(unknown.sure.rate, 3);
  // A cap on spending: $100.00 of 5% spending is left and the purchase is
  // $300. 5% of $100 is $5.00, 1% of the other $200 is $2.00: $7.00.
  const spend = cards(
    { Card: "Red Card", "Benefit / category": "Quarterly groceries", Rate: 5, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Groceries", "Cap type": "Spending", "Cap remaining": 100, Cap: "$1,500 per quarter", Activation: "Activated" },
    { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" },
  );
  assert.equal(pick(spend, "Groceries", 30000).best.reward, "$7.00");
});

test("the best card is the one that earns the most on this purchase, not the highest headline", () => {
  // Red: 6% with $1.00 of extra left over a 3% base → $33.33 at 6% and the
  // rest of $500 at 3%: $15.00 + $1.00 = $16.00. Blue: a flat 3.5% = $17.50.
  const m = cards(...fruit(1, "Red Card"), { Card: "Blue Card", "Benefit / category": "Everything", Rate: 3.5, Unit: "%", Status: "Verified", "Applies to": "Everyday" });
  const r = pick(m, "Fruit", 50000);
  assert.equal(r.best.card, "Blue Card");
  assert.equal(r.best.reward, "$17.50");
  assert.equal(r.options.find((o) => o.card === "Red Card").reward, "$16.00");
  // With no amount there is nothing to prorate, so the headline rate leads.
  assert.equal(pick(m, "Fruit").best.card, "Red Card");
});

test("a cashback match counts only when its own conditions are met", () => {
  const base = [
    { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" },
    { Card: "Blue Card", "Benefit / category": "Other purchases", Rate: 1.5, Unit: "%", Status: "Verified", "Applies to": "Everyday" },
    { Card: "Red Card", "Benefit / category": "Quarterly restaurants", Rate: 5, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Restaurants", Activation: "Required" },
  ];
  const match = (o) => ({ Card: "Red Card", "Benefit / category": "First-year Cashback Match", Rate: 2, Unit: "x", ...o });
  // Confirmed: 1% doubled later is worth 2%, more than Blue's 1.5%.
  const sure = pick(cards(...base, match({ Status: "Verified" })), "Hardware", 10000);
  assert.equal(sure.best.card, "Red Card");
  assert.equal(sure.best.rate, 1, "the match is never folded into the rate");
  assert.equal(sure.best.reward, "$1.00");
  assert.equal(sure.best.match.reward, "$2.00");
  // Not confirmed: shown, but it does not win the ranking.
  const maybe = pick(cards(...base, match({ Status: "User-reported" })), "Hardware", 10000);
  assert.equal(maybe.best.card, "Blue Card");
  assert.match(maybe.options.find((o) => o.card === "Red Card").match.text, /the match is not confirmed/);
  // An expired match is not mentioned at all.
  const over = pick(cards(...base, match({ Status: "Verified", "End / duration": "2026-11-30" })), "Hardware", 10000);
  assert.equal(over.options.find((o) => o.card === "Red Card").match, null);
  // A rate that needs activation is conditional; the certain answer is named.
  const quarter = pick(cards(...base), "Restaurants", 10000);
  assert.equal(quarter.best.rate, 5);
  assert.equal(quarter.best.conditional, true);
  assert.equal(quarter.sure.card, "Blue Card");
});

test("impossible rules are rejected and said so", () => {
  const m = cards(
    { Card: "Red Card", "Benefit / category": "Negative", Rate: "-5%", Unit: "%", "Applies to": "Everyday" },
    { Card: "Red Card", "Benefit / category": "Too high", Rate: 250, Unit: "%", "Applies to": "Everyday" },
    { Card: "Red Card", "Benefit / category": "Backwards", Rate: 9, Unit: "%", Start: "2026-12-31", "End / duration": "2026-01-01", "Applies to": "Everyday" },
    { Card: "Red Card", "Benefit / category": "Bad allowance", Rate: 4, Unit: "%", "Applies to": "Everyday", "Cap remaining": -20, Cap: "$50", "Cap type": "Sometimes" },
    { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" },
  );
  for (const words of [/cannot be negative/, /above 100%/, /ends before it starts/, /cap remaining is negative/, /cap type "Sometimes"/]) assert.ok(m.warnings.some((w) => words.test(w)), String(words));
  const r = pick(m, "Hardware", 10000);
  assert.deepEqual(r.options.map((o) => o.rule.category), ["Bad allowance"], "the capped rate with no usable allowance is offered, conditionally");
  assert.equal(r.best.conditional, true);
  assert.equal(r.sure.rate, 1);
});

const LEDGER = LEDGER_HEADER;
const tx = (o) => LEDGER.map((h) => o[h] ?? "");
const ledgerModel = (rows, extra = {}) => { const v = values({ transactions: [LEDGER, ...rows.map(tx)], ...extra }); v.accounts[0].push("Account ID"); v.accounts[1].push("CHK-1"); v.accounts[5].push("RED-1"); return decode(v); };
const row = (id, date, description, amount, category, type, account, status, more = {}) => ({ "Transaction ID": id, Date: date, Description: description, Merchant: description, "Amount USD": amount, Category: category, Type: type, Account: account, "Spending status": status, Currency: "USD", ...more });

test("repayments, transfers, income and reversals are never spending, and each row has one place", () => {
  const m = ledgerModel([
    row("A1", "2026-12-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
    row("A2", "2026-12-02", "Corner Grocer", 80, "Groceries", "Purchase", "Red Card", "Included"),
    row("A3", "2026-12-03", "Corner Grocer", -30, "Groceries", "Refund", "Red Card", "Included"),
    row("A4", "2026-12-04", "Late fee", 25, "Financial fees", "Fee", "Red Card", "Included"),
    row("A5", "2026-12-05", "Red Card payment", 400, "Card payment", "Card repayment", "Checking", "Excluded"),
    row("A6", "2026-12-05", "Payment received", -400, "Card payment", "Card repayment", "Red Card", "Excluded"),
    row("A7", "2026-12-06", "Payment returned", 400, "Card payment", "Payment reversal", "Red Card", "Excluded"),
    row("A8", "2026-12-07", "Sent to family", 800, "Family transfer", "Transfer", "Checking", "Excluded"),
    row("A9", "2026-12-08", "Brokerage funding", 300, "Investment", "Transfer", "Checking", "Excluded"),
    row("A10", "2026-12-09", "Employer payroll", -3000, "Salary", "Income", "Checking", "Excluded"),
    row("A11", "2026-12-10", "Card adjustment", 0.11, "", "Adjustment", "Red Card", "Review"),
  ], { spending: [["Month", "Category", "Net USD", "Source"]] });
  // Spending: 1,500 + 80 − 30 + 25 = 1,575.00. Nothing else.
  assert.equal(monthSpending(m, "2026-12").total, 157500);
  const a = analyze(m, { months: ["2026-12"] });
  assert.equal(a.total, 157500);
  assert.deepEqual(Object.fromEntries(Object.entries(a.sections).map(([k, rows]) => [k, rows.map((r) => r.id).sort()])), { repayments: ["A5", "A6", "A7"], transfers: ["A8", "A9"], income: ["A10"], review: [], ignored: ["A11"] });
  assert.deepEqual(m.transactions.map((r) => r.kind), ["purchase", "purchase", "refund", "fee", "repayment", "repayment", "reversal", "transfer", "investment", "income", "other"]);
  assert.equal(new Set(m.transactions.map(section)).size, 5);
  // The page says the same: the overview holds spending only, and every
  // other kind of record is one type filter away.
  const html = views.spending(ctx(m));
  assert.match(html, /<strong class="figure num">\$1,575\.00<\/strong>/);
  assert.doesNotMatch(html, /Red Card payment|Sent to family|payroll|Card adjustment/i);
  const typed = (type) => views.spending(ctx(m, { spendTab: "transactions", tx: { type } }));
  assert.match(typed("repayment"), /Red Card payment/); assert.match(typed("transfer"), /Sent to family/); assert.match(typed("income"), /Employer payroll/);
  assert.match(typed("ignored"), /Card adjustment/);
  assert.doesNotMatch(typed("review"), /Card adjustment/, "an unidentified record under $1 is not waiting for review");
  assert.doesNotMatch(html, /needs? review/, "and raises no review flag");
  const list = views.transactionList(ctx(m));
  assert.doesNotMatch(list, /Red Card payment|Payment received|Sent to family|payroll|adjustment/i);
  assert.match(list, /Late fee/);
  assert.doesNotMatch(html, /Only monthly totals are recorded/);
  // Hide amounts hides every figure in every section.
  assert.doesNotMatch(views.spending(ctx(m, {}, true)), /\$\s?\d/);
  // A type the sheet words differently still lands in the right place.
  assert.equal(activityKind("", "Family transfer", "other", "excluded"), "transfer");
  assert.equal(activityKind("Debit", "Card payment", "purchase", "excluded"), "repayment");
});

test("the ledger and the monthly summaries make one figure per month, never a sum of both", () => {
  const led = (date, amount, status = "included") => ({ date, amount, status, type: "purchase", category: "Groceries", account: "Red Card", accountId: "" });
  const summary = [{ month: "2026-10", category: "Groceries", amount: 50000, source: "x" }, { month: "2026-11", category: "Groceries", amount: 20000, source: "x" }, { month: "2026-09", category: "Groceries", amount: 7000, source: "x" }];
  const { spending, basis } = mergeSpending(summary, [led("2026-10-03", 12000), led("2026-11-03", 20000), led("2026-11-09", 500), led("2026-12-01", 900), led("2026-12-02", 100, "review")]);
  const total = (month) => spending.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
  // September: no transactions at all, so the summary. October to December:
  // the ledger, whichever figure is larger. October's summary names no
  // account, so it cannot be matched and is left out, never added.
  assert.deepEqual(["2026-09", "2026-10", "2026-11", "2026-12"].map((mo) => [basis.get(mo).basis, total(mo)]), [["summary", 7000], ["ledger", 12000], ["ledger", 20500], ["ledger", 900]]);
  assert.equal(basis.get("2026-10").unallocated, 50000);
  // Without a classified ledger nothing changes.
  assert.equal(mergeSpending(summary, []).spending, summary);
});

test("an imported statement becomes ledger rows that show up in analytics once", () => {
  const before = ledgerModel([row("A2", "2026-12-02", "Corner Grocer", 80, "Groceries", "Purchase", "Red Card", "Included", { "Account ID": "RED-1" })], { spending: [["Month", "Category", "Net USD", "Source"]] });
  const account = before.accounts.find((a) => a.name === "Red Card");
  assert.equal(account.id, "RED-1");
  const statement = "Date,Description,Amount\n2026-12-02,CORNER GROCER #12,80.00\n2026-12-06,Whole Foods Market,45.10\n2026-12-06,Whole Foods Market,45.10\n2026-12-07,Payment Thank You,-200.00\n2026-12-08,Mystery Vendor,12.00\n2026-12-09,Whole Foods Market,-5.10";
  const parsed = parseImport(statement);
  assert.deepEqual(parsed.errors, []);
  const flagged = flagDuplicates(parsed.rows, before.transactions, account);
  // The first line is already in the sheet. Two identical purchases on one
  // day are both kept, each with its own ID.
  assert.deepEqual(flagged.map((r) => r.duplicate), ["duplicate", "new", "new", "new", "new", "new"]);
  assert.equal(new Set(flagged.map((r) => r.id)).size, 6);
  assert.deepEqual(flagDuplicates(parseImport(statement).rows, before.transactions, account).map((r) => r.id), flagged.map((r) => r.id), "the same statement gives the same IDs every time");
  const fresh = flagged.filter((r) => r.duplicate === "new");
  const pasted = toLedgerRows(fresh, account).split("\n").map((line) => line.split("\t"));
  assert.ok(pasted.every((cells) => cells.length === LEDGER_HEADER.length));
  const col = (name) => LEDGER_HEADER.indexOf(name);
  // Money out is positive and money in is negative, as in the tab.
  assert.deepEqual(pasted.map((c) => [c[col("Amount USD")], c[col("Type")], c[col("Spending status")]]), [["45.10", "Purchase", "Included"], ["45.10", "Purchase", "Included"], ["-200.00", "Card repayment", "Excluded"], ["12.00", "Purchase", "Review"], ["-5.10", "Refund", "Included"]]);
  assert.ok(pasted.every((c) => c[col("Account ID")] === "RED-1" && c[col("Account")] === "Red Card" && /^IMP-RED-1-/.test(c[col("Transaction ID")])));
  assert.equal(pasted[0][col("Description")], "Whole Foods Market", "the statement's own wording is kept");
  // Pasted into the tab, the rows are read back and counted.
  const after = decode({ ...values({ spending: [["Month", "Category", "Net USD", "Source"]] }), accounts: values().accounts.map((r, i) => [...r, i === 0 ? "Account ID" : i === 5 ? "RED-1" : ""]), transactions: [LEDGER, tx(row("A2", "2026-12-02", "Corner Grocer", 80, "Groceries", "Purchase", "Red Card", "Included", { "Account ID": "RED-1" })), ...pasted] });
  // 80.00 + 45.10 + 45.10 − 5.10 = 165.10; the unknown vendor waits in review.
  assert.equal(analyze(after, { months: ["2026-12"] }).total, 16510);
  assert.equal(analyze(after, { months: ["2026-12"] }).sections.review.length, 1);
  assert.equal(analyze(after, { months: ["2026-12"] }).sections.repayments.length, 1);
  // Importing the same statement again adds nothing.
  assert.ok(flagDuplicates(parseImport(statement).rows, after.transactions, account).every((r) => r.duplicate === "duplicate"));
  // A bank account pays out: the same payment line is money out there.
  const bank = toLedgerRows(flagDuplicates(parseImport("2026-12-07,Red Card payment,200.00,Payment").rows, [], { name: "Checking", id: "CHK-1", type: "bank" }), { name: "Checking", id: "CHK-1", type: "bank" }).split("\t");
  assert.equal(bank[col("Amount USD")], "200.00");
  // Text a spreadsheet would run as a formula is defused, in rows and files.
  const evil = flagDuplicates(parseImport('2026-12-01\t=HYPERLINK("http://x","y")\t5.00').rows, [], account);
  assert.match(toLedgerRows(evil, account), /\t'=HYPERLINK/);
  assert.match(toCsv(["A"], [['=1+1, "q"']]), /"'=1\+1, ""q"""/);
});

test("a transaction ID listed twice is counted once", () => {
  const m = ledgerModel([row("D1", "2026-12-02", "Corner Grocer", 80, "Groceries", "Purchase", "Red Card", "Included"), row("D1", "2026-12-02", "Corner Grocer", 80, "Groceries", "Purchase", "Red Card", "Included"), row("", "2026-12-03", "Cafe", 5, "Dining", "Purchase", "Red Card", "Included"), row("", "2026-12-03", "Cafe", 5, "Dining", "Purchase", "Red Card", "Included")], { spending: [["Month", "Category", "Net USD", "Source"]] });
  // One D1, and both cafe visits: they have no ID to say they are the same.
  assert.equal(monthSpending(m, "2026-12").total, 9000);
  assert.ok(m.warnings.some((w) => /D1 twice/.test(w)));
});

test("search looks through every transaction, then pages the result", () => {
  const many = Array.from({ length: 1200 }, (_, i) => row(`M${i}`, `2026-12-${String(1 + (i % 28)).padStart(2, "0")}`, i === 1199 ? "Needle Bakery" : `Shop ${i % 40}`, 1 + (i % 7), "Shopping", "Purchase", "Red Card", "Included"));
  // The needle is dated the 28th of the month among 1,200 rows; put it last
  // in date order so it is far past the first page.
  many[1199]["Date"] = "2026-12-01";
  const m = ledgerModel(many, { spending: [["Month", "Category", "Net USD", "Source"]] });
  const first = views.transactionList(ctx(m));
  assert.equal((first.match(/class="tx-row"/g) ?? []).length, 100, "one page at a time");
  assert.match(first, /1200 transactions in December 2026, showing the latest 100/);
  assert.doesNotMatch(first, /Needle Bakery/);
  const hit = views.transactionList(ctx(m, { tx: { q: "needle" } }));
  assert.match(hit, /Needle Bakery/);
  assert.match(hit, /1 match in December 2026/);
  assert.equal((views.transactionList(ctx(m, { tx: { shown: 300 } })).match(/class="tx-row"/g) ?? []).length, 300);
  assert.match(views.transactionList(ctx(m, { tx: { q: "no such store" } })), /Every transaction in this range was searched/);
  // The export holds every found row, not the page on screen.
  assert.equal(views.transactionExport(ctx(m)).rows.length, 1200);
  assert.equal(views.transactionExport(ctx(m, { tx: { q: "shop 17" } })).rows.length, 30);
});

test("thousands of transactions stay quick", () => {
  const many = Array.from({ length: 6000 }, (_, i) => row(`P${i}`, `202${4 + (i % 3)}-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, `Store ${i % 300}`, 5 + (i % 90), ["Groceries", "Dining", "Shopping", "Travel"][i % 4], "Purchase", i % 2 ? "Red Card" : "Blue Card", "Included"));
  const m = ledgerModel(many, { spending: [["Month", "Category", "Net USD", "Source"]] });
  const start = performance.now();
  const a = analyze(m, {});
  const html = views.spending(ctx(m, { tx: { period: "all" } }));
  views.transactionList(ctx(m, { tx: { period: "all", q: "store 12" } }));
  const took = performance.now() - start;
  assert.equal(a.count, 6000);
  assert.ok(html.length > 1000);
  assert.ok(took < 1500, `took ${Math.round(took)}ms`);
});

test("a new sign-in never receives the earlier session's answer", async () => {
  const seen = [];
  let release;
  const slow = new Promise((r) => { release = r; });
  let call = 0;
  const refresher = createRefresher({
    load: async () => { call += 1; if (call === 1) { await slow; return { fingerprint: "first-account", model: "first" }; } return { fingerprint: "second-account", model: "second" }; },
    onData: (result) => seen.push(result.model), onError: (error) => seen.push(`error ${error.code}`),
  });
  const stale = refresher.run();
  refresher.reset();           // the token expired and a different account signed in
  const fresh = await refresher.run();
  release();
  assert.equal(await stale, "discarded");
  assert.equal(fresh, "changed");
  assert.deepEqual(seen, ["second"]);
});

test("a Vault link opens only at a recognised password manager", () => {
  assert.equal(vaultLink("https://my.1password.com/vaults/a/allitems/b").blocked, false);
  assert.equal(vaultLink("https://vault.bitwarden.com/#/vault?itemId=1").url, "https://vault.bitwarden.com/#/vault?itemId=1");
  for (const bad of ["https://1password.com.evil.example/x", "http://my.1password.com/x", "https://user:pw@my.1password.com/x", "https://evil.example/1password.com", "https://my.1password.com:8443/x"]) assert.deepEqual(vaultLink(bad), { url: "", blocked: true }, bad);
  // A plain entry name is a name, not a link.
  assert.deepEqual(vaultLink("Alpha checking entry"), { url: "", blocked: false });
});

// ---- Statement-credit allowances: a third kind of cap, kept apart from the other two.

const credit = (o = {}) => ({ Card: "Amber Card", "Benefit / category": "Dining credit", Rate: 10, Unit: "Statement credit USD", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Restaurants", Cap: "$10 per month; $120 per year", "Cap group": "Dining credit", "Cap type": "Statement credit", ...o });

test("cap types: statement credit, spending and extra cashback are three kinds, and only an unknown one is questioned", () => {
  const kinds = { "Statement credit": "credit", "statement credits": "credit", Credit: "credit", Spending: "spend", Purchases: "spend", "Extra cashback": "reward", "Bonus rewards": "reward", "Credit card spending": "spend", Sometimes: "", "": "" };
  for (const [text, kind] of Object.entries(kinds)) {
    const m = cards(credit({ "Cap type": text }));
    assert.equal(m.benefits[0].capUnit, kind, text);
    assert.equal(m.warnings.some((w) => /cap type/.test(w)), text === "Sometimes", text);
  }
});

test("a fixed statement credit is listed as an amount with its own limit, and never ranked as a rate", () => {
  const m = cards(credit(), { Card: "Amber Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" });
  const amber = pick(m, "Restaurants", 50000).options.find((o) => o.card === "Amber Card");
  assert.equal(amber.rate, 1); assert.equal(amber.earned, 500, "the $10 credit is not added to the 1%");
  const said = amber.credits.join(" ");
  assert.match(said, /\$10\.00 .*statement credit.*a fixed amount, not a rate/i);
  assert.match(said, /Statement credit limit: \$10 per month; \$120 per year \(how much is used is not recorded\)/);
  assert.doesNotMatch(said, /of the cap|Cap:|other rates in the same promotion/);
  const masked = pick(m, "Restaurants", 50000, { masked: true }).options.find((o) => o.card === "Amber Card").credits.join(" ");
  assert.doesNotMatch(masked, /\$1\d/, "amounts stay hidden while masked");
});

test("a percentage paid as statement credit stops at the credit that is left, not at that much spending", () => {
  const rate = (type) => cards(credit({ Rate: 5, Unit: "%", "Cap group": "", "Cap remaining": 10, "Cap type": type }), { Card: "Amber Card", "Benefit / category": "Other purchases", Rate: 1, Unit: "%", Status: "Verified", "Applies to": "Everyday" });
  const earned = (type, amount) => pick(rate(type), "Restaurants", amount).options.find((o) => o.card === "Amber Card" && o.rate === 5)?.earned;
  // $10 left. As credit: 5% of $200 reaches it. As spending: only the first $10 earns 5%.
  // As extra cashback: $10 above the 1% standard rate reaches $250.
  assert.equal(earned("Statement credit", 20000), 1000); assert.equal(earned("Statement credit", 10000), 500);
  assert.equal(earned("Extra cashback", 20000), 1000); assert.equal(earned("Extra cashback", 30000), 1300);
  const over = pick(rate("Statement credit"), "Restaurants", 30000).options.find((o) => o.card === "Amber Card");
  assert.equal(over.earned, 1000); assert.match(over.conditions.join(" "), /statement credit stops at \$10\.00.*not recorded, so it is left out/);
  const spend = pick(rate("Spending"), "Restaurants", 20000).options.find((o) => o.card === "Amber Card");
  assert.equal(spend.earned, 50 + 190, "5% of the first $10, then 1% of the other $190");
});

test("a used-up statement credit ends neither a spending cap nor a cashback cap of the same group name", () => {
  const m = cards(credit({ "Cap group": "Promo", "Cap remaining": 0 }), { Card: "Amber Card", "Benefit / category": "Dining rate", Rate: 4, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Restaurants", "Cap group": "Promo", "Cap type": "Extra cashback", "Cap remaining": 25, Cap: "$100 extra" });
  const amber = pick(m, "Restaurants", 5000).options.find((o) => o.card === "Amber Card");
  assert.equal(amber.rate, 4); assert.equal(amber.earned, 200);
  assert.doesNotMatch(amber.credits.join(" "), /Dining credit/, "the used-up credit itself is not offered");
});
