import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { analyze, isSpending, periodOf, recurring } from "../src/analytics.mjs";

const HEAD = ["Transaction ID", "Date", "Merchant", "Amount USD", "Category", "Type", "Account"];
const tab = (...rows) => ({ transactions: [HEAD, ...rows], zolve: [["Date", "Merchant", "Amount USD", "Category", "Type"]] });
const names = (a) => a.merchants.map((m) => [m.name, m.total, m.count]);

test("statement spellings of one store are one merchant; rides and food delivery stay apart", () => {
  const m = model(tab(
    ["T1", "2026-12-01", "UBER *EATS PENDING", 21.5, "Dining", "Purchase", "Blue Card"],
    ["T2", "2026-12-02", "Uber Eats", 30, "Dining", "Purchase", "Blue Card"],
    ["T3", "2026-12-02", "UBER *TRIP HELP.UBER.COM", 12.25, "Transportation", "Purchase", "Blue Card"],
    ["T4", "2026-12-03", "WAL-MART #1234", 40, "Groceries", "Purchase", "Red Card"],
    ["T5", "2026-12-04", "WM SUPERCENTER #88", 60, "Shopping", "Purchase", "Red Card"],
    ["T6", "2026-12-05", "AMZN Mktp US*AB12C", 15, "Shopping", "Purchase", "Red Card"],
    ["T7", "2026-12-06", "Amazon.com", 25, "Shopping", "Purchase", "Blue Card"],
  ));
  const a = analyze(m, { months: ["2026-12"] });
  assert.deepEqual(names(a), [["Walmart", 10000, 2], ["Uber Eats", 5150, 2], ["Amazon", 4000, 2], ["Uber", 1225, 1]]);
  // One store, two kinds of purchase: both categories are kept.
  const walmart = a.merchants[0];
  assert.equal(walmart.mixed, true);
  assert.deepEqual([...walmart.categories], [["Shopping", 6000], ["Groceries", 4000]]);
  assert.deepEqual(a.categories.find((c) => c.category === "Groceries").merchants, [["Walmart", 4000]]);
  assert.deepEqual(a.merchants.find((x) => x.name === "Amazon").accounts.sort(), ["Blue Card", "Red Card"]);
  // Subcategories come from the store when the sheet gives none.
  assert.deepEqual(a.categories.find((c) => c.category === "Dining").subs, [["Food delivery", 5150]]);
  assert.deepEqual(a.categories.find((c) => c.category === "Transportation").subs, [["Rides", 1225]]);
  // The merchant filter is exact: Uber does not pull in Uber Eats.
  assert.deepEqual(names(analyze(m, { months: ["2026-12"], merchant: "Uber" })), [["Uber", 1225, 1]]);
});

test("spending is net of refunds; repayments, transfers and investments never count", () => {
  const m = model(tab(
    ["T1", "2026-12-01", "Corner Shop", 50, "Shopping", "Purchase", "Blue Card"],
    ["T2", "2026-12-03", "Corner Shop", 20, "Shopping", "Refund", "Blue Card"],
    ["T3", "2026-12-04", "Corner Shop", -5, "Shopping", "Refund", "Blue Card"],
    ["T4", "2026-12-05", "Payment thank you", 300, "Card payment", "Payment", "Blue Card"],
    ["T5", "2026-12-06", "Corner Shop", 75, "Shopping", "Transfer", "Alpha Checking"],
    ["T6", "2026-12-07", "Index fund purchase", 500, "Investment", "Purchase", "Alpha Checking"],
    ["T7", "2026-12-08", "Employer", 2000, "Income", "Deposit", "Alpha Checking"],
  ));
  const a = analyze(m, { months: ["2026-12"] });
  assert.deepEqual(names(a), [["Corner Shop", 2500, 1]]);
  assert.deepEqual([a.total, a.count, a.average, a.refunds], [2500, 1, 5000, 2500]);
  assert.deepEqual([a.merchants[0].refunds, a.merchants[0].refundCount], [2500, 2]);
  assert.equal(a.rows.length, 7, "the list still shows every row");
  assert.equal(a.rows.filter(isSpending).length, 3);
  // The transaction type filter.
  assert.equal(analyze(m, { months: ["2026-12"], type: "refund" }).rows.length, 2);
  assert.deepEqual(analyze(m, { months: ["2026-12"], type: "moved" }).rows.map((r) => r.type).sort(), ["deposit", "payment", "purchase", "transfer"]);
});

test("filters narrow every figure together and the parts always add up", () => {
  const m = model({ ...tab(
    ["T1", "2026-12-01", "Landlord", 1500, "Housing", "Purchase", "Alpha Checking"],
    ["T2", "2026-12-02", "Corner Grocer", 40, "Groceries", "Purchase", "Blue Card"],
    ["T3", "2026-12-02", "Corner Grocer", 40, "Groceries", "Purchase", "Blue Card"],
    ["T4", "2026-11-15", "Corner Grocer", 35, "Groceries", "Purchase", "Red Card"],
    ["T5", "2026-11-20", "Noodle Bar", 18, "Dining", "Purchase", "Red Card"],
    ["T6", "2026-10-20", "Noodle Bar", 22, "Dining", "Purchase", "Red Card"],
  ), spending: [["Month", "Category", "Net USD", "Source"], ["2026-12", "Housing", 1500, "Alpha Bank"], ["2026-12", "Groceries", 200, "Blue Card"], ["2026-11", "Groceries", 35, "Red Card"], ["2026-11", "Dining", 18, "Red Card"]] });
  const sum = (list) => list.reduce((s, x) => s + x.total, 0);
  for (const options of [{ months: ["2026-12"] }, { months: ["2026-11", "2026-12"] }, { months: ["2026-12"], noHousing: true }, { account: "Red Card" }, { category: "Groceries" }, {}]) {
    const a = analyze(m, options);
    assert.equal(sum(a.merchants), a.total, JSON.stringify(options));
    assert.equal(sum(a.categories), a.total, JSON.stringify(options));
    assert.equal(a.merchants.reduce((s, x) => s + x.byMonth.reduce((p, v) => p + v, 0), 0), a.total);
  }
  // Two identical purchases on one day are two purchases.
  assert.deepEqual(names(analyze(m, { months: ["2026-12"], category: "Groceries" })), [["Corner Grocer", 8000, 2]]);
  assert.equal(analyze(m, { months: ["2026-12"], noHousing: true }).total, 8000);
  assert.deepEqual(names(analyze(m, { account: "Red Card" })), [["Noodle Bar", 4000, 2], ["Corner Grocer", 3500, 1]]);
  assert.deepEqual(analyze(m, { months: ["2026-10", "2026-11", "2026-12"] }).merchants.find((x) => x.name === "Noodle Bar").byMonth, [2200, 1800, 0]);

  // Coverage: detail against the recorded totals, never more than them, and
  // only stated when no filter narrows the detail.
  const dec = analyze(m, { months: ["2026-12"] }).coverage;
  assert.deepEqual([dec.recorded, dec.detailed], [170000, 158000]);
  assert.ok(dec.ratio < 1);
  assert.equal(analyze(m, { months: ["2026-11"] }).coverage.ratio, 1);
  assert.equal(analyze(m, { months: ["2026-12"], category: "Groceries" }).coverage, null);
  assert.deepEqual(analyze(m, { months: ["2026-12"], noHousing: true }).coverage.recorded, 20000);

  assert.deepEqual(periodOf("2026-12", "3", []), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(periodOf("2026-01", "3", []), ["2025-11", "2025-12", "2026-01"]);
  assert.deepEqual(periodOf("2026-12", "year", ["2025-12", "2026-03", "2026-12"]), ["2026-03", "2026-12"]);
  assert.deepEqual(periodOf("2026-12", "custom", ["2026-09", "2026-10", "2026-11", "2026-12"], "2026-11", "2026-10"), ["2026-10", "2026-11"]);
});

test("the unified tab is the only detailed source: status, signed amounts and the sheet's own merchant names", () => {
  const v = values({
    transactions: [["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Merchant", "Subcategory", "Spending status", "Original category", "Category confidence", "Transfer reference"],
      ["2026-12-03", "UBER *TRIP 8F2", 20.5, "Transportation", "Purchase", "", "Bank", "ACC-BLUE", "U-1", "Uber rides", "Rides", "Included", "Travel", "High", "REF-9"],
      ["2026-12-03", "UBER *ONE MEMBERSHIP", 9.99, "Subscriptions", "Purchase", "Blue Card", "Bank", "", "U-2", "Uber One", "", "Included", "", "", ""],
      ["2026-12-04", "UBER *EATS", 30, "Dining", "Purchase", "Blue Card", "Bank", "", "U-3", "Uber Eats", "Food delivery", "Included", "", "", ""],
      ["2026-12-05", "UBER *EATS", -12, "Dining", "Purchase", "Blue Card", "Bank", "", "U-4", "Uber Eats", "Food delivery", "Included", "", "", ""],
      ["2026-12-06", "Zelle to someone", 400, "Shopping", "Purchase", "Blue Card", "Bank", "", "U-5", "Zelle", "", "Review", "", "", ""],
      ["2026-12-07", "Card payment", 250, "Shopping", "Purchase", "Blue Card", "Bank", "", "U-6", "Card payment", "", "Excluded", "", "", ""],
      ["2026-12-07", "Card payment", 250, "Shopping", "Purchase", "Blue Card", "Bank", "", "u-6", "Card payment", "", "Excluded", "", "", ""]],
    zolve: [["Date", "Merchant", "Amount USD", "Category", "Type"], ["2026-12-03", "Tea House", 4, "Dining", "Purchase"]],
  });
  v.accounts[0].push("Account ID");
  v.accounts.find((r) => r[0] === "Blue Card").push("ACC-BLUE");
  const m = decode(v);
  const a = analyze(m, { months: ["2026-12"] });
  // The card tab is not appended; Review and Excluded rows are not spending;
  // a negative amount is a credit; the sheet's merchant names are kept apart.
  assert.deepEqual(names(a), [["Uber rides", 2050, 1], ["Uber Eats", 1800, 1], ["Uber One", 999, 1]]);
  assert.deepEqual([a.total, a.refunds, a.review, a.rows.length], [4849, 1200, 1, 6]);
  assert.equal(m.transactions.find((r) => r.id === "U-1").account, "Blue Card", "an Account ID resolves to the account's name");
  assert.equal(m.transactions.find((r) => r.id === "U-1").id, "U-1", "a transfer reference is not read as the ID");
  assert.ok(m.warnings.some((w) => /u-6 twice/i.test(w)), "a repeated transaction ID is counted once and reported");
  assert.deepEqual(analyze(m, { months: ["2026-12"], type: "review" }).rows.map((r) => r.id), ["U-5"]);
  assert.deepEqual(analyze(m, { months: ["2026-12"], type: "moved" }).rows.map((r) => r.id), ["U-6"]);
  assert.ok(!a.options.categories.includes("Shopping"), "filters offer only categories that hold spending");
});

test("recurring charges need the same store in two months at about the same price", () => {
  const m = model(tab(
    ["", "2026-10-04", "Stream TV", 15.99, "Entertainment", "Purchase", "Blue Card"],
    ["", "2026-11-04", "Stream TV", 15.99, "Entertainment", "Purchase", "Blue Card"],
    ["", "2026-12-04", "STREAM TV", 16.99, "Entertainment", "Purchase", "Blue Card"],
    ["", "2026-11-09", "Corner Grocer", 80, "Groceries", "Purchase", "Blue Card"],
    ["", "2026-12-09", "Corner Grocer", 23, "Groceries", "Purchase", "Blue Card"],
    ["", "2026-12-10", "One Off", 300, "Shopping", "Purchase", "Blue Card"],
  ));
  assert.deepEqual(recurring(m).map((r) => [r.name, r.kind, r.typical, r.months, r.last]), [["Stream Tv", "possible", 1599, 3, "2026-12-04"]]);
  // Two months of similar charges are not enough to call a pattern; the
  // sheet filing a store under subscriptions is.
  const two = model(tab(
    ["", "2026-11-04", "Corner Cafe", 6, "Dining", "Purchase", "Blue Card"],
    ["", "2026-12-04", "Corner Cafe", 6, "Dining", "Purchase", "Blue Card"],
    ["", "2026-11-09", "Note App", 8, "Subscriptions", "Purchase", "Blue Card"],
    ["", "2026-12-09", "Note App", 12, "Subscriptions", "Purchase", "Blue Card"],
  ));
  assert.deepEqual(recurring(two).map((r) => [r.name, r.kind]), [["Note App", "confirmed"]]);
});

test("fees marked Included count; detail above the summary is shown, not capped; months reconcile one by one", async () => {
  const head = ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Transaction ID", "Merchant", "Spending status"];
  const m = model({ zolve: [["Date", "Merchant", "Amount USD"]], transactions: [head,
      ["2026-12-02", "FOREIGN TXN FEE", 3.5, "Financial fees", "Fee", "Blue Card", "F1", "Foreign fee", "Included"],
      ["2026-12-03", "INTEREST CHARGE", 12, "Financial fees", "Interest", "Blue Card", "F2", "Interest", "Included"],
      ["2026-12-04", "INTEREST PAID TO YOU", -2, "Income", "Interest", "Checking", "F3", "Interest earned", "Excluded"],
      ["2026-12-05", "Corner Grocer", 250, "Groceries", "Purchase", "Red Card", "F4", "Corner Grocer", "Included"],
      ["2026-10-05", "Corner Grocer", 40, "Groceries", "Purchase", "Red Card", "F5", "Corner Grocer", "Included"],
      ["2024-12-20", "Corner Grocer", 30, "Groceries", "Purchase", "Red Card", "F6", "Corner Grocer", "Included"]],
    spending: [["Month", "Category", "Net USD", "Source"], ["2026-12", "Groceries", 200, "Red Card"], ["2026-12", "Financial fees", 15.5, "Blue Card"], ["2026-11", "Groceries", 90, "Red Card"]],
    settings: [["Key", "Value"], ["Complete spending months", "2026-11"]] });
  const a = analyze(m, { months: ["2026-10", "2026-11", "2026-12"] });
  assert.deepEqual(a.categories.find((c) => c.category === "Financial fees").total, 1550);
  assert.equal(a.total, 30550);
  // Detail is larger than the summary: the ratio is above 1, never clipped.
  // Each month uses whichever source records more, never both: October
  // from its transactions, November from its summary, December from its
  // transactions because they add up to more than the summary.
  assert.deepEqual([...m.spendingBasis].map(([k, v]) => [k, v.basis]).sort(), [["2024-12", "ledger"], ["2026-10", "ledger"], ["2026-11", "summary"], ["2026-12", "ledger"]]);
  assert.deepEqual([a.coverage.recorded, a.coverage.detailed], [39550, 30550]);
  const dec = analyze(m, { months: ["2026-12"] }).coverage;
  assert.deepEqual([dec.recorded, dec.detailed], [26550, 26550]);
  assert.equal(dec.ratio, 1);
  assert.deepEqual(dec.byCategory.map((r) => [r.key, r.recorded, r.detailed, r.difference]), [["Groceries", 20000, 25000, 5000], ["Financial fees", 1550, 1550, 0]]);
  assert.deepEqual(dec.byAccount, [], "a Source written in words is never read as an account");
  // By month: a summary with no transactions, and transactions with no
  // summary, are each said so instead of being shown as zero.
  assert.deepEqual(a.coverage.byMonth.map((r) => [r.key, r.recorded, r.detailed, r.difference]), [["2026-10", null, 4000, null], ["2026-11", 9000, null, null], ["2026-12", 21550, 26550, 5000]]);
  assert.deepEqual([...a.present].sort(), ["2026-10", "2026-12"]);
  assert.deepEqual(periodOf("2026-12", "y2024", ["2024-12", "2025-01", "2026-12"]), ["2024-12"]);

  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const ctx = (ui, masked = false) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });
  const html = views.spending(ctx({}));
  assert.match(html, /<strong class="figure num">\$265\.50<\/strong>/, "the page total is the ledger's, not the smaller summary");
  assert.match(html, /Added up from 3 transactions/);
  assert.doesNotMatch(html, /more than the/);
  assert.match(html, /<option value="y2024">2024<\/option>/);
  const range = views.spending(ctx({ tx: { period: "3" } }));
  assert.match(range, /November 2026<\/span><span class="rank-bar"><\/span><span class="rank-sum"><span class="meta">No records/);
  assert.doesNotMatch(range, /Average complete month/, "the one complete month has no transactions, so no average is made from partial ones");
  assert.match(views.spending(ctx({ tx: { period: "y2024" } })), /\$30\.00/);
});

test("the Vault lists where details are kept and never the details", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const v = values();
  v.accounts[0].push("Account number", "Vault item");
  v.accounts[1].push("123456789012", "Alpha checking entry");
  v.accounts[5].push("3782 822463 10005", "https://vault.example/item/abc");
  v.accounts[2].push("", "https://my.1password.com/vaults/abc/allitems/def");
  v.accounts[3].push("", "https://1password.com.evil.example/login");
  v.accounts[6].push("", "javascript:alert(1)");
  const m = decode(v);
  const ctx = (masked) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: {}, mode: "live", checkedAt: 0, standalone: false });
  const html = views.vault(ctx(false));
  assert.match(html, /••••9012/);
  assert.match(html, /••••0005/, "a 15-digit card number shows its last four only");
  assert.doesNotMatch(html, /123456789012|3782|822463/);
  assert.match(html, /Alpha checking entry/);
  // A link opens only when it points to a recognised password manager.
  assert.match(html, /<a href="https:\/\/my\.1password\.com\/vaults\/abc\/allitems\/def" target="_blank" rel="noopener noreferrer">Open in 1password\.com<\/a>/);
  assert.doesNotMatch(html, /vault\.example|evil\.example/, "an unknown or look-alike address is neither linked nor shown");
  assert.equal((html.match(/Link not opened/g) ?? []).length, 2);
  assert.equal(m.warnings.filter((w) => /does not point to a recognised password manager/.test(w)).length, 2);
  assert.doesNotMatch(html, /href="javascript/, "only https links become links");
  assert.ok(m.warnings.some((w) => /full account number is in the sheet/.test(w)));
  const hidden = views.vault(ctx(true));
  assert.doesNotMatch(hidden, /••••\d|Alpha checking entry|vault\.example|1password/);
});

test("the Spending page: one filter set, drill-down, coverage, privacy and country separation", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const m = model({ ...tab(
    ["T1", "2026-12-02", "UBER *EATS", 30, "Dining", "Purchase", "Blue Card"],
    ["T2", "2026-12-03", "Corner Grocer", 40, "Groceries", "Purchase", "Red Card"],
    ["T3", "2026-11-03", "Corner Grocer", 55, "Groceries", "Purchase", "Red Card"],
  ), inTransactions: [["Date", "Description", "Amount INR", "Category", "Type", "Account"], ["2026-12-02", "Fresh Basket", 1840.5, "Groceries", "Purchase", "Lotus Savings"]], inSpending: [["Month", "Category", "Net INR", "Source"], ["2026-12", "Groceries", 1840.5, "Lotus Savings"]] });
  const ctx = (mod, ui = {}, masked = false) => ({ model: mod, today: TODAY, f: formatters(masked, mod.currency), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });
  const html = views.spending(ctx(m));
  assert.match(html, /Spending and refunds/);
  assert.match(html, /<strong>Uber Eats<\/strong>/);
  assert.match(html, /Food delivery/);
  assert.match(html, /Merchant detail covers/);
  assert.match(html, /none is estimated/);
  assert.doesNotMatch(html, /\$55\.00/, "another month stays out until the range includes it");
  const wide = views.spending(ctx(m, { tx: { period: "3" } }));
  assert.match(wide, /\$55\.00/);
  assert.match(wide, /By month/);
  const one = views.spending(ctx(m, { tx: { merchant: "Corner Grocer" } }));
  assert.doesNotMatch(one, /<strong>Uber Eats<\/strong>/);
  assert.match(one, /Clear 1 filter/);
  assert.match(one, /1 transaction in December 2026/);
  // Hide amounts leaves no figure and no bar length behind.
  const hidden = views.spending(ctx(m, {}, true));
  assert.doesNotMatch(hidden, /\$\s?\d/);
  assert.doesNotMatch(hidden, /bar-fill/);
  assert.doesNotMatch(hidden, /\d+%\)/);
  // India has its own rows and nothing from the US.
  const india = views.spending(ctx(m.india));
  assert.match(india, /Fresh Basket/);
  assert.doesNotMatch(india, /Uber Eats|Corner Grocer|\$\d/);
});
