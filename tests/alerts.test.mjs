// Needs attention: fixed rules over invented records. No real store, card or amount.
import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY } from "./fixtures.mjs";
import { alerts, alertId, ledgerAge, newRecurring, possibleDuplicates, priceChanges as changes, readSaved, ruleHealth, sameBenefit, scopeKey, setAlert, sortAlerts } from "../src/alerts.mjs";
const priceChanges = (m, today = TODAY) => changes(m, today);

const HEAD = ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Transaction ID", "Merchant", "Spending status", "Time"];
let n = 0;
const tx = (date, name, amount, { category = "Subscriptions", type = "Purchase", account = "Red Card", time = "" } = {}) => [date, name, amount, category, type, account, `T-${++n}`, name, "Included", time];
// History that starts early, so an account's records reach back before any charge under test.
const OLD = tx("2026-05-02", "Corner Grocer", 31.2, { category: "Groceries" });
const ledger = (...rows) => model({ transactions: [HEAD, OLD, ...rows] });
const kinds = (m) => alerts(m, TODAY).map((a) => a.kind);

test("one charge at a new price is a possible increase: no yearly figure until it repeats", () => {
  const m = ledger(tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99));
  const [c, ...rest] = priceChanges(m);
  assert.equal(rest.length, 0);
  assert.deepEqual([c.kind, c.confirmed, c.from, c.to, c.since, c.yearly, c.held], ["change", false, 1549, 1799, "2026-11-04", null, 2]);
  const a = alerts(m, TODAY).find((x) => x.kind === "price");
  assert.equal(a.title, "Possible subscription price increase");
  assert.match(a.text, /\$17\.99 on .* after \$15\.49 a month/);
  assert.match(a.impact, /\$2\.50 more on this charge\. Not a confirmed price change until it repeats/);
  assert.ok(!/a year/.test(`${a.text} ${a.impact}`), "an unconfirmed change is not projected over a year");
  assert.equal(a.rows.length, 3, "the two old charges and the new one are shown");
  assert.ok(!kinds(m).includes("recurring"), "the new price is not also a new subscription");
});

test("the new price charged a second month is a confirmed increase, with its yearly cost", () => {
  const m = ledger(tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 17.99), tx("2026-11-04", "Pine Stream TV", 17.99));
  const [c] = priceChanges(m);
  assert.deepEqual([c.confirmed, c.yearly], [true, 3000]);
  const a = alerts(m, TODAY).find((x) => x.kind === "price");
  assert.equal(a.title, "Subscription price increased");
  assert.match(a.text, /\$15\.49 to \$17\.99/);
  assert.match(a.impact, /\$30\.00 more a year if the price stays/);
});

test("two equal purchases at an ordinary store are not a subscription; three months of one amount are", () => {
  const shop = { category: "Shopping" };
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "Northside Store", 20, shop), tx("2026-10-04", "Northside Store", 20, shop), tx("2026-11-04", "Northside Store", 26, shop))), []);
  const m = ledger(tx("2026-08-04", "Stillwater Gym", 40, shop), tx("2026-09-04", "Stillwater Gym", 40, shop), tx("2026-10-04", "Stillwater Gym", 40, shop), tx("2026-11-04", "Stillwater Gym", 45, shop));
  const [c] = priceChanges(m);
  assert.deepEqual([c.filed, c.confirmed, c.held], [false, false, 3]);
  assert.match(alerts(m, TODAY).find((x) => x.kind === "price").facts.join(" "), /Not filed as a subscription: taken as recurring from the same amount charged each month/);
});

test("a lower price is reported, and ranked below everything that costs money", () => {
  const m = ledger(tx("2026-09-04", "Pine Stream TV", 17.99), tx("2026-10-04", "Pine Stream TV", 17.99), tx("2026-11-04", "Pine Stream TV", 12.99),
    tx("2026-11-20", "Quiet Corner Books", 24.99, { category: "Shopping" }), tx("2026-11-20", "Quiet Corner Books", 24.99, { category: "Shopping" }));
  const list = alerts(m, TODAY);
  assert.equal(list.find((a) => a.kind === "price").title, "Possible subscription price decrease");
  assert.ok(list.findIndex((a) => a.kind === "duplicate") < list.findIndex((a) => a.kind === "price"));
});

test("usage, tax, a gap and a second plan are not price changes", () => {
  // Usage: no price held for two months.
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "City Power", 61.2), tx("2026-10-04", "City Power", 74.9), tx("2026-11-04", "City Power", 58.1))), []);
  // Tax or rounding: under 2% and under a quarter.
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 15.62))), []);
  // A month with no charge in between.
  assert.deepEqual(priceChanges(ledger(tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99))), []);
  // Two plans at one store, both still charged: neither replaced the other.
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "Cloud Notes", 5), tx("2026-10-04", "Cloud Notes", 5), tx("2026-11-04", "Cloud Notes", 5),
    tx("2026-09-09", "Cloud Notes", 8), tx("2026-10-09", "Cloud Notes", 8), tx("2026-11-09", "Cloud Notes", 8))), []);
  // Two different charges the month after: it cannot be told which one is the new price.
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "Cloud Notes", 5), tx("2026-10-04", "Cloud Notes", 5), tx("2026-11-04", "Cloud Notes", 6), tx("2026-11-05", "Cloud Notes", 7))), []);
  // The same subscription moved to another card is not a change on this one.
  assert.deepEqual(priceChanges(ledger(tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99, { account: "Blue Card" }))), []);
});

test("a charge twelve times the monthly price is a billing-period question, not a price increase", () => {
  const m = ledger(tx("2026-09-04", "Cloud Notes", 5), tx("2026-10-04", "Cloud Notes", 5), tx("2026-11-04", "Cloud Notes", 60));
  assert.equal(priceChanges(m)[0].kind, "period");
  const a = alerts(m, TODAY).find((x) => x.kind === "period");
  assert.equal(a.title, "Billing period may have changed");
  assert.ok(!kinds(m).includes("price"));
});

test("a refund after the new price is named in the alert", () => {
  const m = ledger(tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99), tx("2026-11-09", "Pine Stream TV", -2.5, { type: "Refund" }));
  assert.match(alerts(m, TODAY).find((x) => x.kind === "price").facts.join(" "), /refund from Pine Stream TV is recorded on .*Check it before acting/);
});

test("a subscription that started recently is new; one as old as the records is not", () => {
  const fresh = ledger(tx("2026-10-12", "Stillwater Gym", 40), tx("2026-11-12", "Stillwater Gym", 40));
  assert.deepEqual(newRecurring(fresh, TODAY).map((r) => [r.name, r.first]), [["Stillwater Gym", "2026-10-12"]]);
  const a = alerts(fresh, TODAY).find((x) => x.kind === "recurring");
  assert.match(a.text, /Stillwater Gym: about \$40\.00 a month since/);
  assert.match(a.impact, /\$480\.00 a year if it continues/);
  // The account's records begin with the charge itself: nothing says it is new.
  const short = model({ transactions: [HEAD, tx("2026-10-12", "Stillwater Gym", 40), tx("2026-11-12", "Stillwater Gym", 40)] });
  assert.deepEqual(newRecurring(short, TODAY), []);
  // Long-standing.
  const old = ledger(...["06", "07", "08", "09", "10", "11"].map((mm) => tx(`2026-${mm}-12`, "Stillwater Gym", 40)));
  assert.deepEqual(newRecurring(old, TODAY), []);
});

test("identical purchases are a possible duplicate, never more than that", () => {
  const m = ledger(tx("2026-11-20", "Quiet Corner Books", 24.99, { category: "Shopping" }), tx("2026-11-20", "Quiet Corner Books", 24.99, { category: "Shopping" }));
  const [d] = possibleDuplicates(m, TODAY);
  assert.deepEqual([d.count, d.amount, d.date], [2, 2499, "2026-11-20"]);
  const a = alerts(m, TODAY).find((x) => x.kind === "duplicate");
  assert.equal(a.title, "Possible duplicate charge");
  assert.match(a.text, /Two identical \$24\.99 purchases at Quiet Corner Books/);
  assert.equal(a.impact, "Review required. Not a confirmed duplicate");
  assert.equal(a.rows.length, 2);
  assert.equal(m.transactions.filter((r) => r.merchant === "Quiet Corner Books").length, 2, "both records are still there");
});

test("not a duplicate: another card, another day, a small fare, a refund pair, an old record", () => {
  const shop = { category: "Shopping" };
  assert.deepEqual(possibleDuplicates(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99, shop), tx("2026-11-20", "Quiet Corner Books", 24.99, { ...shop, account: "Blue Card" })), TODAY), []);
  assert.deepEqual(possibleDuplicates(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99, shop), tx("2026-11-21", "Quiet Corner Books", 24.99, shop)), TODAY), []);
  assert.deepEqual(possibleDuplicates(ledger(tx("2026-11-20", "City Rides", 2.75, shop), tx("2026-11-20", "City Rides", 2.75, shop)), TODAY), []);
  assert.deepEqual(possibleDuplicates(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99, shop), tx("2026-11-20", "Quiet Corner Books", -24.99, { ...shop, type: "Refund" })), TODAY), []);
  assert.deepEqual(possibleDuplicates(ledger(tx("2026-06-20", "Quiet Corner Books", 24.99, shop), tx("2026-06-20", "Quiet Corner Books", 24.99, shop), tx("2026-11-30", "Corner Grocer", 12, shop)), TODAY), []);
});

test("records with different times are still listed, and the alert says what the times suggest", () => {
  const m = ledger(tx("2026-11-20", "Quiet Corner Books", 24.99, { time: "10:02" }), tx("2026-11-20", "Quiet Corner Books", 24.99, { time: "16:40" }));
  assert.match(alerts(m, TODAY).find((x) => x.kind === "duplicate").facts.join(" "), /different times, which fits two separate purchases/);
});

const RULES = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Source URL", "Checked", "Next review", "Cap remaining", "Rule ID"];
const SRC = "https://example.com/terms";

test("reward rules: missing source, old check, passed review, unknown cap, unverified and an ended rule with nothing after it", () => {
  const m = model({ benefits: [RULES,
    ["Red Card", "Groceries", 3, "%", "", "", "", "", "Verified", SRC, "2026-12-01", "", "", "ok"],
    ["Red Card", "Gas", 2, "%", "", "", "", "", "Verified", "", "2026-12-01", "", "", "no-source"],
    ["Red Card", "Dining", 3, "%", "", "", "", "", "Verified", SRC, "2026-06-01", "", "", "stale"],
    ["Red Card", "Travel", 3, "%", "", "", "", "", "Verified", SRC, "2026-12-01", "2026-12-05", "", "review"],
    ["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "$1,500 per quarter", "", "Verified", SRC, "2026-12-01", "", "", "cap"],
    ["Blue Card", "Other purchases", 1, "%", "", "", "", "", "Unverified", SRC, "2026-12-01", "", "", "unverified"],
    ["Blue Card", "Summer bonus", 4, "%", "2026-07-01", "2026-09-30", "", "", "Verified", SRC, "2026-12-01", "", "", "ended"],
  ] });
  const health = ruleHealth(m, TODAY);
  const issues = Object.fromEntries(health.flatMap((h) => h.rules.map((r) => [r.id, r.issues.map(([k]) => k)])));
  assert.deepEqual(issues, { "no-source": ["source"], stale: ["stale"], review: ["review"], cap: ["cap"], unverified: ["unverified"], ended: ["ended"] });
  const list = alerts(m, TODAY).filter((a) => a.kind === "rules");
  assert.deepEqual(list.map((a) => a.title), ["Red Card: 4 reward rules need checking", "Blue Card: 2 reward rules need checking"].sort((a, b) => (a < b ? -1 : 1)).reverse());
  assert.match(list.find((a) => /Red Card/.test(a.title)).facts.join(" "), /2% Gas: no source recorded\./);
});

test("an ended rule followed by the next period on the same card is not flagged", () => {
  const m = model({ benefits: [RULES,
    ["Red Card", "Dining (Q3)", 5, "%", "2026-07-01", "2026-09-30", "", "", "Verified", SRC, "2026-12-01", "", "", "q3"],
    ["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "", "", "Verified", SRC, "2026-12-01", "", "", "q4"]] });
  assert.deepEqual(ruleHealth(m, TODAY), []);
});

test("existing fee, offer and reward-date reminders are listed once, with everything else", () => {
  const m = model();
  const list = alerts(m, TODAY);
  assert.ok(list.some((a) => a.kind === "benefit"), "the fixture's reminders are carried over");
  assert.equal(new Set(list.map((a) => a.id)).size, list.length, "no alert twice");
  assert.deepEqual(list.map((a) => a.rank), [...list.map((a) => a.rank)].sort((a, b) => a - b), "most pressing first");
});

test("every alert explains itself and has a stable fingerprint", () => {
  const rows = [tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99)];
  const a = alerts(ledger(...rows), TODAY), b = alerts(ledger(...rows), TODAY);
  assert.deepEqual(a.map((x) => x.id), b.map((x) => x.id));
  for (const x of a) { assert.match(x.id, /^[0-9a-z]{14}$/); assert.ok(x.title && x.text); assert.ok(x.facts.length || x.rows.length || x.kind === "benefit"); }
  assert.notEqual(alertId("price", "A", 1, 2), alertId("price", "A", 1, 3));
  assert.ok(!JSON.stringify(a.map((x) => x.id)).includes("Pine"), "a fingerprint holds no store name");
});

test("hidden figures stay hidden in alert text", () => {
  const m = ledger(tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99));
  const a = alerts(m, TODAY, { money: () => "••••" }).find((x) => x.kind === "price");
  assert.ok(!/\d+\.\d\d/.test(`${a.text} ${a.impact} ${a.facts.join(" ")}`));
});

test("reviewed, resolved and dismissed: what is kept is a fingerprint, a status and a day", () => {
  const list = alerts(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99)), TODAY);
  const dup = list.find((a) => a.kind === "duplicate");
  let saved = setAlert({}, dup.id, "reviewed", TODAY);
  assert.deepEqual(saved, { [dup.id]: { s: "reviewed", d: TODAY } });
  let s = sortAlerts(list, saved);
  assert.ok(s.reviewed.some((a) => a.id === dup.id) && !s.open.some((a) => a.id === dup.id));
  saved = setAlert(saved, dup.id, "resolved", TODAY);
  s = sortAlerts(list, saved);
  assert.ok(s.hidden.some((a) => a.id === dup.id && a.status === "resolved"));
  saved = setAlert(saved, dup.id, "", TODAY);
  assert.deepEqual(saved, {});
  assert.equal(sortAlerts(list, saved).open.length, list.length);
  assert.ok(!/Quiet|24/.test(JSON.stringify(setAlert({}, dup.id, "dismissed", TODAY))));
});

test("what was saved is read with care: bad text, unknown statuses and old entries are dropped", () => {
  const id = alertId("x");
  assert.deepEqual(readSaved("not json", TODAY), {});
  assert.deepEqual(readSaved("[1,2]", TODAY), {});
  assert.deepEqual(readSaved(JSON.stringify({ [id]: { s: "dismissed", d: "2026-12-01", extra: "x" }, bad: { s: "dismissed", d: "2026-12-01" }, [alertId("y")]: { s: "deleted", d: "2026-12-01" }, [alertId("z")]: { s: "resolved", d: "2025-01-01" } }), TODAY), { [id]: { s: "dismissed", d: "2026-12-01" } });
});

test("a household member's cards are checked only when asked for, so Home never shows them", () => {
  const HOUSE = ["Card", "Benefit / category", "Rate", "Unit", "Status", "Owner", "Eligibility state"];
  const m = model({ household: [HOUSE, ["Amber Card", "Gas stations", 3, "%", "Verified", "Partner", "Needs confirmation"]] });
  assert.ok(!alerts(m, TODAY).some((a) => /Amber/.test(`${a.title} ${a.text} ${a.facts.join(" ")}`)));
  const own = ruleHealth(m, TODAY).length;
  const withHouse = ruleHealth(m, TODAY, { household: true });
  assert.equal(withHouse.length, own + 1);
  assert.ok(withHouse.some((h) => h.card === "Partner’s Amber Card" && h.rules[0].issues.some(([k]) => k === "eligibility")));
});

// ---- On the dashboard --------------------------------------------------------
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";
const page = (m, ui = {}, masked = false) => views.home({ model: m, today: TODAY, f: formatters(masked, "USD"), ui: { month: "2026-12", ...ui }, mode: "live", checkedAt: 0, standalone: false });
const DUP = () => ledger(tx("2026-11-20", "Quiet <b>Books</b>", 24.99, { category: "Shopping" }), tx("2026-11-20", "Quiet <b>Books</b>", 24.99, { category: "Shopping" }));

test("Home has one Needs attention section; each alert opens to its records and can be reviewed, resolved or dismissed", () => {
  const m = DUP(), html = page(m);
  assert.equal(html.split("<h2>Needs attention</h2>").length, 2);
  assert.match(html, /Possible duplicate charge/);
  assert.match(html, /Review required\. Not a confirmed duplicate/);
  assert.ok(!html.includes("<b>Books</b>"), "sheet text is escaped");
  for (const s of ["reviewed", "resolved", "dismissed"]) assert.match(html, new RegExp(`data-action="alert-set" data-id="[0-9a-z]{14}" data-value="${s}"`));
  assert.ok(!html.includes("Don't miss your benefits"), "reminders are listed once, in this section");
});

test("a dismissed alert leaves the list and can be brought back; a reviewed one is kept apart", () => {
  const m = DUP(), dup = alerts(m, TODAY).find((a) => a.kind === "duplicate");
  const gone = page(m, { alerts: setAlert({}, dup.id, "dismissed", TODAY) });
  assert.ok(!gone.includes("Possible duplicate charge"));
  assert.match(gone, /1 alert resolved or dismissed\..*data-action="alert-restore"/s);
  const seen = page(m, { alerts: setAlert({}, dup.id, "reviewed", TODAY) });
  assert.match(seen, /Reviewed \(1\)<\/summary>.*Possible duplicate charge.*>Reopen</s);
});

test("with figures hidden the section shows no amount", () => {
  const html = page(DUP(), {}, true);
  const part = html.slice(html.indexOf("<h2>Needs attention</h2>"));
  assert.ok(!/\$\d/.test(part.slice(0, part.indexOf("</section>"))));
});

test("no alerts, no section", () => {
  const m = model({ benefits: [["Card", "Benefit / category", "Rate", "Unit"]], offers: [["Account", "Offer / benefit"]] });
  assert.ok(!page(m).includes("Needs attention"));
});


// ---- Review of 4c302f6 --------------------------------------------------------
test("recency is counted from today: an old copy of the data raises nothing as new, and says where it ends", () => {
  const rows = [tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 15.49), tx("2026-11-04", "Pine Stream TV", 17.99), tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99)];
  const m = ledger(...rows);
  assert.deepEqual(kinds(m).filter((k) => k === "price" || k === "duplicate").sort(), ["duplicate", "price"]);
  const later = "2027-06-01";
  assert.deepEqual(alerts(m, later).filter((a) => a.kind === "price" || a.kind === "duplicate" || a.kind === "recurring"), []);
  assert.deepEqual(ledgerAge(m, TODAY), { newest: "2026-11-20", days: 21, stale: true });
  assert.equal(ledgerAge(ledger(tx("2026-12-09", "Corner Grocer", 12)), TODAY).stale, false);
  assert.deepEqual(ledgerAge({ transactions: [] }, TODAY), { newest: null, days: null, stale: false });
  assert.match(page(m), /Transactions end on Nov 20, 2026, 21 days ago\. Charges after that day are not checked yet\./);
});

test("fingerprints carry the account and the records: the same charge on two cards is two alerts", () => {
  const one = (account) => [tx("2026-09-04", "Pine Stream TV", 15.49, { account }), tx("2026-10-04", "Pine Stream TV", 15.49, { account }), tx("2026-11-04", "Pine Stream TV", 17.99, { account })];
  const list = alerts(ledger(...one("Red Card"), tx("2026-05-03", "Corner Grocer", 9, { account: "Blue Card", category: "Groceries" }), ...one("Blue Card")), TODAY).filter((a) => a.kind === "price");
  assert.equal(list.length, 2);
  assert.notEqual(list[0].id, list[1].id);
  const dups = alerts(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99, { account: "Blue Card" }), tx("2026-11-20", "Quiet Corner Books", 24.99, { account: "Blue Card" })), TODAY).filter((a) => a.kind === "duplicate");
  assert.equal(new Set(dups.map((a) => a.id)).size, 2);
});

test("a dismissed alert comes back when what it rests on changes", () => {
  // A third identical record.
  const two = [tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99)];
  const first = alerts(ledger(...two), TODAY).find((a) => a.kind === "duplicate");
  const saved = setAlert({}, first.id, "dismissed", TODAY);
  const again = alerts(ledger(...two, tx("2026-11-20", "Quiet Corner Books", 24.99)), TODAY);
  assert.ok(sortAlerts(again, saved).open.some((a) => a.kind === "duplicate"), "three records is not what was dismissed");
  // The same records again: still dismissed.
  n -= 3; const same = alerts(ledger(tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99)), TODAY);
  assert.equal(same.find((a) => a.kind === "duplicate").id, first.id);
  // A possible price change that repeats is a confirmed one: a new alert.
  const base = [tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 17.99)];
  const possible = alerts(ledger(...base), TODAY).find((a) => a.kind === "price");
  const confirmed = alerts(ledger(...base, tx("2026-11-04", "Pine Stream TV", 17.99)), TODAY).find((a) => a.kind === "price");
  assert.deepEqual([possible.confirmed, confirmed.confirmed], [false, true]);
  assert.notEqual(possible.id, confirmed.id);
  // A third month at the confirmed price changes nothing: it stays dealt with.
  const third = alerts(ledger(...base, tx("2026-11-04", "Pine Stream TV", 17.99), tx("2026-12-04", "Pine Stream TV", 17.99)), TODAY).find((a) => a.kind === "price");
  assert.ok(third.confirmed);
});

test("an ended rule is followed only by a later period of the same benefit", () => {
  const SRC2 = "https://example.com/terms";
  const rule = (category, start, end, extra = {}) => ["Red Card", category, 5, "%", start, end, extra.cap ?? "", "", "Verified", SRC2, "2026-12-01", "", "", category];
  const ended = (rows) => ruleHealth(model({ benefits: [RULES, ...rows] }), TODAY).flatMap((h) => h.rules).filter((r) => r.issues.some(([k]) => k === "ended")).map((r) => r.id);
  // An unrelated benefit that starts later does not stand in for the next period.
  assert.deepEqual(ended([rule("Summer travel bonus", "2026-07-01", "2026-09-30"), rule("Groceries", "2026-10-15", "")]), ["Summer travel bonus"]);
  // The same benefit, next period.
  assert.deepEqual(ended([rule("Wallet bonus (2026)", "2026-07-01", "2026-09-30"), rule("Wallet bonus (2027)", "2026-10-01", "2027-09-30")]), []);
  // A rotating quarterly series changes category by design.
  assert.deepEqual(ended([rule("Dining (Q3)", "2026-07-01", "2026-09-30"), rule("Utilities (Q4)", "2026-10-01", "2026-12-31")]), []);
  assert.ok(sameBenefit({ category: "Gas", capGroup: "Gas year" }, { category: "Fuel stations", capGroup: "Gas year" }));
  assert.ok(!sameBenefit({ category: "Hotels" }, { category: "Groceries" }));
});

test("nothing uncertain or not monthly is turned into a yearly figure", () => {
  // A pattern only, not filed as a subscription: possible, and no yearly cost.
  const shop = { category: "Shopping" };
  const m = ledger(tx("2026-09-12", "Stillwater Gym", 40, shop), tx("2026-10-12", "Stillwater Gym", 40, shop), tx("2026-11-12", "Stillwater Gym", 40, shop));
  const a = alerts(m, TODAY).find((x) => x.kind === "recurring");
  assert.equal(a.title, "Possible new recurring charge");
  assert.equal(a.impact, "");
  // A change of billing period carries no yearly figure either.
  const p = alerts(ledger(tx("2026-09-04", "Cloud Notes", 5), tx("2026-10-04", "Cloud Notes", 5), tx("2026-11-04", "Cloud Notes", 60)), TODAY).find((x) => x.kind === "period");
  assert.ok(!/a year if/.test(p.impact));
});

test("small identical charges are raised only from three on one day, and never under a dollar", () => {
  const fare = (k) => Array.from({ length: k }, () => tx("2026-11-20", "City Rides", 2.75, { category: "Transportation" }));
  assert.deepEqual(possibleDuplicates(ledger(...fare(2)), TODAY), []);
  assert.equal(possibleDuplicates(ledger(...fare(3)), TODAY)[0].count, 3);
  assert.deepEqual(possibleDuplicates(ledger(...Array.from({ length: 4 }, () => tx("2026-11-20", "Vending", 0.75, { category: "Dining" }))), TODAY), []);
});

test("with figures hidden: no amount, rate or sheet text with a figure in any title, detail or supporting record", () => {
  const m = model({
    transactions: [HEAD, OLD, tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 17.99), tx("2026-11-04", "Pine Stream TV", 17.99),
      tx("2026-09-06", "Cloud Notes", 5), tx("2026-10-06", "Cloud Notes", 5), tx("2026-11-06", "Cloud Notes", 60),
      tx("2026-10-12", "Stillwater Gym", 40), tx("2026-11-12", "Stillwater Gym", 40),
      tx("2026-11-20", "Quiet Corner Books", 24.99), tx("2026-11-20", "Quiet Corner Books", 24.99)],
    benefits: [RULES, ["Red Card", "Gas", 2, "%", "", "", "$1,500 per quarter", "", "Unverified", "", "", "", "", ""], ["Red Card", "Dining", 5, "%", "2026-10-01", "2026-12-20", "", "Activation required", "Verified", SRC, "2026-12-01", "", "", ""]],
  });
  const open = alerts(m, TODAY);
  assert.deepEqual([...new Set(open.map((a) => a.kind))].sort(), ["benefit", "duplicate", "period", "price", "recurring", "rules"]);
  const masked = alerts(m, TODAY, { money: formatters(true, "USD").money, masked: true });
  for (const a of masked) {
    const words = `${a.title} | ${a.text} | ${a.impact} | ${a.facts.join(" | ")}`;
    assert.ok(!/\$\s?\d|\d+\.\d\d|\d\s?%|\d\s?[x×]\b/.test(words), `${a.kind}: ${words}`);
  }
  const html = page(m, {}, true);
  const part = html.slice(html.indexOf("<h2>Needs attention</h2>")), section = part.slice(0, part.indexOf("</section>"));
  assert.ok(section.includes("Possible duplicate charge") && section.includes("attn-rows"));
  assert.ok(!/\$\s?\d|\d+\.\d\d|\d\s?%/.test(section.replace(/<[^>]*>/g, " ")), "titles, details and supporting records show no figure");
  assert.deepEqual(masked.map((a) => a.id), open.map((a) => a.id), "hiding figures does not change which alert is which");
});

test("alert status is kept apart for each source of data, under a key that does not hold the source's ID", () => {
  const a = scopeKey("moneyspace.alerts", "sheet:SHEET-ONE", "us"), b = scopeKey("moneyspace.alerts", "sheet:SHEET-TWO", "us");
  assert.notEqual(a, b);
  assert.notEqual(a, scopeKey("moneyspace.alerts", "sheet:SHEET-ONE", "india"));
  assert.notEqual(a, scopeKey("moneyspace.alerts", "sample", "us"));
  assert.match(a, /^moneyspace\.alerts\.[0-9a-z]{14}$/);
  assert.ok(!a.includes("SHEET"));
});


// ---- Review of 72ae7f0 --------------------------------------------------------
test("a yearly figure only for a confirmed change on a charge the sheet files as a subscription", () => {
  const shop = { category: "Shopping" };
  // Pattern only, and the new price has repeated: confirmed, but no year is projected.
  const m = ledger(tx("2026-06-04", "Stillwater Gym", 40, shop), tx("2026-07-04", "Stillwater Gym", 40, shop), tx("2026-08-04", "Stillwater Gym", 40, shop), tx("2026-10-04", "Stillwater Gym", 45, shop), tx("2026-11-04", "Stillwater Gym", 45, shop), tx("2026-09-04", "Stillwater Gym", 40, shop));
  const [c] = priceChanges(m);
  assert.deepEqual([c.confirmed, c.filed, c.yearly], [true, false, null]);
  const a = alerts(m, TODAY).find((x) => x.kind === "price");
  assert.equal(a.title, "Recurring charge increased");
  assert.match(a.impact, /\$5\.00 more each time\. Not filed as a subscription, so no yearly figure is given/);
  assert.ok(!/a year if/.test(`${a.text} ${a.impact} ${a.facts.join(" ")}`));
  // Filed and confirmed: the year is shown.
  const f = ledger(tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 17.99), tx("2026-11-04", "Pine Stream TV", 17.99));
  assert.match(alerts(f, TODAY).find((x) => x.kind === "price").impact, /\$30\.00 more a year if the price stays/);
});

test("a price alert's fingerprint follows its evidence: a refund reopens it, more months at a confirmed price do not", () => {
  const base = () => [tx("2026-08-04", "Pine Stream TV", 15.49), tx("2026-09-04", "Pine Stream TV", 15.49), tx("2026-10-04", "Pine Stream TV", 17.99), tx("2026-11-04", "Pine Stream TV", 17.99)];
  const start = n;
  const idOfPrice = (...extra) => { n = start; return alerts(ledger(...base(), ...extra.map((make) => make())), TODAY).find((x) => x.kind === "price").id; };
  const confirmed = idOfPrice();
  assert.equal(idOfPrice(), confirmed, "the same records give the same fingerprint");
  assert.equal(idOfPrice(() => tx("2026-12-04", "Pine Stream TV", 17.99)), confirmed, "a third month at the confirmed price is nothing new");
  assert.notEqual(idOfPrice(() => tx("2026-11-09", "Pine Stream TV", -2.5, { type: "Refund" })), confirmed, "a refund since the change is new evidence");
  // An earlier charge at the old price that arrives late is part of what is shown, so it counts.
  n = start; const late = alerts(ledger(tx("2026-07-04", "Pine Stream TV", 15.49), ...base()), TODAY).find((x) => x.kind === "price").id;
  assert.notEqual(late, confirmed);
});
