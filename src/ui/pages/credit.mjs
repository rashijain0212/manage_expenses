// Cards: the card guide, payments, each card and the credit report.

import { accountNamer } from "../../accountnames.mjs";
import { esc, panel, ring, empty } from "../html.mjs";
import { addDays, daysBetween, formatDate } from "../../dates.mjs";
import { toCents } from "../../money.mjs";
import { setting } from "../../schema.mjs";
import { aggregateUtilization, cards as buildCards, deadlines as buildDeadlines, freshness, months, payToReach } from "../../calc.mjs";
import { HIGH_UTILIZATION, insights, paymentPlan } from "../../planner.mjs";
import { PURCHASES, assignOffers, cardBenefits, isMultiplier, formatRate, isConfirmed, needsActivation, recommend, reminders, ruleConditions, usualStores, purchaseKind, guideChoices } from "../../benefits.mjs";
import { serviceOf } from "../../merchants.mjs";
import { STATE_TONE, CARD_TONES, billRow, planKind, insightItem, offerList, note , ageText, hintMore } from "./shared.mjs";

// ---- Cards ------------------------------------------------------------------

// The next few weeks as a strip of days: filled is your own pay-by date,
// outlined is the issuer's official due date.
function calendar(dl, today) {
  const open = dl.filter((d) => d.state !== "paid" && (d.payBy || d.due));
  if (!open.length) return "";
  const last = open.map((d) => d.due || d.payBy).sort().pop();
  const days = Math.ceil((Math.min(34, Math.max(20, daysBetween(today, last))) + 1) / 7) * 7;
  const short = (name) => esc(String(name).split(/\s+/)[0]);
  const cells = Array.from({ length: days }, (_, i) => {
    const iso = addDays(today, i);
    const target = open.find((d) => d.payBy === iso);
    const due = open.find((d) => d.due === iso);
    const day = Number(iso.slice(8));
    const label = target ? short(target.account) : due ? "Due" : i === 0 ? "Today" : day === 1 ? esc(formatDate(iso).split(" ")[0]) : "";
    return `<div class="day${i === 0 ? " today" : ""}${target ? " target" : ""}${due && !target ? " due" : ""}"><b>${day}</b><span>${label}</span></div>`;
  }).join("");
  return `<div class="cal" aria-hidden="true">${cells}</div>
    <p class="cal-key"><span><i class="key target"></i>Your pay-by date</span><span><i class="key due"></i>Official due date</span></p>`;
}

// The answer for the current pick: one card, its rate and one condition.
// Everything else is behind "Other cards". Re-rendered on its own while the
// user types, so the inputs keep focus.
export function cardGuideResult(ctx) {
  const { model, today, f, ui } = ctx;
  const query = (ui.cardQuery ?? "").trim();
  if (!query) return '<p class="hint">Pick what you are buying.</p>';
  const cents = toCents(ui.cardAmount ?? "");
  const amount = cents !== null && cents > 0 ? cents : null;
  const store = usualStores(model).find((s) => s.name.toLowerCase() === query.toLowerCase());
  const method = /^(wallet(:[a-z ]+)?|card)$/.test(ui.cardMethod ?? "") ? ui.cardMethod : "any";
  // Whose cards are compared. With household cards recorded, both people's
  // cards are compared unless the user narrows it.
  const choices = guideChoices(model);
  const scope = !choices.household ? "mine" : ["mine", "others"].includes(ui.cardScope) ? ui.cardScope : "household";
  const whose = (o) => (scope === "mine" ? "" : o.household ? `${o.owner || "Household"}’s ` : "Your ");
  const paying = method.startsWith("wallet:") ? ` · paying with ${method.slice(7).replace(/\b\w/g, (c) => c.toUpperCase())}` : method === "wallet" ? " · paying with Apple Pay" : method === "card" ? " · paying with the card number" : "";
  // What kind of purchase this is: the user's choice for this store, what
  // the merchant is known for, or past records. Never a silent guess.
  const kind = purchaseKind(model, query, ui.cardService?.query === query.toLowerCase() ? ui.cardService.key : "");
  const result = recommend(model, today, query, amount, { masked: f.masked, category: store?.category ?? "", method, service: kind.key, scope, channel: ["store", "online", "portal"].includes(ui.cardChannel) ? ui.cardChannel : "any" });
  const kindChips = (keys) => `<div class="chips wrap" role="group" aria-label="Kind of purchase">${keys.map((k) => `<button type="button" class="chip" data-action="card-service" data-value="${k}" aria-pressed="${k === kind.key}">${esc(serviceOf(k).label)}</button>`).join("")}</div>`;
  const HOW = { choice: "your choice", directory: "from your Merchant Directory", merchant: "what this merchant is usually billed as", history: "from your past purchases there" };
  const unknownKind = !kind.key && kind.source !== "query" && !result.matched;
  const kindLine = kind.key ? `<div class="pick-kind"><p class="hint">Counted as <strong>${esc(kind.label)}</strong> (${HOW[kind.source]}).</p><details class="more-facts" data-keep="guide-kind"><summary>Change the kind of purchase</summary><p class="hint">A merchant can sell more than one kind of thing, and rates can differ.</p>${kindChips(kind.choices)}</details></div>`
    : unknownKind ? `<div class="callout butter pick-kind"><strong>What kind of purchase is “${esc(query)}”?</strong><p>MoneySpace does not recognise it and no rule names it, so no category rate is applied. Choose one to compare category rates.</p>
      ${result.possible.length ? `<p>These could pay more if it is their kind of purchase: ${result.possible.map((p) => `<strong>${esc(scope === "mine" ? "" : p.owner ? `${p.owner}’s ` : "Your ")}${esc(p.card)}</strong> ${esc(String(p.rate))}% on ${esc(p.category)}${p.end ? ` (to ${esc(formatDate(p.end))})` : ""}`).join("; ")}.</p>` : ""}${kindChips(kind.choices)}</div>` : "";
  // What paying by card costs or forgoes at this merchant, from the sheet.
  const s = result.savings;
  const savingsLine = !s ? "" : `<div class="callout pick-net"><strong>After fees and discounts</strong>
      ${s.fee ? `<p>${esc(s.merchant)} adds a ${esc(String(s.fee))}% fee for paying by card${s.netRate !== null ? `, so ${esc(s.card)} nets ${esc(String(Math.round(s.netRate * 100) / 100))}%${s.sure ? "" : " at most"}` : ""}.</p>` : ""}
      ${s.discount ? `<p>Paying another way saves ${esc(s.discountText)}${s.needs ? ` (${esc(s.needs)})` : ""}. ${s.net !== null ? (s.ahead ? `The card still comes out ${esc(s.netText)} ahead${s.sure ? "" : ", if its conditions hold"}.` : `That is ${esc(s.netText)} more than the best card reward on this amount.`) : s.breakEven ? `A card is ahead only on a bill above ${esc(s.breakEven)}${s.sure ? "" : ", and only if its conditions hold"}. Enter the amount to compare.` : "No card reward recorded here makes up for it."}</p>` : ""}
      ${s.fee && !s.discount && s.netRate !== null && s.netRate <= 0 ? "<p>The fee is more than any reward recorded: pay another way if you can.</p>" : ""}</div>`;
  const row = (label, o, rate, extra = "") => (o ? `<div><dt>${label}</dt><dd><strong>${esc(whose(o))}${esc(o.card)}</strong> <span class="num">${rate}</span>${extra}</dd></div>` : "");
  const pct = (n) => `${esc(String(Math.round(n * 100) / 100))}%`;
  const deferredTop = result.later.find((o) => o.match && o.match.rate !== null) ?? null;
  const later = (o) => (o.match ? `<p class="pick-cond">Later: ${esc(o.match.text)}${o.match.reward ? ` · about <strong class="num">${esc(o.match.reward)}</strong> in total` : ""}</p>` : "");
  if (!result.options.length) return empty("No reward rules to compare", "No active rule in the Card Benefits tab has a rate recorded.");
  const general = PURCHASES.some((p) => !p.words && p.label.toLowerCase() === query.toLowerCase());
  const best = result.best;
  const others = result.options.filter((o) => o !== best && o !== result.backup);
  const line = (o) => `${esc(o.rule.category || "Purchases")}${o.reward ? ` · about <strong class="num">${esc(o.reward)}</strong> back` : ""}`;
  const tag = (o) => o.blocked ? '<span class="tag check">Cannot be used here</span>' : o.restricted ? '<span class="tag later">Not cash back: restricted reward</span>' : o.points ? '<span class="tag later">Points, not cash back</span>' : "";
  // How to pay and when the reward arrives, said for every card shown.
  // One card, said the same way for the first choice and the backup: whose
  // it is, how to pay, what it earns, and the conditions that matter.
  const payWith = (o) => (o.needs ? `Pay with ${o.needs}` : o.method === "card" ? "Pay with the card number" : method.startsWith("wallet:") ? `Pay with ${method.slice(7).replace(/\b\w/g, (c) => c.toUpperCase())}` : method === "wallet" ? "Pay with Apple Pay" : "Pay any way: card or phone wallet");
  const state = (o) => (o.conditional ? '<span class="tag check">Conditional reward</span>' : o.household ? '<span class="tag good">Confirmed terms</span> <span class="meta">account standing not known</span>' : '<span class="tag good">Confirmed reward</span>');
  const cardBlock = (o, label, cls) => `<div class="pick ${cls}">
      <span class="label">${label}</span>
      <div class="pick-head"><strong>${esc(whose(o))}${esc(o.card)}</strong><span class="rate">${o.conditional ? "up to " : ""}${esc(o.rateText)}</span></div>
      <p class="pick-pay">${esc(payWith(o))}${o.reward ? ` · earns about <strong class="num">${esc(o.reward)}</strong>` : ""}</p>
      <p class="pick-state">${state(o)} ${tag(o)}</p>
      ${o.deferred ? '<p class="pick-pay">Paid later, not with the purchase</p>' : ""}
      ${o.crossed ? `<p class="pick-cond">${esc(o.fullRate)} until the cap is reached, less after it</p>` : ""}
      ${o.conditions.length ? `<p class="pick-cond">${o.confirmed ? "" : '<span class="tag check">Unconfirmed</span> '}${esc(o.conditions.slice(0, 3).join(" · "))}${o.conditions.length > 3 ? ` · and ${o.conditions.length - 3} more below` : ""}</p>` : ""}
      ${later(o)}
      ${o.cautions.map((c) => `<p class="pick-cond">${esc(c)}</p>`).join("")}
    </div>`;
  // Everything else about a card, kept out of the way.
  const fine = (o) => `<li><strong>${esc(whose(o))}${esc(o.card)}</strong>: ${esc(o.rule.category || "Purchases")}. ${esc(o.reason)}${o === best ? esc(paying) : ""}.${o.timing ? ` ${esc(o.timing)}.` : ""}${o.household ? " Not a connected account: balance and available credit are not known." : ""}${o.conditions.length > 3 ? ` Also: ${esc(o.conditions.slice(3).join(" · "))}.` : ""}${o.bonus ? ` ${esc(o.bonus)}.` : ""}${(o.credits ?? []).map((c) => ` Also ${esc(c)}.`).join("")}</li>`;
  const backup = result.backup;
  // Each kind of answer on its own line: nothing is blended into one figure.
  const orders = `<dl class="pick-orders">
      ${row("Best verified", result.verified, result.verified ? esc(result.verified.rateText) : "") || "<div><dt>Best verified</dt><dd>No confirmed rate recorded</dd></div>"}
      ${row("Best conditional", result.conditional, result.conditional ? `up to ${esc(result.conditional.rateText)}` : "")}
      ${row("Most back now", result.now[0], result.now[0] ? `${result.now[0].conditional ? "up to " : ""}${esc(result.now[0].rateText)}` : "")}
      ${row("Paid later", deferredTop, deferredTop ? `${deferredTop.match.sure && !deferredTop.conditional ? "" : "up to "}${pct(deferredTop.match.rate)} in total` : "", deferredTop && !(deferredTop.match.sure && !deferredTop.conditional) ? ' <span class="meta">if every condition holds</span>' : "")}
      ${row("Points", result.points, result.points ? esc(result.points.rateText) : "", ' <span class="meta">not converted to cash</span>')}</dl>`;
  return `${kindLine}${result.matched || general ? "" : `<p class="hint">${unknownKind ? "Until you choose, this is" : `No rule covers “${esc(query)}”. This is`} each card's everyday rate.</p>`}
    ${best ? cardBlock(best, `Best card for ${esc(query)}`, "best") : empty("No card fits this purchase", "No card with a recorded rate can be used for it.")}
    ${backup ? cardBlock(backup, "Backup", "backup") : ""}
    ${savingsLine}
    ${result.notes.map((n) => `<p class="hint">${esc(n)}</p>`).join("")}
    ${best ? `<details class="more-facts" id="guide-more"><summary>More detail and other cards</summary>
      <ul class="pick-fine">${[best, backup].filter(Boolean).map(fine).join("")}</ul>
      ${best.conditional ? `<p class="pick-sure">${result.sure ? `Without those conditions: <strong>${esc(whose(result.sure))}${esc(result.sure.card)}</strong> at <strong class="num">${esc(result.sure.rateText)}</strong>${result.sure.card === best.card && result.sure.method === "card" && method !== "card" ? " with the card number" : ""}` : "No confirmed rate is recorded for this purchase"}</p>` : ""}
      ${orders}
      ${best.notes ? `<p class="hint">${esc(best.card)}: ${note(best.notes, f)}</p>` : ""}
      ${others.length ? `<ol class="picks">${others.slice(0, 6).map((o) => `<li>
        <div class="pick-head"><strong>${esc(whose(o))}${esc(o.card)}</strong><span class="rate">${o.conditional ? "up to " : ""}${esc(o.rateText)}</span></div>
        <p>${tag(o)} ${line(o)} · ${esc(payWith(o))}${o.conditions.length ? ` · ${esc(o.conditions.join(" · "))}` : ""}</p>
        ${later(o)}${o.bonus ? `<p class="pick-cond">${esc(o.bonus)}</p>` : ""}${(o.credits ?? []).map((c) => `<p class="pick-cond">Also ${esc(c)}</p>`).join("")}${o.cautions.map((c) => `<p class="warn-text">${esc(c)}</p>`).join("")}</li>`).join("")}</ol>` : ""}</details>` : ""}`;
}

function cardGuide(ctx) {
  const { model, today, ui } = ctx;
  if (!model.hasBenefitsTab || !model.benefits.length) return "";
  const choices = guideChoices(model);
  const notes = reminders(model, today);
  const picked = (ui.cardQuery ?? "").trim().toLowerCase();
  const chip = (label) => `<button type="button" class="chip" data-action="card-pick" data-value="${esc(label)}" aria-pressed="${label.toLowerCase() === picked}">${esc(label)}</button>`;
  // Stores the user actually visits come first; purchase types follow.
  const stores = usualStores(model).map((s) => s.name);
  const first = stores.slice(0, 12), rest = stores.slice(12);
  const types = PURCHASES.filter((p) => !p.store).map((p) => p.label);
  const known = [...stores, ...types].some((label) => label.toLowerCase() === picked);
  return panel("Which card should I use?", `
    <div class="guide">
      <div>
        ${first.length ? `<h3 class="guide-label">Your usual stores and apps</h3>
        <div class="chips wrap" role="group" aria-label="Your usual stores and apps">${first.map(chip).join("")}</div>
        ${rest.length ? `<details class="more-facts"${rest.some((label) => label.toLowerCase() === picked) ? " open" : ""}><summary>More stores</summary><div class="chips wrap" role="group" aria-label="More stores">${rest.map(chip).join("")}</div></details>` : ""}` : ""}
        <h3 class="guide-label">Other purchases</h3>
        <div class="chips wrap" role="group" aria-label="Other purchases">${types.map(chip).join("")}</div>
        ${choices.channels.length ? `<h3 class="guide-label">Where you are buying</h3>
        <div class="seg" role="group" aria-label="Where you are buying">${[["any", "Either"], ["store", "In store"], ["online", "Online"], ...(choices.channels.includes("portal") ? [["portal", "Card’s portal"]] : [])].map(([key, label]) => `<button type="button" data-action="card-channel" data-value="${key}" aria-pressed="${(["store", "online", "portal"].includes(ui.cardChannel) ? ui.cardChannel : "any") === key}">${label}</button>`).join("")}</div>` : ""}
        ${choices.household ? `<h3 class="guide-label">Whose cards</h3>
        <div class="seg" role="group" aria-label="Whose cards">${[["household", "Household"], ["mine", "My cards"], ["others", choices.owners.length === 1 ? `${choices.owners[0]}’s cards` : "Other household cards"]].map(([key, label]) => `<button type="button" data-action="card-scope" data-value="${key}" aria-pressed="${(["mine", "others"].includes(ui.cardScope) ? ui.cardScope : "household") === key}">${esc(label)}</button>`).join("")}</div>` : ""}
        <h3 class="guide-label">How you will pay</h3>
        <div class="seg" role="group" aria-label="How you will pay">${(choices.wallets.some((w) => w !== "apple pay") ? [["any", "Either"], ...choices.wallets.map((w) => [`wallet:${w}`, w.replace(/\b\w/g, (c) => c.toUpperCase())]), ["card", "Card number"]] : [["any", "Either"], ["wallet", "Apple Pay"], ["card", "Card number"]]).map(([key, label]) => `<button type="button" data-action="card-method" data-value="${key}" aria-pressed="${(ui.cardMethod ?? "any") === key}">${label}</button>`).join("")}</div>
        <details class="more-facts"${ui.cardAmount || (picked && !known) ? " open" : ""}><summary>Search a store or estimate rewards</summary>
          <div class="guide-form">
            <label class="field"><span>Store or purchase</span><input id="card-query" type="search" data-input="card-query" autocomplete="off" value="${esc(ui.cardQuery ?? "")}"></label>
            <label class="field"><span>Amount</span><input id="card-amount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" data-input="card-amount" value="${esc(ui.cardAmount ?? "")}"></label>
          </div></details>
      </div>
      <div id="guide-result" aria-live="polite">${cardGuideResult(ctx)}</div>
    </div>
    ${notes.length ? `<ul class="insights reminders">${notes.slice(0, 3).map((n) => `<li class="insight ${n.tone}"><strong>${esc(n.title)}</strong><p>${esc(n.text)}</p></li>`).join("")}</ul>` : ""}
    ${hintMore("For purchases you already planned.", `${first.length ? "Stores come from recorded card activity, not all of your spending. " : ""}“Up to” rates depend on the conditions shown, and how a store is coded is the issuer's call. Rates come from your Card Benefits tab${choices.household ? ". Household cards are compared for rewards only: they are not part of your balances, credit use, spending or deadlines" : ""}.`)}`, { id: "card-guide" });
}

// The credit report block shows a fixed list of report metrics, read from the
// Settings tab by name. Other Settings rows (statement dates, notes, issuer
// figures) never appear here. Every figure hides with Hide amounts.
const REPORT_HEAD = /^credit (score|report)( (source|model|date|bureau|provider|updated|as of|disclosure|disclosure link|link|url))?$/i;
const DISCLOSURE_LINK = "https://help.openai.com/en/articles/20001222-finances-in-chatgpt#credit-score-disclosure";
const BUREAU_WORD = /^(credit report|experian|equifax|transunion|bureau|bureau[- ]reported|reported|total reported|total)\s+/i;
// [metric name pattern, how to show it, needs a bureau word in front]
const REPORT_METRICS = [
  [/^(on.?time )?payment history$|^on.?time payments?$/, "percent", false],
  [/^late payments?$/, "count", false],
  [/^(credit )?utili[sz]ation$/, "percent", false],
  [/^(credit )?limits?$/, "money", true],
  [/^balances?$/, "money", true],
  [/^available credit$/, "money", true],
  [/^oldest account( age)?$|^(oldest )?account age$|^age of oldest account$/, "age", false],
  [/^((hard )?(credit )?inquiries|credit checks)$/, "count", false],
  [/^(open|total) accounts$/, "count", false],
];
// "Amex reported limit": one account's figure as the bureau last had it.
const ACCOUNT_REPORTED = /^(?!total\b|credit\b|experian\b|bureau\b|reported\b)(\S.*?) (?:bureau[- ])?reported (?:credit )?(limit|balance|utili[sz]ation|date|as of)\b/i;

function reportKind(key) {
  let name = key.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  let bureau = false;
  for (let m = name.match(BUREAU_WORD); m; m = name.match(BUREAU_WORD)) { bureau = true; name = name.slice(m[0].length); }
  name = name.replace(/^credit (?=utili|limit|inquir)/, (w) => w);
  const hit = REPORT_METRICS.find(([pattern, , needs]) => pattern.test(name) && (!needs || bureau));
  return hit ? hit[1] : null;
}

function reportValue(key, raw, kind, f) {
  const value = String(raw).trim();
  if (f.masked && /\d/.test(value)) return "Hidden";
  const n = Number(value.replace(/[%$,]/g, ""));
  const numeric = value !== "" && Number.isFinite(n);
  if (kind === "percent" && numeric) return `${(/%/.test(value) || n > 1 ? n : n * 100).toFixed(2)}%`;
  if (kind === "money" && numeric) return f.money(Math.round(n * 100));
  if (kind === "age") {
    const parts = value.match(/(\d+)\s*y\w*\W*(?:(\d+)\s*m\w*)?/i);
    const months = parts ? Number(parts[1]) * 12 + Number(parts[2] ?? 0) : numeric ? Math.round(/month/i.test(key) ? n : n * 12) : null;
    if (months !== null) return `${Math.floor(months / 12)} years, ${months % 12} months`;
  }
  return esc(value);
}

function creditReport(model, f) {
  const score = setting(model, "Credit score").trim();
  const source = setting(model, "Credit score source", "Credit report source", "Credit score bureau", "Credit score provider");
  const scoreModel = setting(model, "Credit score model");
  const date = setting(model, "Credit score date", "Credit report date", "Credit score updated", "Credit score as of");
  const entries = Object.entries(model.settings).filter(([key, value]) => !REPORT_HEAD.test(key.trim()) && String(value).trim() && String(value).length <= 40);
  const rows = entries.map(([key, value]) => [key, value, reportKind(key)]).filter((r) => r[2]);
  const perAccount = entries.filter(([key]) => ACCOUNT_REPORTED.test(key.trim())).map(([key, value]) => [key, value, { limit: "money", balance: "money", utilization: "percent", utilisation: "percent" }[key.trim().match(ACCOUNT_REPORTED)[2].toLowerCase()] ?? "text"]);
  if (!/^\d{3}$/.test(score)) {
    return empty("Credit score not available", `${score ? `Your sheet says: ${score}. ` : ""}A score appears only when a verified one is in your sheet. It is never estimated.`);
  }
  const link = [setting(model, "Credit score disclosure link", "Credit score link"), /vantage/i.test(scoreModel) ? DISCLOSURE_LINK : ""].find((u) => /^https:\/\//.test(u));
  const disclosure = setting(model, "Credit score disclosure")
    || (scoreModel ? `Calculated on the ${scoreModel} model. Your ${scoreModel}${source ? ` from ${source}` : ""} indicates your credit risk level and is not used by all lenders, so your lender may use a different score.` : "");
  return `<span class="label">Credit score${scoreModel ? ` · ${esc(scoreModel)}` : ""}</span>
    <strong class="figure-md num">${f.masked ? "•••" : esc(score)}</strong>
    <p class="hint">${esc([source, date ? `report of ${/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ? formatDate(date.trim(), { year: true }) : date}` : ""].filter(Boolean).join(" · ") || "Source and report date are not recorded.")}</p>
    ${rows.length ? `<h3 class="guide-label">From your credit report</h3>
    <dl class="facts report">${rows.map(([key, value, kind]) => `<div><dt>${esc(key)}</dt><dd class="num">${reportValue(key, value, kind, f)}</dd></div>`).join("")}</dl>` : ""}
    ${perAccount.length ? `<h3 class="guide-label">Single accounts, as last reported</h3>
    <dl class="facts report">${perAccount.map(([key, value, kind]) => `<div><dt>${esc(key)}</dt><dd class="num">${reportValue(key, value, kind, f)}</dd></div>`).join("")}</dl>
    <p class="hint">Reported on the report date. The card's current balance is under My credit cards.</p>` : ""}
    ${disclosure ? `<p class="hint">${esc(disclosure)}${link ? ` <a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Learn more</a>` : ""}</p>` : ""}`;
}

export function credit(ctx) {
  const { model, today, f } = ctx;
  const cardList = buildCards(model, today);
  const dl = buildDeadlines(model, today);
  const plan = paymentPlan(model, today, { masked: f.masked });
  const allTips = insights(model, today, { masked: f.masked }).filter((i) => i.tags.includes("credit") && !i.tags.includes("bills") && !i.tags.includes("planner"));
  const generalTips = allTips.filter((t) => !cardList.some((c) => c.name === t.account)).slice(0, 3);
  const agg = aggregateUtilization(cardList);

  // A. What to do next: three actions in view, the rest on tap.
  const step = (p, i) => `<li class="${p.optional ? "optional" : p.tone}">
      <div class="plan-kind">${planKind(p)}</div>
      <div class="plan-head"><strong>${i + 1}. ${esc(p.title)}</strong><span class="num">${p.amount === null ? "Check statement" : f.money(p.amount)}<span class="meta block">${esc(p.amount === null ? "Amount not confirmed" : p.amountLabel)}</span></span></div>
      <p>${esc(p.why)}</p><p class="do">${esc(p.action)}</p></li>`;
  const payNext = panel("Payments", plan.length ? `<ol class="plan">${plan.slice(0, 3).map(step).join("")}</ol>
      ${plan.length > 3 ? `<details class="more-facts"><summary>${plan.length - 3} more</summary><ol class="plan">${plan.slice(3).map((p, i) => step(p, i + 3)).join("")}</ol></details>` : ""}
      ${dl.length ? `<details class="more-facts"><summary>Calendar and every due date</summary>${calendar(dl, today)}<ul class="bills">${dl.map((d) => billRow(d, f, accountNamer(model))).join("")}</ul>
        <p class="hint">Pay by is the date in your sheet, or two days before the official due date. A payment shows as paid only when your sheet says so.</p></details>` : ""}
      ${hintMore("Required payments come first; optional early payments are marked.", "MoneySpace never makes a payment. You pay in the issuer's app.")}`
    : dl.length ? `${calendar(dl, today)}<ul class="bills">${dl.map((d) => billRow(d, f, accountNamer(model))).join("")}</ul>` : empty("Nothing to pay right now", "No open due dates or high balances are recorded."));

  // B. One card, one place: balance and pay-by date in view, the rest on tap.
  const fact = (label, value, missing = false) => `<div><dt>${label}</dt><dd class="num ${missing ? "warn-text" : ""}">${value}</dd></div>`;
  const perkLine = ({ rule, state }) => `<li class="${state}"><strong class="rate">${isMultiplier(rule) ? "Match" : esc(formatRate(rule))}</strong><span>${esc(rule.category || "Purchases")}${state === "upcoming" ? ` <span class="meta">from ${esc(formatDate(rule.start))}</span>` : ""}${state === "expired" ? ' <span class="meta">ended</span>' : ""}${rule.end && state === "active" ? ` <span class="meta">until ${esc(formatDate(rule.end))}</span>` : ""}${!rule.end && rule.endText ? ` <span class="meta">${esc(rule.endText)}</span>` : ""}${rule.cap && !f.masked ? ` <span class="meta">cap ${esc(rule.cap)}</span>` : ""}${needsActivation(rule) && state !== "expired" ? ' <span class="meta">activation required</span>' : ""}</span>${isConfirmed(rule) ? "" : '<span class="tag check">Unconfirmed</span>'}</li>`;
  const placed = assignOffers(model);
  const cardPanels = cardList.map((c, i) => {
    const d = c.deadline;
    const rules = cardBenefits(model, today, c);
    const top = rules.find((b) => b.state === "active" && b.rule.rate !== null && !isMultiplier(b.rule));
    const need = c.utilization === null ? null : payToReach(c.balance, c.limit, HIGH_UTILIZATION);
    const tips = allTips.filter((t) => t.account === c.name && !/utilization/i.test(t.title)).slice(0, 2);
    const tone = d ? STATE_TONE[d.state] : "";
    return `<article class="ccard">
      <div class="ccard-face ${CARD_TONES[i % CARD_TONES.length]}">
        <div><span class="ccard-name">${esc(accountNamer(model)(c.name, c.id))}</span><strong class="num ${c.balance === null ? "small" : ""}">${f.money(c.balance, "Balance not recorded")}</strong><span class="ccard-sub">${c.limit === null ? "Limit not recorded" : `of ${f.money(c.limit)} limit`} · ${esc(ageText(c.snapshot, today))}</span></div>
        ${ring(c.utilization, f.masked)}
      </div>
      <div class="ccard-due ${tone}">
        <strong>${d && d.payBy ? `${d.state === "paid" ? "Paid" : "Pay by"} ${esc(formatDate(d.payBy))}` : "No pay-by date recorded"}</strong>
        <span>${d && d.due ? `Official due date ${esc(formatDate(d.due))}` : "Due date not recorded"} · ${d && d.state === "paid" ? "Statement settled" : d && d.statement !== null ? `Statement ${f.money(d.statement)}` : "Statement amount not confirmed: check the issuer app"}${c.lastPayment && d && d.state !== "paid" && d.payBy && c.lastPayment.date >= addDays(d.payBy, -25) ? ` · Payment of ${f.money(c.lastPayment.amount)} recorded ${esc(formatDate(c.lastPayment.date))}, not yet marked settled` : ""}</span>
        ${top ? `<span>Best reward: <b class="rate">${ruleConditions(top.rule, { masked: true }).length ? "up to " : ""}${esc(formatRate(top.rule))}</b> ${esc(top.rule.category)}${ruleConditions(top.rule, { masked: true }).length ? ` · ${esc(ruleConditions(top.rule, { masked: true }).join(" · "))}` : ""}</span>` : ""}
      </div>
      <details class="more-facts"><summary>Card details and benefits</summary>
        <dl class="facts">
          ${fact("Available credit", f.money(c.available, "Unknown"), c.available === null)}
          ${fact("Credit limit", f.money(c.limit), c.limit === null)}
          ${fact("Statement amount", d ? f.money(d.statement, "Check statement") : "Check statement", !d || d.statement === null)}
          ${fact("Minimum payment", d ? f.money(d.minimum, "Check statement") : "Check statement", !d || d.minimum === null)}
          ${fact("Pay by", d && d.payBy ? esc(formatDate(d.payBy, { year: true })) : "Not recorded", !d || !d.payBy)}
          ${fact("Official due date", d && d.due ? esc(formatDate(d.due, { year: true })) : "Not recorded", !d || !d.due)}
          ${fact("Statement closes", c.closing ? esc(formatDate(c.closing, { year: true })) : "Check issuer", !c.closing)}
          ${fact("Last payment", c.lastPayment ? `${f.money(c.lastPayment.amount)} on ${esc(formatDate(c.lastPayment.date))}` : "None recorded", false)}
          ${c.activityThrough ? fact("Transactions", `${c.activityThrough.count} recorded through ${esc(formatDate(c.activityThrough.date))}`, false) : ""}
        </dl>
        <h3>Rewards</h3>
        ${rules.length ? `<ul class="perks">${rules.map(perkLine).join("")}</ul>` : `<p class="hint">${model.hasBenefitsTab ? "No reward rules recorded for this card." : "Your sheet has no Card Benefits tab yet."}</p>`}
        ${placed.byAccount.get(model.accounts.find((a) => a.name === c.name))?.length ? `<h3>Offers and bonuses</h3>${offerList(placed.byAccount.get(model.accounts.find((a) => a.name === c.name)), today, f)}` : ""}
        <h3>Credit health</h3>
        ${c.utilization === null ? `<p class="hint">Needs both a balance and a limit to work out how much of the limit is in use.</p>` : `
          <p class="hint">${f.percent(c.utilization)} of the limit is in use. ${need === 0 ? "That is at or below 30%." : `Paying <strong class="num">${f.money(need)}</strong> before the statement closes would bring it to 30%. This is optional, and no change in a credit score is promised.`}</p>
          ${f.masked ? "" : `<div class="calc-row"><label class="field inline"><span>Try a payment of</span><input type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" id="calc-${i}" data-input="calc" data-balance="${c.balance}" data-limit="${c.limit}" data-out="calc-out-${i}"></label>
            <output id="calc-out-${i}" for="calc-${i}" class="num" aria-live="polite"></output></div>`}`}
        ${tips.map((t) => `<p class="hint"><strong>${esc(t.title)}.</strong> ${esc(t.action)}</p>`).join("")}
        ${c.missing.length ? `<p class="hint warn-text">Still to confirm: ${esc(c.missing.join(", "))}.</p>` : ""}
      </details>
    </article>`;
  }).join("");
  const cardsPanel = panel("My credit cards", cardList.length ? `<div class="card-grid">${cardPanels}</div>
      ${hintMore("The balance shown is what was owed when it was last updated, not the amount due.", "The ring is how much of the limit is in use.")}`
    : empty("No credit cards listed", "Add cards to the Accounts tab with type Credit."));

  // D. Credit improvement. What the bureau last reported and what the cards
  // show today are different dates and accounts, so they sit apart.
  const improve = panel("Credit improvement", `<div class="improve">
      <div>${creditReport(model, f)}
        <h3 class="guide-label">From today's card balances</h3>
        ${hintMore(agg.ratio === null ? "No card has both a balance and a limit recorded." : `Across ${agg.included.length} of ${cardList.length} cards, ${f.percent(agg.ratio)} of your limits is in use.`, "This uses the balances in your sheet, so it can differ from the report above.")}</div>
      <div>${generalTips.length ? `<ul class="insights">${generalTips.map((t) => insightItem(t)).join("")}</ul>` : hintMore("Paying each statement in full and on time is what builds credit.", "Carrying a balance or paying interest does not.")}
        <details class="terms"><summary>What these words mean</summary><dl>
          <div><dt>Official due date</dt><dd>The last day to pay at least the minimum without a late mark.</dd></div>
          <div><dt>Statement closes</dt><dd>The day the billing cycle ends. The balance on this day is usually what gets reported.</dd></div>
          <div><dt>Statement amount</dt><dd>What you owed when the statement closed. Paying it in full by the due date avoids interest.</dd></div>
          <div><dt>Utilization</dt><dd>How much of a card's limit is in use. Lower is generally better.</dd></div>
        </dl></details></div>
    </div>`);

  // Each link carries a long label and a short one. The short one shows on
  // narrow screens only; the accessible name is always the long label.
  const sections = [["guide", "Use a card", "Use"], ["payments", "Payments", "Pay"], ["cards", "My cards", "Cards"], ["health", "Credit health", "Health"]];
  const selected = sections.some(([key]) => key === ctx.ui.creditTab) ? ctx.ui.creditTab : "guide";
  const tabs = `<nav class="tabs credit-tabs" aria-label="Card views">${sections.map(([key, label, short]) => `<a href="#/credit/${key}"${selected === key ? ' aria-current="page"' : ""} aria-label="${label}"><span class="long">${label}</span><span class="short" aria-hidden="true">${short}</span></a>`).join("")}</nav>`;
  const content = selected === "payments" ? payNext : selected === "cards" ? cardsPanel : selected === "health" ? improve : cardGuide(ctx) || empty("No reward rules recorded", "Add card benefits in your private spreadsheet.");
  return `<div class="stack">${tabs}${content}</div>`;
}
