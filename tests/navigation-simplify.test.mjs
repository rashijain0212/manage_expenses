import test from "node:test";
import assert from "node:assert/strict";
import { sampleValues } from "../src/sample.mjs";
import { decode } from "../src/schema.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const today = "2026-12-12";
const model = decode(sampleValues(today));
const ctx = (ui = {}) => ({ model, today, f: formatters(false, "USD"), ui, mode: "sample", checkedAt: 0, standalone: false });

test("Cards exposes four links and renders just one section", () => {
  const tabs = [["guide", "Which card should I use?"], ["payments", "Payments"], ["cards", "My credit cards"], ["health", "Credit improvement"]];
  for (const [selected, title] of tabs) {
    const html = views.credit(ctx({ creditTab: selected }));
    for (const [key] of tabs) assert.match(html, new RegExp('href="#/credit/' + key + '"'));
    assert.match(html, new RegExp('href="#/credit/' + selected + '" aria-current="page"'));
    assert.ok(html.includes("<h2>" + title + "</h2>"), selected + " section");
    for (const [other, otherTitle] of tabs) {
      if (selected !== other) assert.ok(!html.includes("<h2>" + otherTitle + "</h2>"), other + " should not render in " + selected);
    }
  }
});

test("Home links to actual payments and keeps spending details collapsed", () => {
  const html = views.home(ctx());
  assert.match(html, /href="#\/credit\/payments"/);
  assert.match(html, /<details class="panel fold area-spending" data-keep="home-spending">/);
  assert.match(html, /href="#\/spending"/);
});

test("Settings groups advanced tools and preserves privacy and sign-out", () => {
  const html = views.settings(ctx());
  assert.match(html, /<details class="panel fold" data-keep="settings-advanced">/);
  assert.match(html, /Import helper/);
  assert.match(html, /Privacy on this device/);
  assert.match(html, /data-action="signout"/);
});
