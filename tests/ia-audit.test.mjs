// Checks for the information architecture audit: each thing has one place.
// Synthetic fixtures only: invented institutions, accounts and offers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TODAY, model } from "./fixtures.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const ctx = (m = model(), masked = false, ui = {}) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui, mode: "live", checkedAt: 0, standalone: false });
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// One panel of a page, from its heading to the end of its section.
const panelOf = (html, title) => {
  const at = html.indexOf(`<h2>${title}</h2>`);
  return at < 0 ? "" : html.slice(at, html.indexOf("</section>", at));
};
const OFFERS = ["Account", "Offer / benefit", "Reward", "Requirement", "Deadline / renewal", "Progress", "Status", "Notes", "Source", "Recorded"];
const BENEFITS = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Source URL", "Checked"];
const DEADLINES = ["Account", "Due date", "Statement USD", "Minimum USD", "Status", "Notes", "Pay/check by"];

test("Accounts keeps a card to its identity, balance and limit, and links to My cards", () => {
  const html = views.accounts(ctx());
  // Accounts are grouped by institution, so the card's row ends with its section.
  const red = html.slice(html.indexOf("<strong>Red Card</strong>"), html.indexOf("</section>", html.indexOf("<strong>Red Card</strong>")));
  assert.match(red, /Credit card/);
  assert.match(red, /\$400\.00/);
  assert.match(red, /Credit limit/);
  assert.match(red, /\$1,000\.00/);
  assert.match(red, /href="#\/credit\/cards"/);
  // Dates, rewards and offers of a card are on Cards, under My cards, only.
  assert.doesNotMatch(html, /Pay by|Official due date|Statement closes|Minimum payment|Best reward/);
  assert.doesNotMatch(html, /Restaurants and entertainment|Welcome bonus|Gift card/);
  // A bank account still shows its own offers and goals.
  assert.match(html, /Fees, offers and goals/);
  assert.match(html, /Monthly savings/);

  const cards = views.credit(ctx(model(), false, { creditTab: "cards" }));
  assert.match(cards, /Pay by/);
  assert.match(cards, /Restaurants and entertainment/);
  assert.match(cards, /Welcome bonus/);
});

test("Accounts shows no card balance or limit while amounts are hidden", () => {
  const html = views.accounts(ctx(model(), true));
  assert.doesNotMatch(html, /400\.00|1,000\.00|4,000\.00|2,000\.20/);
  assert.match(html, /href="#\/credit\/cards"/);
});

test("Home lists only benefits with a date or an action due, each card benefit linking to My cards", () => {
  const panel = panelOf(views.home(ctx()), "Don&#39;t miss your benefits") || panelOf(views.home(ctx()), "Don't miss your benefits");
  assert.match(panel, /Blue Card: Welcome bonus/, "an offer with a deadline is listed");
  assert.match(panel, /Red Card: Restaurants and entertainment ends/, "a reward rate about to end is listed");
  assert.doesNotMatch(panel, /New Bank Checking/, "an open offer with no deadline is left to its account");
  const links = [...panel.matchAll(/href="#\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length > 0 && links.length <= 3);
  assert.deepEqual([...new Set(links)], ["credit/cards"]);
});

test("Home keeps a bank fee that needs action and links it to Accounts, not to a card", () => {
  const offers = [OFFERS, ["Checking", "Monthly maintenance fee", "$10/month", "One posted transaction a month", "", "", "Not met, fee charged", "", "", ""]];
  const panel = panelOf(views.home(ctx(model({ offers, benefits: [BENEFITS] }))), "Don&#39;t miss your benefits") || panelOf(views.home(ctx(model({ offers, benefits: [BENEFITS] }))), "Don't miss your benefits");
  assert.match(panel, /Checking: avoid the maintenance fee/);
  assert.match(panel, /href="#\/accounts"/);
  assert.doesNotMatch(panel, /href="#\/credit/);
});

test("Home leaves the benefits panel out when nothing has a date or an action due", () => {
  const offers = [OFFERS, ["Blue Card", "Welcome bonus", "$200", "Spend $500", "", "", "In progress", "", "", ""], ["Savings", "Monthly savings", "", "Move $500 each month", "", "", "Personal goal", "", "", ""]];
  const benefits = [BENEFITS, ["Blue Card", "Groceries", 3, "%", "", "", "", "", "Verified", "", ""]];
  const html = views.home(ctx(model({ offers, benefits })));
  assert.doesNotMatch(html, /miss your benefits/);
  assert.doesNotMatch(html, /Welcome bonus/);
});

test("Home hides benefit details while amounts are hidden", () => {
  const html = views.home(ctx(model(), true));
  assert.match(html, /Blue Card: Welcome bonus/);
  assert.match(html, /Details hidden/);
  assert.doesNotMatch(html, /Spend \$500|400\.00|1,000\.00/);
});

test("The cards page has one name everywhere", () => {
  const app = source("app.mjs");
  assert.match(app, /credit: "Cards"/);
  assert.match(app, /\$\("tabbar"\)\.innerHTML = navLinks\(PAGES\)/, "the tab bar uses the same names as the sidebar");
  for (const path of ["app.mjs", "index.html", "src/ui/pages/home.mjs", "src/ui/pages/credit.mjs", "src/ui/pages/accounts.mjs", "src/ui/pages/settings.mjs", "src/ui/pages/shared.mjs"]) {
    assert.doesNotMatch(source(path), /Credit (&|&amp;|and) Bills/, path);
  }
  for (const page of [views.home(ctx()), views.accounts(ctx()), views.settings(ctx()), views.credit(ctx())]) assert.doesNotMatch(page, /Credit (&|&amp;|and) Bills/);
});

test("Home does not name a payment in the action list when Upcoming payments lists it", () => {
  const html = views.home(ctx());
  const upcoming = panelOf(html, "Upcoming payments"), actions = panelOf(html, "Actions and reminders");
  assert.match(upcoming, /Red Card/);
  assert.match(upcoming, /Blue Card/);
  assert.doesNotMatch(actions, /Check the Red Card statement by|Pay Red Card|Plan to pay/);
  assert.doesNotMatch(actions, /href="#\/credit\/payments"/);
  const tips = [...actions.matchAll(/<li class="insight/g)].length;
  assert.ok(tips > 0 && tips <= 3, "the other tips fill the list");
});

test("Home still names a payment step that Upcoming payments does not list", () => {
  const html = views.home(ctx(model({ deadlines: [DEADLINES] })));
  const upcoming = panelOf(html, "Upcoming payments"), actions = panelOf(html, "Actions and reminders");
  assert.match(upcoming, /No open payments recorded/);
  assert.match(actions, /Find the Red Card due date/);
  assert.match(actions, /href="#\/credit\/payments"/);
  assert.ok([...actions.matchAll(/<li class="insight/g)].length <= 3);
});

test("Home keeps a utilization tip once: with the optional payment step, or alone when a due payment is listed", () => {
  // Every due date settled: the first step is the optional early payment on
  // Red Card, so the utilization tip about Red Card is not repeated under it.
  const paid = [DEADLINES, ["Red Card", "2026-12-18", 0, 0, "Paid", "", ""], ["Blue Card", "2026-12-31", 0, 0, "Paid", "", ""], ["No Limit Card", "2026-12-28", 0, 0, "Paid", "", ""]];
  const settled = panelOf(views.home(ctx(model({ deadlines: paid }))), "Actions and reminders");
  assert.match(settled, /Optional early payment on Red Card/);
  assert.doesNotMatch(settled, /Red Card utilization is/, "only the payment step speaks of Red Card utilization");
  // A due payment listed in Upcoming payments is dropped from the list, and
  // nothing else is dropped with it.
  const open = panelOf(views.home(ctx()), "Actions and reminders");
  assert.doesNotMatch(open, /Optional early payment/);
  assert.match(open, /Red Card utilization is/, "the tip about the card is still shown");
});
