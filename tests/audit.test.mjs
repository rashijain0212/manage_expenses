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
// The Cards page shows one section at a time; these checks read all four.
const allCredit = (c) => ["guide", "payments", "cards", "health"].map((t) => views.credit({ ...c, ui: { ...c.ui, creditTab: t } })).join("");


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

// ---- Final stabilization: coverage, rates, match, timeout ---------------------

const led = (date, amount, o = {}) => ({ date, amount, status: "included", type: "purchase", category: "Shopping", account: "Red Card", accountId: "RED-1", ...o });
const sumRow = (month, amount, accountId = "RED-1", category = "Shopping") => ({ month, category, amount, source: "x", accountId });
const monthTotal = (merged, month) => merged.spending.filter((r) => r.month === month).reduce((t, r) => t + r.amount, 0);

test("a refund that takes the ledger below an older summary is believed", () => {
  // $1,000.00 bought, $100.00 refunded later: $900.00. The summary still
  // says $1,000.00 and is larger, which proves nothing.
  const merged = mergeSpending([sumRow("2026-12", 100000)], [led("2026-12-03", 100000), led("2026-12-20", 10000, { type: "refund" })]);
  assert.equal(monthTotal(merged, "2026-12"), 90000);
  assert.equal(merged.basis.get("2026-12").basis, "ledger");
  // The same holds when the ledger is simply lower: $600.00, not $1,000.00.
  assert.equal(monthTotal(mergeSpending([sumRow("2026-12", 100000)], [led("2026-12-03", 60000)]), "2026-12"), 60000);
});

test("an account's summary is used for every month the ledger holds nothing for it", () => {
  const ledger = [led("2026-10-05", 5000), led("2026-12-05", 9000)];
  const summary = [sumRow("2026-09", 7000), sumRow("2026-10", 99900), sumRow("2026-11", 20000), sumRow("2027-01", 3000), sumRow("2026-12", 150000, "CHK-1", "Housing"), sumRow("2026-12", 30000, "BLU-1")];
  const merged = mergeSpending(summary, ledger);
  // September and January: no transactions at all, so the summary.
  assert.equal(monthTotal(merged, "2026-09"), 7000);
  assert.equal(monthTotal(merged, "2027-01"), 3000);
  // October: the card has transactions, so $50.00 and not the summary's $999.00.
  assert.equal(monthTotal(merged, "2026-10"), 5000);
  // November: rows in October and December prove nothing about November.
  // The ledger holds nothing for the card, so its summary stands: $200.00.
  assert.equal(monthTotal(merged, "2026-11"), 20000);
  // December: the card's $90.00 from the ledger, plus two accounts with no
  // transactions that month: $1,500.00 and $300.00. $1,890.00.
  assert.equal(monthTotal(merged, "2026-12"), 189000);
  assert.equal(merged.basis.get("2026-12").kept, 180000);
  // Another account's rows in November do not cover the card either.
  assert.equal(monthTotal(mergeSpending(summary, [...ledger, led("2026-11-02", 1000, { account: "Blue Card", accountId: "BLU-1" })]), "2026-11"), 21000);
});

test("a combined summary with no account is used only where there are no transactions", () => {
  const merged = mergeSpending([sumRow("2026-08", 40000, ""), sumRow("2026-12", 40000, "")], [led("2026-12-05", 9000)]);
  assert.equal(monthTotal(merged, "2026-08"), 40000);
  // December has transactions: $90.00. The $400.00 is reported, not added.
  assert.equal(monthTotal(merged, "2026-12"), 9000);
  assert.equal(merged.basis.get("2026-12").unallocated, 40000);
  const v = values({ transactions: [LEDGER_HEADER, tx(bought({ "Amount USD": 90, "Transaction ID": "A" }))], spending: [["Month", "Category", "Net USD", "Source"], ["2026-12", "Shopping", 400, "Several cards"]] });
  assert.ok(decode(v).warnings.some((w) => /Spending tab, 2026-12: a combined figure with no Account ID/.test(w)));
});

test("only a cell formatted as a percentage is a fraction; the size of the number decides nothing", () => {
  const rows = [blue({ "Benefit / category": "Other purchases", Rate: 0.5, Unit: "Cashback %", "Applies to": "Everyday" }), { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 0.05, Unit: "%", Status: "Verified", "Applies to": "Everyday" }, { Card: "Grey Card", "Benefit / category": "Other purchases", Rate: 0.1, Unit: "%", Status: "Verified", "Applies to": "Everyday" }];
  const sheet = (shown) => { const v = values({ benefits: [RULES, ...rows.map(rule)] }); v.benefitsFormatted = shown === null ? undefined : v.benefits.map((r, i) => r.map((c, j) => (i > 0 && j === 2 ? shown[i - 1] : String(c)))); if (shown === null) delete v.benefitsFormatted; return decode(v); };
  const rates = (m) => ["Blue Card", "Red Card", "Grey Card"].map((card) => m.benefits.find((r) => r.card === card).rate);
  // Shown as "0.5", "5%" and "0.1": 0.5%, 5% and 0.1%.
  const m = sheet(["0.5", "5%", "0.1"]);
  assert.deepEqual(rates(m), [0.5, 5, 0.1]);
  // $200.00 at 0.5% is $1.00, not $100.00.
  assert.equal(pick(m, "Everything else", 20000).options.find((o) => o.card === "Blue Card").reward, "$1.00");
  // The same numbers shown as "50%", "0.05" and "10%": 50%, 0.05% and 10%.
  assert.deepEqual(rates(sheet(["50%", "0.05", "10%"])), [50, 0.05, 10]);
  // A percent sign that is only decoration ("0.5%" over a stored 0.5) changes nothing.
  assert.deepEqual(rates(sheet(["0.5%", "5%", "0.1%"])), [0.5, 5, 0.1]);
  // With no formatting to go by, numbers are taken as written and reported.
  const blind = sheet(null);
  assert.deepEqual(rates(blind), [0.5, 0.05, 0.1]);
  assert.equal(blind.warnings.filter((w) => /is read as/.test(w)).length, 3);
});

test("a cashback match with a blank status is unknown and never decides the ranking", () => {
  const rules = (status) => cards(blue({ "Benefit / category": "Other purchases", Rate: 1, "Applies to": "Everyday" }), { Card: "Blue Card", "Benefit / category": "Cashback Match", Rate: 2, Unit: "x", Status: status }, { Card: "Red Card", "Benefit / category": "Other purchases", Rate: 1.5, Unit: "%", Status: "Verified", "Applies to": "Everyday" });
  // 1% doubled later is 2%, but only if the match is real. Unknown: 1.5% wins.
  assert.equal(pick(rules(""), "Everything else", 10000).best.card, "Red Card");
  assert.equal(pick(rules("Verified"), "Everything else", 10000).best.card, "Blue Card");
});

test("a status column with every cell blank still holds every row for review", () => {
  const m = ledgerModel([bought({ "Amount USD": 50, "Transaction ID": "A", "Spending status": "" }), bought({ "Amount USD": 20, "Transaction ID": "B", "Spending status": "" })]);
  assert.equal(december(m), 0);
  assert.equal(m.transactions.filter((r) => r.status === "review").length, 2);
});

test("a request that never answers is given up on", async () => {
  const { readSheet } = await import("../src/sheets.mjs");
  const never = (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  await assert.rejects(readSheet("token", "sheet", never, 20), (error) => error.code === "network" && /did not answer in time/.test(error.message));
});

test("with amounts hidden the page holds no balance or limit in its markup", () => {
  const page = (masked) => allCredit({ model: model(), today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12" }, mode: "live", checkedAt: 0, standalone: false });
  assert.ok(page(false).includes("data-balance"));
  assert.ok(!page(true).includes("data-balance") && !page(true).includes("data-limit"));
});

test("last 3 and last 6 months are completed months, and long ranges sit under Filters", async () => {
  const { periodOf } = await import("../src/analytics.mjs");
  const all = ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  // Today is 11 December 2026, so December is still in progress.
  assert.deepEqual(periodOf("2026-12", "3", all, null, null, TODAY), ["2026-09", "2026-10", "2026-11"]);
  assert.deepEqual(periodOf("2026-12", "6", all, null, null, TODAY), ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
  assert.deepEqual(periodOf("2026-12", "", all, null, null, TODAY), ["2026-12"]);
  // Looking back from a finished month, that month is the last of the three.
  assert.deepEqual(periodOf("2026-08", "3", all, null, null, TODAY), ["2026-06", "2026-07", "2026-08"]);
  // Nothing is lost: full history and custom dates still return every month.
  assert.deepEqual(periodOf("2026-12", "all", all, null, null, TODAY), all);
  assert.deepEqual(periodOf("2026-12", "custom", all, "2026-05", "2026-06", TODAY), ["2026-05", "2026-06"]);
  const page = (tx) => views.spending({ model: model(), today: TODAY, f: formatters(false, "USD"), ui: { month: "2026-12", spendTab: "transactions", tx }, mode: "live", checkedAt: 0, standalone: false });
  const first = page({}).match(/<select data-change="tx-period">.*?<\/select>/s)[0];
  assert.ok(/Last 3 completed months/.test(first) && /Last 6 completed months/.test(first) && !/Full history|Custom dates/.test(first));
  const inFilters = page({}).split('<details class="filters"')[1];
  assert.ok(/Full history/.test(inFilters) && /Custom dates/.test(inFilters));
  // Home's balances and payments do not depend on the period chosen.
  const home = (period) => views.home({ model: model(), today: TODAY, f: formatters(false, "USD"), ui: { month: "2026-12", period }, mode: "live", checkedAt: 0, standalone: false });
  const fixedParts = (html) => [html.match(/Tracked net worth.*?<\/strong>/s)[0], html.match(/Upcoming payments.*?<\/section>/s)?.[0] ?? ""];
  assert.deepEqual(fixedParts(home("month")), fixedParts(home("6")));
  assert.ok(!/This year|Custom period/.test(home("month")));
});
