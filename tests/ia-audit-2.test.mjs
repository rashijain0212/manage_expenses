// Checks for the second information architecture pass: Settings detail rows,
// Accounts grouped by institution, one-line hints and short Cards labels.
// Synthetic fixtures only: invented institutions, accounts and cards.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TODAY, model, values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { sampleValues } from "../src/sample.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const ctx = (m = model(), masked = false, ui = {}) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui, mode: "live", checkedAt: 0, standalone: false });
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sample = decode(sampleValues(TODAY));
// Every institution section of the Accounts page: its heading and its markup.
const institutions = (html) => html.split('<section class="panel group inst-group">').slice(1).map((part) => ({ name: part.match(/<h2>([^<]*)<\/h2>/)[1], html: part.slice(0, part.indexOf("</section>")) }));
const MORE = '<details class="more-facts"><summary>More detail</summary>';
// The Cards page shows one section at a time; these checks read all four.
const allCredit = (c) => ["guide", "payments", "cards", "health"].map((t) => views.credit({ ...c, ui: { ...c.ui, creditTab: t } })).join("");
const allSpending = (c) => ["overview", "transactions", "recurring", "insights"].map((t) => views.spending({ ...c, ui: { ...c.ui, spendTab: t } })).join("");

test("Settings keeps the freshness detail rows and does not repeat the header line", () => {
  const html = views.settings(ctx());
  const panel = html.slice(html.indexOf("<h2>Data and freshness</h2>"), html.indexOf("<h2>Data checks</h2>"));
  for (const row of ["Data source", "Sheet last read", "Bank data snapshot", "Source of records", "Coverage"]) assert.ok(panel.includes(`<dt>${row}</dt>`), row);
  // The header's one-line sentence belongs to the header alone.
  assert.doesNotMatch(panel, /Balances last updated|Sheet read |Drive checked /);
});

test("Accounts lists each institution once, in name order, with every account under it", () => {
  const html = views.accounts(ctx());
  const found = institutions(html);
  assert.deepEqual(found.map((i) => i.name), ["Alpha Bank", "Beta Bank", "Blue Issuer", "Gamma Invest", "Grey Issuer", "Plain Issuer", "Red Issuer"]);
  const alpha = found[0].html;
  assert.match(alpha, /<span>2 accounts<\/span>/);
  assert.match(alpha, /<strong>Alpha Bank Checking<\/strong><span>Checking account<\/span>/);
  assert.match(alpha, /<strong>Alpha Bank Savings<\/strong><span>Savings account<\/span>/);
  // Two accounts of one kind keep the subtotal they had before.
  assert.match(alpha, /Bank accounts · 2 accounts<\/span><span class="num">\$3,000\.30/);
  assert.match(found[2].html, /<strong>Blue Card<\/strong><span>Credit card<\/span>/);
  assert.match(found[3].html, /<span>Retirement account<\/span>/);
  // The old headings by type are no longer section headings.
  assert.doesNotMatch(html, /<h2>(Bank accounts|Investments|Credit cards)<\/h2>/);
  assert.equal(html.split('<li class="acct">').length - 1, 8, "every listed account has one row");
});

test("Accounts puts one institution's bank account and card in the same section, without adding them together", () => {
  const v = values();
  v.accounts.push(["Alpha Card", "Alpha Bank", "Credit", 75, 500, "2026-12-10", "Connected"], ["Loose Pot", "", "Bank", 10, "", "2026-12-10", "Connected"]);
  const html = views.accounts(ctx(decode(v)));
  const found = institutions(html);
  const alpha = found.find((i) => i.name === "Alpha Bank").html;
  assert.match(alpha, /<span>3 accounts<\/span>/);
  assert.match(alpha, /Alpha Card<\/strong><span>Credit card<\/span>/);
  assert.ok(alpha.indexOf("Savings account") < alpha.indexOf("Credit card"), "bank accounts come before the card");
  // A balance and a debt are never summed into one institution figure.
  assert.doesNotMatch(alpha, /\$3,075\.30|\$2,925\.30/);
  // No institution recorded: the account stands under its own name.
  assert.ok(found.some((i) => i.name === "Loose Pot"));
});

test("Accounts keeps the totals by type as a strip above the institutions", () => {
  const html = views.accounts(ctx());
  const strip = html.slice(html.indexOf("<h2>Totals by type</h2>"), html.indexOf('<div class="acct-grid">'));
  assert.match(strip, /<dt>Bank accounts<span class="meta">Money in the bank<\/span><\/dt><dd><strong class="num">\$3,000\.30/);
  assert.match(strip, /<dt>Investments<span class="meta">[^<]*<\/span><\/dt><dd><strong class="num">\$5,000\.00/);
  // Grey Card has no balance: the card total says so and never counts it as zero.
  assert.match(strip, /<dt>Credit cards<span class="meta">[^<]*<\/span><\/dt><dd><strong class="num">\$550\.00 <span class="meta partial">3 of 4 recorded<\/span>/);
  assert.doesNotMatch(strip, /Loans|Other liabilities/, "a type with no accounts has no total");
  const grey = institutions(html).find((i) => i.name === "Grey Issuer").html;
  assert.match(grey, /Balance not recorded/);
  assert.doesNotMatch(grey, /\$0\.00/);
  assert.match(html, /1 balance not recorded/);
});

test("Accounts with amounts hidden shows no balance, limit or account number", () => {
  const v = values();
  v.accounts[0].push("Account number");
  v.accounts[1].push("4455667788");
  const html = views.accounts(ctx(decode(v), true));
  assert.doesNotMatch(html, /\$\s?\d|3,000|1,000|4455667788/);
  assert.equal(institutions(html).length, 7);
});

test("Household cards stay off Accounts and Home", () => {
  const head = [...values().benefits[0], "Owner", "Connection"];
  const m = decode(values({ household: [head, ["Amber Card", "Other purchases", 1.5, "%", "", "", "", "", "Verified", "", "", "Partner", "Not connected"]] }));
  assert.equal(m.householdBenefits.length, 1);
  assert.doesNotMatch(views.accounts(ctx(m)), /Amber Card/);
  assert.doesNotMatch(views.home(ctx(m)), /Amber Card/);
});

test("Long hints keep one sentence in view and the rest behind More detail", () => {
  const split = [
    [views.home(ctx(sample)), "Money moved, not money spent. These lines are not added together or to spending.", "A card repayment settles spending that is already counted."],
    [allCredit(ctx(sample)), "For purchases you already planned.", "Rates come from your Card Benefits tab"],
    [allCredit(ctx(sample)), "Required payments come first; optional early payments are marked.", "MoneySpace never makes a payment. You pay in the issuer's app."],
    [allCredit(ctx(sample)), "The balance shown is what was owed when it was last updated, not the amount due.", "The ring is how much of the limit is in use."],
    [allCredit(ctx(sample)), "of your limits is in use.", "This uses the balances in your sheet, so it can differ from the report above."],
    [views.spending(ctx(sample, false, { spendTab: "transactions", tx: { type: "repayment" } })), "Paying a card settles spending that is already counted.", "When both sides are recorded, the bank withdrawal and the card credit are one payment, so these two figures are not added together."],
  ];
  for (const [html, first, rest] of split) {
    const at = html.indexOf(`${first}</p>${MORE}<p class="hint">`);
    assert.ok(at >= 0, `"${first}" is followed by More detail`);
    assert.ok(html.slice(at, html.indexOf("</details>", at)).includes(rest), `"${rest}" is kept`);
  }
});

test("Every More detail block sits directly after a hint and holds a hint", () => {
  const pages = [views.home(ctx(sample)), allSpending(ctx(sample)), views.accounts(ctx(sample)), allCredit(ctx(sample)), views.home(ctx()), allSpending(ctx()), allCredit(ctx())].join("");
  const blocks = pages.split(MORE);
  assert.ok(blocks.length > 4);
  for (let i = 1; i < blocks.length; i += 1) {
    assert.ok(blocks[i - 1].endsWith("</p>"), "follows a paragraph");
    assert.match(blocks[i], /^<p class="hint">[^]*?<\/p><\/details>/);
  }
});

test("The texts moved behind More detail are all still in the page sources", () => {
  const kept = {
    "src/ui/pages/home.mjs": ["These lines are not added together or to spending.", "not confirmed by a payment reference.", "Not counted as received until the refund appears in your transactions."],
    "src/ui/pages/spending.mjs": ["The expected date is an estimate, the same day of the month after the last charge.", "A pattern in the data, not a confirmed subscription, so no renewal date is given.", "Check with the merchant before relying on it.", "They are not spending and not waiting for review. The records are kept as written."],
    "src/ui/pages/credit.mjs": ["A merchant can sell more than one kind of thing, and rates can differ.", "Household cards are compared for rewards only", "Carrying a balance or paying interest does not."],
  };
  for (const [path, texts] of Object.entries(kept)) for (const text of texts) assert.ok(source(path).includes(text), text);
});

test("Cards section links carry a long and a short label under one accessible name", () => {
  const html = views.credit(ctx(sample));
  const labels = [["guide", "Use a card", "Use"], ["payments", "Payments", "Pay"], ["cards", "My cards", "Cards"], ["health", "Credit health", "Health"]];
  for (const [key, long, short] of labels) {
    assert.match(html, new RegExp(`<a href="#/credit/${key}"(?: aria-current="page")? aria-label="${long}"><span class="long">${long}</span><span class="short" aria-hidden="true">${short}</span></a>`));
  }
  const css = source("styles.css");
  assert.match(css, /\.credit-tabs \.short \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 400px\) \{\s*\.credit-tabs \.long \{ display: none; \}\s*\.credit-tabs \.short \{ display: inline; \}\s*\}/);
});
