// Page renderers. Each returns an HTML string built from the decoded model.
// All sheet text is escaped; all amounts go through the masking formatters.

import { avatar, donut, esc, icon, rich, palette, panel, ring, stub, empty } from "./html.mjs";
import { addDays, daysBetween, formatDate, formatMonth, relativeDays } from "../dates.mjs";
import { sumCents, toCents } from "../money.mjs";
import { setting } from "../schema.mjs";
import {
  completeMonths, aggregateUtilization, cards as buildCards, deadlines as buildDeadlines, freshness, isCardPayment, isPartialMonth, regionSetting, sourceKind,
  isRemittance, limitedCoverage, monthComparison, monthSpending, periodMonths, periodSpending, months, openDeadlines, payToReach, totals,
} from "../calc.mjs";
import { HIGH_UTILIZATION, insights, paymentPlan } from "../planner.mjs";
import { analyze, isSpending, periodOf, recurring, signed } from "../analytics.mjs";
import { PURCHASES, assignOffers, benefitActions, cardBenefits, feeStatus, feeYearly, isMultiplier, formatRate, isConfirmed, needsActivation, offerConfirmed, offerProgress, offerState, recommend, reminders, ruleConditions, usualStores } from "../benefits.mjs";

const STATE_LABEL = {
  overdue: "Past due date, confirm payment", "past-target": "Past your target date", "due-soon": "Due soon",
  upcoming: "Upcoming", paid: "Marked paid", undated: "No due date recorded",
};
const STATE_TONE = { overdue: "bad", "past-target": "warn", "due-soon": "warn", upcoming: "", paid: "good", undated: "warn" };
const CARD_TONES = ["coral", "sky", "lav", "mint", "butter"];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function billRow(d, f) {
  const when = d.due ? `Official due date ${formatDate(d.due)}${d.state === "paid" ? "" : `, ${relativeDays(d.daysToDue)}`}` : "Due date not recorded";
  return `<li class="bill ${STATE_TONE[d.state]}">${stub(d.payBy)}
    <div class="bill-main"><strong>${esc(d.account)}</strong><span>${esc(when)}</span></div>
    <div class="bill-side"><strong class="num">${d.amountDue === null ? "Check statement" : f.money(d.amountDue)}</strong><span class="state ${STATE_TONE[d.state]}">${STATE_LABEL[d.state]}</span></div>
  </li>`;
}

// What kind of payment this is, and by when.
function planKind(p) {
  const kind = p.optional ? ["optional", "Optional"] : p.priority === 2 && p.amount === null ? ["check", "Needs checking"] : p.priority <= 2 ? ["required", "Required"] : p.priority === 3 && p.amount !== null ? ["later", "Not due yet"] : ["check", "Needs checking"];
  const when = p.optional ? (p.payBy ? `before ${formatDate(p.payBy)}` : "before the statement closes") : p.payBy ? `by ${formatDate(p.payBy)}` : "no date recorded";
  return `<span class="tag ${kind[0]}">${kind[1]}</span><span class="meta">${esc(when)}</span>`;
}

function insightItem(i, compact = false) {
  if (compact) return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p class="do">${esc(i.action)}</p></li>`;
  return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p>${esc(i.what)} ${esc(i.why)}</p><p class="do">${esc(i.action)}</p><span class="meta">${esc(i.account)}</span></li>`;
}

// Category colours are worked out once per sheet read and reused everywhere.
const palettes = new WeakMap();
function colorOf(model) {
  if (!palettes.has(model)) palettes.set(model, palette([...model.spending.map((r) => r.category), ...model.zolve.map((r) => r.category)]));
  return palettes.get(model);
}

const share = (amount, total) => { const p = (100 * Math.max(0, amount)) / total; return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`; };

// One offer or benefit, shown inside the account it belongs to. Amounts in
// its text are hidden with everything else in privacy mode.
function offerItem(o, today, f) {
  const state = offerState(o, today);
  const show = (value) => (f.masked ? "Hidden" : esc(value));
  const line = (label, value) => (value ? `<p><span class="meta">${label}</span> ${value}</p>` : "");
  const more = [o.notes && !f.masked ? note(o.notes, f) : "", /^https:\/\//.test(o.source ?? "") ? `<a href="${note(o.source, f)}" target="_blank" rel="noopener noreferrer">Source</a>` : o.source && !f.masked ? `Source: ${note(o.source, f)}` : ""].filter(Boolean);
  const details = more.length ? `<details class="offer-more"><summary>Conditions and source</summary>${more.map((m) => `<p>${m}</p>`).join("")}</details>` : "";
  const when = o.deadline ? esc(formatDate(o.deadline, { year: true })) : esc(o.deadlineText);

  if (state === "fee") {
    const met = feeStatus(o), yearly = feeYearly(o);
    const tag = met === "met" ? '<span class="tag good">Looks avoided</span>' : met === "unmet" ? '<span class="tag check">Not avoided yet</span>' : '<span class="tag later">Check</span>';
    return `<li class="offer fee ${met}">
      <div class="offer-head"><strong>${esc(o.offer || "Account fee")}</strong>${tag}</div>
      ${line("Fee", o.reward ? show(o.reward) : "")}
      ${line("How to avoid it", o.requirement ? show(o.requirement) : "")}
      ${line("Where you stand", o.progress || o.status ? show(o.progress || o.status) : "Not recorded")}
      ${yearly && met !== "met" ? line("If not avoided", `up to <span class="num">${f.money(yearly)}</span> a year`) : ""}
      ${details}</li>`;
  }
  const ratio = state === "open" ? offerProgress(o) : null;
  const TAGS = { goal: '<span class="tag good">Your goal</span>', expected: '<span class="tag later">Expected, not received</span>', completed: '<span class="tag good">Completed</span>', ended: '<span class="tag later">Ended</span>' };
  const tag = TAGS[state] ?? (offerConfirmed(o) ? '<span class="tag optional">Open</span>' : '<span class="tag check">Unconfirmed</span>');
  return `<li class="offer ${state}">
    <div class="offer-head"><strong>${esc(o.offer || "Offer")}</strong>${tag}</div>
    ${line(state === "expected" ? "Amount" : "Reward", o.reward ? show(o.reward) : "")}
    ${line(state === "goal" ? "Goal" : "What it takes", o.requirement ? show(o.requirement) : "")}
    ${line(state === "expected" ? "Expected" : "By", when)}
    ${o.progress ? `${line("Progress", show(o.progress))}${ratio === null ? "" : f.bar(ratio, "good")}` : ""}
    ${details}</li>`;
}

// Fees first, then what is still open, then goals, then what is finished.
const OFFER_ORDER = ["fee", "open", "expected", "goal", "completed", "ended"];
const offerList = (list, today, f) => (list?.length ? `<ul class="offers">${[...list].sort((a, b) => OFFER_ORDER.indexOf(offerState(a, today)) - OFFER_ORDER.indexOf(offerState(b, today))).map((o) => offerItem(o, today, f)).join("")}</ul>` : "");

// A panel that stays closed until asked for: title and a one-line summary.
const fold = (title, meta, body, open = false) => `<details class="panel fold"${open ? " open" : ""}><summary><h2>${esc(title)}</h2><span class="meta">${esc(meta)}</span></summary><div class="fold-body">${body}</div></details>`;

// Free text from the sheet can carry amounts, so Hide amounts hides it too.
const note = (text, f) => (f.masked ? "Hidden" : rich(text));

// One switch for the whole app. A real switch control, not a chip.
const housingSwitch = (on) => `<button type="button" class="switch" role="switch" data-action="toggle-housing" aria-checked="${on}"><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>Exclude housing</button>`;

// A group's total as it can honestly be shown: nothing recorded is said so,
// and a part-known total is marked as incomplete. Never a made-up zero.
function groupMoney(sums, type, cents, f) {
  const c = sums.coverage[type];
  if (c.count && !c.known) return '<span class="unknown">Value not recorded</span>';
  return `${f.money(cents)}${c.known < c.count ? ` <span class="meta partial">${c.known} of ${c.count} recorded</span>` : ""}`;
}

// Donut plus a legend that carries every number, so the chart is never the
// only place a figure lives.
function spendingChart(spend, f, colorKey, limit = 0) {
  if (!spend.hasData) return empty("No spending recorded", `Your sheet has no Spending rows for ${formatMonth(spend.month)}.`);
  let list = spend.categories.filter((c) => c.amount !== 0);
  if (limit && list.length > limit) {
    const rest = list.slice(limit - 1);
    list = [...list.slice(0, limit - 1), { category: `${rest.length} other categories`, amount: sumCents(rest.map((c) => c.amount)), housing: false }];
  }
  const centre = spend.housing > 0 ? ["Outside housing", spend.excludingHousing] : ["Recorded", spend.total];
  return `<div class="chart">
    <div class="donut">${donut(list.map((c) => ({ value: c.amount, key: colorKey(c.category) })), f.masked)}<div class="donut-mid"><span>${centre[0]}</span><strong class="num">${f.money(centre[1])}</strong></div></div>
    <ul class="legend">${list.map((c) => `<li><i class="sw ${colorKey(c.category)}"></i><span>${esc(c.category)}${c.housing ? ' <span class="meta">Fixed</span>' : ""}</span><strong class="num">${f.money(c.amount)}</strong><span class="meta num share">${spend.total > 0 && !f.masked ? share(c.amount, spend.total) : ""}</span></li>`).join("")}</ul>
  </div>`;
}

// ---- Home -------------------------------------------------------------------

const PERIODS = [["month", "This month"], ["3", "Last 3 months"], ["6", "Last 6 months"], ["year", "This year"], ["custom", "Custom period"]];
const shortMoney = (cents, symbol = "$") => { const d = cents / 100; return Math.abs(d) >= 100000 && symbol === "₹" ? `₹${(d / 100000).toFixed(1)}L` : Math.abs(d) >= 1000 ? `${symbol}${(d / 1000).toFixed(1)}K` : `${symbol}${Math.round(d)}`; };

// US and India are two separate sets of figures, each in its own currency.
// The switch appears only when the sheet has India tabs.
export const regionPicker = (region) => `<div class="seg" role="group" aria-label="Country">${[["us", "US"], ["india", "India"]].map(([key, label]) => `<button type="button" data-action="region" data-value="${key}" aria-pressed="${region === key}">${label}</button>`).join("")}</div>`;

// Recorded spending over a chosen period: totals, a bar per month, and each
// category with its month-by-month shape. Incomplete months are named.
function overview(ctx) {
  const { model, today, f, ui } = ctx;
  const all = months(model);
  if (!all.length) return empty("No spending recorded", "Your sheet has no Spending rows yet.");
  const period = PERIODS.some(([key]) => key === ui.period) ? ui.period : "month";
  const from = all.includes(ui.from) ? ui.from : all[Math.min(all.length - 1, 5)], to = all.includes(ui.to) ? ui.to : all[0];
  const noHousing = Boolean(ui.noHousing);
  const data = periodSpending(model, periodMonths(model, today, period, from, to), today);
  const colorKey = colorOf(model);
  const pick = (id, label, value) => `<label class="select"><span class="sr">${label}</span><select data-change="${id}">${all.map((m) => `<option value="${m}"${m === value ? " selected" : ""}>${esc(formatMonth(m))}</option>`).join("")}</select></label>`;
  const controls = `<div class="ov-tools">
    <label class="select"><span class="sr">Period</span><select data-change="period">${PERIODS.map(([key, label]) => `<option value="${key}"${key === period ? " selected" : ""}>${label}</option>`).join("")}</select></label>
    ${period === "custom" ? `${pick("from", "From", from)}<span class="meta">to</span>${pick("to", "To", to)}` : ""}
    ${housingSwitch(noHousing)}</div>`;
  if (!data.months.length) return `${controls}${empty("No spending recorded for this period", "Pick another period.")}`;

  const value = (m) => (noHousing ? m.other : m.total);
  const total = noHousing ? data.other : data.total;
  const cats = data.categories.filter((c) => c.amount !== 0 && !(noHousing && c.housing));
  const notes = [
    ...data.months.filter((m) => m.limited).map((m) => `${formatMonth(m.month).split(" ")[0]} holds ${m.limited} records only`),
    ...data.months.filter((m) => m.partial).map((m) => `${formatMonth(m.month).split(" ")[0]} is still in progress`),
  ];
  const coverage = regionSetting(model, "Spending coverage", "Spending history coverage", "Spending notes");
  const caveat = `<p class="hint">Recorded spending only, not every account for every month.${notes.length ? ` ${esc(notes.join(". "))}.` : ""}${coverage ? ` ${rich(coverage)}` : ""}</p>`;

  if (data.months.length === 1) {
    const m = data.months[0];
    const spend = monthSpending(model, m.month);
    const shown = noHousing ? { ...spend, categories: spend.categories.filter((c) => !c.housing), total: spend.excludingHousing, housing: 0 } : spend;
    return `${controls}<p class="ov-title">${esc(formatMonth(m.month))}${m.partial ? " so far" : ""}</p>${spendingChart(shown, f, colorKey, 7)}${caveat}`;
  }

  const stat = (label, amount, sub = "") => `<div><dt>${label}</dt><dd class="num">${f.money(amount)}</dd>${sub ? `<span class="meta">${sub}</span>` : ""}</div>`;
  const stats = `<dl class="ov-stats">
    ${stat(noHousing ? "Recorded, without housing" : "Total recorded", total, plural(data.months.length, "month"))}
    ${stat("Average a month", Math.round(total / data.months.length))}
    ${noHousing ? "" : stat("Housing", data.housing)}
    ${noHousing ? "" : stat("Everything else", data.other)}</dl>`;

  // Bars: everything else at the base, housing stacked on top.
  const step = 64, barW = 30, top = 22, base = 132, height = 156;
  // Few months keep their bar width: the drawing is never narrower than six slots.
  const width = Math.max(6, data.months.length) * step, pad = (width - data.months.length * step) / 2;
  const peak = Math.max(1, ...data.months.map(value));
  const scale = (cents) => (Math.max(0, cents) / peak) * (base - top);
  const bars = data.months.map((m, i) => {
    const x = pad + i * step + (step - barW) / 2, other = scale(m.other), housing = noHousing ? 0 : scale(m.housing);
    const label = `<text class="ov-x" x="${x + barW / 2}" y="${height - 6}" text-anchor="middle">${esc(formatMonth(m.month).slice(0, 3))}${m.limited || m.partial ? "*" : ""}</text>`;
    if (f.masked) return label;
    return `<rect class="ov-other" x="${x}" y="${(base - other).toFixed(1)}" width="${barW}" height="${other.toFixed(1)}" rx="4"/>
      ${housing > 0 ? `<rect class="ov-housing" x="${x}" y="${(base - other - housing - 1).toFixed(1)}" width="${barW}" height="${housing.toFixed(1)}" rx="4"/>` : ""}
      <text class="ov-v" x="${x + barW / 2}" y="${(base - other - housing - 7).toFixed(1)}" text-anchor="middle">${shortMoney(value(m), f.symbol)}</text>${label}`;
  }).join("");
  const chart = `<figure class="ov-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Recorded spending by month">
      <line class="ov-base" x1="0" x2="${width}" y1="${base + 0.5}" y2="${base + 0.5}"/>${bars}</svg>
    <figcaption>${noHousing ? "" : '<span><i class="sw ov-sw-housing"></i>Housing</span>'}<span><i class="sw ov-sw-other"></i>${noHousing ? "Spending without housing" : "Everything else"}</span>${notes.length ? '<span class="meta">* incomplete month</span>' : ""}</figcaption></figure>`;

  // Each category: total, monthly average, share, and its shape over the period.
  const spark = (c) => {
    const max = Math.max(1, ...c.byMonth);
    return `<svg class="ov-spark ${colorKey(c.category)}" viewBox="0 0 ${c.byMonth.length * 7} 20" aria-hidden="true" focusable="false">${f.masked ? "" : c.byMonth.map((amount, i) => { const h = Math.max(1, (Math.max(0, amount) / max) * 18); return `<rect x="${i * 7}" y="${(20 - h).toFixed(1)}" width="5" height="${h.toFixed(1)}" rx="1"/>`; }).join("")}</svg>`;
  };
  const shownCats = cats.slice(0, 8);
  const table = `<table class="ov-cats"><thead><tr><th scope="col">Category</th><th scope="col">By month</th><th scope="col" class="r">Total</th><th scope="col" class="r">A month</th><th scope="col" class="r">Share</th></tr></thead><tbody>
    ${shownCats.map((c) => `<tr><th scope="row"><i class="sw ${colorKey(c.category)}"></i>${esc(c.category)}</th><td>${spark(c)}</td><td class="r num">${f.money(c.amount)}</td><td class="r num">${f.money(Math.round(c.amount / data.months.length))}</td><td class="r num meta">${total > 0 && !f.masked ? share(c.amount, total) : ""}</td></tr>`).join("")}
    </tbody></table>${cats.length > shownCats.length ? `<p class="hint">${cats.length - shownCats.length} smaller categories are in Spending.</p>` : ""}`;
  return `${controls}${stats}${chart}${table}${caveat}`;
}


export function home(ctx) {
  const { model, today, f } = ctx;
  const sums = totals(model);
  const month = months(model)[0] ?? null;
  const spend = month ? monthSpending(model, month) : null;
  const dl = openDeadlines(buildDeadlines(model, today));
  const plan = paymentPlan(model, today, { masked: f.masked });
  const tips = insights(model, today, { masked: f.masked }).filter((i) => !i.tags.includes("bills")).slice(0, 3);
  const count = (type) => model.accounts.filter((a) => a.type === type);

  const whole = Math.max(1, sums.cash + sums.investments + sums.debt);
  const seg = (value) => (f.masked ? 0 : (100 * Math.max(0, value)) / whole);
  const mix = `<svg class="mix" width="100%" height="10" aria-hidden="true" focusable="false">
      <rect class="mix-track" width="100%" height="10" rx="5"/>
      <rect class="mix-cash" width="${seg(sums.cash).toFixed(2)}%" height="10" rx="5"/>
      <rect class="mix-invest" x="${seg(sums.cash).toFixed(2)}%" width="${seg(sums.investments).toFixed(2)}%" height="10" rx="5"/>
      <rect class="mix-debt" x="${(seg(sums.cash) + seg(sums.investments)).toFixed(2)}%" width="${seg(sums.debt).toFixed(2)}%" height="10" rx="5"/>
    </svg>`;
  const stat = (key, label, value, sub) => `<div class="stat"><dt><i class="dot ${key}"></i>${label}</dt><dd class="num">${value}</dd><span class="meta">${sub}</span></div>`;
  const creditCards = count("credit");
  const owedParts = [creditCards.length ? plural(creditCards.length, "card") : "", sums.counts.loan ? plural(sums.counts.loan, "loan") : "", sums.counts.liability ? plural(sums.counts.liability, "other balance") : ""].filter(Boolean).join(", ");
  const summary = `<section class="panel summary" aria-label="Financial summary">
    <div class="summary-main">
      <span class="label">Tracked net worth</span>
      <strong class="figure num">${sums.hasAccounts ? f.money(sums.netWorth) : "No accounts"}</strong>
      ${mix}
      <span class="meta">${sums.partial ? `Known balances only · ${esc(sums.missing.map((a) => a.name).join(", "))} not recorded` : "All listed accounts have a recorded balance"}</span>
    </div>
    <dl class="stats">
      ${stat("cash", "In the bank", groupMoney(sums, "bank", sums.cash, f), plural(count("bank").length, "account"))}
      ${stat("invest", "Investments", groupMoney(sums, "investment", sums.investments, f), plural(count("investment").length, "account"))}
      ${stat("debt", sums.counts.loan || sums.counts.liability ? "Owed" : "Card balances", f.money(sums.debt + sums.loans + sums.liabilities), sums.counts.loan || sums.counts.liability ? owedParts : `${creditCards.filter((a) => a.balance !== null).length} of ${plural(creditCards.length, "card")} recorded`)}
      ${stat("spent", `Spent in ${month ? esc(formatMonth(month).split(" ")[0]) : "this month"}`, spend ? f.money(spend.total) : "No data", month && isPartialMonth(month, today) ? "so far" : "recorded")}
    </dl>
  </section>`;

  const attention = panel("Upcoming payments", `
    ${dl.length ? `<ul class="bills">${dl.slice(0, 3).map((d) => billRow(d, f)).join("")}</ul>` : empty("No open payments recorded", "Add due dates to the Deadlines tab to see them here.")}
    <p class="hint">The date on the left is your pay-by date, two days before the official due date.</p>`,
    { cls: "area-attention", aside: '<a class="more" href="#/credit">Credit & Bills</a>' });

  const spending = panel("Spending overview", overview(ctx), { cls: "area-spending", aside: '<a class="more" href="#/spending">All spending</a>' });

  // At most three things to do: the next payment first, then what the data flags.
  const next = plan[0];
  const todo = [
    ...(next ? [{ tone: next.tone, title: next.title, action: next.why, page: "credit" }] : []),
    // Not the same advice twice: skip a tip about the card the payment step covers.
    ...tips.filter((t) => !(next && t.account === next.account && /utilization/i.test(`${t.title} ${next.title} ${next.why}`))).map((t) => ({ tone: t.tone, title: t.title, action: t.action, page: t.page })),
  ].slice(0, 3);
  const todoPanel = panel("What to do next", todo.length
    ? `<ul class="insights todo">${todo.map((t) => `<li class="insight ${t.tone}"><a href="#/${esc(t.page || "credit")}"><strong>${esc(t.title)}</strong><p>${esc(t.action)}</p></a></li>`).join("")}</ul>`
    : empty("Nothing needs attention", "No rule flagged anything in the current data."), { cls: "area-insights" });

  const perks = benefitActions(model, today);
  const perkPanel = perks.length ? panel("Don't miss your benefits", `<ul class="insights">${perks.map((p) => `<li class="insight mint-tone ${p.tone}"><a href="#/${p.page}"><strong>${esc(p.title)}</strong><p>${f.masked ? "Details hidden" : esc(p.text)}</p></a></li>`).join("")}</ul>`) : "";

  return `${summary}<div class="home-grid"><div class="stack">${spending}${todoPanel}</div><div class="stack home-side">${attention}${perkPanel}</div></div>`;
}

// ---- Spending ---------------------------------------------------------------

// The month control lives in the page header, next to the title.
export function monthPicker(ctx) {
  const { model, ui } = ctx;
  const all = months(model);
  if (all.length < 2) return "";
  const month = all.includes(ui.month) ? ui.month : all[0];
  return `<label class="select"><span class="sr">Month</span><select id="month" data-change="month">${all.map((m) => { const one = limitedCoverage(model, m); return `<option value="${m}"${m === month ? " selected" : ""}>${esc(formatMonth(m))}${one ? ` (${esc(one)} only)` : ""}</option>`; }).join("")}</select></label>`;
}

export function spending(ctx) {
  const { model, today, f, ui } = ctx;
  const all = months(model);
  if (!all.length) return panel("Spending", empty("No spending recorded", "Your sheet has no rows in the Spending tab yet."));
  const month = all.includes(ui.month) ? ui.month : all[0];
  const full = monthSpending(model, month);
  // Exclude housing is one switch for the whole app: totals, shares, the
  // chart and the comparison all drop housing together.
  const noHousing = Boolean(ui.noHousing) && full.housing !== 0;
  const spend = noHousing ? { ...full, categories: full.categories.filter((c) => !c.housing), total: full.excludingHousing, housing: 0 } : full;
  const cmp = monthComparison(model, month, today, { noHousing });
  const partial = isPartialMonth(month, today);
  const india = model.currency === "INR";
  const coverage = regionSetting(model, "Spending coverage", "Spending history coverage", "Spending notes");
  const only = limitedCoverage(model, month);
  const colorKey = colorOf(model);

  const compareText = cmp.available
    ? `${cmp.delta === 0 ? "Same as" : `${f.money(Math.abs(cmp.delta))} ${cmp.delta > 0 ? "more" : "less"} than`} ${formatMonth(cmp.previous)} (${f.money(cmp.priorTotal)})`
    : `${esc(cmp.reason)}${cmp.priorTotal !== undefined ? ` ${formatMonth(cmp.previous)}${cmp.priorLimited ? `, ${esc(cmp.priorLimited)} card only` : ""}: ${f.money(cmp.priorTotal)}.` : ""}`;

  const stat = (label, cents, sub = "") => `<div class="stat"><dt>${label}</dt><dd class="num">${f.money(cents)}</dd>${sub ? `<span class="meta">${sub}</span>` : ""}</div>`;
  const head = `<section class="panel summary spend-summary" aria-label="Month totals">
    <div class="summary-main">
      <span class="label">${only ? `${esc(only)} card spending` : noHousing ? "Spending without housing" : "Total spending"} · ${esc(formatMonth(month))}${partial ? " so far" : ""}</span>
      <strong class="figure num">${f.money(spend.total)}</strong>
      <span class="meta">${compareText}</span>
    </div>
    <dl class="stats">
      ${noHousing || !full.housing ? "" : `${stat("Housing", full.housing)}${stat("Everything else", full.excludingHousing)}`}
    </dl>
    ${full.housing ? `<div class="summary-tools">${housingSwitch(noHousing)}</div>` : ""}
  </section>
  ${only ? `<p class="callout coral"><strong>${esc(only)} card history only</strong> ${esc(formatMonth(month))} holds spending from one card. Other institutions are not recorded for this month, so this is not a full monthly total.</p>` : ""}
  ${india ? `<p class="callout butter"><strong>Recorded spending only</strong> ${coverage ? rich(coverage) : "Only purchases that have been categorised are counted here, so this is not everything spent in India. Bank money in and out is listed separately below."}</p>` : ""}`;

  const sources = [...new Set(spend.rows.map((r) => r.source).filter(Boolean))];
  const breakdown = panel("By category", `${spendingChart(spend, f, colorKey)}
    <details class="more-facts"><summary>About these numbers</summary><p class="hint">Net of refunds and credits. Card repayments and transfers are not counted as spending. ${sources.length ? `Sources: ${esc(sources.join(", "))}.` : ""} The sheet holds category totals, not every merchant, so this is recorded spending only.</p></details>`);

  const detail = analytics(ctx, month, noHousing);
  const activityPanel = transactionsPanel(ctx, month, full, detail);
  const flow = cashFlowPanel(ctx);

  const moved = model.transfers.filter((r) => r.date && r.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
  const remit = sumCents(moved.filter(isRemittance).map((r) => r.amount));
  const repaid = sumCents(moved.filter(isCardPayment).map((r) => r.amount));
  const transfers = fold("Transfers and card repayments", `${moved.length} in ${formatMonth(month)}, not counted as spending`, moved.length ? `
    <p class="lede"><span class="num">${f.money(remit)}</span> sent abroad, <span class="num">${f.money(repaid)}</span> in card repayments</p>
    <div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Type</th><th scope="col" class="r">Amount</th></tr></thead>
    <tbody>${moved.map((r) => `<tr><td>${esc(formatDate(r.date))}</td><td>${esc(r.description)}</td><td>${esc(r.type)}</td><td class="r num">${f.money(r.amount)}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">Money sent abroad is recorded as a transfer. Its purpose is not classified. A card repayment and the matching bank withdrawal are one payment, not two expenses.</p>`
    : empty("No transfers this month", `No Transfers rows are dated in ${formatMonth(month)}.`));

  return `${head}${detail.html}<div class="spend-grid"><div class="stack">${breakdown}${flow}${india && !moved.length ? "" : transfers}</div><div class="stack">${activityPanel}</div></div>`;
}

const TX_PERIODS = [["", "This month"], ["3", "Last 3 months"], ["6", "Last 6 months"], ["all", "Full history"], ["custom", "Custom range"]];
const TX_TYPES = [["", "All types"], ["purchase", "Purchases"], ["refund", "Refunds"], ["moved", "Repayments and transfers"], ["review", "Needs review"]];
const isSpendingType = (r) => r.type === "purchase" || r.type === "refund";
const TX_SORTS = [["", "Highest spending"], ["count", "Most purchases"], ["average", "Highest average"]];
const TYPE_TAG = { purchase: "", refund: '<span class="tag good">Refund</span>', payment: '<span class="tag later">Repayment, not spending</span>', transfer: '<span class="tag later">Transfer, not spending</span>', deposit: '<span class="tag good">Money in</span>', other: "" };

// Where the money went, from individual transactions: one set of filters
// for the merchant ranking, the category drill-down and the list below.
// Totals at the top of the page still come from the Spending tab.
function analytics(ctx, month, noHousing) {
  const { model, f, ui } = ctx;
  const tx = ui.tx ?? {};
  const dated = (model.transactions ?? []).filter((r) => r.date);
  if (!dated.length) return { html: "", data: null, label: formatMonth(month) };
  const colorKey = colorOf(model);
  const every = [...new Set([...months(model), ...dated.map((r) => r.date.slice(0, 7))])].sort();
  // Each year the sheet holds is its own choice, newest first.
  const years = [...new Set(every.map((m) => m.slice(0, 4)))].sort().reverse();
  const periods = [...TX_PERIODS.slice(0, 3), ...years.map((y) => [`y${y}`, y]), ...TX_PERIODS.slice(3)];
  const period = periods.some(([k]) => k === tx.period) ? tx.period : "";
  const from = every.includes(tx.from) ? tx.from : every[Math.max(0, every.length - 6)], to = every.includes(tx.to) ? tx.to : month;
  const list = periodOf(month, period, every, from, to);
  const label = period === "" ? formatMonth(month) : period === "all" ? "full history" : /^y/.test(period) ? period.slice(1) : list.length > 1 ? `${formatMonth(list[0])} to ${formatMonth(list[list.length - 1])}` : formatMonth(list[0] ?? month);
  const a = analyze(model, { months: list, account: tx.account, category: tx.category, subcategory: tx.subcategory, merchant: tx.merchant, type: tx.type, noHousing });

  const select = (key, name, any, values, current) => (values.length < 2 && !current ? "" : `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}"><option value="">${any}</option>${values.map((v) => `<option value="${esc(v)}"${current === v ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`);
  const fixed = (key, name, pairs, current) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${pairs.map(([k, text]) => `<option value="${k}"${(current ?? "") === k ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
  const monthPick = (key, name, value) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${every.map((m) => `<option value="${m}"${m === value ? " selected" : ""}>${esc(formatMonth(m))}</option>`).join("")}</select></label>`;
  const active = ["account", "category", "subcategory", "merchant", "type"].filter((k) => tx[k]).length;
  const filters = `<div class="tx-tools">
    ${fixed("period", "Date range", periods.map(([k, text]) => [k, k === "" ? formatMonth(month) : text]), period)}
    ${period === "custom" ? `${monthPick("from", "From", from)}${monthPick("to", "To", to)}` : ""}
    ${select("category", "Category", "All categories", a.options.categories, tx.category)}
    ${select("subcategory", "Subcategory", "All subcategories", a.options.subcategories, tx.subcategory)}
    ${select("merchant", "Merchant", "All merchants", a.options.merchants, tx.merchant)}
    ${select("account", "Account or card", "All accounts", a.options.accounts, tx.account)}
    ${fixed("type", "Transaction type", TX_TYPES, tx.type)}
    ${active ? `<button type="button" class="link" data-action="tx-clear">Clear ${plural(active, "filter")}</button>` : ""}
  </div>`;

  // How much of the recorded spending has merchant detail behind it.
  const cov = a.coverage;
  const gap = cov ? cov.detailed - cov.recorded : 0;
  const recRow = (name, r) => `<tr><th scope="row">${name}</th><td class="r num">${r.recorded === null ? '<span class="meta">Not summarised</span>' : f.money(r.recorded)}</td><td class="r num">${r.detailed === null ? '<span class="meta">No transactions</span>' : f.money(r.detailed)}</td><td class="r num ${r.difference ? "warn-text" : ""}">${r.difference === null ? "" : r.difference === 0 ? "Matches" : `${r.difference > 0 ? "+" : "−"}${f.money(Math.abs(r.difference))}`}</td></tr>`;
  const recTable = (title, first, rows, name) => (rows.length ? `<h4>${title}</h4><div class="table-wrap"><table class="recon"><thead><tr><th scope="col">${first}</th><th scope="col" class="r">Monthly summary</th><th scope="col" class="r">Transactions</th><th scope="col" class="r">Difference</th></tr></thead><tbody>${rows.map((r) => recRow(name(r), r)).join("")}</tbody></table></div>` : "");
  const recon = cov === null ? "" : `<details class="more-facts recon-more"><summary>Compare with the monthly summaries</summary>
      ${recTable("By month", "Month", cov.byMonth, (r) => esc(formatMonth(r.key)))}${recTable("By category", "Category", cov.byCategory, (r) => esc(r.key))}${recTable("By account", "Account", cov.byAccount, (r) => esc(r.key))}
      <p class="hint">Monthly summaries come from the Spending tab; transactions from the transaction tab. A positive difference means the transactions add up to more than the summary. Accounts are compared only where a summary row names the account exactly.</p></details>`;
  const coverage = cov === null ? "" : cov.recorded <= 0 ? (cov.detailed > 0 ? `<div class="cover"><div class="cover-line">Transactions add up to <strong class="num">${f.money(cov.detailed)}</strong>, but ${esc(label)} has no monthly summary to compare with.</div>${recon}</div>` : "")
    : gap > 0 ? `<div class="cover warn"><div class="cover-line">Transactions add up to <strong class="num">${f.money(cov.detailed)}</strong>, which is <strong class="num">${f.money(gap)}</strong> more than the <span class="num">${f.money(cov.recorded)}</span> in the monthly summaries.</div>
      <p class="hint">The page total above uses the summaries, so one of the two is out of date or a row is classified differently.</p>${recon}</div>`
    : gap === 0 ? `<div class="cover"><div class="cover-line">Transactions match the monthly summaries for ${esc(label)}: <strong class="num">${f.money(cov.detailed)}</strong>.</div>${recon}</div>`
    : `<div class="cover"><div class="cover-line"><span>Merchant detail covers <strong class="num">${f.money(cov.detailed)}</strong> of <span class="num">${f.money(cov.recorded)}</span> recorded${f.masked ? "" : ` (${Math.floor(cov.ratio * 100)}%)`}</span></div>${f.bar(cov.ratio)}
      <p class="hint">${cov.sources.length ? `Detail comes from ${esc(cov.sources.join(", "))}. ` : ""}The rest is recorded as monthly totals only, so it has no merchant breakdown and none is estimated.</p>${recon}</div>`;

  const review = a.review ? `<p class="hint cover">${plural(a.review, "transaction")} in this range ${a.review === 1 ? "is" : "are"} marked for review in the sheet and not counted as spending. Choose Needs review under transaction type to list ${a.review === 1 ? "it" : "them"}.</p>` : "";
  const stat = (name, value, sub = "") => `<div class="stat"><dt>${name}</dt><dd class="num">${value}</dd>${sub ? `<span class="meta">${sub}</span>` : ""}</div>`;
  // An average only over months the sheet declares complete, so a month
  // with missing accounts never drags it down.
  const declared = completeMonths(model);
  const monthSum = (mo) => a.rows.filter((r) => isSpending(r) && r.date.startsWith(mo)).reduce((sum, r) => sum + signed(r), 0);
  const whole = declared ? a.months.filter((mo) => declared.has(mo) && a.present.has(mo)) : [];
  const wholeTotal = whole.reduce((sum, mo) => sum + monthSum(mo), 0);
  const stats = `<dl class="stats four">
    ${stat("Net spending in detail", f.money(a.total), a.refunds ? `after ${f.money(a.refunds)} in refunds` : "no refunds")}
    ${stat("Purchases", String(a.count), `${plural(a.merchants.length, "merchant")}`)}
    ${stat("Average purchase", a.average === null ? "None" : f.money(a.average))}
    ${a.months.length > 1 ? (whole.length ? stat("Average complete month", f.money(Math.round(wholeTotal / whole.length)), `${plural(whole.length, "month")} marked complete`) : stat("Average month", "Not shown", "no month in this range is marked complete")) : stat("Refunds", f.money(a.refunds))}
  </dl>`;

  const txRows = (rows, limit = 8) => `<ul class="mini-tx">${rows.slice(0, limit).map((r) => `<li><span class="meta">${esc(formatDate(r.date, { year: a.months.length > 12 }))}</span><span>${esc(r.merchant || "No description")}${TYPE_TAG[r.type] ?? ""}</span><span class="num ${r.type === "refund" ? "good-text" : ""}">${r.type === "refund" ? "−" : ""}${f.money(r.amount === null ? null : Math.abs(r.amount))}</span></li>`).join("")}</ul>${rows.length > limit ? `<p class="hint">Latest ${limit} of ${rows.length}. Pick this in the filters to list them all below.</p>` : ""}`;
  const fact = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
  const top = Math.max(1, ...a.merchants.map((m) => m.total));
  const sort = TX_SORTS.some(([k]) => k === tx.sort) ? tx.sort : "";
  const ranked = [...a.merchants].sort((x, y) => (sort === "count" ? y.count - x.count || y.total - x.total : sort === "average" ? (y.average ?? 0) - (x.average ?? 0) : y.total - x.total));
  const merchantRow = (m) => `<li><details class="rank-row"><summary>
      <span class="rank-name"><strong>${esc(m.name)}</strong><span class="meta">${esc(m.mixed ? "Several categories" : m.category)} · ${plural(m.count, "purchase")}${m.average === null ? "" : ` · ${f.money(m.average)} average`}</span></span>
      <span class="rank-bar">${f.bar(m.total / top)}</span>
      <span class="rank-sum"><strong class="num">${f.money(m.total)}</strong><span class="meta">${m.share === null || f.masked ? "" : share(m.total, a.total)}</span></span></summary>
    <div class="rank-body"><dl class="facts">
      ${fact("Net spending", `<span class="num">${f.money(m.total)}</span>`)}
      ${fact("Refunds received", m.refundCount ? `<span class="num">${f.money(m.refunds)}</span> in ${plural(m.refundCount, "refund")}` : "None")}
      ${fact("Paid with", m.accounts.length ? esc(m.accounts.join(", ")) : "Not recorded")}
      ${m.mixed ? fact("Categories", [...m.categories].map(([c, v]) => `${esc(c)} <span class="num">${f.money(v)}</span>`).join(" · ")) : ""}
      ${a.months.length > 1 ? fact("By month", a.months.map((mo, i) => `${esc(formatMonth(mo).split(" ")[0].slice(0, 3))} <span class="num">${f.money(m.byMonth[i])}</span>`).join(" · ")) : ""}
    </dl>${txRows(m.rows)}</div></details></li>`;
  const SHOWN = 10;
  const merchants = a.merchants.length ? `<div class="rank-head"><h3>Merchants</h3>${fixed("sort", "Sort merchants", TX_SORTS, sort)}</div>
    <ul class="rank">${ranked.slice(0, SHOWN).map(merchantRow).join("")}</ul>
    ${ranked.length > SHOWN ? `<details class="more-facts"><summary>${ranked.length - SHOWN} more merchants</summary><ul class="rank">${ranked.slice(SHOWN).map(merchantRow).join("")}</ul></details>` : ""}`
    : empty("No spending matches", "No purchases in the sheet match these filters.");

  const catTop = Math.max(1, ...a.categories.map((c) => c.total));
  const categories = a.categories.length ? `<div class="rank-head"><h3>Categories</h3></div><ul class="rank">${a.categories.map((c) => `<li><details class="rank-row"><summary>
      <span class="rank-name"><strong class="cat"><i class="sw ${colorKey(c.category)}"></i>${esc(c.category)}</strong><span class="meta">${plural(c.count, "purchase")} · ${plural(c.merchants.length, "merchant")}</span></span>
      <span class="rank-bar">${f.bar(c.total / catTop)}</span>
      <span class="rank-sum"><strong class="num">${f.money(c.total)}</strong><span class="meta">${c.share === null || f.masked ? "" : share(c.total, a.total)}</span></span></summary>
    <div class="rank-body">
      ${c.subs.length ? `<dl class="facts">${c.subs.map(([name, v]) => fact(esc(name), `<span class="num">${f.money(v)}</span>`)).join("")}${fact("Not sub-divided", `<span class="num">${f.money(c.total - c.subs.reduce((s, [, v]) => s + v, 0))}</span>`)}</dl>` : ""}
      <dl class="facts">${c.merchants.slice(0, 8).map(([name, v]) => fact(esc(name), `<span class="num">${f.money(v)}</span>`)).join("")}${c.merchants.length > 8 ? fact(`${c.merchants.length - 8} more`, `<span class="num">${f.money(c.merchants.slice(8).reduce((s, [, v]) => s + v, 0))}</span>`) : ""}</dl>
      ${txRows(c.rows, 6)}</div></details></li>`).join("")}</ul>` : "";

  // One bar per month, only when the range holds more than one.
  const sums = a.months.map(monthSum);
  const peak = Math.max(1, ...sums);
  const trend = a.months.length > 1 ? `<div class="rank-head"><h3>By month</h3></div><ul class="rank flat">${a.months.map((mo, i) => `<li><div class="rank-row"><span class="rank-name">${esc(formatMonth(mo))}${declared && !declared.has(mo) && a.present.has(mo) ? '<span class="meta">Not marked complete</span>' : ""}</span><span class="rank-bar">${a.present.has(mo) ? f.bar(sums[i] / peak) : ""}</span><span class="rank-sum">${a.present.has(mo) ? `<strong class="num">${f.money(sums[i])}</strong>` : '<span class="meta">No records</span>'}</span></div></li>`).join("")}</ul>
    <p class="hint">A month with no records is missing data, not a month without spending. Lower months may only be missing an account.</p>` : "";

  const cardTop = Math.max(1, ...a.accounts.map((x) => x.total));
  const used = a.accounts.length > 1 ? `<div class="rank-head"><h3>Cards and accounts used</h3></div><ul class="rank flat">${a.accounts.map((x) => `<li><div class="rank-row"><span class="rank-name">${esc(x.account)}<span class="meta">${plural(x.count, "purchase")}</span></span><span class="rank-bar">${f.bar(x.total / cardTop)}</span><span class="rank-sum"><strong class="num">${f.money(x.total)}</strong></span></div></li>`).join("")}</ul>` : "";

  // Charges that return month after month, from the whole history.
  const repeat = recurring(model);
  const sure = repeat.filter((r) => r.kind === "confirmed"), maybe = repeat.filter((r) => r.kind === "possible").slice(0, 8);
  const repeatList = (rows) => `<dl class="facts">${rows.map((r) => fact(`${esc(r.name)} <span class="meta">${plural(r.months, "month")}, last ${esc(formatDate(r.last))}</span>`, `<span class="num">${f.money(r.typical)}</span>`)).join("")}</dl>`;
  const subs = repeat.length ? `<details class="more-facts"><summary>Subscriptions and recurring charges · ${sure.length} confirmed${maybe.length ? `, ${maybe.length} possible` : ""}</summary>
      ${sure.length ? `<h4>Subscriptions</h4>${repeatList(sure)}<p class="hint">Filed under subscriptions or memberships in the sheet and charged in at least two months.</p>` : ""}
      ${maybe.length ? `<h4>Possibly recurring</h4>${repeatList(maybe)}<p class="hint">Charged once a month for three months or more at nearly the same amount. A pattern in the data, not a confirmed subscription.</p>` : ""}</details>` : "";

  const html = `<section class="panel analytics" aria-label="Where your money goes"><div class="panel-head"><h2>Where your money goes</h2><span class="meta">From individual transactions · ${esc(label)}</span></div>
    ${filters}${coverage}${review}${stats}
    <div class="an-grid"><div>${merchants}</div><div>${categories}${trend}${used}</div></div>${subs}</section>`;
  return { html, data: a, label };
}

// Every individual transaction the sheet holds, from any account, in one
// list. It is detail only: totals come from the Spending tab.
function transactionsPanel(ctx, month, spend, detail) {
  const { model, f } = ctx;
  const all = (model.transactions ?? []).filter((r) => r.date);
  const flat = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
  const detailed = [...new Set(all.map((r) => flat(r.account)).filter(Boolean))];
  // Accounts whose month is known only as totals.
  const totalsOnly = [...new Set(spend.rows.map((r) => r.source.replace(/\s+refunds?$/i, "").trim()).filter(Boolean))].filter((s) => !detailed.some((d) => flat(s).includes(d) || d.includes(flat(s))));
  const missing = totalsOnly.length ? `<p class="hint">Only monthly totals are recorded for ${esc(totalsOnly.join(", "))}. Their individual transactions are not in the sheet, so none are listed or made up here.</p>` : "";
  if (!all.length) return fold("Transactions", "Not available", `${empty("No individual transactions recorded", "The sheet holds monthly totals only, so there is no list to show. The totals above are not affected.")}${missing}`);

  // The list follows the filters chosen above, so it always matches the
  // ranking and the category drill-down.
  const colorKey = colorOf(model);
  const rows = detail.data?.rows ?? [];
  const wide = (detail.data?.months.length ?? 1) > 1;
  const LIMIT = 400;
  const search = `<div class="tx-tools"><label class="field search"><span class="sr">Search these transactions</span><input id="merchant-search" type="search" placeholder="Search these transactions" data-input="search" autocomplete="off"></label></div>`;
  const table = rows.length ? `<div class="table-wrap"><table class="activity"><thead><tr><th scope="col">Date</th><th scope="col">Merchant</th><th scope="col">Account</th><th scope="col">Category</th><th scope="col" class="r">Amount</th></tr></thead>
      <tbody>${rows.slice(0, LIMIT).map((r) => `<tr data-search="${esc(`${r.name} ${r.merchant} ${r.category} ${r.sub} ${r.account}`.toLowerCase())}" class="${isSpending(r) ? "" : "muted-row"}">
        <td>${esc(formatDate(r.date, { year: wide }))}</td><td><strong>${esc(r.merchant || "No description")}</strong>${r.status === "review" ? '<span class="tag check">Needs review, not counted</span>' : r.status === "excluded" && isSpendingType(r) ? '<span class="tag later">Not counted as spending</span>' : isSpending(r) ? (signed(r) < 0 ? TYPE_TAG.refund : "") : TYPE_TAG[r.type] ?? ""}</td><td>${r.account ? esc(r.account) : '<span class="meta">Not recorded</span>'}</td>
        <td>${r.category ? `<span class="cat"><i class="sw ${colorKey(r.category)}"></i>${esc(r.category)}${r.sub ? ` <span class="meta">${esc(r.sub)}</span>` : ""}</span>` : '<span class="meta">Needs review</span>'}</td>
        <td class="r num ${signed(r) < 0 ? "good-text" : ""}">${signed(r) < 0 ? "−" : ""}${f.money(r.amount === null ? null : Math.abs(r.amount))}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint" id="search-empty" hidden>No rows match that search.</p>
      ${rows.length > LIMIT ? `<p class="hint">Showing the latest ${LIMIT} of ${rows.length}. Narrow the filters to see the rest.</p>` : ""}`
    : `${empty("No transactions match", "Change the date range or a filter above to see more.")}<p class="hint" id="search-empty" hidden></p>`;
  return fold("Transactions", `${rows.length} in ${detail.label}`, `${search}${table}
    <p class="hint">These rows are already part of the category totals, so they are not added again. Repayments and transfers are not spending.</p>${missing}`, true);
}

// Money in and out of bank accounts by month. This is bank movement: a
// debit can be a transfer, a repayment or an investment, so it is never
// labelled as spending or added to it.
function cashFlowPanel(ctx) {
  const { model, f } = ctx;
  const list = model.cashFlow ?? [];
  if (!list.length) return "";
  const coverage = regionSetting(model, "Cash flow coverage", "Cash flow notes");
  const many = new Set(list.map((r) => r.account)).size > 1;
  const cell = (cents) => (cents === null ? '<span class="meta">Not recorded</span>' : f.money(cents));
  return fold("Bank activity", `${plural(new Set(list.map((r) => r.month)).size, "month")}, not counted as spending`, `
    <div class="table-wrap"><table class="flow"><thead><tr><th scope="col">Month</th>${many ? '<th scope="col">Account</th>' : ""}<th scope="col" class="r">Money in</th><th scope="col" class="r">Money out</th><th scope="col" class="r">Closing balance</th></tr></thead>
    <tbody>${list.map((r) => `<tr><th scope="row">${esc(formatMonth(r.month))}</th>${many ? `<td>${esc(r.account || "Not recorded")}</td>` : ""}<td class="r num">${cell(r.credits)}</td><td class="r num">${cell(r.debits)}</td><td class="r num">${cell(r.closing)}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">${many ? "" : `${esc(list[0].account || "One account")}. `}Money out includes transfers, repayments and investments, so it is not a spending figure.${coverage ? ` ${rich(coverage)}` : ""}</p>`, true);
}

// ---- Accounts ---------------------------------------------------------------

// Individual holdings, grouped by where they are held. Detail only: totals
// come from the accounts above, so nothing is counted twice.
function holdingsPanel(model, f) {
  const list = model.holdings ?? [];
  if (!list.length) return "";
  const sources = [...new Set(list.map((h) => h.source))];
  const none = '<span class="meta">Not recorded</span>';
  const qty = (h) => (h.quantity === null ? none : f.masked ? "Hidden" : `${h.quantity.toLocaleString("en-IN", { maximumFractionDigits: 4 })}${/gold|silver/i.test(`${h.type} ${h.name}`) ? " g" : ""}`);
  const cell = (cents) => (cents === null ? none : f.money(cents));
  const body = sources.map((source) => {
    const mine = list.filter((h) => h.source === source && !h.record), records = list.filter((h) => h.source === source && h.record);
    const sum = (key) => { const known = mine.filter((h) => h[key] !== null); return known.length ? sumCents(known.map((h) => h[key])) : null; };
    // The holdings date is the date of the holdings, not of a later certificate.
    const asOf = (mine.length ? mine : records).map((h) => h.asOf).filter(Boolean).sort().pop();
    const value = sum("value");
    const held = mine.length ? `<div class="table-wrap"><table class="holdings"><thead><tr><th scope="col">Holding</th><th scope="col" class="r">Quantity</th><th scope="col" class="r">Invested</th><th scope="col" class="r">Value now</th><th scope="col" class="r">Profit or loss</th></tr></thead>
      <tbody>${mine.map((h) => `<tr><th scope="row">${esc(h.name)}${h.type ? ` <span class="meta">${esc(h.type)}</span>` : ""}</th><td class="r num">${qty(h)}</td><td class="r num">${cell(h.invested)}</td><td class="r num">${cell(h.value)}</td><td class="r num ${h.gain !== null && h.gain < 0 ? "warn-text" : ""}">${cell(h.gain)}</td></tr>`).join("")}</tbody>
      ${mine.length > 1 ? `<tfoot><tr><th scope="row">Total</th><td></td><td class="r num">${cell(sum("invested"))}</td><td class="r num">${cell(value)}</td><td></td></tr></tfoot>` : ""}</table></div>` : "";
    // Past certificates and transfers: one closed list per source, by year.
    const item = (h) => `<li><span><strong>${esc(h.name)}</strong>${h.type ? ` <span class="meta">${esc(h.type)}</span>` : ""}${h.notes ? ` <span class="meta">${note(h.notes, f)}</span>` : ""}</span><span class="num">${h.quantity !== null ? qty(h) : h.invested !== null ? f.money(h.invested) : h.value !== null ? f.money(h.value) : ""}${h.asOf ? ` <span class="meta">${esc(formatDate(h.asOf))}</span>` : ""}</span></li>`;
    const years = [...new Set(records.map((h) => (h.asOf ?? "").slice(0, 4) || "Undated"))].sort().reverse();
    const notes = records.length ? `<details class="more-facts history"><summary>Investment history · ${plural(records.length, "verified record")}</summary>
      ${years.map((y) => `<h3 class="guide-label">${esc(y)}</h3><ul class="records">${records.filter((h) => ((h.asOf ?? "").slice(0, 4) || "Undated") === y).sort((a, b) => (b.asOf ?? "").localeCompare(a.asOf ?? "")).map(item).join("")}</ul>`).join("")}
      <p class="hint">Certificates and past transfers. They are records, not added up as what is held today.</p></details>` : "";
    const count = mine.length ? plural(mine.length, "holding") : plural(records.length, "record");
    return `<details class="fold-in" open><summary>${avatar(source)}<span class="acct-main"><strong>${esc(source)}</strong><span>${count}${asOf ? ` · as of ${esc(formatDate(asOf, { year: true }))}` : ""}</span></span><span class="num">${value === null ? '<span class="unknown">Value not recorded</span>' : f.money(value)}</span></summary>
      ${held}${notes}</details>`;
  }).join("");
  return `<section class="panel holdings-panel"><header class="panel-head"><h2>Holdings</h2></header>${body}<p class="hint">Values are as recorded on the date shown, not live prices.</p></section>`;
}

export function accounts(ctx) {
  const { model, today, f } = ctx;
  const sums = totals(model);
  const fresh = freshness(model, today);
  if (!sums.hasAccounts) return panel("Accounts", empty("No accounts listed", "Your sheet has no rows in the Accounts tab yet."));
  const lagging = new Set(fresh.lagging.map((a) => a.name));

  const placed = assignOffers(model);
  const flatName = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
  const txDates = (a) => (model.transactions ?? []).filter((r) => r.date && flatName(r.account) && [a.name, a.institution].some((n) => flatName(n).includes(flatName(r.account)) || flatName(r.account).includes(flatName(n)))).map((r) => r.date).sort();
  const fact = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  // One account: the balance in view, everything else about it on tap.
  const row = (a, nested = false) => `<li class="acct"><details><summary>${nested ? '<span class="avatar-gap"></span>' : avatar(a.institution || a.name)}
    <div class="acct-main"><strong>${esc(a.name)}</strong><span>${esc(a.typeLabel)}</span></div>
    <div class="acct-side"><strong class="num ${a.balance === null ? "warn-text" : ""}">${f.money(a.balance, "Balance not recorded")}</strong>
      <span class="${lagging.has(a.name) ? "warn-text" : ""}">${a.snapshot ? `Updated ${esc(formatDate(a.snapshot))}` : "No update date"}</span></div></summary>
    <dl class="facts">
      ${fact("Institution", esc(a.institution || "Not recorded"))}
      ${a.number ? fact("Account number", `<span class="num">${f.masked ? "Hidden" : esc(a.number)}</span>`) : ""}
      ${a.routing ? fact("Routing number", `<span class="num">${f.masked ? "Hidden" : esc(a.routing)}</span>`) : ""}
      ${a.ifsc ? fact("IFSC", `<span class="num">${f.masked ? "Hidden" : esc(a.ifsc)}</span>`) : ""}
      ${a.cardRef ? fact("Virtual card", `<span class="num">${f.masked ? "Hidden" : esc(a.cardRef)}</span>`) : ""}
      ${a.vault ? fact("Full details", `In your password manager: ${f.masked ? "Hidden" : esc(a.vault)}`) : a.number ? fact("Full details", "Kept in your password manager, not here") : ""}
      ${a.derived ? fact("Balance", "Added up from the holdings listed below") : ""}
      ${fact("How it is updated", `${sourceKind(a.source)}${a.source && sourceKind(a.source).toLowerCase() !== a.source.toLowerCase() && !/^(connected|manual( entry)?|statement)$/i.test(a.source) ? ` · ${rich(a.source)}` : ""}`)}
      ${a.notes ? fact("Notes", note(a.notes, f)) : ""}
      ${fact("Last updated", a.snapshot ? `${esc(formatDate(a.snapshot, { year: true }))}${lagging.has(a.name) ? ", older than the rest" : ""}` : "Not recorded")}
      ${a.type === "credit" ? fact("Credit limit", `<span class="num">${f.money(a.limit, "Not recorded")}</span>`) : ""}
      ${a.balance === null ? fact("Balance", "Not in your sheet yet, so it is left out of totals") : ""}
      ${txDates(a).length ? fact("Transactions", `${txDates(a).length} recorded through ${esc(formatDate(txDates(a).pop()))}`) : ""}
    </dl>
    ${a.type !== "credit" && placed.byAccount.get(a)?.length ? `<h3>Fees, offers and goals</h3>${offerList(placed.byAccount.get(a), today, f)}` : ""}
    ${a.type === "credit" ? '<p class="hint"><a href="#/credit">Pay-by date, rewards, offers and credit details</a></p>' : ""}
    ${txDates(a).length ? '<p class="hint"><a href="#/spending">See its transactions in Spending</a></p>' : ""}
  </details></li>`;

  const group = (title, type, tone, total, note) => {
    const list = model.accounts.filter((a) => a.type === type);
    if (!list.length) return "";
    const byInstitution = new Map();
    for (const a of list) byInstitution.set(a.institution, [...(byInstitution.get(a.institution) ?? []), a]);
    const body = [...byInstitution].map(([institution, items]) => {
      if (items.length === 1) return `<ul class="accts">${row(items[0])}</ul>`;
      const known = items.filter((a) => a.balance !== null);
      return `<details class="inst" open><summary>${avatar(institution)}<span class="acct-main"><strong>${esc(institution)}</strong><span>${items.length} accounts</span></span><span class="num">${known.length ? f.money(sumCents(known.map((a) => a.balance))) : '<span class="unknown">Not recorded</span>'}${known.length && known.length < items.length ? ' <span class="meta">partial</span>' : ""}</span></summary><ul class="accts nested">${items.map((a) => row(a, true)).join("")}</ul></details>`;
    }).join("");
    return `<section class="panel group"><header class="group-head ${tone}"><div><h2>${title}</h2><span>${note}</span></div><strong class="num">${groupMoney(sums, type, total, f)}</strong></header>${body}</section>`;
  };

  return `${VAULT_LINK}<div class="acct-grid">
    <div class="stack">${group("Bank accounts", "bank", "mint", sums.cash, "Money in the bank")}${group("Investments", "investment", "sky", sums.investments, "Brokerage, retirement and savings plans, not spending cash")}</div>
    <div class="stack">${group("Credit cards", "credit", "coral", sums.debt, "Recorded balances owed, not the amount due")}${group("Loans", "loan", "lav", sums.loans, "What is still owed")}${group("Other liabilities", "liability", "butter", sums.liabilities, "Owed outside cards and loans, such as a broker balance")}
    ${placed.unplaced.length ? `<section class="panel"><header class="panel-head"><h2>Offers for accounts not listed yet</h2></header>${offerList(placed.unplaced.map((o) => ({ ...o, offer: `${o.account}: ${o.offer}` })), today, f)}<p class="hint">These accounts are in your Account Offers tab but not in your Accounts tab.</p></section>` : ""}
    ${sums.partial ? `<p class="callout butter"><strong>${plural(sums.missing.length, "balance")} not recorded</strong> Left out of every total. A missing balance is never shown as zero.</p>` : ""}</div>
  </div>${holdingsPanel(model, f)}`;
}

// ---- Credit & Bills ---------------------------------------------------------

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
  const method = ["wallet", "card"].includes(ui.cardMethod) ? ui.cardMethod : "any";
  const result = recommend(model, today, query, amount, { masked: f.masked, category: store?.category ?? "", method });
  const later = (o) => (o.match ? `<p class="pick-cond">Later: ${esc(o.match.text)}${o.match.reward ? ` · about <strong class="num">${esc(o.match.reward)}</strong> in total` : ""}</p>` : "");
  if (!result.options.length) return empty("No reward rules to compare", "No active rule in the Card Benefits tab has a rate recorded.");
  const general = PURCHASES.some((p) => !p.words && p.label.toLowerCase() === query.toLowerCase());
  const best = result.best;
  const others = result.options.filter((o) => o !== best);
  const line = (o) => `${esc(o.rule.category || "Purchases")}${o.reward ? ` · about <strong class="num">${esc(o.reward)}</strong> back` : ""}`;
  const tag = (o) => o.blocked ? '<span class="tag check">Cannot be used here</span>' : o.points ? '<span class="tag later">Points, not cash back</span>' : "";
  return `${result.matched || general ? "" : `<p class="hint">No rule names “${esc(query)}”. This is each card's everyday rate.</p>`}
    ${best ? `<div class="pick best">
      <span class="label">Best card for ${esc(query)}</span>
      <div class="pick-head"><strong>${esc(best.card)}</strong><span class="rate">${best.conditional ? "up to " : ""}${esc(best.rateText)}</span></div>
      <p>${line(best)}</p>
      <p class="pick-why">${esc(best.reason)}${method === "wallet" ? " · paying with Apple Pay" : method === "card" ? " · paying with the card number" : ""}</p>
      ${later(best)}
      ${best.conditional ? `<p class="pick-sure">${result.sure ? `Without those conditions: <strong>${esc(result.sure.card)}</strong> at <strong class="num">${esc(result.sure.rateText)}</strong>${result.sure.card === best.card ? " with the card number" : ""}` : "No confirmed rate is recorded for this purchase"}</p>` : ""}
      ${best.conditions.length ? `<p class="pick-cond">${best.confirmed ? "" : '<span class="tag check">Unconfirmed</span> '}${esc(best.conditions.join(" · "))}</p>` : ""}
      ${best.cautions.map((c) => `<p class="pick-cond">${esc(c)}</p>`).join("")}
    </div>` : empty("No card fits this purchase", "No card with a recorded rate can be used for it.")}
    ${result.notes.map((n) => `<p class="hint">${esc(n)}</p>`).join("")}
    ${others.length || (best && best.notes) ? `<details class="more-facts" id="guide-more"><summary>Other cards and conditions</summary>
      ${best && best.notes ? `<p class="hint">${esc(best.card)}: ${note(best.notes, f)}</p>` : ""}
      <ol class="picks">${others.slice(0, 5).map((o) => `<li>
        <div class="pick-head"><strong>${esc(o.card)}</strong><span class="rate">${o.conditional ? "up to " : ""}${esc(o.rateText)}</span></div>
        <p>${tag(o)} ${line(o)}${o.conditions.length ? ` · ${esc(o.conditions.join(" · "))}` : ""}</p>
        ${later(o)}${o.cautions.map((c) => `<p class="warn-text">${esc(c)}</p>`).join("")}</li>`).join("")}</ol></details>` : ""}`;
}

function cardGuide(ctx) {
  const { model, today, ui } = ctx;
  if (!model.hasBenefitsTab || !model.benefits.length) return "";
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
        <h3 class="guide-label">How you will pay</h3>
        <div class="seg" role="group" aria-label="How you will pay">${[["any", "Either"], ["wallet", "Apple Pay"], ["card", "Card number"]].map(([key, label]) => `<button type="button" data-action="card-method" data-value="${key}" aria-pressed="${(ui.cardMethod ?? "any") === key}">${label}</button>`).join("")}</div>
        <details class="more-facts"${ui.cardAmount || (picked && !known) ? " open" : ""}><summary>Search a store or estimate rewards</summary>
          <div class="guide-form">
            <label class="field"><span>Store or purchase</span><input id="card-query" type="search" data-input="card-query" autocomplete="off" value="${esc(ui.cardQuery ?? "")}"></label>
            <label class="field"><span>Amount</span><input id="card-amount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" data-input="card-amount" value="${esc(ui.cardAmount ?? "")}"></label>
          </div></details>
      </div>
      <div id="guide-result" aria-live="polite">${cardGuideResult(ctx)}</div>
    </div>
    ${notes.length ? `<ul class="insights reminders">${notes.slice(0, 3).map((n) => `<li class="insight ${n.tone}"><strong>${esc(n.title)}</strong><p>${esc(n.text)}</p></li>`).join("")}</ul>` : ""}
    <p class="hint">For purchases you already planned. ${first.length ? "Stores come from recorded card activity, not all of your spending. " : ""}“Up to” rates depend on the conditions shown, and how a store is coded is the issuer's call. Rates come from your Card Benefits tab.</p>`, { id: "card-guide" });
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
      ${dl.length ? `<details class="more-facts"><summary>Calendar and every due date</summary>${calendar(dl, today)}<ul class="bills">${dl.map((d) => billRow(d, f)).join("")}</ul>
        <p class="hint">Pay by is the date in your sheet, or two days before the official due date. A payment shows as paid only when your sheet says so.</p></details>` : ""}
      <p class="hint">Required payments come first; optional early payments are marked. MoneySpace never makes a payment. You pay in the issuer's app.</p>`
    : dl.length ? `${calendar(dl, today)}<ul class="bills">${dl.map((d) => billRow(d, f)).join("")}</ul>` : empty("Nothing to pay right now", "No open due dates or high balances are recorded."));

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
        <div><span class="ccard-name">${esc(c.name)}</span><strong class="num ${c.balance === null ? "small" : ""}">${f.money(c.balance, "Balance not recorded")}</strong><span class="ccard-sub">${c.limit === null ? "Limit not recorded" : `of ${f.money(c.limit)} limit`}</span></div>
        ${ring(c.utilization, f.masked)}
      </div>
      <div class="ccard-due ${tone}">
        <strong>${d && d.payBy ? `${d.state === "paid" ? "Paid" : "Pay by"} ${esc(formatDate(d.payBy))}` : "No pay-by date recorded"}</strong>
        <span>${d && d.due ? `Official due date ${esc(formatDate(d.due))}` : "Due date not recorded"} · Statement ${d && d.statement !== null ? f.money(d.statement) : "amount: check the issuer app"}</span>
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
          <div class="calc-row"><label class="field inline"><span>Try a payment of</span><input type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" id="calc-${i}" data-input="calc" data-balance="${c.balance}" data-limit="${c.limit}" data-out="calc-out-${i}"></label>
            <output id="calc-out-${i}" for="calc-${i}" class="num" aria-live="polite"></output></div>`}
        ${tips.map((t) => `<p class="hint"><strong>${esc(t.title)}.</strong> ${esc(t.action)}</p>`).join("")}
        ${c.missing.length ? `<p class="hint warn-text">Still to confirm: ${esc(c.missing.join(", "))}.</p>` : ""}
      </details>
    </article>`;
  }).join("");
  const cardsPanel = panel("My credit cards", cardList.length ? `<div class="card-grid">${cardPanels}</div>
      <p class="hint">Balances last updated ${esc(formatDate(freshness(model, today).snapshot))}. The balance shown is what you owe today, not the amount due. The ring is how much of the limit is in use.</p>`
    : empty("No credit cards listed", "Add cards to the Accounts tab with type Credit."));

  // D. Credit improvement. What the bureau last reported and what the cards
  // show today are different dates and accounts, so they sit apart.
  const improve = panel("Credit improvement", `<div class="improve">
      <div>${creditReport(model, f)}
        <h3 class="guide-label">From today's card balances</h3>
        <p class="hint">${agg.ratio === null ? "No card has both a balance and a limit recorded." : `Across ${agg.included.length} of ${cardList.length} cards, ${f.percent(agg.ratio)} of your limits is in use.`} This uses the balances in your sheet, so it can differ from the report above.</p></div>
      <div>${generalTips.length ? `<ul class="insights">${generalTips.map((t) => insightItem(t)).join("")}</ul>` : '<p class="hint">Paying each statement in full and on time is what builds credit. Carrying a balance or paying interest does not.</p>'}
        <details class="terms"><summary>What these words mean</summary><dl>
          <div><dt>Official due date</dt><dd>The last day to pay at least the minimum without a late mark.</dd></div>
          <div><dt>Statement closes</dt><dd>The day the billing cycle ends. The balance on this day is usually what gets reported.</dd></div>
          <div><dt>Statement amount</dt><dd>What you owed when the statement closed. Paying it in full by the due date avoids interest.</dd></div>
          <div><dt>Utilization</dt><dd>How much of a card's limit is in use. Lower is generally better.</dd></div>
        </dl></details></div>
    </div>`);

  return `<div class="stack">${cardGuide(ctx)}<div class="credit-grid">${payNext}${cardsPanel}</div>${improve}</div>`;
}

// ---- Settings ---------------------------------------------------------------

const VAULT_LINK = `<p class="vault-link"><a class="btn" href="#/vault">${icon("vault")}<span>Vault: where full account and card details are kept</span></a></p>`;

// A directory, not a store. It lists each account with the last four
// characters the sheet holds and the name of the password-manager entry
// that keeps the full details. Nothing confidential is read, kept or
// shown here, so there is nothing for this page to lock or leak.
export function vault(ctx) {
  const { model, f } = ctx;
  const KIND = { bank: "Bank accounts", credit: "Credit cards", investment: "Investment accounts", loan: "Loans" };
  const list = (model.accounts ?? []).filter((a) => !a.derived);
  if (!list.length) return panel("Vault", empty("No accounts listed", "Accounts from your sheet appear here once it has an Accounts tab."));
  const groups = new Map();
  for (const a of list) { const key = a.institution || a.name; groups.set(key, [...(groups.get(key) ?? []), a]); }
  const linked = list.filter((a) => a.vault).length;
  const ref = (a) => (!a.vault ? '<span class="meta">No entry named yet</span>' : f.masked ? "Hidden" : /^https:\/\/\S+$/.test(a.vault) ? `<a href="${esc(a.vault)}" target="_blank" rel="noopener noreferrer">Open the entry</a>` : esc(a.vault));
  const row = (a) => `<li class="vault-row" data-search="${esc(`${a.name} ${a.institution} ${a.typeLabel}`.toLowerCase())}">
      <div class="vault-main"><strong>${esc(a.name)}</strong><span class="meta">${esc(a.typeLabel)}${a.network ? ` · ${esc(a.network[0].toUpperCase() + a.network.slice(1))}` : ""}</span></div>
      <div class="vault-num num">${a.number ? (f.masked ? "Hidden" : esc(a.number)) : '<span class="meta">Last 4 not recorded</span>'}${a.cardRef ? `<span class="meta">Virtual card ${f.masked ? "hidden" : esc(a.cardRef)}</span>` : ""}</div>
      <div class="vault-ref"><span class="meta">Full details</span>${ref(a)}</div></li>`;
  const body = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([name, rows]) => `<section class="vault-group"><h3>${avatar(name)}<span>${esc(name)}</span><span class="meta">${esc(rows.map((a) => KIND[a.type] ?? a.typeLabel).filter((v, i, all) => all.indexOf(v) === i).join(", "))}</span></h3><ul class="vault-list">${rows.map(row).join("")}</ul></section>`).join("");
  return `<section class="panel vault"><header class="panel-head"><h2>Where your full details are kept</h2><span class="meta">${linked} of ${list.length} linked to an entry</span></header>
    <div class="tx-tools"><label class="field search"><span class="sr">Search accounts</span><input id="merchant-search" type="search" placeholder="Search accounts and cards" data-input="search" autocomplete="off"></label></div>
    ${body}<p class="hint" id="search-empty" hidden>No account matches that search.</p></section>
  ${panel("How the Vault works", `<ul class="plain">
      <li>Full card numbers, expiry dates, security codes, account and routing numbers and passwords stay in your password manager. MoneySpace never reads, stores or shows them.</li>
      <li>This page shows only the last four characters from your sheet and the name of, or link to, the entry that holds the rest.</li>
      <li>Revealing, copying, adding, editing, deleting, locking, backup and recovery all happen in the password manager, behind its own sign-in. A 15-digit card number and a four-digit security code fit in any of them.</li>
      <li>To link an account, put the entry's name or its https link in the Vault item column of the Accounts tab. Never put the number itself there.</li>
    </ul>`)}`;
}

export function settings(ctx) {
  const { model, today, f, mode, checkedAt, standalone } = ctx;
  const fresh = freshness(model, today);
  const time = checkedAt ? new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Not yet";
  const data = panel("Data and freshness", `<dl class="facts wide">
      <div><dt>Sheet last read</dt><dd>${mode === "sample" ? "Sample data, no sheet" : esc(time)}</dd></div>
      <div><dt>Bank data snapshot</dt><dd class="${fresh.level === "stale" || fresh.level === "unknown" ? "warn-text" : ""}">${fresh.snapshot ? `${esc(formatDate(fresh.snapshot, { year: true }))}, ${esc(relativeDays(-fresh.age))}` : "Not recorded"}</dd></div>
      <div><dt>Source of records</dt><dd>${esc(fresh.source || "Not recorded")}</dd></div>
      <div><dt>Coverage</dt><dd>${esc(setting(model, "Coverage") || "Not recorded")}</dd></div>
    </dl>
    <p class="hint">Two separate steps keep this current. Bank data reaches your Google Sheet through ChatGPT Finances. MoneySpace then reads the sheet, about once a minute while open. Refresh here re-reads the sheet. It does not contact your banks.</p>
    ${fresh.lagging.length ? `<p class="hint warn-text">Older or undated snapshots: ${esc(fresh.lagging.map((a) => a.name).join(", "))}.</p>` : ""}`);

  const problems = panel("Data checks", model.warnings.length
    ? `<ul class="plain">${model.warnings.slice(0, 20).map((w) => `<li>${esc(w)}</li>`).join("")}</ul>${model.warnings.length > 20 ? `<p class="hint">${model.warnings.length - 20} more not shown.</p>` : ""}`
    : empty("No problems found", "Every row in the sheet was readable."));

  const importer = panel("Import helper", `
    <p class="hint">Paste a bank or card statement, or a holdings export such as a Zerodha Console CSV. MoneySpace sorts the lines into categories, flags possible duplicates and prepares rows to paste into the sheet. It cannot write to the sheet, and nothing leaves this device.</p>
    <label class="field block"><span>Statement lines or holdings</span><textarea id="import-text" rows="5" spellcheck="false" placeholder="2026-12-03, Example Store, 21.50"></textarea></label>
    <div class="import-opts">
      <label class="check"><input type="checkbox" id="import-dayfirst"> Dates are day first, as on Indian statements</label>
      <label class="field inline"><span>Holdings source</span><input id="import-source" type="text" autocomplete="off" placeholder="Zerodha"></label>
    </div>
    <div class="actions"><button type="button" class="btn" data-action="import-review">Review</button></div>
    <div id="import-result" aria-live="polite"></div>`);

  const install = panel("On your phone and Mac", `
    <p class="hint">${standalone ? "MoneySpace is running as an installed app." : "iPhone: open MoneySpace in Safari, tap Share, then Add to Home Screen. Mac: in Safari choose File, Add to Dock, or in Chrome use the install button in the address bar."}</p>
    <p class="hint">Each device signs in to Google on its own. The installed app cannot send payment reminders. Use calendar reminders for your target dates.</p>`);

  const session = panel("This device", `
    <div class="actions">
      ${mode === "sample" ? '<button type="button" class="btn" data-action="signout">Leave sample data</button>' : '<button type="button" class="btn" data-action="signout">Sign out</button><button type="button" class="btn quiet" data-action="forget">Sign out and forget this sheet</button>'}
    </div>
    <p class="hint">Signing out clears all financial data from this tab. The access token is kept in memory only and is never stored. Only your privacy setting and the sheet's ID are remembered on this device.</p>`);

  return `${VAULT_LINK}<div class="two-col"><div class="stack">${data}${problems}</div><div class="stack">${importer}${install}${session}</div></div>`;
}

export function importResult(result, f) {
  if (!result) return "";
  if (result.holdings) {
    const h = result.holdings;
    const rupees = (n) => (n === null ? "" : f.masked ? "Hidden" : esc(`₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`));
    return `${h.errors.length ? `<ul class="plain bad-text">${h.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      ${h.rows.length ? `<p class="lede">${h.rows.length} holding${h.rows.length === 1 ? "" : "s"} read. The same security on two lines is merged.</p>
      <div class="table-wrap"><table><thead><tr><th scope="col">Holding</th><th scope="col" class="r">Quantity</th><th scope="col" class="r">Invested</th><th scope="col" class="r">Value</th></tr></thead>
      <tbody>${h.rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r num">${f.masked ? "Hidden" : esc(String(Math.round(r.quantity * 10000) / 10000))}</td><td class="r num">${rupees(r.invested)}</td><td class="r num">${rupees(r.value)}</td></tr>`).join("")}</tbody></table></div>
      <div class="actions"><button type="button" class="btn" data-action="import-copy">Copy rows for India Investments</button><span id="import-copied" class="hint" role="status"></span></div>
      <p class="hint">Replace this source's old rows in the India Investments tab with these. Columns: ${esc(result.header.join(", "))}.</p>` : ""}`;
  }
  const { rows, errors, summary } = result;
  const flag = { new: "New", duplicate: "Already in sheet", possible: "Possible duplicate" };
  return `
    ${errors.length ? `<ul class="plain bad-text">${errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    ${rows.length ? `<p class="lede">${summary.fresh} new, ${summary.duplicates} already in sheet, ${summary.possible} possible duplicate${summary.possible === 1 ? "" : "s"}${summary.needsReview ? `, ${summary.needsReview} need a category` : ""}</p>
    <p class="hint">New rows: purchases ${f.money(summary.purchases)}, refunds ${f.money(summary.refunds)}, payments ${f.money(summary.payments)}.</p>
    <div class="table-wrap"><table><thead><tr><th scope="col">Copy</th><th scope="col">Date</th><th scope="col">Merchant</th><th scope="col">Category</th><th scope="col">Type</th><th scope="col" class="r">Amount</th><th scope="col">Check</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr><td><input type="checkbox" data-import-row="${i}" aria-label="Include ${esc(r.merchant)}"${r.duplicate === "duplicate" ? "" : " checked"}></td><td>${esc(formatDate(r.date))}</td><td>${esc(r.merchant)}</td><td>${r.category ? esc(r.category) : '<span class="warn-text">Needs review</span>'}</td><td>${esc(r.type)}</td><td class="r num">${f.money(r.amount)}</td><td class="${r.duplicate === "new" ? "" : "warn-text"}">${flag[r.duplicate]}</td></tr>`).join("")}</tbody></table></div>
    <div class="actions"><button type="button" class="btn" data-action="import-copy">Copy ticked rows for the sheet</button><span id="import-copied" class="hint" role="status"></span></div>` : ""}`;
}

// ---- Sign-in ----------------------------------------------------------------

const GOOGLE_MARK = '<svg class="g-mark" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>';

export function signIn({ busy, error, candidates, needLink, standalone }) {
  const chooser = candidates?.length ? `<div class="chooser"><p>More than one MoneySpace spreadsheet was found. Choose the one to use on this device.</p>
      <ul>${candidates.map((c) => `<li><button type="button" class="btn wide" data-action="choose-sheet" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="meta">${c.ownedByMe ? "Owned by this account" : "Shared with this account"} · edited ${esc(c.modified)}</span></button></li>`).join("")}</ul></div>` : "";
  const link = needLink ? `<form class="link-form" data-submit="sheet-link"><label class="field block"><span>Paste your private MoneySpace link or sheet link once</span><input id="sheet-link" type="url" autocomplete="off" required></label><button class="btn" type="submit">Use this sheet</button><p class="hint">It is remembered on this device only. Google permissions still decide who can read it.</p></form>` : "";
  return `<section class="signin">
    <div class="signin-box">
      <img src="./icons/icon.svg" width="56" height="56" alt="">
      <h1>MoneySpace</h1>
      <p class="signin-lede">Sign in with the Google account that can open your finance sheet.</p>
      ${error ? `<div class="alert bad" role="alert"><strong>${esc(error.title)}</strong><p>${esc(error.text)}</p></div>` : ""}
      ${chooser}${link}
      ${chooser ? "" : `<button type="button" class="btn primary wide" data-action="signin"${busy ? " disabled" : ""}>${GOOGLE_MARK}<span>${busy ? "Waiting for Google" : "Continue with Google"}</span></button>`}
      <button type="button" class="btn quiet wide" data-action="sample">View with sample data</button>
      ${standalone ? '<button type="button" class="btn quiet wide" data-action="signin-redirect">Google window not working? Use full-page sign-in</button>' : ""}
      <p class="hint">Read-only access to Google Sheets. No bank passwords are involved.</p>
    </div>
  </section>`;
}
