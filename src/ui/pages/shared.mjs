// Pieces shared by the page renderers: labels, small row builders and the
// helpers that keep sheet text and amounts hidden in privacy mode.

import { donut, esc, icon, rich, palette, panel, stub, empty } from "../html.mjs";
import { daysBetween, formatDate, formatMonth, relativeDays } from "../../dates.mjs";
import { regionSetting } from "../../calc.mjs";
import { sumCents } from "../../money.mjs";
import { feeStatus, feeYearly, offerConfirmed, offerProgress, offerState } from "../../benefits.mjs";

export const STATE_LABEL = {
  overdue: "Past due date, confirm payment", "past-target": "Past your target date", "due-soon": "Due soon",
  upcoming: "Upcoming", paid: "Marked paid", undated: "No due date recorded",
};
export const STATE_TONE = { overdue: "bad", "past-target": "warn", "due-soon": "warn", upcoming: "", paid: "good", undated: "warn" };
export const CARD_TONES = ["coral", "sky", "lav", "mint", "butter"];
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function billRow(d, f, name = (x) => x) {
  const when = d.due ? `Official due date ${formatDate(d.due)}${d.state === "paid" ? "" : `, ${relativeDays(d.daysToDue)}`}` : "Due date not recorded";
  return `<li class="bill ${STATE_TONE[d.state]}">${stub(d.payBy)}
    <div class="bill-main"><strong>${esc(name(d.account, d.accountId))}</strong><span>${esc(when)}</span></div>
    <div class="bill-side"><strong class="num">${d.amountDue === null ? "Check statement" : f.money(d.amountDue)}</strong><span class="state ${STATE_TONE[d.state]}">${STATE_LABEL[d.state]}</span></div>
  </li>`;
}

// What kind of payment this is, and by when.
export function planKind(p) {
  const kind = p.optional ? ["optional", "Optional"] : p.priority === 2 && p.amount === null ? ["check", "Needs checking"] : p.priority <= 2 ? ["required", "Required"] : p.priority === 3 && p.amount !== null ? ["later", "Not due yet"] : ["check", "Needs checking"];
  const when = p.optional ? (p.payBy ? `before ${formatDate(p.payBy)}` : "before the statement closes") : p.payBy ? `by ${formatDate(p.payBy)}` : "no date recorded";
  return `<span class="tag ${kind[0]}">${kind[1]}</span><span class="meta">${esc(when)}</span>`;
}

export function insightItem(i, compact = false) {
  if (compact) return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p class="do">${esc(i.action)}</p></li>`;
  return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p>${esc(i.what)} ${esc(i.why)}</p><p class="do">${esc(i.action)}</p><span class="meta">${esc(i.account)}</span></li>`;
}

// Category colours are worked out once per sheet read and reused everywhere.
export const palettes = new WeakMap();
export function colorOf(model) {
  if (!palettes.has(model)) palettes.set(model, palette([...model.spending.map((r) => r.category), ...model.zolve.map((r) => r.category)]));
  return palettes.get(model);
}

export const share = (amount, total) => { const p = (100 * Math.max(0, amount)) / total; return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`; };

// One offer or benefit, shown inside the account it belongs to. Amounts in
// its text are hidden with everything else in privacy mode.
export function offerItem(o, today, f) {
  const state = offerState(o, today);
  const show = (value) => (f.masked ? "Hidden" : esc(value));
  const line = (label, value) => (value ? `<p><span class="meta">${label}</span> ${value}</p>` : "");
  const more = [o.notes && !f.masked ? note(o.notes, f) : "", /^https:\/\/[^\s"'<>]+$/.test(o.source ?? "") ? (f.masked ? "" : `<a href="${esc(o.source)}" target="_blank" rel="noopener noreferrer">Source</a>`) : o.source && !f.masked ? `Source: ${note(o.source, f)}` : ""].filter(Boolean);
  const details = more.length ? `<details class="offer-more"><summary>Conditions and source</summary>${more.map((m) => `<p>${m}</p>`).join("")}</details>` : "";
  const when = o.deadline ? esc(formatDate(o.deadline, { year: true })) : esc(o.deadlineText);

  if (state === "fee") {
    const met = feeStatus(o), yearly = feeYearly(o);
    const tag = met === "met" ? '<span class="tag good">Looks avoided</span>' : met === "unmet" ? '<span class="tag check">Not avoided yet</span>' : '<span class="tag later">Check</span>';
    return `<li class="offer fee ${met}">
      <div class="offer-head"><strong>${veil(o.offer || "Account fee", f)}</strong>${tag}</div>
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
    <div class="offer-head"><strong>${veil(o.offer || "Offer", f)}</strong>${tag}</div>
    ${line(state === "expected" ? "Amount" : "Reward", o.reward ? show(o.reward) : "")}
    ${line(state === "goal" ? "Goal" : "What it takes", o.requirement ? show(o.requirement) : "")}
    ${line(state === "expected" ? "Expected" : "By", when)}
    ${o.progress ? `${line("Progress", show(o.progress))}${ratio === null ? "" : f.bar(ratio, "good")}` : ""}
    ${details}</li>`;
}

// Fees first, then what is still open, then goals, then what is finished.
export const OFFER_ORDER = ["fee", "open", "expected", "goal", "completed", "ended"];
export const offerList = (list, today, f) => (list?.length ? `<ul class="offers">${[...list].sort((a, b) => OFFER_ORDER.indexOf(offerState(a, today)) - OFFER_ORDER.indexOf(offerState(b, today))).map((o) => offerItem(o, today, f)).join("")}</ul>` : "");

// A panel that stays closed until asked for: title and a one-line summary.
export const fold = (title, meta, body, open = false) => `<details class="panel fold"${open ? " open" : ""}><summary><h2>${esc(title)}</h2><span class="meta">${esc(meta)}</span></summary><div class="fold-body">${body}</div></details>`;

// Free text from the sheet can carry amounts, so Hide amounts hides it too.
export const note = (text, f) => (f.masked ? "Hidden" : rich(text));
// A title from the sheet keeps its words in privacy mode and loses its figures.
export const veil = (text, f) => (f.masked ? esc(String(text ?? "").replace(/[$₹€£]\s?\d[\d,]*(\.\d+)?[KkMLl]?|\b\d[\d,]*(\.\d+)?\s?(USD|INR|dollars?)\b/g, "•••")) : esc(text));
// How old a recorded balance is, in plain words.
export const ageText = (snapshot, today) => { if (!snapshot) return "No update date"; const days = daysBetween(snapshot, today); return days <= 0 ? "Updated today" : days === 1 ? "Updated yesterday" : days < 14 ? `Updated ${days} days ago` : `Updated ${formatDate(snapshot, { year: days > 300 })}`; };

// One switch for the whole app. A real switch control, not a chip.
export const housingSwitch = (on) => `<button type="button" class="switch" role="switch" data-action="toggle-housing" aria-checked="${on}"><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>Exclude housing</button>`;

// A group's total as it can honestly be shown: nothing recorded is said so,
// and a part-known total is marked as incomplete. Never a made-up zero.
export function groupMoney(sums, type, cents, f) {
  const c = sums.coverage[type];
  if (c.count && !c.known) return '<span class="unknown">Value not recorded</span>';
  return `${f.money(cents)}${c.known < c.count ? ` <span class="meta partial">${c.known} of ${c.count} recorded</span>` : ""}`;
}

// Donut plus a legend that carries every number, so the chart is never the
// only place a figure lives.
export function spendingChart(spend, f, colorKey, limit = 0) {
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

export const VAULT_LINK = `<p class="vault-link"><a class="btn" href="#/vault">${icon("vault")}<span>Vault: full account and card details, encrypted</span></a></p>`;

// Money in and out of bank accounts by month. This is bank movement: a
// debit can be a transfer, a repayment or an investment, so it is never
// labelled as spending or added to it.
export function bankActivity(ctx) {
  const { model, f } = ctx;
  const list = model.cashFlow ?? [];
  if (!list.length) return "";
  const coverage = regionSetting(model, "Cash flow coverage", "Cash flow notes");
  const many = new Set(list.map((r) => r.account)).size > 1;
  const cell = (cents) => (cents === null ? '<span class="meta">Not recorded</span>' : f.money(cents));
  return fold("Bank activity", `${plural(new Set(list.map((r) => r.month)).size, "month")}, not counted as spending`, `
    <div class="table-wrap"><table class="flow"><thead><tr><th scope="col">Month</th>${many ? '<th scope="col">Account</th>' : ""}<th scope="col" class="r">Money in</th><th scope="col" class="r">Money out</th><th scope="col" class="r">Closing balance</th></tr></thead>
    <tbody>${list.map((r) => `<tr><th scope="row">${esc(formatMonth(r.month))}</th>${many ? `<td>${esc(r.account || "Not recorded")}</td>` : ""}<td class="r num">${cell(r.credits)}</td><td class="r num">${cell(r.debits)}</td><td class="r num">${cell(r.closing)}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">${many ? "" : `${esc(list[0].account || "One account")}. `}Money out includes transfers, repayments and investments, so it is not a spending figure.${coverage && !f.masked ? ` ${rich(coverage)}` : ""}</p>`);
}

// A hint kept to its first sentence, with the rest of the explanation on request.
export const hintMore = (first, rest) => `<p class="hint">${first}</p><details class="more-facts"><summary>More detail</summary><p class="hint">${rest}</p></details>`;
