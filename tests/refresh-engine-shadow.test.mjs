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

test("differences the data itself proves are a matter of time are classed so, with the records named", () => {
  const r = go((s) => { s.Accounts[1][3] = 850; s.Accounts[1][5] = "2026-12-13"; tx(s).push(row("late-1", "2026-12-13", "CORNER GROCER 12", 9, "Groceries", "Purchase", "Included", "Red Card")); });
  const bal = r.differences.find((d) => d.area === "account balance");
  assert.equal(bal.class, CLASSES[0]); assert.equal(bal.proven, true); assert.deepEqual(bal.records, ["Meridian Checking"]);
  assert.equal(r.differences.find((d) => d.area === "transaction only in the candidate").class, CLASSES[0]);
  const net = r.differences.find((d) => d.area === "total" && d.key === "netWorthCents");
  assert.equal(net.closes, true); assert.equal(net.class, CLASSES[0], "the total follows from the balance");
  assert.equal(r.accepted, true, "nothing is left without a reason");
  // The same balance difference at the same snapshot time is not explained by time.
  const same = go((s) => { s.Accounts[1][3] = 850; });
  assert.equal(same.differences.find((d) => d.area === "account balance").class, "unresolved"); assert.equal(same.accepted, false);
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

test("one copy alone: the hand-kept summary is set against the records, and repeats inside the file are listed", () => {
  const alone = (change) => compare({ baseline: book(change), today: TODAY, hash });
  assert.equal(alone().accepted, true);
  const r = alone((s) => { s.Spending.push(["2026-12", "Groceries", 80, "Red Card"], ["2026-12", "Shopping", 18.25, "Red Card"]); tx(s).push(row("g-9", "2026-12-05", "CORNER GROCER 12", 50, "Groceries")); });
  const gap = r.differences.filter((d) => d.area === "summary tab against the records");
  assert.equal(gap.length, 1); assert.deepEqual(gap[0].baseline, { summaryCents: 8000, recordsCents: 12950 });
  assert.equal(r.toLookAt.length, 1); assert.deepEqual(r.toLookAt[0].records, ["g-2", "g-9"]);
  assert.match(r.mode, /one copy/); assert.equal(r.inventory.candidate, null);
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
