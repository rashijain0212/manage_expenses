// Regression tests for the defects found by the independent audit.
// Synthetic fixtures only. Expected figures are worked out by hand in the
// comments beside them, not copied from the code's output.
import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { recommend } from "../src/benefits.mjs";
import { mergeSpending } from "../src/ledger.mjs";
import { LEDGER_HEADER, flagDuplicates, ledgerRow, parseImport } from "../src/importer.mjs";
import { deadlines, isHousing, sameAccount } from "../src/calc.mjs";
import { offerItem } from "../src/ui/pages/shared.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const RULES = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Applies to", "Merchants", "Purchase types", "Payment method", "Activation", "Cap group", "Cap type", "Cap remaining", "Verified", "Excluded merchants"];
const rule = (o) => RULES.map((h) => o[h] ?? "");
const cards = (...rows) => model({ benefits: [RULES, ...rows.map(rule)] });
const pick = (m, query, amount = null, opts = {}) => recommend(m, TODAY, query, amount, opts);
const blue = (o) => ({ Card: "Blue Card", Unit: "%", Status: "Verified", ...o });
const everyday = blue({ "Benefit / category": "Other purchases", Rate: 1, "Applies to": "Everyday" });
const tx = (o) => LEDGER_HEADER.map((h) => o[h] ?? "");
const ledgerModel = (rows) => { const v = values({ transactions: [LEDGER_HEADER, ...rows.map(tx)], spending: [["Month", "Category", "Net USD", "Source"]] }); v.accounts[0].push("Account ID"); v.accounts[5].push("RED-1"); return decode(v); };
const bought = (o) => ({ Date: "2026-12-05", Description: "Shop", "Amount USD": 10, Category: "Shopping", Type: "Purchase", Account: "Red Card", "Account ID": "RED-1", "Spending status": "Included", ...o });
const december = (m) => m.spending.filter((r) => r.month === "2026-12").reduce((t, r) => t + r.amount, 0);
const col = (name) => LEDGER_HEADER.indexOf(name);

test("a bill is paid only when its status says so plainly", () => {
  const state = (status) => { const v = values(); v.deadlines[2][4] = status; return deadlines(decode(v), TODAY).find((d) => d.account === "Blue Card").state; };
  for (const status of ["Not yet paid", "paid?", "Paid minimum", "Prior statement paid", "Unpaid", "To be paid"]) assert.notEqual(state(status), "paid", status);
  for (const status of ["Paid", "Paid in full", "Paid Dec 3"]) assert.equal(state(status), "paid", status);
});

test("a purchase described with the word credit is still a purchase", () => {
  // $50.00 + $20.00 of purchases = $70.00. Nothing here is a refund.
  const m = ledgerModel([bought({ Type: "Credit card purchase", "Amount USD": 50, "Transaction ID": "A" }), bought({ "Amount USD": 20, "Transaction ID": "B" })]);
  assert.equal(december(m), 7000);
  // A credit on its own is money back: $20.00 - $5.00 = $15.00.
  assert.equal(december(ledgerModel([bought({ "Amount USD": 20, "Transaction ID": "A" }), bought({ Type: "Credit", "Amount USD": -5, "Transaction ID": "B" })])), 1500);
});

test("a blank or misspelt spending status waits in review and is reported", () => {
  const m = ledgerModel([bought({ "Amount USD": 50, "Transaction ID": "A" }), bought({ "Amount USD": 20, "Transaction ID": "B", "Spending status": "" }), bought({ "Amount USD": 7, "Transaction ID": "C", "Spending status": "Inlcuded" })]);
  // Only the $50.00 row is decided.
  assert.equal(december(m), 5000);
  assert.equal(m.transactions.filter((r) => r.status === "review").length, 2);
  assert.ok(m.warnings.some((w) => /2 rows have a blank or unrecognised Spending status/.test(w)));
});

test("an account with a summary but no ledger rows keeps its summary figure", () => {
  const row = { status: "included", type: "purchase", date: "2026-12-05", amount: 190000, category: "Shopping", account: "Red Card", accountId: "RED-1" };
  const summary = (ids) => [{ month: "2026-12", category: "Housing", amount: 150000, source: "Bank", accountId: ids ? "CHK-1" : "" }, { month: "2026-12", category: "Shopping", amount: 30000, source: "Card", accountId: ids ? "RED-1" : "" }];
  const total = (s) => mergeSpending(s, [row]).spending.reduce((t, r) => t + r.amount, 0);
  // Card ledger $1,900.00 + the bank's $1,500.00 housing = $3,400.00. The
  // card's own $300.00 summary is replaced by its ledger, never added.
  assert.equal(total(summary(true)), 340000);
  // Without Account IDs nothing proves the accounts differ: ledger only.
  assert.equal(total(summary(false)), 190000);
});

test("a card export that writes purchases as negative numbers is read the right way round", () => {
  const text = "Date,Description,Type,Amount\n2026-12-01,Cafe A,Sale,-45.10\n2026-12-02,Shop B,Sale,-10.00\n2026-12-03,Shop C,Sale,-5.00\n2026-12-04,PAYMENT THANK YOU,Payment,60.10";
  const r = parseImport(text, { card: true });
  assert.equal(r.flipped, true);
  assert.deepEqual(r.rows.map((x) => x.type), ["purchase", "purchase", "purchase", "payment"]);
  const cells = ledgerRow(r.rows[0], { name: "Red Card", id: "RED-1", type: "credit" });
  assert.deepEqual([cells[col("Amount USD")], cells[col("Type")]], ["45.10", "Purchase"]);
  // The switch turns the reading round by hand.
  assert.equal(parseImport(text, { card: true, flip: false }).rows[0].type, "refund");
});

test("a statement's own category keeps repayments, transfers and income out of spending", () => {
  const r = parseImport("Date,Description,Category,Amount\n2026-12-01,CARD EPAYMENT ACH PMT,Credit Card Payment,400\n2026-12-02,MOVE TO SAVINGS,Transfer,500\n2026-12-03,Corner Shop,Groceries,30\n2026-12-04,EMPLOYER INC,Income,900");
  assert.deepEqual(r.rows.map((x) => x.type), ["payment", "transfer", "purchase", "deposit"]);
  const status = r.rows.map((x) => ledgerRow(x, { name: "Checking", id: "CHK-1", type: "bank" })[col("Spending status")]);
  assert.deepEqual(status, ["Excluded", "Excluded", "Included", "Excluded"]);
});

test("money in on a card statement is a refund, not income", () => {
  const text = "Date,Description,Debit,Credit\n2026-12-01,Shop A,25.00,\n2026-12-02,Shop A,,10.00";
  assert.deepEqual(parseImport(text, { card: true }).rows.map((x) => x.type), ["purchase", "refund"]);
  assert.deepEqual(parseImport(text, { card: false }).rows.map((x) => x.type), ["purchase", "deposit"]);
});

test("the second of two identical purchases is not hidden by the first one's ID", () => {
  const text = "2026-12-01 Cafe A 5.00\n2026-12-01 Cafe A 5.00";
  const account = { name: "Red Card", id: "RED-1", type: "credit" };
  const first = flagDuplicates(parseImport(text).rows, [], account)[0];
  const sheet = [{ date: "2026-12-01", merchant: "Cafe A", amount: 500, type: "purchase", id: first.id, account: "Red Card" }];
  // The sheet holds one; the statement has two. One is new.
  assert.deepEqual(flagDuplicates(parseImport(text).rows, sheet, account).map((r) => r.duplicate), ["duplicate", "new"]);
  // A different store on the same day for the same amount is not doubted
  // once the sheet's row is accounted for.
  assert.deepEqual(flagDuplicates(parseImport("2026-12-01 Cafe A 5.00\n2026-12-01 Bakery B 5.00").rows, sheet, account).map((r) => r.duplicate), ["duplicate", "new"]);
});

test("a short or repeated statement reference never becomes a transaction ID", () => {
  const rows = flagDuplicates(parseImport("Date,Description,Amount,Reference\n2026-12-01,Shop A,5,0\n2026-12-01,Shop B,6,0\n2026-12-02,Shop C,7,N/A\n2026-12-03,Shop D,8,REF-123456").rows, [], { name: "Red Card", id: "RED-1" });
  assert.equal(new Set(rows.map((r) => r.id)).size, 4);
  assert.equal(rows[3].id, "IMP-RED-1-REF123456");
});

test("a large statement is checked for duplicates quickly", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")} Shop ${i % 40} ${(1 + (i % 90)).toFixed(2)}`).join("\n");
  const started = Date.now();
  assert.equal(flagDuplicates(parseImport(lines).rows, [], { name: "Red Card" }).length, 3000);
  assert.ok(Date.now() - started < 1500);
});

test("a rate that says Unlimited is the standard rate, not a promotion", () => {
  const m = cards(blue({ "Benefit / category": "Groceries", Rate: 5, Cap: "$1,500 per quarter", "Cap remaining": 100 }), blue({ "Benefit / category": "Unlimited 1.5% on all other purchases", Rate: 1.5, "Applies to": "Everyday" }));
  // $100.00 at 5% = $5.00, the other $200.00 at 1.5% = $3.00. $8.00.
  assert.equal(pick(m, "Groceries", 30000).options.find((o) => o.card === "Blue Card").reward, "$8.00");
});

test("notes that describe a rate are not read as conditions it does not have", () => {
  const best = (o) => pick(cards(blue({ "Benefit / category": "Groceries", Rate: 5, ...o }), everyday), "Groceries").options.find((x) => x.card === "Blue Card");
  // "until the cap is reached" describes the offer; the cap is not used up.
  assert.equal(best({ "Conditions / notes": "5% until the cap is reached, then 1%" }).rate, 5);
  assert.equal(best({ "Conditions / notes": "Activated on 2026-10-01" }).conditional, false);
  assert.equal(best({ "Conditions / notes": "Activation required" }).conditional, true);
  // A rate that is not earned with a phone wallet still applies to the card.
  assert.equal(pick(cards(blue({ "Benefit / category": "Groceries", Rate: 5, "Conditions / notes": "Not earned when paying with Apple Pay" }), everyday), "Groceries", null, { method: "card" }).options.find((x) => x.card === "Blue Card").rate, 5);
});

test("an end date that cannot be read makes the rate unconfirmed", () => {
  const m = cards(blue({ "Benefit / category": "Groceries", Rate: 5, "End / duration": "Dec 2025" }), everyday);
  assert.ok(m.warnings.some((w) => /end date "Dec 2025" could not be read/.test(w)));
  assert.equal(pick(m, "Groceries").options.find((x) => x.card === "Blue Card").conditional, true);
});

test("a capped rate equal to the standard rate keeps paying the standard rate", () => {
  const m = cards(blue({ "Benefit / category": "Fruit store", Rate: 2, "Applies to": "Merchants", Merchants: "Fruit", Cap: "$10 cash back", "Cap type": "Extra cashback", "Cap remaining": 10 }), blue({ "Benefit / category": "Other purchases", Rate: 2, "Applies to": "Everyday" }));
  // $100.00 at 2% either way = $2.00.
  assert.equal(pick(m, "Fruit", 10000).options.find((x) => x.card === "Blue Card").reward, "$2.00");
});

test("an offer's source link is a plain escaped link, and absent when amounts are hidden", () => {
  const o = { ...model().offers[2], source: "https://issuer.example/terms?a=1&b=2" };
  const shown = offerItem(o, TODAY, formatters(false, "USD"));
  assert.ok(shown.includes('<a href="https://issuer.example/terms?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Source</a>'));
  assert.equal((shown.match(/<a /g) ?? []).length, 1);
  assert.ok(!offerItem(o, TODAY, formatters(true, "USD")).includes("href"));
  // A quote in the link can never add an attribute to the anchor.
  assert.ok(!/<a [^>]*onmouseover/.test(offerItem({ ...o, source: 'https://x.example/" onmouseover="alert(1)' }, TODAY, formatters(false, "USD"))));
});

test("housing means rent, not every word that contains it", () => {
  assert.deepEqual(["Rent", "Housing", "Mortgage", "Car rental", "Parental support", "Current bills"].map(isHousing), [true, true, true, false, false, false]);
});

test("an issuer's name alone does not pick between its two cards", () => {
  const v = values(); v.accounts.push(["Red Two", "Red Issuer", "Credit", 10, 500, "2026-12-10", "Connected"]);
  const m = decode(v);
  assert.equal(sameAccount("Red Platinum", m.accounts.find((a) => a.name === "Red Card")), false);
  // With one card from the issuer, the issuer's name is enough.
  assert.equal(sameAccount("Blue Platinum", model().accounts.find((a) => a.name === "Blue Card")), true);
});

test("balances that are all unknown are shown as not recorded, never as zero", () => {
  const v = values(); for (const row of v.accounts.slice(1)) row[3] = "";
  const html = views.home({ model: decode(v), today: TODAY, f: formatters(false, "USD"), ui: { month: "2026-12" }, mode: "live", checkedAt: 0, standalone: false });
  assert.ok(/Tracked net worth<\/span>\s*<strong class="figure num">Not recorded/.test(html));
});

test("transaction IDs that differ only by letter case are two transactions", () => {
  // $10.00 + $20.00 = $30.00: neither row is a copy of the other.
  const m = ledgerModel([bought({ "Amount USD": 10, "Transaction ID": "abcDEF123" }), bought({ "Amount USD": 20, "Transaction ID": "ABCdef123" }), bought({ "Amount USD": 5, "Transaction ID": "abcDEF123" })]);
  assert.equal(m.transactions.length, 2);
  assert.equal(december(m), 3000);
  assert.equal(m.warnings.filter((w) => /twice/.test(w)).length, 1);
});

test("hiding amounts also hides free text from the sheet that may hold figures", () => {
  const v = values(); v.accounts[5][6] = "Email statement; $4,321 limit confirmed by the issuer"; v.settings.push(["Coverage note", "Rent of $1,234 paid by someone else"]);
  const page = (name, masked) => views[name]({ model: decode(v), today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12" }, mode: "live", checkedAt: 0, standalone: false });
  assert.ok(page("accounts", false).includes("$4,321 limit confirmed"));
  for (const name of ["home", "spending", "accounts", "credit", "vault", "settings"]) assert.ok(!/\$\d/.test(page(name, true).replace(/<[^>]+>/g, " ")), name);
});
