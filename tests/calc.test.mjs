import test from "node:test";
import assert from "node:assert/strict";
import { model, TODAY, values } from "./fixtures.mjs";
import {
  aggregateUtilization, cards, deadlines, freshness, isCardPayment, isRemittance, monthComparison, monthSpending,
  limitedCoverage, payToReach, totals, utilization, utilizationAfter,
} from "../src/calc.mjs";
import { decode, SchemaError } from "../src/schema.mjs";

test("net worth is cash plus investments minus known debt, flagged partial", () => {
  const t = totals(model());
  assert.equal(t.cash, 300030);
  assert.equal(t.investments, 500000);
  assert.equal(t.debt, 55000);
  assert.equal(t.netWorth, 300030 + 500000 - 55000);
  assert.equal(t.partial, true);
  assert.deepEqual(t.missing.map((a) => a.name), ["Grey Card"]);
});

test("a zero balance is known, a blank balance is unknown", () => {
  const m = model();
  assert.equal(m.accounts.find((a) => a.name === "Empty Checking").balance, 0);
  assert.equal(m.accounts.find((a) => a.name === "Grey Card").balance, null);
  const v = values();
  v.accounts = v.accounts.filter((r) => r[0] !== "Grey Card");
  assert.equal(totals(decode(v)).partial, false);
});

test("utilization per card, and null when balance or limit is missing", () => {
  assert.equal(utilization(40000, 100000), 0.4);
  assert.equal(utilization(null, 100000), null);
  assert.equal(utilization(5000, null), null);
  assert.equal(utilization(5000, 0), null);
  const list = cards(model(), TODAY);
  assert.equal(list.find((c) => c.name === "Red Card").utilization, 0.4);
  assert.equal(list.find((c) => c.name === "Grey Card").utilization, null);
  assert.equal(list.find((c) => c.name === "No Limit Card").utilization, null);
});

test("aggregate utilization uses only comparable cards and names the rest", () => {
  const agg = aggregateUtilization(cards(model(), TODAY));
  assert.equal(agg.balance, 50000);
  assert.equal(agg.limit, 500000);
  assert.equal(agg.ratio, 0.1);
  assert.equal(agg.complete, false);
  assert.deepEqual(agg.excluded.map((c) => c.name).sort(), ["Grey Card", "No Limit Card"]);
});

test("pay-down to a target level and what-if payments", () => {
  assert.equal(payToReach(40000, 100000, 0.3), 10000);
  assert.equal(payToReach(40000, 100000, 0.1), 30000);
  assert.equal(payToReach(10000, 400000, 0.3), 0);
  assert.equal(payToReach(null, 400000, 0.3), null);
  assert.equal(utilizationAfter(40000, 100000, 15000), 0.25);
  assert.equal(utilizationAfter(40000, 100000, 99999999), 0);
});

test("two-day buffer: sheet date wins, default applies otherwise, due date is kept", () => {
  const list = deadlines(model(), TODAY);
  const red = list.find((d) => d.account === "Red Card"), blue = list.find((d) => d.account === "Blue Card");
  assert.deepEqual([red.due, red.payBy, red.bufferSource], ["2026-12-18", "2026-12-16", "sheet"]);
  assert.deepEqual([blue.due, blue.payBy, blue.bufferSource], ["2026-12-31", "2026-12-29", "default"]);
  assert.equal(list[0].account, "Red Card", "sorted by personal target date");
  assert.equal(red.daysToPayBy, 5);
  assert.equal(red.amountDue, null, "unknown statement is never zero");
});

test("buffer crosses a year boundary", () => {
  const v = values();
  v.deadlines = [v.deadlines[0], ["Red Card", "2027-01-01", "", "", "", "", ""]];
  assert.equal(deadlines(decode(v), TODAY)[0].payBy, "2026-12-30");
});

test("a passed deadline is overdue, never assumed paid, and dates do not roll forward", () => {
  const list = deadlines(model(), "2026-12-20");
  const red = list.find((d) => d.account === "Red Card");
  assert.equal(red.state, "overdue");
  assert.equal(red.paid, false);
  assert.equal(red.due, "2026-12-18");
  assert.equal(deadlines(model(), "2026-12-17").find((d) => d.account === "Red Card").state, "past-target");
});

test("paid only when the sheet says so", () => {
  const v = values();
  v.deadlines[1][4] = "Paid"; v.deadlines[2][4] = "Verify payment";
  const list = deadlines(decode(v), "2026-12-20");
  assert.equal(list.find((d) => d.account === "Red Card").state, "paid");
  assert.notEqual(list.find((d) => d.account === "Blue Card").state, "paid");
});

test("category totals net refunds, and housing is separated", () => {
  const s = monthSpending(model(), "2026-12");
  assert.equal(s.categories.find((c) => c.category === "Groceries").amount, 18000);
  assert.equal(s.total, 150000 + 18000 + 12000 + 1000);
  assert.equal(s.housing, 150000);
  assert.equal(s.excludingHousing, 31000);
});

test("transfers and card payments never enter spending", () => {
  const m = model();
  const total = monthSpending(m, "2026-12").total;
  const v = values();
  v.transfers.push(["2026-12-09", "Another repayment", 999, "Credit card repayment"]);
  v.zolve.push(["2026-12-09", "", "Payment received", 999, "Card payment", "Payment", "Manual", ""]);
  assert.equal(monthSpending(decode(v), "2026-12").total, total);
  assert.equal(isRemittance(m.transfers[0]), true);
  assert.equal(isCardPayment(m.transfers[1]), true);
  assert.equal(isCardPayment(m.transfers[0]), false);
});

test("one repayment seen on both sides is one last payment, not two", () => {
  const red = cards(model(), TODAY).find((c) => c.name === "Red Card");
  assert.deepEqual([red.lastPayment.date, red.lastPayment.amount], ["2026-12-07", 25000]);
});

test("a month in progress is not compared with a full month", () => {
  const partial = monthComparison(model(), "2026-12", TODAY);
  assert.equal(partial.available, false);
  assert.equal(partial.priorTotal, 186000);
  const rows = values().spending;
  const full = monthComparison(model({ spending: [...rows, ["2026-10", "Groceries", 100, "Red Card"]] }), "2026-11", TODAY);
  assert.equal(full.available, true);
  assert.equal(full.delta, 186000 - 160000);
  assert.equal(monthComparison(model(), "2026-10", TODAY).available, false, "no earlier month recorded");
});

test("a month recorded from one card only is not compared as a full month", () => {
  const spending = [
    ["Month", "Category", "Net USD", "Source"],
    ["2026-11", "Housing", 1500, "Alpha Bank"],
    ["2026-11", "Groceries", 300, "Red Card"],
    ["2026-10", "Groceries", 250, "Red Card statement"],
    ["2026-09", "Groceries", 200, "Red Card statement"],
  ];
  const m = model({ spending });
  assert.equal(limitedCoverage(m, "2026-10"), "Red");
  assert.equal(limitedCoverage(m, "2026-11"), null);
  const mixed = monthComparison(m, "2026-11", TODAY);
  assert.equal(mixed.available, false);
  assert.match(mixed.reason, /October 2026 has Red spending only/);
  // A month in progress never calls a one-card month a full month.
  const dec = monthComparison(model({ spending: [...spending, ["2026-12", "Housing", 1500, "Alpha Bank"], ["2026-12", "Groceries", 90, "Red Card"], ["2026-11", "Groceries", 1, "Red Card"]].filter((r) => !(r[0] === "2026-11" && r[3] === "Alpha Bank")) }), "2026-12", TODAY);
  assert.equal(dec.available, false);
  assert.equal(dec.priorLimited, "Red");
  assert.doesNotMatch(dec.reason, /full month/);
  const like = monthComparison(m, "2026-10", TODAY);
  assert.equal(like.available, true, "two months from the same single source compare");
  assert.equal(like.delta, 5000);
});

test("card activity rows are never added to spending totals", () => {
  const withActivity = monthSpending(model(), "2026-12").total;
  const without = monthSpending(model({ zolve: [["Date", "Merchant", "Amount USD"]] }), "2026-12").total;
  assert.equal(withActivity, without);
});

test("stale and lagging data is reported", () => {
  assert.equal(freshness(model(), TODAY).level, "fresh");
  assert.equal(freshness(model(), "2026-12-15").level, "aging");
  const old = freshness(model(), "2026-12-25");
  assert.deepEqual([old.level, old.age], ["stale", 15]);
  assert.deepEqual(freshness(model(), TODAY).lagging.map((a) => a.name), ["Grey Card"]);
  const v = values(); v.settings = [["Key", "Value"]]; v.accounts = v.accounts.map((r, i) => (i ? [...r.slice(0, 5), "", r[6]] : r));
  assert.equal(freshness(decode(v), TODAY).level, "unknown");
});

test("one missed daily refresh is reported, and a stamp without new balances does not count", () => {
  assert.equal(freshness(model(), "2026-12-11").level, "fresh", "refreshed yesterday");
  assert.deepEqual([freshness(model(), "2026-12-12").level, freshness(model(), "2026-12-12").age], ["aging", 2]);
  const v = values(); v.settings = v.settings.map((r) => (r[0] === "Data refreshed" ? ["Data refreshed", "2026-12-13"] : r));
  const f = freshness(decode(v), "2026-12-13");
  assert.deepEqual([f.snapshot, f.balancesBehind, f.balancesAsOf, f.age, f.level], ["2026-12-13", true, "2026-12-10", 3, "aging"]);
  v.settings = v.settings.map((r) => (r[0] === "Data refreshed" ? ["Data refreshed", "2026-12-11"] : r));
  assert.equal(freshness(decode(v), "2026-12-11").balancesBehind, false, "a day apart is normal");
});

test("invalid sheet values become unknown with a warning, never a number", () => {
  const v = values();
  v.accounts[1][3] = "about 1k"; v.deadlines[1][1] = "next week"; v.spending.push(["someday", "Misc", 5, ""]);
  const m = decode(v);
  assert.equal(m.accounts[0].balance, null);
  assert.equal(m.deadlines[0].due, null);
  assert.equal(deadlines(m, TODAY).find((d) => d.account === "Red Card").state, "undated");
  assert.equal(m.warnings.length, 3);
});

test("structure problems are explicit errors; the Zolve tab and extra columns are optional", () => {
  const v = values(); v.accounts[0] = ["Account", "Institution", "Type"];
  assert.throws(() => decode(v), SchemaError);
  const w = values(); delete w.zolve;
  assert.equal(decode(w).hasZolveTab, false);
  const old = values(); old.deadlines = old.deadlines.map((r) => r.slice(0, 6));
  assert.equal(deadlines(decode(old), TODAY).find((d) => d.account === "Red Card").payBy, "2026-12-16", "default buffer without the column");
  const reordered = values(); reordered.settings = [["Value", "Key", "Extra"], ["2026-12-10", "Data refreshed", "x"]];
  assert.equal(decode(reordered).settings["Data refreshed"], "2026-12-10");
});

test("a settled prior statement with no new amount raises no payment warning", async () => {
  const { paymentPlan } = await import("../src/planner.mjs");
  const base = model();
  const row = base.deadlines.find((d) => d.statement === null && d.due);
  assert.ok(row, "fixture has a deadline without a statement amount");
  const m = { ...base, deadlines: base.deadlines.map((d) => (d === row ? { ...d, status: "Check statement - prior statement paid" } : d)) };
  for (const day of [TODAY, "2026-12-20", "2027-01-05"]) {
    assert.equal(deadlines(m, day).find((d) => d.account === row.account).state, "upcoming", day);
    assert.ok(!paymentPlan(m, day).some((p) => p.account === row.account && p.priority <= 2), `no urgent step on ${day}`);
  }
});
