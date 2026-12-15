import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { insights, paymentPlan } from "../src/planner.mjs";
import { LEDGER_HEADER, flagDuplicates, parseImport, summarize, toLedgerRows } from "../src/importer.mjs";

test("plan order: target dates first, optional utilization payments after", () => {
  const plan = paymentPlan(model(), TODAY);
  assert.deepEqual(plan.map((p) => [p.priority, p.account]), [[2, "Red Card"], [3, "Blue Card"], [3, "No Limit Card"], [4, "Red Card"]]);
  assert.equal(plan[0].amount, null, "unconfirmed statement is not replaced by the current balance");
  assert.match(plan[0].action, /amount due is not recorded/);
  assert.match(plan[0].title, /^Check the Red Card statement/, "no amount on record means check, not pay");
  const optional = plan.at(-1);
  assert.equal(optional.amount, 10000);
  assert.match(optional.action, /closing date is not recorded/);
  assert.match(optional.why, /not needed to avoid interest/);
});

test("overdue goes first and asks for confirmation", () => {
  const plan = paymentPlan(model(), "2026-12-20");
  assert.equal(plan[0].priority, 1);
  assert.match(plan[0].title, /Confirm the Red Card payment/);
});

test("insights carry what, why and action, and never promise a score change", () => {
  const list = insights(model(), TODAY);
  assert.ok(list.length >= 4);
  for (const i of list) for (const key of ["title", "what", "why", "action", "account"]) assert.ok(i[key], `${i.title} has ${key}`);
  const text = JSON.stringify([list, paymentPlan(model(), TODAY)]);
  assert.doesNotMatch(text, /will (raise|increase|improve) your score|points/i);
  assert.ok(list.some((i) => /fees/i.test(i.title)));
  assert.ok(list.some((i) => /already above last month/.test(i.title)), "partial month wording");
  assert.ok(list.some((i) => /statement amount needs confirmation/.test(i.title)));
  assert.equal(list[0].rank, 1);
});

test("stale data raises an insight", () => {
  assert.ok(insights(model(), "2026-12-25").some((i) => /days old/.test(i.title)));
});

test("a missed refresh and a connected account left behind raise insights; current data raises none", () => {
  assert.ok(!insights(model(), "2026-12-11").some((i) => /days old|not updated/.test(i.title)));
  assert.ok(insights(model(), "2026-12-12").some((i) => /2 days old/.test(i.title) && /has not updated it/.test(i.what)));
  const v = values(); v.accounts = v.accounts.map((r) => (r[0] === "Savings" ? [...r.slice(0, 5), "2026-12-05", r[6]] : r));
  const behind = insights(decode(v), "2026-12-11").find((i) => /not updated/.test(i.title));
  assert.equal(behind.title, "1 connected account was not updated"); assert.match(behind.what, /^Savings: last balance/);
  assert.ok(!/Grey Card/.test(behind.what), "a manual account with no date is not a broken connection");
});

test("import parses CSV with a header, free text and quoted commas", () => {
  const csv = parseImport('Date,Description,Amount,Type\n2026-12-03,"Shop, The",21.50,Purchase\n12/04/2026,INTERNATIONAL TRAI 555,82.40,\n');
  assert.equal(csv.errors.length, 0);
  assert.deepEqual(csv.rows.map((r) => [r.date, r.merchant, r.amount]), [["2026-12-03", "Shop, The", 2150], ["2026-12-04", "INTERNATIONAL TRAI 555", 8240]]);
  assert.equal(csv.rows[1].category, "Health & Wellness");
  assert.equal(csv.rows[0].needsReview, true, "unknown merchants are flagged, not guessed");
  const free = parseImport("Dec 3, 2026 CLAUDE.AI SUBSCRIPTION $213.20\n2026-12-07 PAYMENT RECEIVED - THANK YOU 533.95\n2026-12-02 CYBRID-CROBO.MON 500.00");
  assert.deepEqual(free.rows.map((r) => [r.type, r.category]), [["purchase", "Software & AI"], ["payment", "Card payment"], ["transfer", "International transfer"]]);
});

test("import reports bad lines clearly and keeps the good ones", () => {
  const r = parseImport("2026-12-03 Good Shop 5.00\nnot a row\n2026-13-40 Bad Date 5.00");
  assert.equal(r.rows.length, 1);
  assert.equal(r.errors.length, 2);
  assert.match(parseImport("  ").errors[0], /Nothing to import/);
});

test("duplicates are flagged, never removed", () => {
  const existing = model().zolve;
  const parsed = parseImport("2026-12-03 Tool Shop 20.00\n2026-12-03 Other Place 20.00\n2026-12-09 New Place 9.99\n2026-12-09 New Place 9.99");
  const rows = flagDuplicates(parsed.rows, existing);
  assert.equal(rows.length, 4);
  // Two identical lines in one statement are two purchases, not a duplicate.
  assert.deepEqual(rows.map((r) => r.duplicate), ["duplicate", "new", "new", "new"]);
  assert.equal(rows[3].repeat, true);
  const s = summarize(rows);
  assert.deepEqual([s.fresh, s.duplicates, s.possible, s.purchases], [3, 1, 0, 3998]);
  // Pasting the same statement twice flags only as many rows as the sheet holds.
  const again = flagDuplicates(parseImport("2026-12-03 Tool Shop 20.00\n2026-12-03 Tool Shop 20.00").rows, existing);
  assert.deepEqual(again.map((r) => r.duplicate), ["duplicate", "new"]);
  assert.equal(toLedgerRows([rows[2]], { name: "Red Card", id: "RED-1", type: "credit" }).split("\t").length, LEDGER_HEADER.length, "matches the US Transactions columns");
});

test("refunds reduce nothing on import by themselves; they are typed", () => {
  const r = parseImport("Date,Merchant,Amount,Type\n2026-12-05,Shop,-12.00,\n2026-12-06,Shop,12.00,Refund");
  assert.deepEqual(r.rows.map((x) => [x.type, x.amount]), [["refund", 1200], ["refund", 1200]]);
});

test("sheet text cannot inject markup through the views", async () => {
  const { home, credit, spending, accounts, settings } = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const v = values();
  const evil = '<img src=x onerror=alert(1)>';
  v.accounts[1][0] = evil; v.accounts[5][0] = evil + "card"; v.spending[1][1] = evil; v.deadlines[1][0] = evil; v.transfers[1][1] = evil; v.zolve[1][2] = evil; v.settings.push(["Coverage", evil]);
  const ctx = { model: decode(v), today: TODAY, f: formatters(false), ui: { month: null, target: 0.3 }, mode: "live", checkedAt: 0, standalone: false };
  for (const view of [home, credit, spending, accounts, settings]) assert.doesNotMatch(view(ctx), /<img src=x/);
});

test("privacy mode leaves no amount or percentage in any view", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const ctx = { model: model(), today: TODAY, f: formatters(true), ui: { month: null, target: 0.3 }, mode: "live", checkedAt: 0, standalone: false };
  for (const name of ["home", "spending", "accounts", "credit"]) {
    const html = views[name](ctx).replace(/<svg[\s\S]*?<\/svg>/g, (svg) => { assert.doesNotMatch(svg, /bar-fill|width="(?!100%|0\.00%)[\d.]+%"/, `${name} chart is hidden`); return ""; });
    const visible = html.replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(visible, /\$\s?\d/, `${name} shows no dollar amount`);
    assert.doesNotMatch(visible, /\d+\.\d%/, `${name} shows no computed percentage`);
  }
});

test("card guide picks by rate, skips expired and excluded rules, and weighs credit", async () => {
  const { recommend, reminders, todayPicks, cardBenefits } = await import("../src/benefits.mjs");
  const m = model();
  assert.equal(m.benefits.find((b) => b.category.startsWith("Restaurants")).rate, 5, "a percent-formatted cell reads as 5%");
  assert.equal(m.benefits.find((b) => b.card === "Red Card" && b.category === "Other purchases").rate, 1);

  // Red has 5% on restaurants and sits at 40% utilization: still the pick,
  // with a note. 30% is a planning reference, not a disqualifier.
  const dining = recommend(m, TODAY, "restaurants");
  assert.equal(dining.best.card, "Red Card");
  assert.match(dining.best.cautions.join(" "), /planning reference/);

  // Groceries: Red's 5% starts next quarter, Blue's old 9% offer has ended.
  const groceries = recommend(m, TODAY, "Groceries", 10000);
  assert.equal(groceries.best.card, "Blue Card");
  assert.equal(groceries.best.rate, 3);
  assert.equal(groceries.best.reward, "$3.00");
  assert.ok(!groceries.options.some((o) => o.rate === 9), "expired rule is never used");
  assert.deepEqual(recommend(m, "2027-01-15", "Target").options.find((o) => o.card === "Red Card").rate, 1, "an excluded store falls back to the general rate");
  assert.equal(recommend(m, "2027-01-15", "groceries").options.find((o) => o.card === "Red Card").rate, 5);

  // Points are listed but never ranked against cash back or priced.
  const hotels = recommend(m, TODAY, "hotels", 20000);
  const grey = hotels.options.find((o) => o.card === "Grey Card");
  assert.equal(grey.reward, "1,400 points");
  assert.notEqual(hotels.best.card, "Grey Card");
  assert.match(grey.conditions.join(" "), /Assumed/);
  assert.equal(grey.confirmed, false, "an assumed rule is never presented as confirmed");

  // More than the available credit: blocked.
  assert.equal(recommend(m, TODAY, "restaurants", 70000).options.find((o) => o.card === "Red Card").blocked, true);

  assert.ok(reminders(m, TODAY).some((r) => /ends Dec 31/.test(r.title)));
  assert.ok(reminders(m, TODAY).some((r) => /starts Jan 1/.test(r.title)));
  assert.ok(todayPicks(m, TODAY).length > 0);
  assert.equal(cardBenefits(m, TODAY, m.accounts.find((a) => a.name === "Blue Card")).at(-1).state, "expired");
  assert.equal(recommend(model({ benefits: [] }), TODAY, "gas").options.length, 0, "no tab, no advice");
});

test("offers sit with their account, goals never nag, progress is never guessed", async () => {
  const { assignOffers, benefitActions, offerProgress, offerState } = await import("../src/benefits.mjs");
  const m = model();
  const { byAccount, unplaced } = assignOffers(m);
  const names = (account) => (byAccount.get(m.accounts.find((a) => a.name === account)) ?? []).map((o) => o.offer);
  assert.deepEqual(names("Savings"), ["Monthly savings"]);
  assert.deepEqual(names("Blue Card"), ["Welcome bonus"]);
  assert.equal(names("Checking").concat(names("Savings")).includes("Savings interest"), true, "an institution-level offer lands on a bank account");
  assert.deepEqual(unplaced.map((o) => o.account), ["New Bank Checking"]);

  const [interest, goal, bonus, used] = m.offers;
  assert.equal(offerState(goal, TODAY), "goal");
  assert.equal(offerState(used, TODAY), "completed");
  assert.equal(offerState(bonus, TODAY), "open");
  assert.equal(offerState(bonus, "2026-12-21"), "ended", "past its deadline");
  assert.equal(offerProgress(bonus), 0.24);
  assert.equal(offerProgress(interest), null, "no progress recorded means no bar");

  const actions = benefitActions(m, TODAY);
  assert.ok(actions.length <= 3);
  assert.match(actions[0].title, /Blue Card: Welcome bonus/);
  assert.match(actions[0].text, /by Dec 20/);
  assert.ok(!actions.some((a) => /Monthly savings|Gift card/.test(a.title)), "goals and used offers are not actions");
});

test("every category gets its own colour until the palette runs out", async () => {
  const { palette } = await import("../src/ui/html.mjs");
  const names = ["Housing", "Groceries", "Shopping", "Software & AI", "Dining", "Health & Wellness", "Bank fees", "Travel", "Education", "Gifts", "Pets", "Insurance"];
  const key = palette(names);
  assert.equal(new Set(names.map(key)).size, 12);
  assert.equal(key("Housing"), "k0");
  assert.equal(palette([...names].reverse())("Gifts"), key("Gifts"), "order of rows does not change a colour");
});

test("card guide: standard rates are confirmed, stores are conditional, Apple Pay is not Apple", async () => {
  const { isConfirmed, recommend, ruleConditions, usualStores } = await import("../src/benefits.mjs");
  for (const status of ["", "Active", "Verified", "Standard issuer terms", "Needs activation"]) assert.equal(isConfirmed({ status }), true, status);
  for (const status of ["Unverified", "Not yet confirmed", "User-reported", "Assumed", "Pending verification", "Verify with issuer"]) assert.equal(isConfirmed({ status }), false, status);

  const rows = [
    ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"],
    ["Blue Card", "Groceries", 5, "%", "", "", "$1,500 per quarter", "Activation required each quarter", "Active"],
    ["Blue Card", "Other purchases", 1, "%", "", "", "", "", "Active"],
    ["Red Card", "Purchases with Apple Pay", 3, "%", "", "", "", "", "Active"],
    ["Red Card", "Other purchases", 1.5, "%", "", "", "", "", "Active"],
  ];
  const zolve = [
    ["Date", "Time", "Merchant", "Amount USD", "Category", "Type", "Source", "Coverage"],
    ["2026-12-01", "", "MEGA MART #204", 40, "Groceries", "Purchase", "x", ""],
    ["2026-12-02", "", "Mega Mart #77", 12, "Groceries", "Purchase", "x", ""],
    ["2026-12-02", "", "RIDE *APP", 9, "Transport", "Purchase", "x", ""],
    ["2026-12-03", "", "Mega Mart", 5, "Groceries", "Refund", "x", ""],
  ];
  const m = model({ benefits: rows, zolve, settings: [["Key", "Value"], ["Favorite stores", "Corner Shop, Mega Mart"]] });

  const stores = usualStores(m);
  assert.deepEqual(stores.map((s) => [s.name, s.count]), [["Mega Mart", 2], ["Corner Shop", 0], ["Ride App", 1]], "favourites lead, then other stores by purchases");
  assert.equal(stores[0].category, "Groceries");

  // A store is never assumed to earn the category rate: it is conditional.
  const mart = recommend(m, TODAY, "Mega Mart", null, { category: "Groceries" }).options.find((o) => o.card === "Blue Card");
  assert.equal(mart.rate, 5);
  assert.equal(mart.viaCategory, true);
  assert.equal(mart.conditional, true);
  assert.match(mart.conditions[0], /Only if the issuer counts this purchase as groceries/);
  assert.match(mart.conditions.join(" "), /Activation required/);
  assert.equal(recommend(m, TODAY, "Mega Mart").options.find((o) => o.card === "Blue Card").rate, 1, "no known category, no category rate");

  // An Apple Pay rule is a way to pay. It does not make Apple a bonus store.
  const apple = recommend(m, TODAY, "Apple");
  assert.equal(apple.matched, false, "no rule names the Apple store");
  assert.match(apple.options.find((o) => o.card === "Red Card").conditions.join(" "), /Only when paying with Apple Pay/, "the pay-method rate is offered only with its condition");
  assert.match(ruleConditions(m.benefits.find((r) => /Apple Pay/.test(r.category))).join(" "), /Only when paying with Apple Pay/);
});

test("credit report rows come from Settings and hide in privacy mode", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const settings = [["Key", "Value"], ["Credit score", 702], ["Credit score model", "Test Score 9"], ["Credit score source", "Test Bureau"], ["Reported utilization", 0.0412], ["Total reported credit limit", 9000], ["Credit inquiries", 3], ["Zolve statement closing date", "2026-12-19"], ["Zolve available credit", 14000], ["Reconciliation note", "prior statement reported paid"], ["Oldest account age", "4 yr 10 mo"], ["Payment history", 1], ["Amex reported limit", 26000]];
  const m = model({ settings });
  const ctx = (masked) => ({ model: m, today: TODAY, f: formatters(masked), ui: { month: null }, mode: "live", checkedAt: 0, standalone: false });
  const allCredit = (c) => ["guide", "payments", "cards", "health"].map((t) => views.credit({ ...c, ui: { ...c.ui, creditTab: t } })).join("");
  const open = allCredit(ctx(false));
  assert.match(open, /702/);
  assert.match(open, /Reported utilization<\/dt><dd class="num">4\.12%/);
  assert.match(open, /\$9,000\.00/);
  assert.match(open, /From today's card balances/);
  assert.match(open, /Payment history<\/dt><dd class="num">100\.00%/);
  assert.match(open, /4 years, 10 months/);
  assert.match(open, /Single accounts, as last reported[\s\S]*Amex reported limit<\/dt><dd class="num">\$26,000\.00/);
  assert.doesNotMatch(open, /Zolve statement closing date|Zolve available credit|Reconciliation note/, "only report metrics are listed");
  assert.match(open, /Test Score 9 from Test Bureau/);
  const hidden = allCredit(ctx(true));
  assert.doesNotMatch(hidden, /702|4\.12|9,000/);
});

test("fees, expected money and finished offers are told apart", async () => {
  const { benefitActions, feeStatus, feeYearly, offerState } = await import("../src/benefits.mjs");
  const o = (offer, reward, status, progress = "") => ({ account: "Checking", offer, reward, requirement: "One posted transaction a month", deadline: null, deadlineText: "", progress, status, notes: "" });
  const fee = o("Monthly maintenance fee", "$10/month", "Not met, fee charged Dec 1");
  assert.equal(offerState(fee, TODAY), "fee");
  assert.equal(feeStatus(fee), "unmet");
  assert.equal(feeYearly(fee), 12000);
  assert.equal(feeYearly(o("Quarterly fee", "$5/quarter if applicable", "")), 2000);
  assert.equal(feeYearly(o("Maintenance fee", "$0 monthly maintenance", "No fee")), null);
  assert.equal(feeStatus(o("Maintenance fee", "$15/month", "Waiver met by balance")), "met");
  assert.equal(feeStatus(o("Maintenance fee", "$15/month", "Active")), "check", "unclear is never guessed");
  assert.equal(offerState(o("Expected incoming funds", "$1,000", "Expected, not yet received"), TODAY), "expected", "money on its way is not a completed offer");
  assert.equal(offerState(o("Welcome bonus", "$400", "Bonus received"), TODAY), "completed");
  const first = benefitActions({ ...model(), offers: [fee] }, TODAY)[0];
  assert.match(first.title, /avoid the maintenance fee/);
  assert.match(first.text, /\$120\.00 a year/);
});

test("card guide: wallet rates, cashback match and store names", async () => {
  const { recommend, reminders, storeName, usualStores } = await import("../src/benefits.mjs");
  const rows = [
    ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"],
    ["Red Card", "Ride App and partner merchants with Apple Pay", 6, "%", "", "2026-12-30", "$1,000 extra in year one", "", "Confirmed by cardholder"],
    ["Red Card", "Apple Pay purchases", 4, "%", "", "2026-12-30", "$1,000 extra in year one", "", "Confirmed by cardholder"],
    ["Red Card", "Other purchases", 2, "%", "", "2026-12-30", "", "", "Confirmed by cardholder"],
    ["Blue Card", "Other purchases", 1, "%", "", "", "", "", "Active"],
    ["Blue Card", "First-year Cashback Match", 2, "x", "", "", "", "", "Confirmed"],
  ];
  const m = model({ benefits: rows });
  const ride = recommend(m, TODAY, "Ride App");
  assert.equal(ride.options.filter((o) => o.card === "Red Card").length, 1, "one line per card");
  assert.equal(ride.best.rate, 6);
  assert.match(ride.best.conditions.join(" "), /Only when paying with Apple Pay/);
  const any = recommend(m, TODAY, "Corner Shop").options;
  assert.equal(any.find((o) => o.card === "Red Card").rate, 4, "a pay-method rate applies anywhere, with its condition");
  assert.equal(any.find((o) => o.card === "Red Card").conditional, true);
  const blue = any.find((o) => o.card === "Blue Card");
  assert.equal(blue.rate, 1, "a cashback match is not a rate and is never added");
  assert.equal(blue.effective, 2);
  assert.match(blue.match.text, /2% in total once the cashback match is paid/, "the match is shown apart, as a later amount");
  assert.equal(reminders(m, TODAY).filter((r) => /Red Card/.test(r.title)).length, 1, "three rates ending together make one reminder");

  assert.equal(storeName("UBER *TRIP HELP.UBER.COM"), "Uber");
  assert.equal(storeName("UBER *EATS PENDING"), "Uber Eats");
  assert.equal(storeName("WHOLEFDS MKT #10234"), "Whole Foods");
  assert.equal(storeName("ANTHROPIC CLAUDE"), "Claude");
  assert.equal(storeName("SUPER", ["Super.com"]), "Super.com");
});

test("spending over a period: months, averages and incomplete months", async () => {
  const { periodMonths, periodSpending } = await import("../src/calc.mjs");
  const m = model();
  assert.deepEqual(periodMonths(m, TODAY, "month"), [TODAY.slice(0, 7)]);
  const three = periodMonths(m, TODAY, "3");
  // Completed months only: September, October and November 2026. The
  // fixture has no September, so the two it holds.
  assert.deepEqual(three, ["2026-10", "2026-11"]);
  assert.deepEqual(periodMonths(m, TODAY, "6"), ["2026-10", "2026-11"]);
  assert.deepEqual(periodMonths(m, TODAY, "custom", three[0], three[0]), [three[0]]);
  const data = periodSpending(m, three, TODAY);
  assert.equal(data.total, data.months.reduce((sum, x) => sum + x.total, 0));
  assert.equal(data.total, data.housing + data.other);
  assert.equal(data.categories.reduce((sum, c) => sum + c.amount, 0), data.total);
  assert.ok(data.months.every((x) => x.partial === false), "no month in progress is in a completed-months range");
  assert.equal(periodSpending(m, periodMonths(m, TODAY, "month"), TODAY).months.at(-1).partial, true, "the month in progress is marked");
  for (const c of data.categories) assert.equal(c.byMonth.reduce((a, b) => a + b, 0), c.amount);
});

test("India is a separate rupee set: loans counted, numbers masked, holdings not double counted", async () => {
  const { totals } = await import("../src/calc.mjs");
  const { formatCents, toCents } = await import("../src/money.mjs");
  const { maskNumber } = await import("../src/schema.mjs");
  const base = values();
  const m = decode({ ...base,
    inAccounts: [["Account", "Institution", "Type", "Balance INR", "Account number", "IFSC", "Vault item"],
      ["North Savings", "North Bank", "Bank", 100000, "123456789012", "nrth0000123", "North Bank entry"],
      ["Home loan", "North Bank", "Loan", 40000, "", "", ""],
      ["Broker One", "Broker One", "Investment", 5000, "", "", ""]],
    inSpending: [["Month", "Category", "Net ₹", "Source"], ["2026-12", "Groceries", "₹1,250.50", "North Savings"]],
    inHoldings: [["Source", "Name", "ISIN", "Quantity", "Invested INR", "Current value INR"],
      ["Broker One", "ALPHA", "INE1", 10, 1000, 1200], ["Broker One", "ALPHA", "INE1", 10, 1000, 1200], ["Gold App", "Digital gold", "", 2.5, 15000, 16000]],
  });
  assert.equal(m.currency, "USD");
  assert.equal(m.india.currency, "INR");
  const sums = totals(m.india);
  assert.equal(sums.cash, 10000000);
  assert.equal(sums.loans, 4000000);
  assert.equal(sums.investments, 500000 + 1600000, "the broker's account row is used; only the app without a row is added from holdings");
  assert.equal(sums.netWorth, 10000000 + 2100000 - 4000000);
  assert.equal(totals(m).netWorth, totals(decode(base)).netWorth, "US totals are untouched by India rows");
  assert.equal(m.india.holdings.length, 2, "a holding listed twice is kept once");
  assert.equal(m.india.spending[0].amount, 125050);
  const savings = m.india.accounts[0];
  assert.equal(savings.number, "••••9012");
  assert.equal(savings.ifsc, "NRTH0000123");
  assert.ok(m.warnings.some((w) => /full account number/.test(w)));
  assert.equal(maskNumber("XX-4471"), "••••4471");
  assert.equal(formatCents(12345678, { currency: "INR" }), "₹1,23,456.78");
  assert.equal(toCents("Rs. 1,250.50"), 125050);
  assert.equal(decode(base).india, null, "no India tabs, no India section");

  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const html = views.accounts({ model: m.india, today: TODAY, f: formatters(false, "INR"), ui: {} });
  assert.match(html, /Loans/);
  assert.match(html, /••••9012/);
  assert.doesNotMatch(html, /123456789012|\$/);
  assert.doesNotMatch(views.accounts({ model: m.india, today: TODAY, f: formatters(true, "INR"), ui: {} }), /9012|NRTH|₹\s?\d/);
});

test("Indian statements and holdings exports are read for review", async () => {
  const { parseImport, parseHoldings, looksLikeHoldings, holdingsToSheetRows, statementDate } = await import("../src/importer.mjs");
  assert.equal(statementDate("05/12/26", true), "2026-12-05");
  assert.equal(statementDate("31/12/2026", false), "2026-12-31", "a day above 12 can only be day first");
  assert.equal(statementDate("07-Dec-2026", false), "2026-12-07");
  const statement = "Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n05/12/26,UPI-SWIGGY-ORDER,450.00,,10000\n06/12/26,SALARY DEC,,85000.00,95000\n07/12/26,OPENING NOTE,,,95000\n05/12/26,UPI-SWIGGY-ORDER,450.00,,9550";
  const { rows, errors } = parseImport(statement, { dayFirst: true });
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map((r) => [r.date, r.amount, r.category, r.type]), [["2026-12-05", 45000, "Dining", "purchase"], ["2026-12-06", 8500000, "Income", "deposit"], ["2026-12-05", 45000, "Dining", "purchase"]]);
  assert.deepEqual(flagDuplicates(rows, []).map((r) => r.duplicate), ["new", "new", "new"], "two orders on one day, with different closing balances, are both real");

  const csv = "Symbol,ISIN,Sector,Quantity Available,Average Price,Previous Closing Price,Unrealized P&L\nALPHA,INE1,Tech,10,100,120,200\nALPHA,INE1,Tech,5,130,120,-50\nBETA,INE2,Bank,0,50,60,0\nTotal,,,15,,,150";
  assert.equal(looksLikeHoldings(csv), true);
  assert.equal(looksLikeHoldings(statement), false);
  const result = parseHoldings(csv, { source: "Zerodha", asOf: "2026-12-11" });
  assert.equal(result.rows.length, 1, "duplicates merged, sold-out and total lines dropped");
  assert.equal(holdingsToSheetRows(result), ["Zerodha", "Tech", "ALPHA", "INE1", "15", "110.00", "1650.00", "120.00", "1800.00", "150.00", "2026-12-11"].join("\t"));
});

test("card engine: store beats category, pay method, acceptance, expiry, caps and match", async () => {
  const { recommend } = await import("../src/benefits.mjs");
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"];
  const promo = (cat, rate, status = "Confirmed by cardholder", end = "Estimated first year") => ["Fruit Card", cat, rate, "%", "", end, "$1,000 extra in year one", "Double promotion", status];
  const rows = [head,
    promo("Fruit Store and partner merchants incl. Ride App, Ride App Eats, with Apple Pay", 6), promo("Apple Pay purchases", 4), promo("Other purchases with the card number", 2),
    ["Fruit Card", "Fruit Store and partner merchants with Apple Pay (standard)", 3, "%", "", "", "", "", "Active"],
    ["Fruit Card", "Apple Pay purchases (standard)", 2, "%", "", "", "", "", "Active"],
    ["Fruit Card", "Other purchases (standard)", 1, "%", "", "", "", "", "Active"],
    ["River Visa", "Rainforest and Whole Foods", 5, "%", "", "", "", "", "Active"],
    ["River Visa", "Restaurants, gas and transit", 2, "%", "", "", "", "", "Active"],
    ["River Visa", "Other purchases", 1, "%", "", "", "", "", "Active"],
    ["Find Card", "Restaurants (quarterly category)", 5, "%", "2026-10-01", "2026-12-31", "$1,500 per quarter", "Activation required", "Active"],
    ["Find Card", "Groceries (quarterly category)", 5, "%", "2027-01-01", "2027-03-31", "$1,500 per quarter", "Activation required", "Active"],
    ["Find Card", "Other purchases", 1, "%", "", "", "", "", "Active"],
    ["Find Card", "First-year Cashback Match", 2, "x", "", "2027-11-28", "", "", "Confirmed"],
    ["Stay Card", "Hotels", 7, "x points", "", "", "", "", "Active"],
    ["Stay Card", "Other purchases", 3, "x points", "", "", "", "", "Active"],
  ];
  const offers = [["Account", "Offer / benefit", "Reward", "Requirement", "Deadline / renewal", "Progress", "Status", "Notes"],
    ["Fruit Card", "Double promotion", "Double daily cash", "", "2027-11-25", "", "Active", "Estimated expiry"]];
  const accounts = [["Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source", "Network"],
    ...[["Fruit Card", "Mastercard"], ["River Visa", ""], ["Find Card", "Discover"], ["Stay Card", "Amex"]].map(([n, net]) => [n, n, "Credit", 100, 10000, "2026-12-10", "Manual", net]),
    ["Checking", "Alpha Bank", "Bank", 5000, "", "2026-12-10", "Connected", ""]];
  const m = model({ benefits: rows, offers, accounts });
  const pick = (q, opts = {}, day = TODAY) => { const r = recommend(m, day, q, null, opts); return [r.best.card, r.best.rate]; };

  assert.equal(m.benefits[0].end, "2027-11-25", "the promotion takes its end date from Account Offers");
  assert.equal(m.benefits[0].endEstimated, true);
  assert.deepEqual(pick("Fruit Store"), ["Fruit Card", 6]);
  assert.deepEqual(pick("Ride App Eats"), ["Fruit Card", 6]);
  assert.deepEqual(pick("Rainforest"), ["River Visa", 5]);
  assert.deepEqual(pick("Whole Foods"), ["River Visa", 5]);
  assert.deepEqual(pick("Corner Grocer", { category: "Groceries" }), ["Fruit Card", 4], "no grocery rate is active, so the pay-method rate leads");
  assert.deepEqual(pick("Corner Grocer", { category: "Groceries", method: "card" }), ["Fruit Card", 2], "without Apple Pay only the card-number rate is left");
  assert.deepEqual(pick("Restaurants"), ["Find Card", 5]);
  const dining = recommend(m, TODAY, "Restaurants", 10000).best;
  assert.equal(dining.reward, "$5.00", "immediate cashback only");
  assert.equal(dining.match.reward, "$10.00");
  assert.equal(dining.conditional, true, "activation is still a condition");
  assert.deepEqual(pick("Corner Grocer", { category: "Groceries" }, "2027-02-01"), ["Find Card", 5], "the quarterly category changes with the date");
  assert.deepEqual(pick("Restaurants", {}, "2027-02-01"), ["Fruit Card", 4]);

  // Stores that limit how you pay.
  const walmart = recommend(m, TODAY, "Walmart");
  assert.deepEqual([walmart.best.card, walmart.best.rate], ["Fruit Card", 2], "no Apple Pay there, so no Apple Pay rate");
  assert.match(walmart.notes.join(" "), /does not take Apple Pay/);
  const costco = recommend(m, TODAY, "Costco");
  assert.equal(costco.best.card, "River Visa");
  assert.equal(costco.options.find((o) => o.card === "Fruit Card").blocked, true);

  // The promotion ends, or its cap is used up: ordinary rates return.
  assert.deepEqual(pick("Fruit Store", {}, "2027-12-01"), ["Fruit Card", 3]);
  assert.deepEqual(pick("Anything", { method: "wallet" }, "2027-12-01"), ["Fruit Card", 2]);
  const used = model({ benefits: rows.map((r) => (r[7] === "Double promotion" ? [...r.slice(0, 8), "Cap reached"] : r)), offers, accounts });
  assert.deepEqual([recommend(used, TODAY, "Fruit Store").best.card, recommend(used, TODAY, "Fruit Store").best.rate], ["Fruit Card", 3]);
  assert.match(recommend(m, TODAY, "Fruit Store").best.conditions.join(" "), /how much is used is not recorded/, "unknown cap use stays unknown");

  // Points never outrank cash back and are never priced.
  const hotel = recommend(m, TODAY, "Hotels", 20000);
  assert.notEqual(hotel.best.card, "Stay Card");
  assert.equal(hotel.options.find((o) => o.card === "Stay Card").reward, "1,400 points");
});

test("one transaction list, a housing switch that reaches every figure, and honest India totals", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const { totals, sourceKind, freshness } = await import("../src/calc.mjs");
  const v = values({
    settings: [["Key", "Value"], ["Spending coverage", "US note about cards"], ["India spending coverage", "India note about one bank"], ["India cash flow coverage", "Two months of statements"], ["Data refreshed", "2026-12-10"]],
    zolve: [["Date", "Merchant", "Amount USD", "Category", "Type", "Source"], ["2026-12-03", "Corner Grocer", 20.5, "Groceries", "Purchase", "Statement"], ["2026-11-20", "Bus Pass", 30, "Transit", "Purchase", "Statement"]],
    inAccounts: [["Account", "Institution", "Type", "Balance INR", "Snapshot", "Source", "Notes"],
      ["Lotus Savings", "Lotus Bank", "Bank", 5000, "2026-12-01", "Gmail statement", ""],
      ["Gold App", "Gold App", "Investment", "", "", "Email statement", ""],
      ["Broker ledger", "Sample Broker", "Loan", 1200, "2026-12-01", "Statement", "Broker debit balance"],
      ["Bike loan", "Lotus Bank", "Loan", 64000, "2026-12-01", "Statement", ""]],
    inSpending: [["Month", "Category", "Net INR", "Source"], ["2026-12", "Groceries", 8.27, "Lotus Savings"]],
    inHoldings: [["Source", "Type", "Name", "Quantity", "Current value INR", "As of"], ["Gold App", "Lease certificate", "Gold lease, month 1", 0.24, 900, "2026-11-01"]],
    inCashFlow: [["Month", "Account", "Credits INR", "Debits INR", "Closing balance INR"], ["2026-11", "Lotus Savings", 90000, 70000, 5000]],
  });
  const m = decode(v);
  const ctx = (mod, ui = {}) => ({ model: mod, today: TODAY, f: formatters(false, mod.currency), ui: { month: null, ...ui }, mode: "live", checkedAt: 0, standalone: false });

  // US: one Transactions list, no card-specific section, totals-only accounts named.
  const us = views.spending(ctx(m));
  const usList = (tx = {}) => views.spending(ctx(m, { spendTab: "transactions", tx }));
  assert.equal((usList().match(/id="tx-list"/g) ?? []).length, 1);
  assert.doesNotMatch(us, /Zolve card transactions/);
  assert.match(us, /Corner Grocer/);
  assert.doesNotMatch(us, /Bus Pass/, "another month's row is not listed by default");
  assert.doesNotMatch(usList(), /Bus Pass/);
  assert.match(usList({ period: "all" }), /Bus Pass/);
  assert.doesNotMatch(us, /Only monthly totals are recorded/, "no warning is built from Source wording");
  assert.equal(m.transactions[0].account, "Zolve", "rows without an account column take the tab's name");

  // Exclude housing changes the total, the shares and the comparison together.
  const without = views.spending(ctx(m, { noHousing: true, month: "2026-11" }));
  assert.match(without, /Net spending without housing/);
  assert.match(without, /\$360\.00/);
  assert.doesNotMatch(without.replace(/Exclude housing/g, "").replace(/without housing/g, ""), /Housing/, "housing is gone from the breakdown too");

  // India: liabilities are not loans, a group with no balance has no total.
  const india = m.india;
  assert.deepEqual(india.accounts.map((a) => a.type), ["bank", "investment", "liability", "loan"]);
  const sums = totals(india);
  assert.equal(sums.liabilities, 120000);
  assert.equal(sums.loans, 6400000);
  assert.deepEqual(sums.coverage.investment, { count: 1, known: 0 });
  const accounts = views.accounts(ctx(india));
  assert.match(accounts, /Investments<\/h2>[\s\S]*?Value not recorded/);
  assert.match(accounts, /Other liabilities/);
  assert.match(accounts, /Email statement/);
  assert.doesNotMatch(accounts, /Connected/);
  assert.match(accounts, /Investment history/, "a lease certificate is a record, not a holding");
  assert.equal(india.accounts[1].balance, null, "records are never added up as a balance");
  assert.match(views.home(ctx(india)), /Value not recorded/);

  // India reads its own coverage notes and never the US ones.
  const inSpend = views.spending(ctx(india));
  assert.match(inSpend, /India note about one bank/);
  assert.doesNotMatch(inSpend, /US note about cards/);
  assert.doesNotMatch(inSpend, /Bank activity/, "bank movement is on Home, not on the Spending page");
  const inHome = views.home(ctx(india));
  assert.match(inHome, /Bank activity/);
  assert.match(inHome, /Two months of statements/);
  assert.doesNotMatch(inSpend, /Zolve/);
  assert.equal(freshness(india, TODAY).snapshot, "2026-12-01", "India's date comes from India's own accounts");
  assert.equal(freshness(m, TODAY).snapshot, "2026-12-10");
  assert.deepEqual(insights(india, TODAY).filter((i) => /credit reports|annual fees|no-fee cards|applications/i.test(i.title)), [], "US credit tips stay out of India");

  assert.equal(sourceKind("Gmail statement"), "Email statement");
  assert.equal(sourceKind("Connected"), "Live connection");
  assert.equal(sourceKind("PDF upload"), "Uploaded statement");
  assert.equal(sourceKind("Manual entry"), "Manual entry");
});

test("card engine reads short rule labels: partners, card-number rate, no wallet stores", async () => {
  const { recommend } = await import("../src/benefits.mjs");
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"];
  const m = model({ benefits: [head,
    ["Apple Card", "Apple & eligible partners", 6, "%", "", "", "", "", "Active"],
    ["Apple Card", "Other Apple Pay purchases", 4, "%", "", "", "", "", "Active"],
    ["Apple Card", "Card number or titanium card", 2, "%", "", "", "", "", "Active"],
    ["River Visa", "All other purchases", 1, "%", "", "", "", "", "Active"]] });
  const pick = (q, o = {}) => { const r = recommend(m, TODAY, q, null, o).best; return [r.card, r.rate]; };
  assert.deepEqual(pick("Apple"), ["Apple Card", 6]);
  assert.deepEqual(pick("Uber"), ["Apple Card", 6]);
  assert.deepEqual(pick("Uber Eats"), ["Apple Card", 6]);
  assert.match(recommend(m, TODAY, "Uber").best.conditions.join(" "), /Partner merchants/);
  assert.deepEqual(pick("Target"), ["Apple Card", 4]);
  assert.deepEqual(pick("Walmart"), ["Apple Card", 2], "no Apple Pay, so the card-number rate");
  assert.deepEqual(pick("Online shop", { method: "card" }), ["Apple Card", 2]);
  assert.deepEqual(pick("Uber", { method: "card" }), ["Apple Card", 2], "the partner rate needs Apple Pay");
});

test("card engine: rate words in a label never turn a store rule into an everyday rate", async () => {
  const { recommend } = await import("../src/benefits.mjs");
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"];
  // Labels as they were first written in the sheet, before they were tidied.
  const m = model({ benefits: [head,
    ["Apple Card", "Double Daily Cash promotion: Apple and select merchants with Apple Pay", 6, "%", "", "2027-11-25", "$1,000 extra, shared", "", "Active"],
    ["Apple Card", "Double Daily Cash promotion: Apple Pay purchases", 4, "%", "", "2027-11-25", "$1,000 extra, shared", "", "Active"],
    ["Apple Card", "Double Daily Cash promotion: physical card or card number", 2, "%", "", "2027-11-25", "$1,000 extra, shared", "", "Active"],
    ["Apple Card", "Standard: Apple and select merchants with Apple Pay", 3, "%", "", "", "", "", "Active"],
    ["Apple Card", "Standard Apple Pay purchases", 2, "%", "", "", "", "", "Active"],
    ["Apple Card", "Standard rate: physical card or card number", 1, "%", "", "", "", "", "Active"],
    ["River Visa", "Base rate", 1, "%", "", "", "", "", "Active"]] });
  const pick = (q, o = {}, day = TODAY) => { const r = recommend(m, day, q, null, o).best; return [r.card, r.rate]; };
  assert.deepEqual(pick("Apple"), ["Apple Card", 6]);
  assert.deepEqual(pick("Uber Eats"), ["Apple Card", 6]);
  assert.deepEqual(pick("India Bazaar", { category: "Groceries" }), ["Apple Card", 4], "an ordinary store gets the Apple Pay rate, never the Apple store rate");
  assert.deepEqual(pick("Claude", { method: "card" }), ["Apple Card", 2]);
  assert.deepEqual(pick("Walmart"), ["Apple Card", 2]);
  assert.deepEqual(pick("Apple", {}, "2027-12-01"), ["Apple Card", 3], "after the promotion the standard rates return");
  assert.deepEqual(pick("India Bazaar", {}, "2027-12-01"), ["Apple Card", 2]);
  assert.deepEqual(pick("Claude", { method: "card" }, "2027-12-01"), ["Apple Card", 1]);
  assert.equal(recommend(m, TODAY, "India Bazaar").best.conditional, true, "Apple Pay acceptance is a condition, not a promise");
});

test("review fixes: one valuation per account, declared coverage, sure pick, import safety, private notes", async () => {
  const views = await import("../src/ui/views.mjs");
  const { formatters } = await import("../src/ui/html.mjs");
  const { totals, monthComparison, sameAccount } = await import("../src/calc.mjs");
  const { recommend } = await import("../src/benefits.mjs");
  const { classify, safeCell } = await import("../src/importer.mjs");

  // Holdings fill a blank account balance; a typed balance is never added to.
  const holdings = [["Source", "Type", "Name", "Quantity", "Current value INR", "As of", "Notes"],
    ["Gold App", "Gold", "Gold", 51.9, 400000, "2026-11-04", "Bought for 3,50,000"],
    ["Gold App", "Lease certificate", "Lease Dec", 0.26, "", "2026-12-01", ""],
    ["Broker", "Stock", "ALPHA", 10, 5000, "2026-12-01", ""]];
  const india = (accounts) => decode(values({ inAccounts: [["Account", "Institution", "Type", "Balance INR", "Snapshot", "Source"], ...accounts], inHoldings: holdings })).india;
  const blank = india([["Gold App", "Gold App", "Investment", "", "", "Statement"], ["Broker", "Broker", "Investment", 9000, "2026-12-01", "Statement"]]);
  assert.equal(totals(blank).investments, 40000000 + 900000, "blank balance takes the holdings value; the typed balance stands alone");
  assert.equal(blank.accounts[0].snapshot, "2026-11-04", "the holdings date, not the later certificate");
  assert.equal(totals(india([["Savings", "Lotus", "Bank", 100, "2026-12-01", "Statement"]])).investments, 40000000 + 500000, "sources with no account row are counted once");
  const hidden = views.accounts({ model: blank, today: TODAY, f: formatters(true, "INR"), ui: { month: null }, mode: "live", checkedAt: 0, standalone: false });
  assert.doesNotMatch(hidden, /3,50,000|51\.9/, "Hide amounts covers notes and quantities");

  // Months are compared only when the sheet says both are complete.
  const open = decode(values({ settings: [["Key", "Value"], ["Complete spending months", "2026-10"]] }));
  const full = decode(values({ settings: [["Key", "Value"], ["Complete spending months", "2026-10 to 2026-11"]] }));
  assert.equal(monthComparison(open, "2026-11", TODAY).available, false);
  assert.match(monthComparison(open, "2026-11", TODAY).reason, /November 2026 is not recorded in full/);
  assert.equal(monthComparison(full, "2026-11", TODAY).available, true);

  // An exact name is never claimed by a longer one; ambiguity is reported.
  const two = decode(values({ accounts: [["Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source", "Account ID"],
    ["Lotus Savings", "Lotus", "Bank", 10, "", "2026-12-10", "Manual", "A1"], ["Lotus Savings Plus", "Lotus", "Bank", 20, "", "2026-12-10", "Manual", "A2"]],
    deadlines: [["Account", "Due date", "Statement USD", "Minimum USD", "Status", "Notes", "Pay/check by"], ["Lotus", "2026-12-20", 5, 1, "Upcoming", "", ""]] }));
  assert.equal(sameAccount("Lotus Savings", two.accounts[1]), false);
  assert.equal(sameAccount("A2", two.accounts[1]), true);
  assert.match(two.warnings.join(" "), /"Lotus" fits more than one account/);

  // A rate that needs activation is never the only answer.
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status"];
  const m = model({ benefits: [head, ["Find Card", "Restaurants (quarterly)", 5, "%", "", "", "", "Activation required", "Active"], ["Find Card", "Other purchases", 1, "%", "", "", "", "", "Active"], ["River Visa", "Restaurants", 3, "%", "", "", "", "", "Active"]] });
  const dining = recommend(m, TODAY, "Restaurants");
  assert.equal(dining.best.conditional, true);
  assert.deepEqual([dining.sure.card, dining.sure.rate], ["River Visa", 3]);

  // The statement's own type wins over the store.
  assert.deepEqual([classify("Amazon Marketplace", -1200).type, classify("Amazon Marketplace", -1200).category], ["refund", classify("Amazon Marketplace", 1200).category]);
  assert.equal(classify("Corner Shop", 500, "Payment").type, "payment");
  assert.equal(classify("SALARY DEC", 100, "deposit").type, "deposit");
  assert.equal(safeCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(safeCell("+cmd"), "'+cmd");
  assert.equal(safeCell("-12.50"), "-12.50");
});

test("card engine: structured rule columns decide without reading the wording", async () => {
  const { recommend } = await import("../src/benefits.mjs");
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Rule ID", "Applies to", "Merchants", "Purchase types", "Payment method", "Activation", "Cap group", "Cap remaining", "Verified"];
  const rows = (left = "", activation = "Required") => [head,
    ["Fruit Card", "Promo tier one", 6, "%", "", "2027-11-25", "$1,000", "", "", "R1", "Merchants", "Fruit Store, Ride App, Ride App Eats", "", "Apple Pay", "", "promo", left, "Yes"],
    ["Fruit Card", "Promo tier two", 4, "%", "", "2027-11-25", "$1,000", "", "", "R2", "Everyday", "", "", "Apple Pay", "", "promo", left, "Yes"],
    ["Fruit Card", "Promo tier three", 2, "%", "", "2027-11-25", "$1,000", "", "", "R3", "Everyday", "", "", "Card number", "", "promo", left, "Yes"],
    ["Fruit Card", "Standard everything", 1, "%", "", "", "", "", "", "R4", "Everyday", "", "", "Any", "", "", "", "Yes"],
    ["Find Card", "Quarter", 5, "%", "", "", "", "", "", "R5", "Purchase types", "", "Restaurants", "Any", activation, "", "", "Yes"],
    ["Find Card", "Base", 1, "%", "", "", "", "", "", "R6", "Everyday", "", "", "Any", "", "", "", "Yes"]];
  const pick = (m, q, o = {}) => { const r = recommend(m, TODAY, q, null, o).best; return [r.card, r.rate, r.conditional]; };
  const m = model({ benefits: rows(500) });
  assert.deepEqual(pick(m, "Ride App Eats", { method: "wallet" }), ["Fruit Card", 6, false], "the rule names the store, so paying by phone there is settled");
  assert.deepEqual(pick(m, "Corner Shop", { method: "wallet" }), ["Fruit Card", 4, true], "choosing the phone wallet does not prove the store takes it");
  assert.match(recommend(m, TODAY, "Corner Shop", null, { method: "wallet" }).best.conditions.join(" "), /Only if this store takes Apple Pay/);
  assert.deepEqual(pick(m, "Corner Shop", { method: "card" }), ["Fruit Card", 2, false]);
  assert.deepEqual(pick(m, "Restaurants", { method: "card" }), ["Find Card", 5, true], "activation is not confirmed");
  assert.deepEqual(pick(model({ benefits: rows(500, "Activated") }), "Restaurants", { method: "card" }), ["Find Card", 5, false]);
  assert.match(recommend(m, TODAY, "Ride App", null, { method: "wallet" }).best.conditions.join(" "), /shared with this card's other rates/);

  // Cap use not recorded: the promotional rate may be gone, so it is "up to",
  // and the confirmed rate is named beside it.
  const unknown = recommend(model({ benefits: rows("") }), TODAY, "Corner Shop", null, { method: "card" });
  assert.deepEqual([unknown.best.rate, unknown.best.conditional], [2, true]);
  assert.equal(unknown.sure.rate, 1, "the confirmed everyday rate");

  // One allowance for the whole group: a single rule recording it as used
  // up, or its remainder, speaks for every tier.
  const one = rows("");
  one[1][16] = 0;
  assert.deepEqual(pick(model({ benefits: one }), "Corner Shop", { method: "card" }), ["Fruit Card", 1, false]);
  const some = rows("");
  some[2][16] = 250;
  const left = recommend(model({ benefits: some }), TODAY, "Corner Shop", null, { method: "card" }).best;
  assert.equal(left.conditional, false);
  assert.match(left.conditions.join(" "), /\$250\.00 of the shared cap is left/);

  // A rule covering several purchase types matches each of them.
  const multi = model({ benefits: [head, ["Find Card", "Quarter", 5, "%", "", "", "", "", "", "R9", "Purchase types", "", "Restaurants, Entertainment, Utilities", "Any", "Activated", "", "", "Yes"], ["Find Card", "Base", 1, "%", "", "", "", "", "", "R6", "Everyday", "", "", "Any", "", "", "", "Yes"]] });
  for (const type of ["Restaurants", "Entertainment", "Utilities"]) assert.deepEqual(pick(multi, type), ["Find Card", 5, false], type);
  assert.deepEqual(pick(multi, "Groceries"), ["Find Card", 1, false]);
});

test("card engine: caps are known only from a figure, prorated when crossed, and a card's lower confirmed rate is kept", async () => {
  const { recommend } = await import("../src/benefits.mjs");
  const head = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Rule ID", "Applies to", "Merchants", "Purchase types", "Payment method", "Activation", "Cap group", "Cap remaining", "Verified", "Cap type"];
  const fruit = (left, notes = "") => [
    ["Fruit Card", "Promo by card number", 2, "%", "", "2027-11-25", "$1,000", notes, "", "R3", "Everyday", "", "", "Card number", "", "promo", left, "Yes", "Extra cashback"],
    ["Fruit Card", "Standard everything", 1, "%", "", "", "", "", "", "R4", "Everyday", "", "", "Any", "", "", "", "Yes", ""]];
  const find = (left, activation = "Activated") => [
    ["Find Card", "Quarter", 5, "%", "", "", "$1,500", "", "", "R5", "Purchase types", "", "Restaurants", "Any", activation, "", left, "Yes", "Spending"],
    ["Find Card", "Base", 1, "%", "", "", "", "", "", "R6", "Everyday", "", "", "Any", "", "", "", "Yes", ""]];
  const ask = (rows, q, amount = null) => recommend(model({ benefits: [head, ...rows] }), TODAY, q, amount, { method: "card" });

  // Words about the cap are not a figure.
  const words = ask(fruit("", "Shared $1,000 cap; remaining cap unknown, 0 used so far is not confirmed"), "Corner Shop");
  assert.deepEqual([words.best.rate, words.best.conditional], [2, true]);
  assert.deepEqual([words.sure.card, words.sure.rate, words.sure.conditional], ["Fruit Card", 1, false], "the same card's lower confirmed rate is offered");
  assert.equal(ask(fruit(900), "Corner Shop").best.conditional, false);

  // A cap on the extra cashback: $5.00 of bonus left at 1 point above the
  // standard rate covers $500.00 of a $1,000.00 purchase.
  const bonus = ask(fruit(5), "Corner Shop", 100000).best;
  assert.equal(bonus.reward, "$15.00");
  assert.equal(bonus.blended, 1.5);
  assert.match(bonus.conditions.join(" | "), /Only \$500\.00 of this purchase earns 2% before the cap is reached\. The rest earns 1%/);
  assert.equal(ask(fruit(5), "Corner Shop", 40000).best.reward, "$8.00", "a purchase inside the allowance earns the full rate");

  // A cap on the spending: $100.00 of eligible purchases left.
  const spend = ask(find(100), "Restaurants", 30000).best;
  assert.equal(spend.reward, "$7.00");
  assert.match(spend.conditions.join(" | "), /Only \$100\.00 of this purchase earns 5%/);

  // A prorated card ranks by what it really pays.
  const both = ask([...find(100), ["Flat Card", "Everything", 2, "%", "", "", "", "", "", "R9", "Everyday", "", "", "Any", "", "", "", "Yes", ""]], "Restaurants", 100000);
  assert.deepEqual([both.best.card, both.best.reward], ["Flat Card", "$20.00"]);
  assert.equal(both.options.find((o) => o.card === "Find Card").reward, "$14.00");

  // Activation not confirmed: the quarter rate is conditional, the base is not.
  const off = ask(find(100, "Required"), "Restaurants");
  assert.deepEqual([off.best.rate, off.best.conditional, off.sure.rate], [5, true, 1]);
});
