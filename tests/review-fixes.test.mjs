// Regression tests for the findings of the independent review of 1197efe.
// Synthetic fixtures only: invented institutions, accounts, merchants and
// passphrases. Expected figures are worked out by hand in the comments.
import test from "node:test";
import assert from "node:assert/strict";
import { TODAY, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { samePeriod } from "../src/analytics.mjs";
import { moneyMoved } from "../src/ledger.mjs";
import { accountFinder, accountNamer } from "../src/accountnames.mjs";
import { LEDGER_HEADER } from "../src/importer.mjs";
import { wireVault } from "../src/vaultapp.mjs";
import { fakeDrive } from "./fakedrive.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const tx = (o) => LEDGER_HEADER.map((h) => o[h] ?? "");
const ledgerModel = (rows, more = {}) => decode(values({ transactions: [LEDGER_HEADER, ...rows.map(tx)], spending: [["Month", "Category", "Net USD", "Source"]], ...more }));
const row = (id, date, description, amount, category, type, account, status, more = {}) => ({ "Transaction ID": id, Date: date, Description: description, Merchant: description, "Amount USD": amount, Category: category, Type: type, Account: account, "Spending status": status, Currency: "USD", ...more });
const ctx = (m, ui = {}, masked = false) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });
const pay = (id, date, amount, account, type = "Card repayment") => row(id, date, amount > 0 ? "Card payment" : "Payment received", amount, "Card payment", type, account, "Excluded");

// ---- 1. Cash flow: a movement is counted once only on evidence ---------------

const BANK = { name: "Checking", type: "bank" }, RED = { name: "Red Card", type: "credit" }, BLUE = { name: "Blue Card", type: "credit" };
const who = (r) => ({ Checking: BANK, "Red Card": RED, "Blue Card": BLUE })[r.account] ?? null;
const move = (date, amount, account, kind = "repayment") => ({ date, amount, account, kind });

test("a repayment seen on both sides is one payment; one seen on the card side only is still counted", () => {
  // 400 leaves the bank and arrives on Red Card the same day: one payment.
  // 250 arrives on Blue Card with no bank record: a second payment.
  // The earlier code showed 400 and left the 250 out. Sound total: 650.
  const m = moneyMoved([move("2026-12-05", 40000, "Checking"), move("2026-12-05", -40000, "Red Card"), move("2026-12-09", -25000, "Blue Card")], "2026-12", who);
  assert.deepEqual([m.pairs, m.matched, m.outOnly.count, m.inOnly.count, m.inOnly.total, m.settled, m.total], [1, 40000, 0, 1, 25000, true, 65000]);
});

test("records are not paired on amount alone", () => {
  // Same amount, 15 days apart: two payments as far as the records show.
  let m = moneyMoved([move("2026-12-03", 10000, "Checking"), move("2026-12-18", -10000, "Red Card")], "2026-12", who);
  assert.deepEqual([m.pairs, m.settled, m.out, m.in], [0, false, 10000, 10000], "left over on both sides: each side is reported apart");
  // An account that is not known is never paired.
  m = moneyMoved([move("2026-12-03", 10000, "Mystery"), move("2026-12-03", -10000, "Red Card")], "2026-12", who);
  assert.equal(m.pairs, 0);
  // A repayment does not arrive on a bank account, or leave from a card.
  m = moneyMoved([move("2026-12-03", 10000, "Red Card"), move("2026-12-03", -10000, "Checking")], "2026-12", who);
  assert.equal(m.pairs, 0);
  // The same account on both sides is not a movement between accounts.
  m = moneyMoved([move("2026-12-03", 10000, "Checking", "transfer"), move("2026-12-03", -10000, "Checking", "transfer")], "2026-12", who);
  assert.equal(m.pairs, 0);
  // A repayment and a transfer of the same amount are different things.
  m = moneyMoved([move("2026-12-03", 10000, "Checking", "transfer"), move("2026-12-03", -10000, "Red Card", "repayment")], "2026-12", who);
  assert.equal(m.pairs, 0);
});

test("when more than one record could be the other side, none is chosen", () => {
  // One withdrawal of 100 and two arrivals of 100, on two cards, a day
  // apart. Nothing in the records says which card the withdrawal paid, so
  // no pair is made, not even with the closer date. Out 100, in 200.
  let m = moneyMoved([move("2026-12-03", 10000, "Checking"), move("2026-12-03", -10000, "Red Card"), move("2026-12-04", -10000, "Blue Card")], "2026-12", who);
  assert.deepEqual([m.pairs, m.settled, m.out, m.in, m.outOnly.count, m.inOnly.count], [0, false, 10000, 20000, 1, 2]);
  // Two withdrawals of 100 and one arrival: the same, the other way round.
  const SAVE = { name: "Savings", type: "bank" }, more = (r) => (r.account === "Savings" ? SAVE : who(r));
  m = moneyMoved([move("2026-12-03", 10000, "Checking"), move("2026-12-04", 10000, "Savings"), move("2026-12-04", -10000, "Red Card")], "2026-12", more);
  assert.deepEqual([m.pairs, m.settled, m.out, m.in], [0, false, 20000, 10000]);
  // Transfers: one account sends 500, two accounts each receive 500.
  const A = { name: "A", type: "bank" }, B = { name: "B", type: "bank" }, C = { name: "C", type: "bank" }, abc = (r) => ({ A, B, C })[r.account] ?? null;
  m = moneyMoved([move("2026-12-03", 50000, "A", "transfer"), move("2026-12-03", -50000, "B", "transfer"), move("2026-12-05", -50000, "C", "transfer")], "2026-12", abc);
  assert.deepEqual([m.pairs, m.settled, m.out, m.in], [0, false, 50000, 100000]);
  // An unambiguous pair beside an ambiguous group is still made: 70 once.
  m = moneyMoved([move("2026-12-03", 10000, "Checking"), move("2026-12-03", -10000, "Red Card"), move("2026-12-04", -10000, "Blue Card"), move("2026-12-10", 7000, "Checking"), move("2026-12-10", -7000, "Red Card")], "2026-12", who);
  assert.deepEqual([m.pairs, m.matched, m.settled], [1, 7000, false]);
});

test("a reversed payment is counted on its own, and a pair across a month end is counted once", () => {
  const m = moneyMoved([move("2026-12-05", 40000, "Checking"), move("2026-12-06", -40000, "Red Card"), move("2026-12-08", 40000, "Red Card", "reversal")], "2026-12", who);
  assert.deepEqual([m.pairs, m.total, m.reversed.count, m.reversed.total], [1, 40000, 1, 40000], "the reversal is not taken off and not paired");
  // Leaves on 30 November, arrives on 2 December: November's payment.
  const rows = [move("2026-11-30", 30000, "Checking"), move("2026-12-02", -30000, "Red Card")];
  assert.deepEqual([moneyMoved(rows, "2026-11", who).total, moneyMoved(rows, "2026-12", who).records], [30000, 0]);
});

test("Home shows one figure only when the records support it", () => {
  const base = [row("S1", "2026-12-02", "Corner Shop", 20, "Groceries", "Purchase", "Red Card", "Included")];
  // Matched pair of 400 and a card-side-only 250: 650.00, in 2 payments.
  let html = views.home(ctx(ledgerModel([...base, pay("P1", "2026-12-05", 400, "Checking"), pay("P2", "2026-12-05", -400, "Red Card"), pay("P3", "2026-12-09", -250, "Blue Card")])));
  assert.match(html, /Card repayments<\/strong><span class="meta">2 payments · 1 matched on both sides \(inferred\), counted once<\/span><\/span><strong class="num">\$650\.00</);
  // 100 out on the 3rd and 100 in on the 18th cannot be called one payment.
  html = views.home(ctx(ledgerModel([...base, pay("P1", "2026-12-03", 100, "Checking"), pay("P2", "2026-12-18", -100, "Red Card")])));
  assert.match(html, /money out and money in as recorded, not combined/);
  assert.match(html, /inferred from the records, not confirmed by a payment reference/);
  assert.match(html, /A transfer may go between your own accounts, to family, abroad or into investments/);
  assert.doesNotMatch(html, /transfers pass between your own accounts/);
  // One withdrawal, two possible arrivals: 400 out and 800 in, apart.
  const unclear = views.home(ctx(ledgerModel([...base, pay("P1", "2026-12-05", 400, "Checking"), pay("P2", "2026-12-05", -400, "Red Card"), pay("P3", "2026-12-06", -400, "Blue Card")])));
  assert.match(unclear, /\$400\.00 <span class="meta">out<\/span><\/span> <span class="flow-two">\$800\.00 <span class="meta">in<\/span>/);
  assert.doesNotMatch(unclear, /counted once/);
  assert.match(html, /\$100\.00 <span class="meta">out<\/span><\/span> <span class="flow-two">\$100\.00 <span class="meta">in<\/span>/);
  assert.doesNotMatch(html, /\$200\.00/, "and the two sides are never added together");
  // Hidden amounts hide these figures too.
  assert.doesNotMatch(views.home(ctx(ledgerModel([...base, pay("P1", "2026-12-05", 400, "Checking"), pay("P2", "2026-12-05", -400, "Red Card")]), {}, true)), /\$\d/);
});

// ---- 2. Same-period comparison needs comparable coverage ----------------------

// TODAY is 2026-12-11; the fixture's data was refreshed on 2026-12-10.
const HISTORY = [
  row("O1", "2026-10-15", "Corner Shop", 10, "Groceries", "Purchase", "Red Card", "Included"),
  row("O2", "2026-10-16", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
  row("N1", "2026-11-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
  row("N2", "2026-11-10", "Gadget Barn", 100, "Shopping", "Purchase", "Red Card", "Included"),
  row("N3", "2026-11-11", "Late Shop", 70, "Shopping", "Purchase", "Red Card", "Included"),
  row("N4", "2026-11-20", "Noodle Cart", 60, "Dining", "Purchase", "Red Card", "Included"),
  row("D1", "2026-12-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
  row("D2", "2026-12-02", "Gadget Barn", 300, "Shopping", "Purchase", "Red Card", "Included"),
];

test("the comparison stops at the data's cutoff, not at today's date", () => {
  // Refreshed on the 10th: both months through the 10th.
  // December 1,500 + 300 = 1,800. November 1,500 + 100 = 1,600; the 70 on
  // the 11th is after the cutoff day and is left out.
  const same = samePeriod(ledgerModel(HISTORY), "2026-12", TODAY);
  assert.deepEqual([same.available, same.asOf, same.stale, same.through, same.current, same.prior, same.delta, same.accounts], [true, "2026-12-10", true, "2026-11-10", 180000, 160000, 20000, 2]);
  const html = views.spending(ctx(ledgerModel(HISTORY)));
  assert.match(html, /Recorded spending is \$200\.00 more than the same days of November \(\$1,600\.00 through Nov 10; data recorded to Dec 10\)/);
  assert.match(html, /This sets recorded spending against recorded spending\./);
  assert.match(html, /not a statement of everything spent/);
  assert.match(views.spending(ctx(ledgerModel(HISTORY), { spendTab: "insights" })), /Recorded spending is up \$200\.00 on the same days of November/);
  // Data last refreshed in November says nothing about December so far.
  const old = samePeriod(ledgerModel(HISTORY, { settings: [["Key", "Value"], ["Data refreshed", "2026-11-28"]] }), "2026-12", TODAY);
  assert.deepEqual([old.available, old.reason], [false, "the data was last refreshed before this month began"]);
});

test("an account added since the earlier month began blocks the comparison", () => {
  // Blue Card first appears on 4 December: its November is unknown, so the
  // rise it brings is not a rise in spending.
  const added = samePeriod(ledgerModel([...HISTORY, row("D3", "2026-12-04", "New Card Shop", 500, "Shopping", "Purchase", "Blue Card", "Included")]), "2026-12", TODAY);
  assert.deepEqual([added.available, added.reason], [false, "an account's records begin after the earlier month started"]);
  // The same when its records begin part-way through November.
  const late = samePeriod(ledgerModel([...HISTORY, row("N5", "2026-11-06", "New Card Shop", 40, "Shopping", "Purchase", "Blue Card", "Included"), row("D3", "2026-12-04", "New Card Shop", 500, "Shopping", "Purchase", "Blue Card", "Included")]), "2026-12", TODAY);
  assert.equal(late.available, false);
  const html = views.spending(ctx(ledgerModel([...HISTORY, row("D3", "2026-12-04", "New Card Shop", 500, "Shopping", "Purchase", "Blue Card", "Included")])));
  assert.match(html, /Still in progress, so it is not set against a full month/);
  assert.doesNotMatch(html, /more than the same days|less than the same days/);
  assert.match(html, /Not compared with the same days of November 2026: an account&#39;s records begin after the earlier month started\.|Not compared with the same days of November 2026: an account's records begin after the earlier month started\./);
});

test("a record with no account, or an account gone quiet with no refresh date, blocks the comparison", () => {
  const nameless = samePeriod(ledgerModel([...HISTORY, row("D4", "2026-12-03", "Cash Shop", 15, "Shopping", "Purchase", "", "Included")]), "2026-12", TODAY);
  assert.deepEqual([nameless.available, nameless.reason], [false, "some records do not say which account they belong to"]);
  // Grey Card spent in early November and has nothing in December. The
  // fixture gives it no refresh date, so its silence is not known.
  const grey = [row("O3", "2026-10-20", "Old Shop", 5, "Shopping", "Purchase", "Grey Card", "Included"), row("N6", "2026-11-03", "Old Shop", 80, "Shopping", "Purchase", "Grey Card", "Included")];
  const quiet = samePeriod(ledgerModel([...HISTORY, ...grey]), "2026-12", TODAY);
  assert.deepEqual([quiet.available, quiet.reason], [false, "an account recorded in the earlier month has no records or refresh date this month"]);
  // Blue Card was refreshed on the 10th: its quiet December is known.
  const blue = grey.map((r) => ({ ...r, Account: "Blue Card" }));
  const known = samePeriod(ledgerModel([...HISTORY, ...blue]), "2026-12", TODAY);
  assert.deepEqual([known.available, known.prior, known.accounts], [true, 168000, 3]);
});

// ---- 3. Accounts are told apart by their stable ID ---------------------------

const TWO_CHECKING = {
  accounts: [
    ["Account ID", "Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source"],
    ["acc-north", "Checking", "Northgate Bank", "Bank", 100, "", "2026-12-10", "Connected"],
    ["acc-harbor", "Checking", "Harbor Credit Union", "Bank", 200, "", "2026-12-10", "Connected"],
    ["acc-save", "Savings", "Northgate Bank", "Bank", 300, "", "2026-12-10", "Connected"],
  ],
};
const DUP_ROWS = [
  row("A1", "2026-12-02", "Corner Shop", 20, "Groceries", "Purchase", "Checking", "Included", { "Account ID": "acc-north" }),
  row("A2", "2026-12-03", "Book Nook", 30, "Shopping", "Purchase", "Checking", "Included", { "Account ID": "acc-harbor" }),
  row("A3", "2026-12-04", "Tea House", 8, "Dining", "Purchase", "Savings", "Included"),
];

test("two accounts with the same product name are never guessed between", () => {
  const m = ledgerModel(DUP_ROWS, TWO_CHECKING);
  const named = accountNamer(m), find = accountFinder(m);
  assert.equal(named("Checking", "acc-north"), "Northgate Bank Checking");
  assert.equal(named("Checking", "acc-harbor"), "Harbor Credit Union Checking");
  assert.equal(named("Checking"), "Checking", "with no ID the name is shown as written, with no institution attached");
  assert.equal(find("Checking"), null);
  assert.equal(named("Savings"), "Northgate Bank Savings", "a name only one account has is still resolved");
  const html = views.spending(ctx(m, { spendTab: "transactions" }));
  assert.match(html, /Corner Shop[\s\S]{0,300}Northgate Bank Checking/);
  assert.match(html, /Book Nook[\s\S]{0,300}Harbor Credit Union Checking/);
  // An ID no listed account has is not given another account's identity.
  assert.equal(named("Checking", "acc-elsewhere"), "Checking");
  assert.equal(named("Savings", "acc-elsewhere"), "Savings", "even when only one account has that name, because it carries a different ID");
  assert.equal(find("Savings", "acc-elsewhere"), null);
  // An account listed with no ID contradicts nothing, so its name still serves.
  assert.equal(accountNamer(decode(values()))("Checking", "any-id"), "Alpha Bank Checking");
  // The filter offers each account by its ID, and filters by it.
  assert.match(html, /<option value="acc-north">Northgate Bank Checking<\/option>/);
  assert.match(html, /<option value="acc-harbor">Harbor Credit Union Checking<\/option>/);
  const only = views.spending(ctx(m, { spendTab: "transactions", tx: { account: "acc-harbor" } }));
  const listed = only.slice(only.indexOf('id="tx-list"'));
  assert.match(listed, /Book Nook/); assert.doesNotMatch(listed, /Corner Shop|Tea House/);
  assert.match(listed, /<dt>Net spending<\/dt><dd class="num ">\$30\.00<\/dd>/);
  // One ID recorded under a label is enough to name it.
  const one = ledgerModel(DUP_ROWS.filter((r) => r["Transaction ID"] !== "A2"), TWO_CHECKING);
  assert.equal(accountNamer(one)("Checking"), "Northgate Bank Checking");
});

test("searching for an institution finds its transactions, though the source names only the product", () => {
  const m = ledgerModel(DUP_ROWS, TWO_CHECKING);
  const list = (q, masked = false) => views.transactionList(ctx(m, { spendTab: "transactions", tx: { q } }, masked));
  const harbor = list("harbor");
  assert.match(harbor, /Book Nook/); assert.doesNotMatch(harbor, /Corner Shop|Tea House/);
  const north = list("northgate");
  assert.match(north, /Corner Shop/); assert.match(north, /Tea House/); assert.doesNotMatch(north, /Book Nook/);
});

// ---- 4. Search totals and privacy --------------------------------------------

const SEARCH_ROWS = [
  row("R1", "2026-12-02", "Gadget Barn", 300, "Shopping", "Purchase", "Red Card", "Included"),
  row("R2", "2026-12-05", "Tiny Togs", 20, "Shopping", "Purchase", "Red Card", "Included"),
  row("R3", "2026-12-06", "Tiny Togs", -5, "Shopping", "Refund", "Red Card", "Included"),
  row("R4", "2026-12-07", "Noodle Cart", 25, "Dining", "Purchase", "Blue Card", "Included"),
];

test("the totals above the list are the totals of the rows in the list", () => {
  const m = ledgerModel(SEARCH_ROWS);
  const list = (q, masked = false) => views.transactionList(ctx(m, { spendTab: "transactions", tx: { q } }, masked));
  // No search: 345 bought in 3 purchases, 5 back, 340 net.
  const all = list("");
  assert.match(all, /<dt>3 purchases<\/dt><dd class="num ">\$345\.00<\/dd>/);
  assert.match(all, /<dt>Net spending<\/dt><dd class="num ">\$340\.00<\/dd>/);
  assert.doesNotMatch(all, /search result/);
  // "tiny": one purchase of 20, one refund of 5, net 15.
  const tiny = list("tiny");
  assert.match(tiny, /Totals for the 2 search results below, not for the whole period\./);
  assert.match(tiny, /<dt>1 purchase<\/dt><dd class="num ">\$20\.00<\/dd>/);
  assert.match(tiny, /<dt>1 refund<\/dt><dd class="num good-text">−\$5\.00<\/dd>/);
  assert.match(tiny, /<dt>Net spending<\/dt><dd class="num ">\$15\.00<\/dd>/);
  assert.match(tiny, /2 matches in December 2026/);
  assert.doesNotMatch(tiny, /\$340\.00|\$345\.00/, "the period's totals are not shown over a search");
  // The page puts the totals in the part that is redrawn while typing.
  const page = views.spending(ctx(m, { spendTab: "transactions", tx: { q: "tiny" } }));
  assert.ok(page.indexOf('id="tx-list"') < page.indexOf("Net spending"), "totals are inside the list region");
  // The exported file is the same rows.
  assert.equal(views.transactionExport(ctx(m, { spendTab: "transactions", tx: { q: "tiny" } })).rows.length, 2);
});

test("while amounts are hidden a search cannot find a transaction by its amount", () => {
  const m = ledgerModel(SEARCH_ROWS);
  const list = (q, masked) => views.transactionList(ctx(m, { spendTab: "transactions", tx: { q } }, masked));
  assert.match(list("300.00", false), /Gadget Barn/, "shown amounts can be searched");
  const hidden = list("300.00", true);
  assert.doesNotMatch(hidden, /Gadget Barn/);
  assert.match(hidden, /No transactions match that search/);
  assert.doesNotMatch(list("gadget", true), /\$\d|300/, "and a name search shows no figure");
  assert.match(views.spending(ctx(m, { spendTab: "transactions" }, true)), /a search does not look at amounts/);
});

// ---- 5. Consistent behaviour --------------------------------------------------

test("Exclude housing holds across a range even when the month in view has no housing", () => {
  // December has no housing; November has 1,500 of rent.
  const rows = [
    row("N1", "2026-11-01", "Lakeview rent", 1500, "Housing", "Purchase", "Checking", "Included"),
    row("N2", "2026-11-10", "Gadget Barn", 100, "Shopping", "Purchase", "Red Card", "Included"),
    row("D2", "2026-12-02", "Gadget Barn", 300, "Shopping", "Purchase", "Red Card", "Included"),
  ];
  const m = ledgerModel(rows);
  const on = views.spending(ctx(m, { spendTab: "transactions", noHousing: true, tx: { period: "all" } }));
  assert.match(on, /data-action="toggle-housing"[^>]*aria-checked="true"/, "the switch is offered and on");
  const listOf = (html) => html.slice(html.indexOf('id="tx-list"'));
  assert.doesNotMatch(listOf(on), /Lakeview rent/);
  assert.match(on, /<dt>Net spending<\/dt><dd class="num ">\$400\.00<\/dd>/, "100 + 300, rent left out");
  const off = views.spending(ctx(m, { spendTab: "transactions", noHousing: false, tx: { period: "all" } }));
  assert.match(listOf(off), /Lakeview rent/);
  assert.match(off, /<dt>Net spending<\/dt><dd class="num ">\$1,900\.00<\/dd>/);
  assert.match(off, /data-action="toggle-housing"/, "offered in a month with no housing of its own");
});

test("a charge that stopped appearing is called possibly ended, not cancelled", () => {
  const sub = (id, date) => row(id, date, "Tune Stream", 9.99, "Subscriptions", "Purchase", "Red Card", "Included");
  const rows = [sub("S1", "2026-07-05"), sub("S2", "2026-08-05"), sub("S3", "2026-09-05"), row("D2", "2026-12-02", "Gadget Barn", 300, "Shopping", "Purchase", "Red Card", "Included")];
  const html = views.spending(ctx(ledgerModel(rows), { spendTab: "recurring" }));
  assert.match(html, /Possibly ended/);
  assert.match(html, /No recent charge/);
  assert.match(html, /not proof of a cancellation/);
  assert.doesNotMatch(html, /<h2>Ended<\/h2>/);
});

// ---- 6. Vault: steps that come back late --------------------------------------

// A Google that answers only when the test says so, and a clock the test moves.
function harness() {
  const fields = new Map(Object.entries({ "vault-new": { value: "" }, "vault-new2": { value: "" }, "vault-ack": { checked: false }, "vault-pass": { value: "" } }));
  const saved = new Map(), drive = fakeDrive();
  const waiting = []; let asked = 0, clock = Date.parse("2026-12-11T10:00:00Z"), holdAccount = null;
  globalThis.fetch = async (input, init) => { if (holdAccount && String(input).includes("/about")) await holdAccount.promise; return drive.fetchImpl(input, init); };
  globalThis.google = { accounts: { oauth2: { initTokenClient: (o) => ({ requestAccessToken: () => { asked += 1; waiting.push(o); } }) } } };
  const state = { mode: "live", page: "vault", session: null, sheetId: "", masked: false, model: null };
  const app = wireVault({ state, render: () => {}, store: { get: (k) => saved.get(k) ?? "", set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k) }, $: (id) => fields.get(id) ?? null, download: () => {}, explain: (e) => ({ text: e.message }), now: () => clock });
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const fill = (pass) => { fields.get("vault-new").value = pass; fields.get("vault-new2").value = pass; fields.get("vault-ack").checked = true; };
  const press = (name) => app.submit({ target: { dataset: { submit: name } }, preventDefault() {} });
  return {
    app, fields, saved, drive, state, settle, fill, press, asked: () => asked,
    grant: () => waiting.shift().callback({ access_token: "tok", scope: "https://www.googleapis.com/auth/drive.file", expires_in: 3600 }),
    close: () => waiting.shift().error_callback({ type: "popup_closed" }),
    advance: (ms) => { clock += ms; },
    holdAccount: () => { let release; const promise = new Promise((r) => { release = r; }); holdAccount = { promise }; return () => { holdAccount = null; release(); }; },
  };
}
const PASS = "amber violin tundra forty walrus";
const vaults = (h) => [...h.drive.files.values()].filter((f) => f.name === "vault.enc.json").length;

test("Google answering after the page was left creates nothing and keeps no access", async () => {
  for (const leave of [(h) => { h.state.page = "home"; h.app.route("home"); }, (h) => h.app.end(), (h) => h.app.actions["vault-cancel"](), (h) => h.app.actions["vault-flow"]({ dataset: { value: "restore" } })]) {
    const h = harness();
    h.fill(PASS); h.press("vault-create");
    await h.settle();
    assert.equal(h.asked(), 1, "Google's window is open");
    leave(h);
    h.grant();
    await h.settle();
    assert.equal(vaults(h), 0, "no vault file was created");
    assert.equal(h.drive.files.size, 0, "nothing at all was written to Drive");
    assert.equal(h.app.token, "", "the late access is not kept");
    assert.notEqual(h.app.status, "open");
    assert.equal(h.saved.size, 0, "this device remembers no vault");
    h.app.end();
  }
});

test("Google's window closed after sign-out or Start over does not keep the passphrase", async () => {
  for (const leave of [(h) => h.app.end(), (h) => h.app.actions["vault-cancel"](), (h) => { h.state.page = "home"; h.app.route("home"); h.state.page = "vault"; }]) {
    const h = harness();
    h.fill(PASS); h.press("vault-create");
    await h.settle();
    leave(h);
    h.close();
    await h.settle();
    assert.ok(!h.app.context().ui.error?.retry, "no offer to carry on");
    h.app.actions["vault-retry"]();
    await h.settle();
    assert.equal(h.asked(), 1, "nothing is held, so Google is not asked again");
    assert.equal(vaults(h), 0);
    h.app.end();
  }
});

test("the held passphrase expires at a fixed time, even when the timer has not fired", async () => {
  const h = harness();
  h.fill(PASS); h.press("vault-create");
  await h.settle(); h.close(); await h.settle();
  assert.equal(h.app.context().ui.error.retry, true, "held after the window was closed");
  // The device slept: the clock moved on past two minutes, no timer ran.
  h.advance(2 * 60_000 + 1);
  h.app.actions["vault-retry"]();
  await h.settle();
  assert.equal(h.asked(), 1, "Google is not asked again");
  assert.match(h.app.context().ui.error.text, /held for two minutes and has now been cleared/);
  assert.equal(vaults(h), 0);
  // Inside the limit the same press carries on.
  const g = harness();
  g.fill(PASS); g.press("vault-create");
  await g.settle(); g.close(); await g.settle();
  g.advance(60_000);
  g.app.actions["vault-retry"]();
  await g.settle(); g.grant();
  for (let i = 0; i < 400 && g.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(g.app.status, "open");
  assert.equal(vaults(g), 1);
  h.app.end(); g.app.end();
});

test("an unlock that comes back after Start over or after leaving does not open the vault", async () => {
  for (const leave of [(h) => h.app.actions["vault-cancel"](), (h) => { h.state.page = "home"; h.app.route("home"); }, (h) => h.app.actions["vault-lock"]()]) {
    // Make a vault, then lose the Drive access so unlocking asks Google.
    const h = harness();
    h.fill(PASS); h.press("vault-create");
    await h.settle(); h.grant();
    for (let i = 0; i < 400 && h.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.app.status, "open");
    h.app.actions["vault-lock"]();
    h.advance(2 * 3_600_000);
    h.fields.get("vault-pass").value = PASS; h.press("vault-unlock");
    await h.settle();
    assert.equal(h.asked(), 2, "Google is asked again for the unlock");
    leave(h);
    h.grant();
    await h.settle(); await h.settle();
    assert.notEqual(h.app.status, "open", "the vault stays closed");
    h.app.end();
  }
});

test("a late answer about the Google account does not come back after sign-out", async () => {
  const h = harness();
  const release = h.holdAccount();
  h.fill(PASS); h.press("vault-create");
  await h.settle(); h.grant();
  for (let i = 0; i < 400 && h.app.status !== "open"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.app.context().account, "", "not answered yet");
  h.app.end();
  release();
  await h.settle();
  assert.equal(h.app.context().account, "", "the earlier session's account is not shown");
  h.app.end();
});

test("Change passphrase has the same live checks and its own Show controls", () => {
  const page = views.vault({ model: decode(values()), today: TODAY, f: formatters(false, "USD"), ui: {}, mode: "live", vault: { status: "open", items: [], ui: { reveal: new Set(), error: null, notice: "", editing: null, draft: null, confirm: null, flow: "create", working: false } } });
  assert.match(page, /id="vault-change-btn" type="submit" class="btn" disabled/, "Change starts disabled");
  assert.match(page, /id="vault-next-meter" max="14"/);
  assert.match(page, /id="vault-next-count"[^>]*>0\/14</);
  assert.match(page, /id="vault-next-match"/);
  for (const id of ["vault-old", "vault-next", "vault-next2"]) assert.match(page, new RegExp(`data-action="vault-peek" data-for="${id}"`));
  assert.match(page, /does not by itself make a passphrase strong/);
  // The live check itself, on a page of plain fields.
  const el = (extra = {}) => ({ value: "", textContent: "", dataset: {}, disabled: true, ...extra });
  const fields = new Map(Object.entries({ "vault-old": el(), "vault-next": el(), "vault-next2": el(), "vault-next-meter": el(), "vault-next-count": el(), "vault-next-len": el(), "vault-next-match": el(), "vault-change-btn": el() }));
  const app = wireVault({ state: { mode: "sample", page: "vault", session: null, sheetId: "", masked: false, model: null }, render: () => {}, store: { get: () => "", set() {}, remove() {} }, $: (id) => fields.get(id) ?? null, download() {}, explain: (e) => ({ text: e.message }) });
  const type = (id, value) => { fields.get(id).value = value; app.sync(); };
  type("vault-next", "eight888");
  assert.deepEqual([fields.get("vault-next-count").textContent, fields.get("vault-next-len").textContent, fields.get("vault-change-btn").disabled], ["8/14", "6 more characters needed.", true]);
  type("vault-next", PASS); type("vault-next2", `${PASS}x`);
  assert.deepEqual([fields.get("vault-next-match").textContent, fields.get("vault-change-btn").disabled], ["Not the same yet.", true]);
  type("vault-next2", PASS);
  assert.equal(fields.get("vault-change-btn").disabled, true, "still off without the current passphrase");
  type("vault-old", "the old passphrase words");
  assert.equal(fields.get("vault-change-btn").disabled, false);
  type("vault-next", "passwordpassword1"); type("vault-next2", "passwordpassword1");
  assert.equal(fields.get("vault-change-btn").disabled, true, "length alone is not enough");
  app.end();
});
