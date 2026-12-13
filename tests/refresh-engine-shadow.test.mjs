// The shadow comparison, on invented data only. Local and read-only by construction.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compare, outline, CLASSES } from "../refresh-engine/shadow.mjs";
import { run, insideRepository } from "../refresh-engine/shadow-cli.mjs";
import { readXlsx } from "../refresh-engine/xlsx.mjs";
import { writeXlsx } from "./fakexlsx.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const TODAY = "2026-12-13";
const HEAD = ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Spending status", "Currency"];
const row = (id, date, what, amount, category, type = "Purchase", status = "Included", account = "Red Card") => [date, what, amount, category, type, account, "alpha", "red", id, status, "USD"];
// One invented household. `change(sheets)` edits a copy.
function book(change) {
  const sheets = {
    Accounts: [["Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source"], ["Meridian Checking", "Meridian Bank", "Bank", 900, "", "2026-12-12", "Connected"], ["Red Card", "Alpha Bank", "Credit", 120.5, 1000, "2026-12-12", "Connected"], ["Example Brokerage", "Example Brokerage", "Investment", 5000, "", "2026-12-12", "Connected"]],
    Spending: [["Month", "Category", "Net USD", "Source"]],
    Deadlines: [["Account", "Due date", "Statement USD", "Minimum USD", "Status", "Notes", "Pay/check by"], ["Red Card", "2026-12-28", 120.5, 25, "Upcoming", "", ""]],
    Transfers: [["Date", "Description", "Amount USD", "Type"]],
    Settings: [["Key", "Value"], ["currency", "USD"]],
    "US Transactions": [HEAD,
      row("g-1", "2026-12-02", "CORNER GROCER 12", 50, "Groceries"), row("g-2", "2026-12-05", "CORNER GROCER 12", 50, "Groceries"),
      row("b-1", "2026-12-06", "QUIET CORNER BOOKS", 18.25, "Shopping"), row("r-1", "2026-12-07", "CORNER GROCER REFUND", 20.5, "Groceries", "Refund"),
      row("p-1", "2026-12-08", "PAYMENT THANK YOU", 300, "Card repayment", "Credit card repayment", "Excluded"),
      row("n-1", "2026-11-20", "CORNER GROCER 12", 31.4, "Groceries")],
    "India Accounts": [["Account", "Type", "Balance INR"], ["Example India Bank", "Bank", 10000]],
    "Household Card Benefits": [["Card", "Rate", "Owner"], ["Slate Card", 2, "Partner"]],
    "Card Benefits": [["Card", "Benefit / category", "Rate"], ["Red Card", "Groceries", 3]],
    Notes: [["anything the app does not read"]],
  };
  change?.(sheets);
  return { sheets: Object.entries(sheets).map(([name, rows]) => ({ name, rows })) };
}
const tx = (s) => s["US Transactions"];
const go = (change, extra = {}) => compare({ baseline: book(), candidate: book(change), today: TODAY, hash, ...extra });
const areas = (r) => r.differences.map((d) => d.area).sort();

test("two copies that agree: no difference, every protected tab the same, accepted", () => {
  const r = go();
  assert.deepEqual(r.differences, []); assert.equal(r.accepted, true);
  assert.equal(r.counts.protectedTabsSame, 5); assert.deepEqual(r.counts.transactions, [6, 6]);
  assert.deepEqual(r.inventory.baseline.map((t) => t.group), ["compared", "compared", "compared", "compared", "reference", "compared", "India", "household", "rewards", "not read by the app"]);
});

test("a missing record and a repeated one that cancel in the total are both found", () => {
  // The candidate lost g-1 and holds g-2 twice under a new identifier: the month's total is unchanged.
  const r = go((s) => { tx(s).splice(1, 1); tx(s).push(row("g-2-again", "2026-12-05", "CORNER GROCER 12", 50, "Groceries")); });
  assert.deepEqual(areas(r), ["possible repeated transaction", "transaction missing from the candidate", "transaction only in the candidate"]);
  assert.ok(!r.differences.some((d) => d.area.startsWith("spending")), "the totals agree, which is exactly why they are not enough");
  assert.equal(r.accepted, false); assert.equal(r.counts.byClass.unresolved, 3);
  assert.deepEqual(r.differences.find((d) => d.area === "possible repeated transaction").records, ["g-2", "g-2-again"]);
});

test("one cent on one record: the record, its category and its month are reported, and the totals follow to the cent", () => {
  const change = (s) => { tx(s)[3][2] = 18.26; };
  const r = go(change);
  assert.deepEqual(areas(r), ["spending by category", "spending for the month", "transaction differs"]);
  const rec = r.differences.find((d) => d.area === "transaction differs");
  assert.deepEqual([rec.baseline, rec.candidate, rec.records], [{ amount: 1825 }, { amount: 1826 }, ["b-1"]]);
  for (const d of r.differences.filter((x) => x.area.startsWith("spending"))) { assert.deepEqual(d.follows, [rec.id]); assert.equal(d.closes, true); assert.equal(d.candidate - d.baseline, 1); }
  assert.equal(r.accepted, false);
  // A recorded reason settles the record, and the totals with it. The baseline is not assumed right.
  const settled = go(change, { decisions: { [rec.id]: { class: "existing database error", reason: "The receipt says 18.26.", disposition: "Correct the existing tab by hand." } } });
  assert.equal(settled.accepted, true); assert.equal(settled.counts.byClass["existing database error"], 3); assert.equal(settled.counts.byClass.unresolved, 0);
  // A reason with no disposition, an unknown class, or for no known difference, settles nothing.
  for (const bad of [{ class: "existing database error", reason: "x", disposition: "" }, { class: "fine", reason: "x", disposition: "y" }, { class: "unresolved", reason: "x", disposition: "y" }]) { const no = go(change, { decisions: { [rec.id]: bad, nothing: bad } }); assert.equal(no.accepted, false); assert.equal(no.counts.decisionsIgnored, 2); }
  // An engine defect is a reason, and still stops acceptance until it is fixed.
  const defect = go(change, { decisions: { [rec.id]: { class: "engine defect", reason: "Rounded wrongly.", disposition: "Fix and compare again." } } });
  assert.equal(defect.accepted, false); assert.equal(defect.counts.byClass["engine defect"], 3); assert.match(defect.blockers.join(" "), /engine defects/);
});

test("a repayment counted as spending, or a refund with the wrong sign, shows in how records are counted", () => {
  const r = go((s) => { tx(s)[5][9] = "Included"; tx(s)[5][4] = "Purchase"; tx(s)[5][3] = "Shopping"; });
  assert.ok(areas(r).includes("records counted as")); assert.ok(areas(r).includes("spending for the month"));
  const month = r.differences.find((d) => d.area === "spending for the month");
  assert.equal(month.candidate - month.baseline, 30000); assert.equal(month.closes, true);
  const refund = go((s) => { tx(s)[4][4] = "Purchase"; });
  const cat = refund.differences.find((d) => d.area === "spending by category");
  assert.equal(cat.key, "2026-12|Groceries"); assert.equal(cat.candidate - cat.baseline, 4100, "a refund read as a purchase moves the category by twice its size");
});

test("dates alone prove nothing: a record one copy lacks is a matter of time only on coverage evidence, and is then followed up", () => {
  const change = (s) => { s.Accounts[1][3] = 850; s.Accounts[1][5] = "2026-12-13"; tx(s).push(row("late-1", "2026-12-13", "CORNER GROCER 12", 9, "Groceries")); };
  // No evidence: a later date and a later snapshot settle nothing.
  const bare = go(change);
  assert.equal(bare.differences.find((d) => d.area === "account balance").class, "unresolved");
  assert.equal(bare.differences.find((d) => d.area === "transaction only in the candidate").class, "unresolved");
  assert.equal(bare.accepted, false);
  // Evidence that the baseline reaches only to the 12th for that card: the record is waiting, not settled.
  const coverage = { baseline: { "Red Card": "2026-12-12" } };
  const first = go(change, { coverage });
  const late = first.differences.find((d) => d.area === "transaction only in the candidate");
  assert.equal(late.class, CLASSES[0]); assert.equal(late.awaiting, true); assert.match(late.reason, /2026-12-12/); assert.deepEqual(late.records, ["late-1"]);
  assert.equal(first.accepted, false, "the balance still has no reason");
  // The owner records a reason for the balance. Accepted for now, and not settled while a record is waiting.
  const bal = first.differences.find((d) => d.area === "account balance");
  const decisions = Object.fromEntries(first.differences.filter((d) => d.class === "unresolved").map((d) => [d.id, { class: "timing or freshness", reason: "Snapshots a day apart; the later one includes the day's card payment.", disposition: "Compare again with copies taken together." }]));
  assert.ok(decisions[bal.id]);
  const held = go(change, { coverage, decisions });
  assert.equal(held.accepted, true); assert.equal(held.settled, false); assert.ok(held.counts.waitingForALaterComparison >= 1);
  assert.equal(held.differences.find((d) => d.area === "spending for the month").awaiting, true, "a total that follows from a waiting record is waiting too");
  // Next comparison, same evidence, still missing: counted as waiting a second time.
  const again = go(change, { coverage, decisions, previous: held });
  assert.equal(again.differences.find((d) => d.area === "transaction only in the candidate").comparisonsWaiting, 2);
  // The baseline now reaches past that day and the record is still not in it: no longer a matter of time.
  const overdue = go(change, { coverage: { baseline: { "Red Card": "2026-12-14" } }, decisions, previous: held });
  const stuck = overdue.differences.find((d) => d.area === "transaction only in the candidate");
  assert.equal(stuck.class, "unresolved"); assert.equal(overdue.accepted, false);
  // The record arrived in the baseline: confirmed, and nothing is waiting.
  const arrived = compare({ baseline: book((s) => { tx(s).push(row("late-1", "2026-12-13", "CORNER GROCER 12", 9, "Groceries")); }), candidate: book(change), today: TODAY, hash, coverage, decisions, previous: held });
  assert.equal(arrived.counts.confirmedSinceLastComparison >= 1, true); assert.equal(arrived.counts.waitingForALaterComparison, 0);
  // A total is settled with its records only when they explain it to the cent; how records were counted never is.
  const counted = go((s) => { tx(s)[5][9] = "Included"; tx(s)[5][4] = "Purchase"; tx(s)[5][3] = "Shopping"; });
  const rec = counted.differences.find((d) => d.area === "transaction differs");
  const some = go((s) => { tx(s)[5][9] = "Included"; tx(s)[5][4] = "Purchase"; tx(s)[5][3] = "Shopping"; }, { decisions: { [rec.id]: { class: "existing database error", reason: "x", disposition: "y" } } });
  assert.equal(some.differences.find((d) => d.area === "spending for the month").class, "existing database error");
  assert.ok(some.differences.filter((d) => d.area === "records counted as").every((d) => d.class === "unresolved")); assert.equal(some.accepted, false);
});

test("a protected tab missing from the candidate stops acceptance; the engine's own tabs are not the owner's data", () => {
  const r = go((s) => { delete s["India Accounts"]; delete s.Notes; s["Engine State"] = [["{}"]]; s["Staging Runs"] = [["run_id"]]; });
  assert.deepEqual(areas(r), ["protected tab missing from the candidate", "protected tab missing from the candidate"]);
  assert.equal(r.accepted, false); assert.equal(r.counts.protectedTabsChanged, 2); assert.match(r.blockers.join(" "), /changed or missing/);
});

test("who an account belongs to, where a record came from, and a hand-kept row are all compared", () => {
  const owned = (s) => { s.Accounts[0].push("Owner", "Account number"); s.Accounts[1].push("Self", "1234"); s.Accounts[2].push("Self", "5678"); s.Accounts[3].push("Self", ""); };
  const r = compare({ baseline: book(owned), candidate: book((s) => { owned(s); s.Accounts[2][7] = "Partner"; s.Accounts[1][8] = "9999"; tx(s)[1][6] = "beta"; tx(s)[2][7] = "red-2"; s.Transfers.push(["2026-12-07", "Red Card repayment", 300, "Credit card repayment"]); s.Spending.push(["2026-10", "Housing", 1500, "Meridian Bank"]); }), today: TODAY, hash });
  const by = (area) => r.differences.filter((d) => d.area === area);
  assert.deepEqual(by("account identity").map((d) => [d.key, d.baseline, d.candidate]).sort(), [["Meridian Checking: Account number", "(not shown)", "(changed, not shown)"], ["Red Card: Owner", "Self", "Partner"]]);
  assert.doesNotMatch(JSON.stringify(r), /9999|"1234"/, "an account number is never copied into the report");
  assert.deepEqual(by("transaction differs").map((d) => d.key).sort(), ["g-1: source", "g-2: accountId"]);
  assert.equal(by("transfers tab row").length, 1); assert.deepEqual([by("summary tab entry")[0].baseline, by("summary tab entry")[0].candidate], [null, 150000]);
  assert.ok(r.toLookAt.some((x) => x.what === "summary month the records do not cover" && /candidate: 2026-10/.test(x.key)));
});

test("holdings, brokerage cash and provider statements are checked record by record", () => {
  const state = (edit) => { const st = { positions: { "Example Brokerage|snaptrade": { asOf: "2026-12-12", holdings: [{ symbol: "CASH USD", quantity: "100", valueCents: 10000, cash: true }, { symbol: "ABC", quantity: "10", valueCents: 490000 }] } }, liabilities: { "Red Card": { asOf: "2026-12-12", dueDate: "2026-12-28", minimumCents: 2500, statementCents: 12050 } } }; edit?.(st); return (s) => { s["Engine State"] = [[JSON.stringify(st)]]; }; };
  assert.deepEqual(go(state()).differences, [], "holdings add up to the balance and the statement agrees with the deadlines tab");
  const off = go(state((st) => { st.positions["Example Brokerage|snaptrade"].holdings[1].valueCents = 489999; st.liabilities["Red Card"].minimumCents = 3000; st.liabilities["Red Card"].statementCents = 12049; }));
  assert.deepEqual(areas(off), ["holdings against the account balance", "provider minimum payment against the deadlines tab", "provider statement balance against the deadlines tab"]);
  assert.deepEqual(off.differences.find((d) => d.area === "holdings against the account balance").candidate, { holdingsCents: 499999, balanceCents: 500000, asOf: "2026-12-12" });
  assert.ok(areas(go(state((st) => { st.liabilities["Red Card"].dueDate = "2026-12-29"; }))).includes("provider statement with no matching deadline"));
  assert.ok(areas(go(state((st) => { st.positions["Unlisted|snaptrade"] = { asOf: "2026-12-12", holdings: [] }; }))).includes("holdings for an account that is not listed"));
  assert.ok(areas(go((s) => { s["Engine State"] = [["{not json"]]; })).includes("engine state cannot be read"));
  // Cash inside the brokerage account that is also listed as its own account: the same figure, counted once.
  const cashAccount = (s) => { s.Accounts.push(["Brokerage Cash", "Example Brokerage", "Bank", 100, "", "2026-12-12", "Connected"]); };
  const config = { countedIn: { "Brokerage Cash": "Example Brokerage" } };
  const once = compare({ baseline: book(cashAccount), candidate: book((s) => { cashAccount(s); state()(s); }), today: TODAY, hash, config });
  assert.deepEqual(once.differences, []);
  const wrong = compare({ baseline: book(cashAccount), candidate: book((s) => { cashAccount(s); s.Accounts[4][3] = 90; state()(s); }), today: TODAY, hash, config });
  assert.ok(areas(wrong).includes("brokerage cash against its own account"));
  // Two engine files: holdings one by one.
  const two = compare({ baseline: book(state()), candidate: book(state((st) => { st.positions["Example Brokerage|snaptrade"].holdings[1].quantity = "11"; st.positions["Example Brokerage|snaptrade"].holdings.push({ symbol: "XYZ", quantity: "1", valueCents: 0 }); })), today: TODAY, hash });
  assert.deepEqual(two.differences.map((d) => d.area).sort(), ["holding differs", "holding only in the candidate"]);
});

test("accounts, statements and payment dates are compared field by field", () => {
  const r = go((s) => { s.Accounts[2][2] = "Bank"; s.Accounts.push(["Amber Card", "Alpha Bank", "Credit", 10, 500, "2026-12-12", "Connected"]); s.Accounts.splice(3, 1); s.Deadlines[1][2] = 120.49; s.Deadlines[1][3] = 30; });
  for (const area of ["account identity", "account only in the candidate", "account missing from the candidate", "statement balance", "minimum payment"]) assert.ok(areas(r).includes(area), area);
  const st = r.differences.find((d) => d.area === "statement balance");
  assert.deepEqual([st.baseline, st.candidate], [12050, 12049]);
  // The engine's reminder is the due date less two calendar days; a tab that says otherwise is reported.
  const late = go((s) => { s.Deadlines[1][6] = "2026-12-27"; });
  assert.ok(areas(late).includes("payment reminder is not two days before the due date")); assert.ok(areas(late).includes("payment reminder date"));
  const fine = go((s) => { s.Deadlines[1][6] = "2026-12-26"; });
  assert.ok(!areas(fine).includes("payment reminder is not two days before the due date"));
});

test("a protected tab that is not the same, or an identifier used twice, stops acceptance whatever else agrees", () => {
  const india = go((s) => { s["India Accounts"][1][2] = 10001; });
  assert.deepEqual(areas(india), ["protected tab is not the same"]); assert.equal(india.accepted, false); assert.equal(india.counts.protectedTabsChanged, 1);
  assert.doesNotMatch(JSON.stringify(india.differences), /10001|10000/, "a protected tab's contents are not copied into the report");
  const house = go((s) => { s["Household Card Benefits"].push(["Amber Card", 1, "Partner"]); });
  assert.match(house.differences[0].key, /household/);
  const twice = go((s) => { tx(s).push(row("g-1", "2026-12-02", "CORNER GROCER 12", 50, "Groceries")); });
  assert.ok(areas(twice).includes("transaction identifier used more than once")); assert.equal(twice.counts.duplicateIdentifiers, 1);
  // Even with a recorded reason for every difference, a repeated identifier still stops it.
  const reasons = Object.fromEntries(twice.differences.map((d) => [d.id, { class: "provider coverage", reason: "x", disposition: "y" }]));
  assert.equal(go((s) => { tx(s).push(row("g-1", "2026-12-02", "CORNER GROCER 12", 50, "Groceries")); }, { decisions: reasons }).accepted, false);
  const euro = go((s) => { tx(s)[1][10] = "EUR"; });
  assert.ok(areas(euro).includes("record not in US dollars"), "another currency is reported, never converted");
});

test("one copy alone: the summary is set against the records; repeats and decoder warnings must be looked at before acceptance", () => {
  const alone = (change, extra = {}) => compare({ baseline: book(change), today: TODAY, hash, ...extra });
  // An empty summary with records present is not a pass: nothing was compared.
  const nothing = alone();
  assert.equal(nothing.accepted, false); assert.deepEqual(nothing.differences, []);
  assert.deepEqual(nothing.toLookAt.map((x) => x.what), ["the summary tab is empty, so nothing was compared with the records"]);
  const change = (s) => { s.Spending.push(["2026-11", "Groceries", 31.4, "Red Card"], ["2026-12", "Groceries", 80, "Red Card"], ["2026-12", "Shopping", 18.25, "Red Card"], ["2026-12", "Travel", 40, "Red Card"]); tx(s).push(row("g-9", "2026-12-05", "CORNER GROCER 12", 50, "Groceries")); };
  const r = alone(change);
  const gap = r.differences.filter((d) => d.area === "summary tab against the records");
  assert.deepEqual(gap.map((d) => [d.key, d.baseline]), [["baseline: 2026-12|Groceries", { summaryCents: 8000, recordsCents: 12950 }], ["baseline: 2026-12|Travel", { summaryCents: 4000, recordsCents: 0 }]], "a category only the summary has is compared too");
  const twin = r.toLookAt.find((x) => /more than once/.test(x.what)), warned = r.toLookAt.filter((x) => x.what === "decoder warning");
  assert.deepEqual(twin.records, ["g-2", "g-9"]); assert.equal(warned.length, 1);
  assert.match(r.mode, /one copy/); assert.equal(r.inventory.candidate, null);
  // Reasons for the differences are not enough while something has not been looked at.
  const reasons = Object.fromEntries(gap.map((d) => [d.id, { class: "existing database error", reason: "The summary was not updated.", disposition: "Correct the summary by hand." }]));
  const half = alone(change, { decisions: reasons });
  assert.equal(half.accepted, false); assert.equal(half.counts.notReviewed, 2); assert.match(half.blockers.join(" "), /not been marked as reviewed/);
  const all = alone(change, { decisions: { ...reasons, [twin.id]: { reviewed: true, note: "Two visits on the same day." }, [warned[0].id]: { reviewed: true, note: "Known: the summary row has no account." } } });
  assert.equal(all.accepted, true); assert.equal(all.settled, true);
  // A review with no note is not a review.
  assert.equal(alone(change, { decisions: { ...reasons, [twin.id]: { reviewed: true, note: "" }, [warned[0].id]: { reviewed: true } } }).counts.notReviewed, 2);
});

test("a category or a whole month the records have and the summary does not list is a difference, and coverage counts every month", () => {
  const r = compare({ baseline: book((s) => {
    s.Spending.push(["2026-09", "Groceries", 12, "Red Card"], ["2026-12", "Groceries", 79.5, "Red Card"], ["2026-12", "Gifts", 0, "Red Card"]);
    tx(s).push(row("z-1", "2026-12-09", "PINE STREAM TV", 9, "Subscriptions"), row("z-2", "2026-12-10", "PINE STREAM TV", 9, "Subscriptions", "Refund"), row("u-1", "2026-12-10", "STILLWATER GYM", 7, ""));
  }), today: TODAY, hash });
  assert.deepEqual(r.differences.map((d) => [d.area, d.key, d.baseline]), [
    ["summary tab against the records", "baseline: 2026-11|Groceries", { summaryCents: null, recordsCents: 3140 }],
    ["summary tab against the records", "baseline: 2026-12|Shopping", { summaryCents: null, recordsCents: 1825 }],
    ["summary tab against the records", "baseline: 2026-12|Uncategorized", { summaryCents: null, recordsCents: 700 }],
  ], "not listed is null, never a zero");
  const c = r.summaryCoverage.baseline;
  assert.deepEqual([c.summaryMonths, c.recordMonths, c.inBoth, c.summaryOnlyMonths, c.recordsOnlyMonths, c.monthsInNeither], [2, 2, 1, 1, 1, ["2026-10"]]);
  assert.deepEqual(c.categories, { equal: 1, different: 0, summaryOnly: 1, recordsOnly: 3, zeroOnOneSide: 2 });
  assert.deepEqual(c.months.map((m) => [m.month, m.inSummary, m.inRecords, m.spendingRecords]), [["2026-09", true, false, 0], ["2026-11", false, true, 1], ["2026-12", true, true, 7]]);
  assert.equal(r.summaryCoverage.candidate, null);
  assert.deepEqual(r.toLookAt.filter((x) => /do not cover/.test(x.what)).map((x) => x.key), ["baseline: 2026-09"]);
  // On screen: months and counts, no amount and no category name.
  assert.deepEqual(outline(r).summaryCoverage, r.summaryCoverage);
  assert.doesNotMatch(JSON.stringify(outline(r)), /3140|1825|Groceries|Shopping|GROCER|Red Card/);
});

test("both copies are checked against their own records, and cells the file cannot hold are raised", () => {
  const full = (s) => s.Spending.push(["2026-11", "Groceries", 31.4, "Red Card"], ["2026-12", "Groceries", 79.5, "Red Card"], ["2026-12", "Shopping", 18.25, "Red Card"]);
  const same = compare({ baseline: book(full), candidate: book(full), today: TODAY, hash });
  assert.deepEqual(same.differences, []); assert.equal(same.summaryCoverage.candidate.categories.equal, 3);
  const short = compare({ baseline: book(full), candidate: book((s) => { full(s); s.Spending.pop(); }), today: TODAY, hash });
  const gap = short.differences.filter((d) => d.area === "summary tab against the records");
  assert.deepEqual(gap.map((d) => [d.key, d.baseline, d.candidate]), [["candidate: 2026-12|Shopping", null, { summaryCents: null, recordsCents: 1825 }]]);
  const stray = compare({ baseline: book((s) => { full(s); s.Accounts[1].push("written beside the table"); }), today: TODAY, hash });
  const left = stray.toLookAt.find((x) => /cells left out/.test(x.what));
  assert.equal(left.key, "baseline: Accounts, column 8, 1 filled"); assert.equal(stray.accepted, false);
});

test("a blank required column in the sheet is not reported as missing, and repeats stay unresolved until reviewed", () => {
  const r = compare({ baseline: book((s) => { s["India Deadlines"] = [["Account", "Due date", "Status"], ["Example India Bank", "", "To be confirmed"]]; tx(s).push(row("g-9", "2026-12-05", "CORNER GROCER 12", 50, "Groceries")); }), today: TODAY, hash });
  assert.ok(!r.toLookAt.some((x) => /missing the column/.test(x.key)));
  const twin = r.toLookAt.find((x) => x.what === "same account, day, amount and wording more than once");
  assert.equal(twin.reviewed, false); assert.deepEqual(twin.records, ["g-2", "g-9"]); assert.equal(r.accepted, false);
  assert.equal(r.counts.transactions[0], 7, "nothing is merged or left out");
});

test("the command reads real .xlsx files, writes the report outside any repository for the owner only, and shows counts alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-"));
  const asFile = (name, b) => { const f = join(dir, name); writeFileSync(f, writeXlsx(b.sheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => r.map((c) => (/^\d{4}-\d{2}-\d{2}$/.test(String(c)) ? { date: c } : c))) })))); return f; };
  const base = asFile("existing.xlsx", book()), cand = asFile("engine.xlsx", book((s) => { tx(s)[3][2] = 18.26; }));
  assert.deepEqual(readXlsx(readFileSync(base)).sheets.find((s) => s.name === "US Transactions").rows[1].slice(0, 3), ["2026-12-02", "CORNER GROCER 12", 50]);
  const done = run({ baseline: base, candidate: cand, out: join(dir, "out"), today: TODAY });
  assert.equal(done.outline.accepted, false); assert.equal(done.outline.counts.differences, 3);
  assert.equal(statSync(done.file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(done.file, "utf8")).differences.find((d) => d.area === "transaction differs").candidate.amount, 1826);
  // What goes to the screen: no figure, no account, no merchant, no identifier.
  assert.doesNotMatch(JSON.stringify(done.outline), /1826|1825|Red Card|Meridian|GROCER|b-1/);
  assert.doesNotMatch(JSON.stringify(outline(go((s) => { tx(s)[3][2] = 18.26; }))), /Red Card|b-1/);
  // Inside the repository: refused before anything is read or written.
  const here = new URL("..", import.meta.url).pathname;
  assert.equal(insideRepository(join(here, "docs")), true); assert.equal(insideRepository(dir), false);
  assert.throws(() => run({ baseline: base, out: join(here, "shadow-out"), today: TODAY }), /not written inside a git repository/);
  assert.equal(existsSync(join(here, "shadow-out")), false);
  assert.throws(() => run({ baseline: join(here, "tests", "x.xlsx"), out: join(dir, "out2"), today: TODAY }), /outside the repository/);
  assert.throws(() => run({ out: dir }), /--baseline/);
});
