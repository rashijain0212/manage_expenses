import test from "node:test";
import assert from "node:assert/strict";
import { formatCents, formatPercent, sumCents, toCents } from "../src/money.mjs";
import { addDays, daysBetween, parseDate, parseMonth, previousMonth } from "../src/dates.mjs";

test("toCents avoids float drift and keeps unknown as null", () => {
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents("1,033.95"), 103395);
  assert.equal(toCents("$12.345"), 1235);
  assert.equal(toCents("(45.10)"), -4510);
  assert.equal(toCents("-7"), -700);
  assert.equal(toCents(0), 0);
  for (const bad of ["", null, undefined, "n/a", "12abc", NaN, Infinity]) assert.equal(toCents(bad), null);
});

test("sums stay exact in cents", () => {
  assert.equal(sumCents([toCents(500), toCents(533.95)]), 103395);
  assert.equal(sumCents([10, null, 5]), 15);
});

test("privacy mode masks money and percent, unknown stays labelled", () => {
  assert.equal(formatCents(123456), "$1,234.56");
  assert.equal(formatCents(123456, { masked: true }), "••••");
  assert.equal(formatCents(null, { masked: true }), "Unknown");
  assert.equal(formatCents(0), "$0.00");
  assert.equal(formatPercent(0.347), "34.7%");
  assert.equal(formatPercent(0.347, { masked: true }), "••%");
});

test("dates parse from ISO, US, long form and sheet serials", () => {
  assert.equal(parseDate("2026-12-18"), "2026-12-18");
  assert.equal(parseDate("12/18/2026"), "2026-12-18");
  assert.equal(parseDate("Dec 18, 2026"), "2026-12-18");
  assert.equal(parseDate(46374), "2026-12-18");
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(parseDate("soon"), null);
  assert.equal(parseMonth("2026-12"), "2026-12");
  assert.equal(parseMonth("2026-12-05"), "2026-12");
  assert.equal(parseMonth("December"), null);
});

test("day arithmetic crosses month and year boundaries", () => {
  assert.equal(addDays("2026-12-18", -2), "2026-12-16");
  assert.equal(addDays("2027-01-01", -2), "2026-12-30");
  assert.equal(addDays("2026-03-01", -2), "2026-02-27");
  assert.equal(addDays("2028-03-01", -2), "2028-02-28");
  assert.equal(daysBetween("2026-12-30", "2027-01-02"), 3);
  assert.equal(previousMonth("2027-01"), "2026-12");
});
