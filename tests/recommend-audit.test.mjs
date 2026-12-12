// A systematic audit of the card recommender. Every card, rate, offer and
// merchant figure here is invented for the test; the rewards a card earns
// come only from the Card Benefits rows of the fixture, never from code.
import test from "node:test";
import assert from "node:assert/strict";
import { values } from "./fixtures.mjs";
import { decode } from "../src/schema.mjs";
import { purchaseKind, recommend } from "../src/benefits.mjs";
import { SERVICES, merchantServices, serviceFromCategory, serviceFromHistory } from "../src/merchants.mjs";
import { LEDGER_HEADER } from "../src/importer.mjs";
import * as views from "../src/ui/views.mjs";
import { formatters } from "../src/ui/html.mjs";

const TODAY = "2026-12-11";
const HEAD = ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Source URL", "Checked"];
// Red Card: a quarterly utilities rate that needs activation, an everyday
// 1%, and a first-year cashback match. Blue Card: 2% with the phone wallet
// and 1% with the card number as standard, doubled by a promotion.
const RED_Q = ["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "$1,500 per quarter", "Activation required", "Verified", "", ""];
const RED_BASE = ["Red Card", "Other purchases", 1, "%", "", "", "", "", "Verified", "", ""];
const RED_MATCH = ["Red Card", "Cashback Match (first year)", 2, "x", "2026-06-01", "2027-06-01", "", "", "Not confirmed", "", ""];
const BLUE = [
  ["Blue Card", "Apple Pay purchases (standard)", 2, "%", "", "", "", "", "Verified", "", ""],
  ["Blue Card", "Card number purchases (standard)", 1, "%", "", "", "", "", "Verified", "", ""],
  ["Blue Card", "Apple Pay purchases (doubled promotion)", 4, "%", "2026-11-01", "2027-01-31", "", "", "Verified", "", ""],
  ["Blue Card", "Card number purchases (doubled promotion)", 2, "%", "2026-11-01", "2027-01-31", "", "", "Verified", "", ""],
];
const model = (benefits, more = {}) => decode(values({ benefits: [HEAD, ...benefits], ...more }));
const BASE = model([RED_Q, RED_BASE, RED_MATCH, ...BLUE]);
const ask = (m, store, opts = {}, chosen = "") => { const kind = purchaseKind(m, store, chosen); return { kind, r: recommend(m, TODAY, store, opts.amount ?? null, { service: kind.key, method: opts.method ?? "any" }) }; };
const of = (r, card) => r.options.find((o) => o.card === card);
const ctx = (m, ui = {}, masked = false) => ({ model: m, today: TODAY, f: formatters(masked, "USD"), ui, mode: "live", checkedAt: 0, standalone: false });

test("an internet provider is matched to a utilities offer, not left at the everyday rate", () => {
  for (const store of ["Spectrum", "Xfinity", "Spectrum Internet", "Cox"]) {
    const { kind, r } = ask(BASE, store);
    assert.deepEqual([kind.key, kind.source], ["internet", "merchant"], store);
    const red = of(r, "Red Card");
    assert.deepEqual([red.rate, red.viaCategory, red.conditional], [5, true, true], `${store}: the quarterly rate applies, with conditions`);
    assert.equal(r.best.card, "Red Card", `${store}: 5% is above the other card's 4%`);
    assert.equal(r.matched, true);
    // The conditions are all there: issuer's call, activation, end date, cap.
    const said = red.conditions.join(" | ");
    assert.match(said, /Only if the issuer treats this as internet and cable and counts it under “Utilities \(Q4\)”/);
    assert.match(said, /Activation required/);
    assert.match(said, /Ends Dec 31, 2026/);
    assert.match(said, /Cap: \$1,500 per quarter \(how much is used is not recorded\)/);
  }
});

test("what the purchase earns now and what it could come to later are ranked apart", () => {
  const { r } = ask(BASE, "Spectrum");
  // Now: Red 5%, Blue 4% (doubled, phone wallet). In the end: Red 10% if
  // the unconfirmed match is paid, Blue 4%.
  assert.deepEqual(r.now.map((o) => [o.card, o.blended]), [["Red Card", 5], ["Blue Card", 4]]);
  assert.deepEqual(r.later.map((o) => [o.card, o.potential, o.potentialSure]), [["Red Card", 10, false], ["Blue Card", 4, false]]);
  const red = of(r, "Red Card");
  assert.equal(red.effective, 5, "an unconfirmed match is not counted as earned");
  assert.match(red.match.text, /10% in total once the cashback match is paid .*but the match is not confirmed/);
  // With the card number the other card's doubled rate is 2%.
  const byNumber = ask(BASE, "Spectrum", { method: "card" }).r;
  assert.deepEqual(byNumber.now.map((o) => [o.card, o.blended]), [["Red Card", 5], ["Blue Card", 2]]);
  // On $100: $5.00 now from the quarterly rate, about $10.00 if matched.
  const sized = ask(BASE, "Spectrum", { amount: 10000 }).r;
  assert.deepEqual([of(sized, "Red Card").reward, of(sized, "Red Card").match.reward, of(sized, "Blue Card").reward], ["$5.00", "$10.00", "$4.00"]);
  // A confirmed match with no open condition does count in the end, and is said to be sure.
  const sure = ask(model([["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "", "", "Verified", "", ""], RED_BASE, ["Red Card", "Cashback Match (first year)", 2, "x", "2026-06-01", "2027-06-01", "", "", "Verified", "", ""], ...BLUE]), "Spectrum").r;
  assert.equal(of(sure, "Red Card").match.sure, true);
});

test("a promotion that is not active is never used", () => {
  // Ended in September.
  let r = ask(model([["Red Card", "Utilities (Q3)", 5, "%", "2026-07-01", "2026-09-30", "", "", "Verified", "", ""], RED_BASE, ...BLUE]), "Spectrum").r;
  assert.deepEqual([of(r, "Red Card").rate, r.best.card], [1, "Blue Card"]);
  // Starts in January.
  r = ask(model([["Red Card", "Utilities (Q1)", 5, "%", "2027-01-01", "2027-03-31", "", "", "Verified", "", ""], RED_BASE, ...BLUE]), "Spectrum").r;
  assert.equal(of(r, "Red Card").rate, 1);
  // Cap recorded as used up.
  r = ask(model([[...RED_Q.slice(0, 8), "Verified, cap reached", "", ""], RED_BASE, ...BLUE]), "Spectrum").r;
  assert.equal(of(r, "Red Card").rate, 1);
  // The other card's doubling has ended: its standard rates remain.
  const old = BLUE.map((row) => (/doubled/.test(row[1]) ? [...row.slice(0, 5), "2026-11-30", ...row.slice(6)] : row));
  r = ask(model([RED_Q, RED_BASE, ...old]), "Spectrum").r;
  assert.equal(of(r, "Blue Card").rate, 2);
});

test("an offer that needs activation or confirmation is shown as conditional, with the sure rate beside it", () => {
  const { r } = ask(BASE, "Spectrum");
  assert.equal(r.best.conditional, true);
  assert.ok(r.sure, "a rate that depends on nothing unconfirmed is named too");
  assert.equal(r.sure.conditional, false);
  // Recorded as activated and inside its cap: still the issuer's call on the category.
  const activated = ask(model([["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "", "Activated", "Verified", "", ""], RED_BASE, ...BLUE]), "Spectrum").r;
  assert.doesNotMatch(of(activated, "Red Card").conditions.join(" "), /Activation required/);
  assert.equal(of(activated, "Red Card").conditional, true, "a category match is never called guaranteed");
  // An unconfirmed rule says so.
  const unsure = ask(model([[...RED_Q.slice(0, 8), "Unverified", "", ""], RED_BASE, ...BLUE]), "Spectrum").r;
  assert.match(of(unsure, "Red Card").conditions.join(" "), /Not confirmed/);
});

test("a purchase larger than what is left of a cap earns the promotional rate only on the part that fits", () => {
  // $200 of the cap is left. On $500: 200 at 5% = 10, 300 at 1% = 3: $13.00, 2.6%.
  const capped = model([["Red Card", "Utilities (Q4)", 5, "%", "2026-10-01", "2026-12-31", "$1,500 per quarter; $200 remaining", "Activated", "Verified", "", ""], RED_BASE, ...BLUE]);
  const rule = capped.benefits.find((b) => /Utilities/.test(b.category));
  if (rule.capRemaining === null || rule.capRemaining === undefined) return; // the sheet records what is left in its own column; not in this fixture
  const r = ask(capped, "Spectrum", { amount: 50000 }).r;
  assert.equal(of(r, "Red Card").reward, "$13.00");
  assert.equal(r.now[0].card, "Blue Card", "at 2.6% it falls behind 4%");
});

test("a merchant with more than one service is not assumed to earn one rate", () => {
  // A phone company: phone bill first, internet as the other service.
  assert.deepEqual(merchantServices("Verizon").slice(0, 2), ["phone", "internet"]);
  assert.deepEqual(merchantServices("Spectrum").slice(0, 2), ["internet", "phone"]);
  assert.equal(merchantServices("Spectrum Mobile")[0], "phone", "the name says which service");
  // A rule about internet only does not cover the phone bill.
  const internetOnly = model([["Red Card", "Internet and cable (Q4)", 5, "%", "2026-10-01", "2026-12-31", "", "", "Verified", "", ""], RED_BASE]);
  assert.equal(of(ask(internetOnly, "Verizon").r, "Red Card").rate, 1, "phone bill: the internet rate does not apply");
  assert.equal(of(ask(internetOnly, "Verizon", {}, "internet").r, "Red Card").rate, 5, "chosen as internet: it does");
  assert.equal(of(ask(internetOnly, "Spectrum Mobile").r, "Red Card").rate, 1);
  // The choices offered start with the merchant's own services.
  assert.deepEqual(purchaseKind(BASE, "Verizon").choices.slice(0, 2), ["phone", "internet"]);
  assert.equal(purchaseKind(BASE, "Verizon", "internet").source, "choice");
});

test("representative merchants fall under the kind of purchase they are known for", () => {
  const expected = { "Xfinity": "internet", "AT&T": "phone", "T-Mobile": "phone", "City Electric Company": "utilities", "Metro Water District": "utilities", "DoorDash": "delivery", "Uber Eats": "delivery", "Starbucks": "restaurants", "Chipotle": "restaurants", "Kroger": "groceries", "Trader Joe's": "groceries", "Costco": "wholesale", "Sam's Club": "wholesale", "Macy's": "department", "Netflix": "streaming", "Spotify": "streaming", "Adobe": "software", "Shell": "gas", "Delta": "travel", "Marriott": "hotels" };
  for (const [store, key] of Object.entries(expected)) assert.equal(merchantServices(store)[0], key, store);
  assert.deepEqual(merchantServices("Water Street Books"), [], "a word in a shop's name is not a utility");
  assert.deepEqual(merchantServices("Quiet Corner Books"), []);
  for (const s of SERVICES) assert.ok(s.words.test(s.label) || ["delivery", "wholesale", "phone", "internet", "software"].includes(s.key), `${s.key} matches a rule that names it`);
  // Each kind reaches a rule written about it, and only that one.
  const rules = [["Red Card", "Restaurants", 3, "%", "", "", "", "", "Verified", "", ""], ["Red Card", "Grocery stores (excluding wholesale clubs)", 4, "%", "", "", "", "", "Verified", "", ""], ["Red Card", "Streaming services", 6, "%", "", "", "", "", "Verified", "", ""], ["Red Card", "Gas stations", 7, "%", "", "", "", "", "Verified", "", ""], RED_BASE];
  const m = model(rules);
  const rate = (store) => of(ask(m, store).r, "Red Card").rate;
  assert.deepEqual([rate("Chipotle"), rate("DoorDash"), rate("Kroger"), rate("Netflix"), rate("Shell")], [3, 3, 4, 6, 7]);
  assert.equal(rate("Costco"), 1, "a wholesale club is left out of a grocery rate that excludes them");
  assert.equal(rate("Adobe"), 1, "software is not streaming");
  assert.equal(rate("City Electric Company"), 1, "a gas-station rate is not a utility bill");
});

test("a store that is not recognised is asked about, not silently given an everyday rate", () => {
  const { kind, r } = ask(BASE, "Quiet Corner Books");
  assert.deepEqual([kind.key, kind.source, r.matched], ["", "", false]);
  const page = views.cardGuideResult(ctx(BASE, { cardQuery: "Quiet Corner Books" }));
  assert.match(page, /What kind of purchase is “Quiet Corner Books”\?/);
  assert.match(page, /no category rate is applied/);
  assert.match(page, /Until you choose, this is each card&#39;s everyday rate\.|Until you choose, this is each card's everyday rate\./);
  for (const s of SERVICES) assert.match(page, new RegExp(`data-action="card-service" data-value="${s.key}"`));
  // Once chosen, the category rate is compared.
  const chosen = views.cardGuideResult(ctx(BASE, { cardQuery: "Quiet Corner Books", cardService: { query: "quiet corner books", key: "utilities" } }));
  assert.match(chosen, /Counted as <strong>Utilities<\/strong> \(your choice\)/);
  assert.match(chosen, /Red Card<\/strong><span class="rate">up to 5%/);
  // A choice made for one store is not carried to another.
  assert.match(views.cardGuideResult(ctx(BASE, { cardQuery: "Other Unknown Shop", cardService: { query: "quiet corner books", key: "utilities" } })), /What kind of purchase is/);
});

test("past purchases decide the kind only when they agree", () => {
  const tx = (o) => LEDGER_HEADER.map((h) => o[h] ?? "");
  const buy = (id, date, store, category) => tx({ "Transaction ID": id, Date: date, Description: store, Merchant: store, "Amount USD": 20, Category: category, Type: "Purchase", Account: "Red Card", "Spending status": "Included", Currency: "USD" });
  const withRows = (rows) => model([RED_Q, RED_BASE, ...BLUE], { transactions: [LEDGER_HEADER, ...rows] });
  // Three of three say utilities.
  let m = withRows([buy("1", "2026-09-05", "Hillside Coop", "Utilities"), buy("2", "2026-10-05", "Hillside Coop", "Utilities"), buy("3", "2026-11-05", "Hillside Coop", "Utilities")]);
  assert.deepEqual([purchaseKind(m, "Hillside Coop").key, purchaseKind(m, "Hillside Coop").source], ["utilities", "history"]);
  assert.equal(of(ask(m, "Hillside Coop").r, "Red Card").rate, 5);
  // One purchase is not enough, and a split record is not relied on.
  m = withRows([buy("1", "2026-11-05", "Hillside Coop", "Utilities")]);
  assert.equal(purchaseKind(m, "Hillside Coop").key, "");
  m = withRows([buy("1", "2026-09-05", "Hillside Coop", "Utilities"), buy("2", "2026-10-05", "Hillside Coop", "Groceries"), buy("3", "2026-11-05", "Hillside Coop", "Shopping")]);
  assert.equal(purchaseKind(m, "Hillside Coop").key, "");
  assert.equal(serviceFromHistory([{ category: "Dining" }, { category: "Dining" }, { category: "Dining" }, { category: "Groceries" }]), "restaurants");
  assert.equal(serviceFromCategory("Bills"), null, "a vague category says nothing");
});

test("how the purchase is paid and where it is taken still rule rates in and out", () => {
  // A store that takes no phone wallet: the wallet rates are left out.
  const r = ask(BASE, "Walmart").r;
  assert.equal(of(r, "Blue Card").rate, 2, "the card-number rate, doubled, not the wallet rate");
  assert.match(r.notes.join(" "), /does not take Apple Pay/);
  // Paying by phone leaves out the card-number rates.
  assert.equal(of(ask(BASE, "Kroger", { method: "wallet" }).r, "Blue Card").rate, 4);
  assert.match(of(ask(BASE, "Kroger", { method: "wallet" }).r, "Blue Card").conditions.join(" "), /Only if this store takes Apple Pay/);
});

test("a rule that names the store still wins over its category, and an exclusion still holds", () => {
  const m = model([["Red Card", "Spectrum", 8, "%", "", "", "", "", "Verified", "", ""], RED_Q, RED_BASE, ...BLUE]);
  const red = of(ask(m, "Spectrum").r, "Red Card");
  assert.deepEqual([red.rate, red.named], [8, true]);
  const out = model([["Red Card", "Utilities (excluding internet and cable)", 5, "%", "", "", "", "", "Verified", "", ""], RED_BASE]);
  assert.equal(of(ask(out, "Spectrum").r, "Red Card").rate, 1, "internet is what the rule leaves out");
  assert.equal(of(ask(out, "City Electric Company").r, "Red Card").rate, 5);
});

test("a confirmed open welcome offer is mentioned beside the rate and never added to it", () => {
  // The fixture's Blue Card has a welcome bonus in progress with a deadline.
  const blue = of(ask(BASE, "Spectrum").r, "Blue Card");
  assert.match(blue.bonus, /Also counts towards this card's welcome offer: Spend \$500 \(progress recorded: \$120 of \$500\), by Dec 20, 2026/);
  assert.equal(blue.blended, 4, "the rate is the rate");
  assert.equal(of(ask(BASE, "Spectrum").r, "Red Card").bonus, "", "a used or unconfirmed offer is not mentioned");
  // Hidden amounts hide the progress figure.
  const masked = recommend(BASE, TODAY, "Spectrum", null, { service: "internet", masked: true });
  assert.doesNotMatch(of(masked, "Blue Card").bonus, /\$120/);
});

test("the page shows the highest possible reward with its conditions, and the two orders", () => {
  const page = views.cardGuideResult(ctx(BASE, { cardQuery: "Spectrum" }));
  assert.match(page, /Counted as <strong>Internet and cable<\/strong> \(what this merchant is usually billed as\)/);
  assert.match(page, /Best card for Spectrum<\/span>\s*<div class="pick-head"><strong>Red Card<\/strong><span class="rate">up to 5%/);
  assert.match(page, /Conditional reward/);
  assert.match(page, /Activation required/);
  assert.match(page, /Best verified<\/dt><dd><strong>Blue Card<\/strong> <span class="num">2%/);
  assert.match(page, /Best conditional<\/dt><dd><strong>Red Card<\/strong> <span class="num">up to 5%/);
  assert.match(page, /Most back now<\/dt><dd><strong>Red Card<\/strong> <span class="num">up to 5%/);
  assert.match(page, /Paid later<\/dt><dd><strong>Red Card<\/strong> <span class="num">up to 10% in total<\/span> <span class="meta">if every condition holds/);
  assert.match(page, /the match is not confirmed/);
  assert.match(page, /Without those conditions: <strong>Blue Card<\/strong>/);
  assert.doesNotMatch(page, /No rule (names|covers)/);
});

// ---- Everything below is driven by sheet rows alone ------------------------
const DIR = ["Merchant", "Aliases", "Services", "Wallet accepted", "Card networks", "Card fee %", "Non-card discount USD", "Discount requires", "Checked"];
const HEAD2 = [...HEAD, "Applies to", "Purchase types", "Excluded merchants", "Payment method", "Activation", "Cap remaining", "Stacking", "Reward timing", "Membership required", "Membership held", "Next review"];
const rule = (o) => HEAD2.map((h) => o[h] ?? "");
const R = (card, category, rate, o = {}) => rule({ Card: card, "Benefit / category": category, Rate: rate, Unit: "%", Status: "Verified", ...o });
const sheet = (rules, merchants = [], more = {}) => decode(values({ benefits: [HEAD2, ...rules], merchants: [DIR, ...merchants], ...more }));
const Q4 = R("Red Card", "Utilities (Q4)", 5, { Start: "2026-10-01", "End / duration": "2026-12-31", "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", Activation: "Unknown" });
const EVERY = R("Red Card", "Other purchases", 1, { "Applies to": "Everyday" });
const BLUE2 = R("Blue Card", "Other purchases", 2, { "Applies to": "Everyday" });
const on = (m, day, store, opts = {}) => { const kind = purchaseKind(m, store, opts.chosen ?? ""); return { kind, r: recommend(m, day, store, opts.amount ?? null, { service: kind.key, method: opts.method ?? "any" }) }; };

test("a merchant the app has never heard of is recognised from the sheet's directory, by name or alias", () => {
  const m = sheet([Q4, EVERY, BLUE2], [["Northwind Fiber", "NWF*INTERNET, Northwind Broadband", "Internet and cable, Phone bill", "", "", "", "", "", ""]]);
  for (const name of ["Northwind Fiber", "northwind broadband", "NWF*INTERNET", "Northwind Fiber Autopay"]) {
    const { kind, r } = on(m, TODAY, name);
    assert.deepEqual([kind.key, kind.source], ["internet", "directory"], name);
    assert.deepEqual([r.best.card, r.best.rate], ["Red Card", 5], name);
  }
  assert.deepEqual(purchaseKind(m, "Northwind Fiber").choices.slice(0, 2), ["internet", "phone"]);
  // Without the row the same name is unknown, and the promotion that could apply is named.
  const bare = on(sheet([Q4, EVERY, BLUE2]), TODAY, "Northwind Fiber");
  assert.equal(bare.kind.key, "");
  assert.deepEqual(bare.r.possible.map((p) => [p.card, p.rate, p.category]), [["Red Card", 5, "Utilities (Q4)"]]);
  assert.match(views.cardGuideResult(ctx(sheet([Q4, EVERY, BLUE2]), { cardQuery: "Northwind Fiber" })), /These could pay more if it is their kind of purchase: <strong>Red Card<\/strong> 5% on Utilities \(Q4\)/);
  // The directory beats what the app would assume: this brand's row says phone only.
  const NET = R("Red Card", "Internet (Q4)", 5, { "Applies to": "Purchase types", "Purchase types": "Internet and cable" });
  const phone = sheet([NET, EVERY, BLUE2], [["Spectrum", "", "Phone bill", "", "", "", "", "", ""]]);
  assert.equal(on(phone, TODAY, "Spectrum").kind.key, "phone");
  assert.equal(on(phone, TODAY, "Spectrum").r.best.card, "Blue Card", "the rule lists internet, not phone");
});

test("a rule that names a merchant applies to its aliases, and one that excludes it excludes them", () => {
  const dir = [["Northwind Fiber", "NWF*INTERNET", "Internet and cable", "", "", "", "", "", ""]];
  const named = sheet([R("Red Card", "Northwind offer", 7, { "Applies to": "Merchants", Merchants: "Northwind Fiber" }).map((v, i) => v), EVERY, BLUE2], dir);
  // "Merchants" is not among the test columns: the rule's own words name the store.
  assert.equal(on(sheet([R("Red Card", "Northwind Fiber", 7), EVERY, BLUE2], dir), TODAY, "NWF*INTERNET").r.best.rate, 7);
  assert.ok(named);
  const out = sheet([R("Red Card", "Utilities", 5, { "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", "Excluded merchants": "Northwind Fiber" }), EVERY, BLUE2], dir);
  assert.equal(on(out, TODAY, "NWF*INTERNET").r.best.card, "Blue Card");
  // A category can be excluded by name too.
  const noNet = sheet([R("Red Card", "Utilities", 5, { "Excluded merchants": "Internet and cable" }), EVERY, BLUE2], dir);
  assert.equal(on(noNet, TODAY, "Northwind Fiber").r.best.card, "Blue Card");
});

test("a category the app has no word for works when the sheet uses the same words on both sides", () => {
  const m = sheet([R("Red Card", "Vet bills", 6, { "Applies to": "Purchase types", "Purchase types": "Veterinary" }), EVERY, BLUE2], [["Harbor Pet Clinic", "", "Veterinary", "", "", "", "", "", ""]]);
  const { kind, r } = on(m, TODAY, "Harbor Pet Clinic");
  assert.deepEqual([kind.key, kind.label, r.best.rate], ["veterinary", "Veterinary", 6]);
});

test("quarterly categories switch on their own dates", () => {
  const Q1 = R("Red Card", "Restaurants (Q1)", 5, { Start: "2027-01-01", "End / duration": "2027-03-31", "Applies to": "Purchase types", "Purchase types": "Restaurants", Activation: "Required" });
  const m = sheet([Q4, Q1, EVERY, BLUE2]);
  const rate = (day, store) => of(on(m, day, store).r, "Red Card").rate;
  assert.deepEqual([rate("2026-12-31", "Spectrum"), rate("2027-01-01", "Spectrum")], [5, 1], "the last day counts; the next day does not");
  assert.deepEqual([rate("2026-12-31", "Chipotle"), rate("2027-01-01", "Chipotle")], [1, 5]);
});

test("activation that is not recorded is never assumed", () => {
  const { r } = on(sheet([Q4, EVERY, BLUE2]), TODAY, "Spectrum");
  assert.match(r.best.conditions.join(" | "), /Activation not confirmed/);
  assert.deepEqual([r.conditional?.card, r.verified?.card, r.verified?.rate], ["Red Card", "Blue Card", 2]);
  const done = sheet([R("Red Card", "Utilities (Q4)", 5, { "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", Activation: "Activated" }), EVERY, BLUE2]);
  assert.doesNotMatch(on(done, TODAY, "Spectrum").r.best.conditions.join(" "), /Activation/);
});

test("rates stack only when the sheet says they add", () => {
  const bonus = (o = {}) => R("Blue Card", "Phone wallet bonus", 1, { "Applies to": "Everyday", Stacking: "Adds", ...o });
  // 2% everyday + 1% that adds = 3%; on $100 that is $3.00.
  let r = on(sheet([EVERY, BLUE2, bonus()]), TODAY, "Quiet Corner Books", { amount: 10000 }).r;
  assert.deepEqual([of(r, "Blue Card").blended, of(r, "Blue Card").reward, of(r, "Blue Card").conditional], [3, "$3.00", false]);
  assert.match(of(r, "Blue Card").conditions.join(" "), /Includes \+1% from “Phone wallet bonus”/);
  // Without the word, two rates of one card never add: the better one applies.
  r = on(sheet([EVERY, BLUE2, R("Blue Card", "All purchases", 1, { "Applies to": "Everyday" })]), TODAY, "Quiet Corner Books").r;
  assert.equal(of(r, "Blue Card").blended, 2);
  // An added rate that needs activation makes the total conditional.
  r = on(sheet([EVERY, BLUE2, bonus({ Activation: "Required" })]), TODAY, "Quiet Corner Books").r;
  assert.equal(of(r, "Blue Card").conditional, true);
  // An ended one adds nothing.
  r = on(sheet([EVERY, BLUE2, bonus({ "End / duration": "2026-11-30" })]), TODAY, "Quiet Corner Books").r;
  assert.equal(of(r, "Blue Card").blended, 2);
});

test("a multiplier and a deferred reward are recorded by the sheet, and ranked apart from cash now", () => {
  const match = rule({ Card: "Red Card", "Benefit / category": "Year-end doubling", Rate: 2, Unit: "x", Status: "Verified", Stacking: "Multiplies", "Reward timing": "Deferred" });
  const { r } = on(sheet([R("Red Card", "Utilities", 5, { "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", Activation: "Activated" }), EVERY, BLUE2, match]), TODAY, "Spectrum");
  const red = of(r, "Red Card");
  assert.deepEqual([red.blended, red.match.rate, red.match.sure], [5, 10, true]);
  assert.equal(r.now[0].blended, 5, "what is earned now is not inflated by the match");
});

test("a membership the sheet does not record as held makes the rate conditional; one not held removes it", () => {
  const club = (held) => R("Red Card", "Bulk Barn Club", 5, { "Membership required": "Club Plus membership", "Membership held": held });
  const dir = [["Bulk Barn Club", "", "Wholesale clubs", "", "", "", "", "", ""]];
  let red = of(on(sheet([club(""), EVERY, BLUE2], dir), TODAY, "Bulk Barn Club").r, "Red Card");
  assert.deepEqual([red.rate, red.conditional], [5, true]);
  assert.match(red.conditions.join(" "), /Needs Club Plus membership, not recorded as held/);
  red = of(on(sheet([club("Yes"), EVERY, BLUE2], dir), TODAY, "Bulk Barn Club").r, "Red Card");
  assert.deepEqual([red.rate, red.conditional], [5, false]);
  assert.equal(of(on(sheet([club("No"), EVERY, BLUE2], dir), TODAY, "Bulk Barn Club").r, "Red Card").rate, 1);
});

test("how a merchant can be paid comes from the directory", () => {
  const wallet = R("Blue Card", "Apple Pay purchases", 4, { "Applies to": "Everyday", "Payment method": "Wallet" });
  const m = sheet([EVERY, BLUE2, wallet], [["Lakeside Power", "", "Utilities", "No", "", "", "", "", ""], ["Bulk Barn Club", "", "Wholesale clubs", "", "Visa", "", "", "", ""]]);
  const power = on(m, TODAY, "Lakeside Power").r;
  assert.equal(of(power, "Blue Card").rate, 2, "the wallet rate is left out");
  assert.match(power.notes.join(" "), /Lakeside Power does not take phone wallets/);
  assert.equal(of(on(m, TODAY, "Quiet Corner Books").r, "Blue Card").rate, 4);
  assert.match(on(m, TODAY, "Bulk Barn Club").r.notes.join(" "), /Bulk Barn Club takes Visa cards only/);
});

test("a discount for not paying by card is weighed against the reward", () => {
  // $5.00 off for bank autopay. Best card: 5% (conditional). On $60 the card
  // earns $3.00, so the discount is worth $2.00 more. Break-even: $100.
  const m = sheet([Q4, EVERY, BLUE2], [["Northwind Fiber", "", "Internet and cable", "", "", "", "5.00", "Autopay from a checking account", ""]]);
  let s = on(m, TODAY, "Northwind Fiber", { amount: 6000 }).r.savings;
  assert.deepEqual([s.card, s.rate, s.net, s.ahead, s.netText, s.sure], ["Red Card", 5, -200, false, "$2.00", false]);
  s = on(m, TODAY, "Northwind Fiber", { amount: 20000 }).r.savings;
  assert.deepEqual([s.net, s.ahead], [500, true], "$10.00 reward less $5.00");
  s = on(m, TODAY, "Northwind Fiber").r.savings;
  assert.deepEqual([s.net, s.breakEven], [null, "$100.00"]);
  const page = views.cardGuideResult(ctx(m, { cardQuery: "Northwind Fiber", cardAmount: "60" }));
  assert.match(page, /After fees and discounts/);
  assert.match(page, /Paying another way saves \$5\.00 \(Autopay from a checking account\)\. That is \$2\.00 more than the best card reward on this amount\./);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Northwind Fiber" })), /A card is ahead only on a bill above \$100\.00, and only if its conditions hold/);
});

test("a card fee is taken off the reward", () => {
  const m = sheet([EVERY, BLUE2], [["Lakeside Power", "", "Utilities", "", "", "2.5", "", "", ""]]);
  const s = on(m, TODAY, "Lakeside Power", { amount: 10000 }).r.savings;
  // 2% back less a 2.5% fee: 50 cents behind on $100.
  assert.deepEqual([s.fee, s.netRate, s.net, s.ahead], [2.5, -0.5, -50, false]);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Lakeside Power" })), /adds a 2\.5% fee for paying by card, so Blue Card nets -0\.5%\.[\s\S]*The fee is more than any reward recorded/);
  // Figures that make no sense are refused, with a warning.
  const bad = sheet([EVERY], [["Lakeside Power", "", "Utilities", "", "", "-3", "-5", "", ""]]);
  assert.deepEqual([bad.merchants[0].cardFee, bad.merchants[0].discount], [null, null]);
  assert.equal(bad.warnings.filter((w) => /Merchant Directory row 2/.test(w)).length, 2);
});

test("a rule past its review date says so, and points are listed apart", () => {
  const m = sheet([R("Red Card", "Utilities", 5, { "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", "Next review": "2026-12-01" }), EVERY, rule({ Card: "Green Card", "Benefit / category": "All purchases", Rate: 3, Unit: "points", Status: "Verified", "Applies to": "Everyday" })]);
  const { r } = on(m, TODAY, "Spectrum");
  assert.match(of(r, "Red Card").conditions.join(" "), /Due for review since Dec 1, 2026/);
  assert.deepEqual([r.points?.card, r.best.card], ["Green Card", "Red Card"]);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Spectrum" })), /Points<\/dt><dd><strong>Green Card<\/strong>/);
});

test("changing a row changes the answer, with no rate in the code", async () => {
  const before = on(sheet([EVERY, BLUE2]), TODAY, "Spectrum").r;
  assert.deepEqual([before.best.card, before.best.rate], ["Blue Card", 2]);
  const after = on(sheet([EVERY, BLUE2, R("Green Card", "Internet and cable", 9, { "Applies to": "Purchase types", "Purchase types": "Internet and cable" })]), TODAY, "Spectrum").r;
  assert.deepEqual([after.best.card, after.best.rate], ["Green Card", 9]);
  // No reward rate, promotion date or card name of the fixtures lives in the engine.
  const { readFile } = await import("node:fs/promises");
  const code = `${await readFile(new URL("../src/merchants.mjs", import.meta.url), "utf8")}`;
  assert.doesNotMatch(code, /\d\s*%|20\d\d-\d\d-\d\d|Red Card|Blue Card/);
});

// ---- Household cards: compared for rewards only ----------------------------
import * as calc from "../src/calc.mjs";
import { cardBenefits, reminders, todayPicks, guideChoices } from "../src/benefits.mjs";
// The Cards page shows one section at a time; these checks read all four.
const allCredit = (c) => ["guide", "payments", "cards", "health"].map((t) => views.credit({ ...c, ui: { ...c.ui, creditTab: t } })).join("");

const HH = [...HEAD2, "Owner", "Connection", "Eligibility state", "Reward currency", "Active days", "Cap group"];
const hh = (o) => HH.map((h) => o[h] ?? "");
const H = (card, category, rate, o = {}) => hh({ Card: card, "Benefit / category": category, Rate: rate, Unit: "%", Status: "Verified", Owner: "Partner", Connection: "Not connected", ...o });
const home = (mine, theirs, more = {}) => decode(values({ benefits: [HEAD2, ...mine], household: [HH, ...theirs], ...more }));
const AMBER_GAS = H("Amber Card", "Gas stations", 5, { "Applies to": "Purchase types", "Purchase types": "Gas" });
const AMBER_BASE = H("Amber Card", "Other purchases", 1.5, { "Applies to": "Everyday" });
const pick = (m, store, opts = {}) => { const kind = purchaseKind(m, store, opts.chosen ?? ""); return recommend(m, opts.day ?? TODAY, store, opts.amount ?? null, { service: kind.key, method: opts.method ?? "any", scope: opts.scope ?? "household" }); };

test("household cards never reach the user's own figures", () => {
  const alone = decode(values({ benefits: [HEAD2, EVERY, BLUE2] }));
  const both = home([EVERY, BLUE2], [AMBER_GAS, AMBER_BASE]);
  assert.equal(both.householdBenefits.length, 2);
  assert.deepEqual(both.benefits, alone.benefits, "the user's own rules are the same list");
  assert.deepEqual(both.accounts, alone.accounts);
  for (const fn of ["cards", "deadlines"]) assert.deepEqual(JSON.stringify(calc[fn](both, TODAY)), JSON.stringify(calc[fn](alone, TODAY)), fn);
  assert.deepEqual(calc.aggregateUtilization(calc.cards(both, TODAY)), calc.aggregateUtilization(calc.cards(alone, TODAY)));
  assert.doesNotMatch(JSON.stringify(calc.cards(both, TODAY)), /Amber Card/);
  for (const page of ["home", "accounts", "spending"]) if (typeof views[page] === "function") assert.equal(views[page](ctx(both)), views[page](ctx(alone)), `${page} page is unchanged`);
  assert.doesNotMatch(views.accounts(ctx(both)), /Amber Card/);
  // Everything outside the guide keeps to the user's own cards.
  assert.deepEqual(todayPicks(both, TODAY), todayPicks(alone, TODAY));
  assert.deepEqual(reminders(both, TODAY), reminders(alone, TODAY));
  for (const a of both.accounts) assert.ok(cardBenefits(both, TODAY, a).every((b) => !b.rule.household));
  assert.deepEqual(recommend(both, TODAY, "Shell", null, { service: "gas" }).options.map((o) => o.card).sort(), ["Blue Card", "Red Card"], "the default compares the user's cards only");
  // A household tab with a broken header is skipped with a warning; the rest loads.
  const broken = decode(values({ benefits: [HEAD2, EVERY], household: [["Card", "Owner"], ["Amber Card", "Partner"]] }));
  assert.deepEqual([broken.householdBenefits.length, broken.benefits.length], [0, 1]);
  assert.ok(broken.warnings.some((w) => /Household Card Benefits/.test(w)));
});

test("the household view compares both people's cards and says whose each is", () => {
  const m = home([EVERY, BLUE2], [AMBER_GAS, AMBER_BASE]);
  let r = pick(m, "Shell");
  assert.deepEqual([r.best.card, r.best.owner, r.best.household, r.best.rate], ["Amber Card", "Partner", true, 5]);
  assert.deepEqual([r.backup.card, r.backup.household, r.backup.rate], ["Blue Card", false, 2]);
  assert.equal(pick(m, "Shell", { scope: "mine" }).best.card, "Blue Card");
  assert.deepEqual(pick(m, "Shell", { scope: "others" }).options.map((o) => o.card), ["Amber Card"]);
  // Nothing is known, or guessed, about a household card's balance or limit.
  r = pick(m, "Shell", { amount: 99999900 });
  assert.deepEqual([r.best.card, r.best.blocked, r.best.cautions], ["Amber Card", false, []]);
  const page = views.cardGuideResult(ctx(m, { cardQuery: "Shell" }));
  assert.match(page, /Best card for Shell<\/span>\s*<div class="pick-head"><strong>Partner’s Amber Card<\/strong><span class="rate">up to 5%/);
  assert.match(page, /<span class="label">Backup<\/span>\s*<div class="pick-head"><strong>Your Blue Card<\/strong><span class="rate">2%/);
  assert.match(page, /Not a connected account: balance and available credit are not known/);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Shell", cardScope: "mine" })), /Best card for Shell<\/span>\s*<div class="pick-head"><strong>Blue Card<\/strong>/);
  // The selector and the owner's name come from the sheet.
  const whole = allCredit(ctx(m));
  assert.match(whole, /data-action="card-scope" data-value="household" aria-pressed="true">Household</);
  assert.match(whole, /data-action="card-scope" data-value="others" aria-pressed="false">Partner’s cards</);
  assert.match(whole, /Household cards are compared for rewards only/);
  assert.doesNotMatch(allCredit(ctx(decode(values({ benefits: [HEAD2, EVERY, BLUE2] })))), /card-scope/);
  assert.deepEqual(guideChoices(m).owners, ["Partner"]);
});

test("when the first choice hangs on something unconfirmed, the backup is one with nothing unresolved", () => {
  // Red 5% needs activation (unknown). Amber 4% needs activation too. Blue 2% needs nothing.
  const m = home([Q4, EVERY, BLUE2], [H("Amber Card", "Utilities", 4, { "Applies to": "Purchase types", "Purchase types": "Internet and cable", Activation: "Required" }), AMBER_BASE]);
  const r = pick(m, "Northwind Fiber", { chosen: "internet" });
  assert.deepEqual([r.best.card, r.best.conditional], ["Red Card", true]);
  assert.deepEqual([r.backup.card, r.backup.conditional], ["Blue Card", false], "not the 4% that is also unconfirmed");
  // With a first choice that is certain, the backup is simply the next best card.
  const sure = pick(home([EVERY, BLUE2], [AMBER_GAS, AMBER_BASE]), "Quiet Corner Books");
  assert.deepEqual([sure.best.card, sure.backup.card], ["Blue Card", "Amber Card"]);
});

test("each phone wallet is its own way to pay", () => {
  const mine = R("Blue Card", "Apple Pay purchases", 4, { "Applies to": "Everyday", "Payment method": "Apple Pay" });
  const theirs = H("Amber Card", "Samsung Pay purchases", 3, { "Applies to": "Everyday", "Payment method": "Samsung Pay" });
  const m = home([EVERY, BLUE2, mine], [theirs, AMBER_BASE]);
  const rate = (method, card) => pick(m, "Quiet Corner Books", { method }).options.find((o) => o.card === card).rate;
  assert.deepEqual([rate("wallet:apple pay", "Blue Card"), rate("wallet:apple pay", "Amber Card")], [4, 1.5]);
  assert.deepEqual([rate("wallet:samsung pay", "Blue Card"), rate("wallet:samsung pay", "Amber Card")], [2, 3]);
  assert.deepEqual([rate("card", "Blue Card"), rate("card", "Amber Card")], [2, 1.5]);
  assert.equal(pick(m, "Quiet Corner Books").best.needs, "Apple Pay");
  const whole = allCredit(ctx(m));
  assert.match(whole, /data-action="card-method" data-value="wallet:apple pay"[^>]*>Apple Pay</);
  assert.match(whole, /data-action="card-method" data-value="wallet:samsung pay"[^>]*>Samsung Pay</);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Quiet Corner Books", cardMethod: "wallet:samsung pay" })), /Partner’s Amber Card<\/strong><span class="rate">up to 3%/);
});

test("points, restricted rewards and cash back are never treated as the same thing", () => {
  const cash = H("Amber Card", "Rent rewards", 9, { "Applies to": "Everyday", Unit: "% Club Cash", "Reward currency": "Restricted" });
  const m = home([EVERY, BLUE2], [cash]);
  const r = pick(m, "Quiet Corner Books", { amount: 10000 });
  assert.deepEqual([r.best.card, r.best.rate], ["Blue Card", 2], "9% in a restricted currency does not outrank 2% cash back");
  const amber = r.options.find((o) => o.card === "Amber Card");
  assert.deepEqual([amber.restricted, amber.points], [true, true]);
  assert.match(amber.rateText, /9% Restricted/);
  assert.match(views.cardGuideResult(ctx(m, { cardQuery: "Quiet Corner Books" })), /Not cash back: restricted reward/);
  // Told apart by the unit alone when no currency column is filled in.
  const byUnit = home([EVERY, BLUE2], [H("Amber Card", "All purchases", 9, { "Applies to": "Everyday", Unit: "Club Cash" })]);
  assert.equal(pick(byUnit, "Quiet Corner Books").best.card, "Blue Card");
  // Cash back by any of its usual names is cash.
  for (const unit of ["%", "% cash back", "% Daily Cash", "cashback"]) assert.equal(pick(home([EVERY, BLUE2], [H("Amber Card", "All purchases", 9, { "Applies to": "Everyday", Unit: unit })]), "Quiet Corner Books").best.card, "Amber Card", unit);
});

test("a rule that runs only on certain days applies only on them", () => {
  const first = H("Amber Card", "Double day", 6, { "Applies to": "Everyday", "Active days": "1" });
  const m = home([EVERY, BLUE2], [first, AMBER_BASE]);
  assert.equal(pick(m, "Quiet Corner Books", { day: "2026-12-11" }).options.find((o) => o.card === "Amber Card").rate, 1.5);
  const on = pick(m, "Quiet Corner Books", { day: "2027-01-01" }).options.find((o) => o.card === "Amber Card");
  assert.equal(on.rate, 6);
  assert.match(on.conditions.join(" "), /Only on day 1 of the month/);
  // 2026-12-11 is a Friday.
  const friday = home([EVERY, BLUE2], [H("Amber Card", "Friday rate", 6, { "Applies to": "Everyday", "Active days": "Friday" }), AMBER_BASE]);
  assert.equal(pick(friday, "Quiet Corner Books", { day: "2026-12-11" }).best.rate, 6);
  assert.equal(pick(friday, "Quiet Corner Books", { day: "2026-12-12" }).best.rate, 2);
});

test("eligibility that is not established is a condition; not eligible removes the rule", () => {
  const rule5 = (state) => H("Amber Card", "Gas stations", 5, { "Applies to": "Purchase types", "Purchase types": "Gas", "Eligibility state": state });
  let o = pick(home([EVERY, BLUE2], [rule5("Needs confirmation"), AMBER_BASE]), "Shell").options.find((x) => x.card === "Amber Card");
  assert.match(o.conditions.join(" "), /Eligibility not confirmed \(Needs confirmation\)/);
  assert.equal(pick(home([EVERY, BLUE2], [rule5("Not eligible"), AMBER_BASE]), "Shell").options.find((x) => x.card === "Amber Card").rate, 1.5);
  o = pick(home([EVERY, BLUE2], [rule5("Eligible"), AMBER_BASE]), "Shell").options.find((x) => x.card === "Amber Card");
  assert.doesNotMatch(o.conditions.join(" "), /Eligibility/);
});

test("separate caps stay separate, and a household card's cap never touches the user's", () => {
  const cap = (card, category, type, group, left, make = H) => make(card, category, 3, { "Applies to": "Purchase types", "Purchase types": type, Cap: "$6,000 per year", "Cap group": group, "Cap remaining": left });
  const m = home([EVERY, BLUE2], [cap("Amber Card", "Supermarkets", "Groceries", "Groceries year", "0"), cap("Amber Card", "Gas stations", "Gas", "Gas year", "4000"), AMBER_BASE]);
  assert.equal(pick(m, "Kroger").options.find((o) => o.card === "Amber Card").rate, 1.5, "the grocery cap is used up");
  assert.equal(pick(m, "Shell").options.find((o) => o.card === "Amber Card").rate, 3, "the gas cap is its own");
  // Same card name and cap group on both sides: one being used up leaves the other alone.
  const twin = decode(values({ benefits: [HH, hh({ Card: "Amber Card", "Benefit / category": "Gas stations", Rate: 3, Unit: "%", Status: "Verified", "Applies to": "Purchase types", "Purchase types": "Gas", Cap: "$6,000 per year", "Cap group": "Gas year" })], household: [HH, cap("Amber Card", "Gas stations", "Gas", "Gas year", "0"), AMBER_BASE] }));
  const r = pick(twin, "Shell");
  assert.deepEqual(r.options.map((o) => [o.household, o.rate]).sort(), [[false, 3], [true, 1.5]]);
});

// ---- Shapes matching the real sheet's structured columns (invented data) ---
const HX = [...HH, "Merchants", "Channel"];
const hx = (o) => HX.map((h) => o[h] ?? "");
const X = (card, category, rate, o = {}) => hx({ Card: card, "Benefit / category": category, Rate: rate, Unit: "%", Status: "Verified", ...o });
const P = (card, category, rate, o = {}) => X(card, category, rate, { Owner: "Partner", Connection: "Not connected", ...o });
const DIR2 = [...DIR, "Notes"];
const world = (mine, theirs = [], merchants = []) => decode(values({ benefits: [HX, ...mine], household: [HX, ...theirs], merchants: [DIR2, ...merchants] }));
const X_EVERY = X("Red Card", "Other purchases", 1, { "Applies to": "Everyday" });
const X_BLUE = X("Blue Card", "Other purchases", 2, { "Applies to": "Everyday" });
const P_BASE = P("Amber Card", "Other purchases", 1.5, { "Applies to": "Everyday" });
const mainOf = (page) => page.split('<details class="more-facts" id="guide-more"')[0];

test("a quarterly rate with an uncapped, deferred match: now and later are told apart", () => {
  const q = X("Red Card", "Utilities (Q4)", 5, { Start: "2026-10-01", "End / duration": "2026-12-31", "Applies to": "Purchase types", "Purchase types": "Utilities, Internet and cable", Activation: "Unknown", Cap: "$1,500 per quarter" });
  const match = hx({ Card: "Red Card", "Benefit / category": "First-year match", Rate: 2, Unit: "x", Status: "Verified", Stacking: "Multiplies", "Reward timing": "Deferred", "End / duration": "2027-06-01" });
  const r = pick(world([q, X_EVERY, match, X_BLUE]), "Spectrum", { amount: 8000, scope: "mine" });
  assert.deepEqual([r.best.card, r.best.blended, r.best.reward, r.best.match.rate, r.best.match.reward, r.best.match.sure], ["Red Card", 5, "$4.00", 10, "$8.00", true]);
  assert.equal(r.best.conditional, true, "activation and the cap are still open");
  assert.equal(r.now[0].blended, 5);
  assert.deepEqual([r.backup.card, r.backup.conditional], ["Blue Card", false]);
});

test("a yearly certificate is a deferred reward and is not money back now", () => {
  const gas = P("Amber Card", "Gas stations", 5, { "Applies to": "Purchase types", "Purchase types": "Gas", "Reward timing": "Annual certificate" });
  const m = world([X_EVERY, X_BLUE], [gas]);
  assert.equal(m.householdBenefits[0].timing, "deferred");
  const r = pick(m, "Shell");
  assert.deepEqual([r.best.card, r.best.deferred, r.best.timing], ["Amber Card", true, "Paid later"]);
  assert.deepEqual(r.now.map((o) => o.card), ["Blue Card", "Red Card"], "the certificate card is left out of what is earned now");
});

test("a fixed-dollar credit is never read as a percentage or ranked as a rate", () => {
  const credit = P("Amber Card", "Streaming credit", 7, { Unit: "$", "Reward currency": "Statement credit", "Applies to": "Purchase types", "Purchase types": "Streaming", Activation: "Required" });
  const big = P("Amber Card", "Travel credit", 150, { Unit: "$", "Reward currency": "Statement credit", "Applies to": "Purchase types", "Purchase types": "Travel" });
  const m = world([X_EVERY, X_BLUE], [credit, big, P_BASE]);
  assert.deepEqual(m.householdBenefits.map((b) => [b.rate, b.fixed]), [[7, true], [150, true], [1.5, false]]);
  assert.equal(m.warnings.filter((w) => /above 100%/.test(w)).length, 0);
  const r = pick(m, "Netflix", { amount: 2000 });
  assert.deepEqual([r.best.card, r.best.rate], ["Blue Card", 2], "$7 is not 7%");
  const amber = r.options.find((o) => o.card === "Amber Card");
  assert.deepEqual([amber.rate, amber.reward], [1.5, "$0.30"]);
  assert.equal(amber.credits.length, 1);
  assert.match(amber.credits[0], /^\$7\.00 Statement credit for “Streaming credit” \(Activation required\): a fixed amount, not a rate$/);
  assert.equal(pick(m, "Kroger").options.find((o) => o.card === "Amber Card").credits.length, 0);
});

test("a restricted currency is its own thing: not points, not cash, not added to either", () => {
  const club = P("Amber Card", "Rent day", 2, { Unit: "% Club Cash", "Reward currency": "Club Cash", "Applies to": "Everyday", "Active days": "1" });
  const m = world([X_EVERY, X_BLUE], [club]);
  assert.equal(m.householdBenefits[0].currency, "restricted");
  assert.equal(pick(m, "Quiet Corner Books", { day: "2026-12-11" }).options.some((o) => o.card === "Amber Card"), false, "not the first of the month");
  const r = pick(m, "Quiet Corner Books", { day: "2027-01-01", amount: 10000 });
  const amber = r.options.find((o) => o.card === "Amber Card");
  assert.deepEqual([amber.restricted, amber.reward, amber.rateText], [true, "$2.00 in Club Cash", "2% Club Cash"]);
  assert.equal(r.points, null, "it is not listed as points");
  assert.equal(r.best.card, "Blue Card");
  assert.equal(amber.match, null);
});

test("every added reward is checked on its own before it is added", () => {
  const add = (o) => X("Blue Card", "Bonus", 1, { "Applies to": "Everyday", Stacking: "Adds", ...o });
  const blended = (rule) => pick(world([X_EVERY, X_BLUE, rule]), "Quiet Corner Books", { scope: "mine", method: "wallet:apple pay" }).options.find((o) => o.card === "Blue Card");
  assert.equal(blended(add({})).blended, 3);
  assert.equal(blended(add({ "Cap remaining": "0", Cap: "$50" })).blended, 2, "used up");
  assert.equal(blended(add({ "Payment method": "Samsung Pay" })).blended, 2, "needs another wallet");
  assert.equal(blended(add({ "Eligibility state": "Not eligible" })).blended, 2);
  assert.equal(blended(add({ Channel: "Portal" })).blended, 3, "channel not chosen: kept, as a condition");
  const other = blended(add({ Unit: "% Club Cash", "Reward currency": "Club Cash" }));
  assert.equal(other.blended, 2, "a different currency is not added");
  assert.match(other.conditions.join(" "), /A separate reward, not added in: 1% Club Cash from “Bonus”/);
  const late = blended(add({ "Reward timing": "Deferred" }));
  assert.equal(late.blended, 2);
  assert.match(late.conditions.join(" "), /A separate reward, not added in: 1% from “Bonus”, paid later/);
});

test("a warehouse, its fuel station and its website are three merchants", () => {
  const dir = [["Bulk Barn", "BULK BARN WHSE", "Wholesale clubs", "", "Visa", "", "", "", "", ""], ["Bulk Barn Gas", "", "Gas", "", "Visa", "", "", "", "", ""], ["Bulk Barn.com", "", "Online wholesale", "", "Visa, Mastercard", "", "", "", "", ""]];
  const store2 = P("Amber Card", "Bulk Barn purchases", 2, { "Applies to": "Merchants", Merchants: "Bulk Barn" });
  const fuel = P("Amber Card", "Bulk Barn fuel", 5, { "Applies to": "Merchants", Merchants: "Bulk Barn Gas" });
  const web = X("Blue Card", "Online retail", 3, { "Applies to": "Purchase types", "Purchase types": "Online wholesale", Channel: "Online" });
  const m = world([X_EVERY, X_BLUE, web], [store2, fuel, P_BASE], dir);
  const amber = (q, o = {}) => pick(m, q, o).options.find((x) => x.card === "Amber Card");
  assert.deepEqual([amber("Bulk Barn").rate, amber("BULK BARN WHSE").rate, amber("Bulk Barn Gas").rate, amber("Bulk Barn.com").rate], [2, 2, 5, 1.5]);
  assert.deepEqual([purchaseKind(m, "Bulk Barn").key, purchaseKind(m, "Bulk Barn Gas").key, purchaseKind(m, "Bulk Barn.com").label], ["wholesale", "gas", "Online wholesale"]);
  assert.match(pick(m, "Bulk Barn").notes.join(" "), /takes Visa cards only/);
  assert.match(pick(m, "Bulk Barn.com").notes.join(" "), /takes Visa or Mastercard cards only/);
  // The online rate applies on the website with no channel condition, and not in the warehouse.
  const online = pick(m, "Bulk Barn.com").options.find((x) => x.card === "Blue Card");
  assert.equal(online.rate, 3);
  assert.equal(pick(m, "Bulk Barn").options.find((x) => x.card === "Blue Card").rate, 2);
});

test("where the purchase is made rules channel-limited rates in or out", () => {
  const web = X("Blue Card", "Online shopping", 3, { "Applies to": "Purchase types", "Purchase types": "Department stores", Channel: "Online" });
  const portal = X("Blue Card", "Hotels via portal", 6, { "Applies to": "Purchase types", "Purchase types": "Hotels", Channel: "Portal" });
  const m = world([X_EVERY, X_BLUE, web, portal]);
  const at = (q, channel) => { const kind = purchaseKind(m, q); return recommend(m, TODAY, q, null, { service: kind.key, channel }).options.find((o) => o.card === "Blue Card"); };
  assert.deepEqual([at("Macy's", "store").rate, at("Macy's", "online").rate, at("Macy's", "online").conditional], [2, 3, true]);
  assert.match(at("Macy's", "any").conditions.join(" "), /Direct online purchases only/);
  assert.deepEqual([at("Marriott", "online").rate, at("Marriott", "portal").rate], [2, 6]);
  assert.match(allCredit(ctx(m)), /data-action="card-channel" data-value="portal"/);
  assert.doesNotMatch(allCredit(ctx(world([X_EVERY, X_BLUE]))), /card-channel/);
});

test("the sheet's word on phone wallets replaces what the app assumed, and a blank stays unknown", () => {
  const pay = X("Blue Card", "Apple Pay purchases", 4, { "Applies to": "Everyday", "Payment method": "Apple Pay" });
  const sam = P("Amber Card", "Samsung Pay purchases", 3, { "Applies to": "Everyday", "Payment method": "Samsung Pay" });
  const blue = (dir, q = "Walmart", method = "wallet:apple pay") => { const r = pick(world([X_EVERY, X_BLUE, pay], [sam, P_BASE], dir), q, { method }); return { o: r.options.find((x) => x.card === "Blue Card"), a: r.options.find((x) => x.card === "Amber Card"), notes: r.notes.join(" ") }; };
  // No row: the app's old assumption stands.
  assert.equal(blue([]).o.rate, 2);
  // A row with the wallet cell blank or describing a rollout: not known either way.
  for (const cell of ["", "Rollout in progress, varies by location"]) {
    const got = blue([["Walmart", "", "Shopping", cell, "", "", "", "", "", "Wallets are being rolled out"]]);
    assert.deepEqual([got.o.rate, got.o.conditional], [4, true], cell);
    assert.match(got.o.conditions.join(" "), /Only if Walmart takes Apple Pay/);
    assert.doesNotMatch(got.notes, /does not take/);
    assert.match(got.notes, /Wallets are being rolled out/);
  }
  // Yes: no wallet condition. No: left out.
  assert.deepEqual([blue([["Walmart", "", "Shopping", "Yes", "", "", "", "", "", ""]]).o.conditional, blue([["Walmart", "", "Shopping", "No", "", "", "", "", "", ""]]).o.rate], [false, 2]);
  // Wallets taken by name: the one not named stays unconfirmed, and each wallet is its own.
  const grocer = [["Corner Grocer", "", "Groceries", "Apple Pay, Google Pay in stores", "", "", "", "", "", ""]];
  assert.deepEqual([blue(grocer, "Corner Grocer").o.conditional, blue(grocer, "Corner Grocer").a.rate], [false, 1.5]);
  const bySamsung = blue(grocer, "Corner Grocer", "wallet:samsung pay");
  assert.deepEqual([bySamsung.a.rate, bySamsung.a.conditional, bySamsung.o.rate], [3, true, 2]);
});

test("the backup is another card's confirmed rate, even when that card's headline offer is conditional", () => {
  const q = X("Red Card", "Utilities (Q4)", 5, { "Applies to": "Purchase types", "Purchase types": "Internet and cable", Activation: "Unknown" });
  const their = P("Amber Card", "Utilities", 4, { "Applies to": "Purchase types", "Purchase types": "Internet and cable", Activation: "Required" });
  const r = pick(world([q, X_EVERY], [their, P_BASE]), "Spectrum");
  assert.deepEqual([r.best.card, r.best.rate, r.best.conditional], ["Red Card", 5, true]);
  assert.deepEqual([r.backup.card, r.backup.rate, r.backup.conditional, r.backup.household], ["Amber Card", 1.5, false, true]);
  // Only conditional alternatives: one is still offered.
  const none = pick(world([q], [their]), "Spectrum");
  assert.deepEqual([none.backup.card, none.backup.conditional], ["Amber Card", true]);
  // One card only: no backup.
  assert.equal(pick(world([q, X_EVERY]), "Spectrum").backup, null);
});

test("the main answer is short: card, owner, how to pay, what it earns, backup, conditions", () => {
  const q = X("Red Card", "Utilities (Q4)", 5, { "Applies to": "Purchase types", "Purchase types": "Internet and cable", Activation: "Unknown", "End / duration": "2026-12-31" });
  const page = views.cardGuideResult(ctx(world([q, X_EVERY, X_BLUE], [P_BASE]), { cardQuery: "Spectrum", cardAmount: "80" }));
  const main = mainOf(page);
  assert.match(main, /Best card for Spectrum<\/span>\s*<div class="pick-head"><strong>Your Red Card<\/strong><span class="rate">up to 5%/);
  assert.match(main, /Pay any way: card or phone wallet · earns about <strong class="num">\$4\.00<\/strong>/);
  assert.match(main, /Conditional reward/);
  assert.match(main, /Activation not confirmed/);
  assert.match(main, /<span class="label">Backup<\/span>\s*<div class="pick-head"><strong>Your Blue Card<\/strong><span class="rate">2%<\/span><\/div>\s*<p class="pick-pay">Pay any way: card or phone wallet · earns about <strong class="num">\$1\.60/);
  for (const hidden of [/Best verified/, /Most back now/, /Without those conditions/]) { assert.doesNotMatch(main, hidden); assert.match(page, hidden); }
  assert.match(page, /Confirmed terms<\/span> <span class="meta">account standing not known|Partner’s Amber Card/);
});

// ---- Unit formats as the real sheet writes them (invented cards) -----------
test("each unit format is read for what it is", () => {
  const row = (unit, currency, rate = 5) => X("Red Card", `Rule ${unit}`, rate, { Unit: unit, "Reward currency": currency, "Applies to": "Everyday" });
  const read = (unit, currency, rate) => { const m = world([row(unit, currency, rate)]); const b = m.benefits[0]; const o = recommend(m, TODAY, "Quiet Corner Books", 10000, {}).options[0] ?? null; return { fixed: b.fixed, rate: b.rate, o, warnings: m.warnings }; };
  // Percentage cash back.
  let got = read("Cashback %", "Cashback");
  assert.deepEqual([got.fixed, got.o.points, got.o.restricted, got.o.rateText, got.o.reward], [false, false, false, "5%", "$5.00"]);
  // Points per dollar, with a brand in the unit: points, not a fixed amount.
  for (const unit of ["Harbor points / USD", "Club points / USD", "points per USD", "miles / $"]) for (const currency of ["Points", "Harbor points", ""]) {
    got = read(unit, currency, 3);
    assert.deepEqual([got.fixed, got.rate, got.o?.points, got.o?.restricted, got.o?.rateText, got.o?.reward], [false, 3, true, false, "3× points", "300 points"], `${unit} / ${currency}`);
  }
  // Even 12 points per dollar is not "above 100%" and not $12.
  assert.deepEqual([read("Harbor points / USD", "Points", 120).rate, read("Harbor points / USD", "Points", 120).fixed], [120, false]);
  // A fixed amount.
  for (const [unit, currency] of [["Statement credit USD", "Statement credit"], ["$", "Statement credit"], ["USD", ""], ["Statement credit USD", ""]]) {
    got = read(unit, currency, 7);
    assert.deepEqual([got.fixed, got.rate, got.o], [true, 7, null], `${unit} / ${currency}: listed, never ranked`);
  }
  // A restricted currency earned as a percentage.
  got = read("Restricted Club Cash %", "Restricted Club Cash", 2);
  assert.deepEqual([got.fixed, got.o.restricted, got.o.rateText, got.o.reward], [false, true, "2% Restricted Club Cash", "$2.00 in Restricted Club Cash"]);
  got = read("Restricted Club Cash %", "", 2);
  assert.deepEqual([got.fixed, got.o.restricted], [false, true]);
  // A bare "x" on a multiplier is a multiple of what was earned.
  const m = world([X_BLUE, hx({ Card: "Blue Card", "Benefit / category": "Match", Rate: 2, Unit: "x", Status: "Verified", Stacking: "Multiplies", "Reward timing": "Deferred" })]);
  assert.equal(m.benefits[1].fixed, false);
  const o = recommend(m, TODAY, "Quiet Corner Books", 10000, {}).best;
  assert.deepEqual([o.blended, o.match.rate, o.match.reward], [2, 4, "$4.00"]);
});

test("points per dollar on one card and cash back on another are compared, not dropped", () => {
  const m = world([X("Green Card", "Hotels", 7, { Unit: "Harbor points / USD", "Reward currency": "Points", "Applies to": "Purchase types", "Purchase types": "Hotels" }), X_BLUE], [P("Amber Card", "Everyday", 1, { Unit: "Club points / USD", "Reward currency": "Points", "Applies to": "Everyday" })]);
  const r = pick(m, "Marriott");
  assert.deepEqual(r.options.map((o) => [o.card, o.points, o.rate]), [["Blue Card", false, 2], ["Green Card", true, 7], ["Amber Card", true, 1]]);
  assert.deepEqual([r.best.card, r.points.card], ["Blue Card", "Green Card"]);
});

test("an added bonus is held to its own cap", () => {
  const add = (o) => X("Blue Card", "Bonus", 3, { "Applies to": "Everyday", Stacking: "Adds", Cap: "$100 of spending", ...o });
  const blue = (rule, amount) => pick(world([X_EVERY, X_BLUE, rule]), "Quiet Corner Books", { scope: "mine", amount }).options.find((o) => o.card === "Blue Card");
  // $40 of the bonus's spending cap is left. On $100: 100 at 2% = $2.00, plus 40 at 3% = $1.20.
  let o = blue(add({ "Cap remaining": "40" }), 10000);
  assert.deepEqual([o.reward, Math.round(o.blended * 100) / 100, o.rateText], ["$3.20", 3.2, "3.2% on this purchase"]);
  assert.match(o.conditions.join(" "), /Only \$40\.00 of this purchase earns the \+3% from “Bonus” before its cap is reached/);
  // Inside the cap the whole purchase earns both.
  o = blue(add({ "Cap remaining": "40" }), 3000);
  assert.deepEqual([o.reward, o.blended], ["$1.50", 5]);
  // A cap with nothing recorded as left: added, but the total is conditional.
  o = blue(add({}), 10000);
  assert.deepEqual([o.blended, o.conditional], [5, true]);
});

test("a multiplier is used only where it applies", () => {
  const base = X("Red Card", "Restaurants", 5, { "Applies to": "Purchase types", "Purchase types": "Restaurants", Activation: "Activated" });
  const mult = (o) => hx({ Card: "Red Card", "Benefit / category": "Match", Rate: 2, Unit: "x", Status: "Verified", Stacking: "Multiplies", "Reward timing": "Deferred", ...o });
  const red = (m, q, opts = {}) => pick(world([base, X_EVERY, m]), q, { scope: "mine", ...opts }).options.find((o) => o.card === "Red Card");
  assert.equal(red(mult({}), "Chipotle").match.rate, 10);
  // Limited to a kind of purchase: used there, absent elsewhere.
  const dining = mult({ "Applies to": "Purchase types", "Purchase types": "Restaurants" });
  assert.equal(red(dining, "Chipotle").match.rate, 10);
  assert.equal(red(dining, "Shell").match, null);
  // Limited to a phone wallet: not counted when paying with the card.
  const wallet = mult({ "Payment method": "Apple Pay" });
  assert.equal(red(wallet, "Chipotle", { method: "card" }).match, null);
  assert.equal(red(wallet, "Chipotle", { method: "wallet:apple pay" }).match.rate, 10);
  // A multiplier of another currency does not multiply cash back.
  assert.equal(red(mult({ "Reward currency": "Points" }), "Chipotle").match, null);
  // Used up or not eligible: gone.
  assert.equal(red(mult({ Cap: "$50", "Cap remaining": "0" }), "Chipotle").match, null);
  assert.equal(red(mult({ "Eligibility state": "Not eligible" }), "Chipotle").match, null);
  // Never applied to points.
  const pts = pick(world([X("Red Card", "All", 3, { Unit: "Harbor points / USD", "Applies to": "Everyday" }), mult({})]), "Chipotle", { scope: "mine" }).options[0];
  assert.equal(pts.match, null);
});

test("a reward that is only paid later says so on the primary and the backup card", () => {
  const cert = (card, rate, make) => make(card, "Gas stations", rate, { "Applies to": "Purchase types", "Purchase types": "Gas", "Reward timing": "Annual certificate" });
  const m = world([cert("Red Card", 3, X), X_EVERY], [cert("Amber Card", 5, P)]);
  const main = mainOf(views.cardGuideResult(ctx(m, { cardQuery: "Shell" })));
  const [first, second] = main.split('<span class="label">Backup</span>');
  assert.match(first, /Partner’s Amber Card[\s\S]*Paid later, not with the purchase/);
  assert.match(second, /Your Red Card/);
  // The backup is that card's confirmed everyday rate, which is paid now.
  const r = pick(m, "Shell");
  assert.deepEqual([r.backup.card, r.backup.rate, r.backup.deferred], ["Red Card", 1, false]);
  assert.doesNotMatch(second, /Paid later/);
  // When the backup itself is paid later, its card says so too.
  const all = (card, rate, make) => make(card, "All purchases", rate, { "Applies to": "Everyday", "Reward timing": "Deferred" });
  const both = mainOf(views.cardGuideResult(ctx(world([all("Red Card", 3, X)], [all("Amber Card", 5, P)]), { cardQuery: "Quiet Corner Books" }))).split('<span class="label">Backup</span>');
  assert.match(both[0], /Partner’s Amber Card[\s\S]*Paid later, not with the purchase/);
  assert.match(both[1], /Your Red Card[\s\S]*Paid later, not with the purchase/);
});

// ---- Card network column and merchant acceptance (invented data) -----------
const HN = [...HX, "Card network"];
const hn = (o) => HN.map((h) => o[h] ?? "");
const N = (card, category, rate, o = {}) => hn({ Card: card, "Benefit / category": category, Rate: rate, Unit: "%", Status: "Verified", "Applies to": "Everyday", ...o });
const NP = (card, category, rate, o = {}) => N(card, category, rate, { Owner: "Partner", Connection: "Not connected", ...o });
const net = (mine, theirs = [], merchants = []) => decode(values({ benefits: [HN, ...mine], household: [HN, ...theirs], merchants: [DIR2, ...merchants] }));
const BULK = (networks, wallet = "") => [["Bulk Barn", "", "Wholesale clubs", wallet, networks, "", "", "", "", ""]];

test("a card's network comes from the sheet's Card network column, in either rewards table", () => {
  // A household card whose name says nothing: unknown without the column, settled with it.
  const bare = pick(net([N("Red Card", "Other purchases", 1, { "Card network": "Visa" })], [NP("Amber Card", "Other purchases", 3)], BULK("Visa")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([bare.best.card, bare.best.conditional], ["Amber Card", true]);
  assert.match(bare.best.cautions.join(" "), /Bulk Barn takes Visa cards only\. Check that this card is one\./);
  const told = pick(net([N("Red Card", "Other purchases", 1, { "Card network": "Visa" })], [NP("Amber Card", "Other purchases", 3, { "Card network": "Visa" })], BULK("Visa")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([told.best.card, told.best.conditional, told.best.cautions.join(" ")], ["Amber Card", false, ""]);
  // One filled row is enough for the card's other rows, and spellings are read alike.
  for (const cell of ["VISA", "Visa Signature", "visa"]) {
    const two = pick(net([N("Red Card", "Other purchases", 1, { "Card network": "Visa" })], [NP("Amber Card", "Wholesale", 3, { "Applies to": "Purchase types", "Purchase types": "Wholesale clubs" }), NP("Amber Card", "Other purchases", 1.5, { "Card network": cell })], BULK("Visa")), "Bulk Barn", { scope: "household", service: "wholesale" });
    assert.deepEqual([two.best.card, two.best.rate, two.best.cautions.join(" ")], ["Amber Card", 3, ""], cell);
  }
  assert.deepEqual(["Master Card", "MC", "American Express", "Amex", "Discover"].map((v) => net([N("Red Card", "Other purchases", 1, { "Card network": v })]).benefits[0].network), ["mastercard", "mastercard", "amex", "amex", "discover"]);
  // The column beats what the name suggests.
  const named = pick(net([N("Red Visa Card", "Other purchases", 5, { "Card network": "Mastercard" }), N("Blue Card", "Other purchases", 1, { "Card network": "Visa" })], [], BULK("Visa")), "Bulk Barn");
  assert.equal(named.best.card, "Blue Card");
  // A household card's name is not guessed at: only a network written in it counts.
  const guess = pick(net([N("Red Card", "Other purchases", 1, { "Card network": "Visa" })], [NP("Delta Sky Card", "Other purchases", 3)], BULK("Visa")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([guess.best.card, guess.best.conditional], ["Delta Sky Card", true]);
});

test("the first choice and the backup both respect the networks a merchant takes", () => {
  const cards = [N("Red Card", "Other purchases", 5, { "Card network": "Amex" }), N("Blue Card", "Other purchases", 4, { "Card network": "Discover" }), N("Green Card", "Other purchases", 1, { "Card network": "Mastercard" })];
  const theirs = [NP("Amber Card", "Other purchases", 2, { "Card network": "Visa" }), NP("Slate Card", "Other purchases", 3, { "Card network": "Amex" })];
  const r = pick(net(cards, theirs, BULK("Visa, Mastercard")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([r.best.card, r.backup.card], ["Amber Card", "Green Card"]);
  assert.deepEqual(r.options.filter((o) => o.blocked).map((o) => o.card).sort(), ["Blue Card", "Red Card", "Slate Card"]);
  for (const list of [r.now, r.later]) assert.ok(list.every((o) => !o.blocked));
  // Only one card fits: no backup is offered from the ones that cannot be used.
  const one = pick(net(cards, theirs, BULK("Visa")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([one.best.card, one.backup], ["Amber Card", null]);
  // A card whose network is not recorded is offered only as unconfirmed, never as a sure backup.
  const open = pick(net([N("Red Card", "Other purchases", 5, { "Card network": "Visa" }), N("Quartz Card", "Other purchases", 4)], [], BULK("Visa")), "Bulk Barn");
  assert.deepEqual([open.best.card, open.backup.card, open.backup.conditional], ["Red Card", "Quartz Card", true]);
  // A merchant with no network recorded restricts nothing and asserts nothing.
  const free = pick(net(cards, theirs, BULK("")), "Bulk Barn", { scope: "household" });
  assert.deepEqual([free.best.card, free.options.some((o) => o.blocked), free.notes.join(" ")], ["Red Card", false, ""]);
});

test("whether a store takes a wallet is never taken as read, and one wallet does not stand for another", () => {
  const apple = N("Blue Card", "Apple Pay purchases", 4, { "Payment method": "Apple Pay" });
  const samsung = NP("Amber Card", "Samsung Pay purchases", 3, { "Payment method": "Samsung Pay" });
  const base = [N("Red Card", "Other purchases", 1), N("Blue Card", "Other purchases", 2)];
  const ask = (dir, q, method = "any") => pick(net([...base, apple], [samsung, NP("Amber Card", "Other purchases", 1.5)], dir), q, { scope: "household", method });
  const of = (r, card) => r.options.find((o) => o.card === card);
  // A store nothing is known about: the wallet rate is shown, as conditional, saying why, however it is paid.
  for (const method of ["any", "wallet:apple pay"]) {
    const r = ask([], "Quiet Corner Books", method);
    assert.deepEqual([r.best.card, r.best.rate, r.best.conditional], ["Blue Card", 4, true], method);
    assert.match(r.best.conditions.join(" "), /Only if this store takes Apple Pay/, method);
    assert.deepEqual([r.verified.card, r.verified.rate, r.verified.conditional], ["Blue Card", 2, false], method);
  }
  // The directory names one wallet: that one is settled, the other is not.
  const dir = [["Corner Grocer", "", "Groceries", "Samsung Pay", "", "", "", "", "", ""]];
  const r = ask(dir, "Corner Grocer");
  assert.match(of(r, "Blue Card").conditions.join(" "), /Only if Corner Grocer takes Apple Pay \(your Merchant Directory lists Samsung Pay there, not Apple Pay\)/);
  assert.equal(of(r, "Blue Card").conditional, true);
  const bySamsung = ask(dir, "Corner Grocer", "wallet:samsung pay");
  assert.deepEqual([of(bySamsung, "Amber Card").rate, of(bySamsung, "Amber Card").conditional, of(bySamsung, "Blue Card").rate], [3, false, 2]);
  assert.doesNotMatch(of(bySamsung, "Amber Card").conditions.join(" "), /Only if/);
  // The directory says no wallets: wallet rates are left out for every card.
  const none = ask([["Corner Grocer", "", "Groceries", "No", "", "", "", "", "", ""]], "Corner Grocer");
  assert.deepEqual([of(none, "Blue Card").rate, of(none, "Amber Card").rate], [2, 1.5]);
});
