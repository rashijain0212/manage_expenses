import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildRows, mergeHoldings, summary, toCsv, HEADER } from "./rows.mjs";

const AT = "2026-12-11T10:00:00.000Z";
const holdings = [
  { tradingsymbol: "ALPHA", exchange: "NSE", isin: "INE000A00001", quantity: 10, t1_quantity: 0, average_price: 100, last_price: 120 },
  { tradingsymbol: "ALPHA", exchange: "BSE", isin: "INE000A00001", quantity: 5, t1_quantity: 5, average_price: 130, last_price: 120 },
  { tradingsymbol: "GONE", exchange: "NSE", isin: "INE000B00002", quantity: 0, t1_quantity: 0, average_price: 50, last_price: 60 },
];

test("the same security reported twice becomes one row", () => {
  const merged = mergeHoldings(holdings, "Stock");
  assert.equal(merged.length, 1, "sold-out and duplicate lines are not listed");
  assert.equal(merged[0].quantity, 20);
  assert.equal(merged[0].invested, 10 * 100 + 10 * 130);
});

test("rows carry invested, value and profit, and one funds row", () => {
  const rows = buildRows({ holdings, funds: [{ tradingsymbol: "INF000C00003", fund: "Sample Index Fund", quantity: 12.5, average_price: 40, last_price: 44 }], margins: { equity: { net: 900, available: { live_balance: 750.5 } } }, syncedAt: AT });
  assert.equal(rows.length, 3);
  const alpha = rows.find((r) => r[2] === "ALPHA");
  assert.deepEqual(alpha.slice(5, 12), [20, 115, 2300, 120, 2400, 100, 4.35]);
  assert.deepEqual(rows.at(-1).slice(1, 3), ["Cash", "Available funds"]);
  assert.equal(rows.at(-1)[9], 750.5);
  assert.deepEqual(summary(rows), { holdings: 2, invested: 2800, value: 2950, gain: 150, cash: 750.5 });
  assert.equal(toCsv(rows).split("\n")[0], HEADER.join(","));
  assert.equal(buildRows({ holdings, syncedAt: AT }).length, buildRows({ holdings: [...holdings, ...holdings.slice(0, 0)], syncedAt: AT }).length);
});

test("a missing price is left blank, never shown as zero value", () => {
  const [row] = buildRows({ holdings: [{ tradingsymbol: "NOPRICE", exchange: "NSE", isin: "INE000D00004", quantity: 3, average_price: 10, last_price: 0 }], syncedAt: AT });
  assert.deepEqual(row.slice(8, 12), ["", "", "", ""]);
});

test("the tool can read but has no way to trade, and prints no secrets", async () => {
  const sources = await Promise.all(["readonly.mjs", "sync.mjs", "keychain.mjs", "rows.mjs"].map((f) => readFile(new URL(f, import.meta.url), "utf8")));
  for (const source of sources) {
    assert.doesNotMatch(source, /placeOrder|modifyOrder|cancelOrder|exitOrder|GTT|convertPosition|MFOrder|MFSIP|placeAutoSlice/i, "no order call exists anywhere");
    assert.doesNotMatch(source, /console\.(log|error|info|debug)/, "nothing is logged outside the plain status lines");
  }
  const calls = [...sources[0].matchAll(/kite\.(\w+)\(/g)].map((m) => m[1]).sort();
  assert.deepEqual(calls, ["generateSession", "getHoldings", "getLoginURL", "getMFHoldings", "getMargins", "getPositions", "getProfile", "setAccessToken"]);
});
