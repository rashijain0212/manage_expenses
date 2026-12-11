// Page renderers. Each returns an HTML string built from the decoded model.
// All sheet text is escaped; all amounts go through the masking formatters.

import { esc, panel, stub, empty } from "./html.mjs";
import { formatDate, formatMonth, relativeDays } from "../dates.mjs";
import { sumCents } from "../money.mjs";
import { setting } from "../schema.mjs";
import {
  aggregateUtilization, cards as buildCards, deadlines as buildDeadlines, freshness, isCardPayment, isPartialMonth,
  isRemittance, limitedCoverage, monthComparison, monthSpending, months, openDeadlines, payToReach, totals, utilizationAfter,
} from "../calc.mjs";
import { HIGH_UTILIZATION, insights, paymentPlan } from "../planner.mjs";

const STATE_LABEL = {
  overdue: "Past due date, confirm payment", "past-target": "Past your target date", "due-soon": "Due soon",
  upcoming: "Upcoming", paid: "Marked paid", undated: "No due date recorded",
};
const STATE_TONE = { overdue: "bad", "past-target": "warn", "due-soon": "warn", upcoming: "", paid: "good", undated: "warn" };

function billRow(d, f) {
  const when = d.due ? `Official due date ${formatDate(d.due)}${d.state === "paid" ? "" : `, ${relativeDays(d.daysToDue)}`}` : "Due date not recorded";
  return `<li class="bill">${stub(d.payBy)}
    <div class="bill-main"><strong>${esc(d.account)}</strong><span>${esc(when)}</span></div>
    <div class="bill-side"><strong class="num">${d.amountDue === null ? "Check statement" : f.money(d.amountDue)}</strong><span class="state ${STATE_TONE[d.state]}">${STATE_LABEL[d.state]}</span></div>
  </li>`;
}

// What kind of payment this is, and by when, in words.
function planKind(p) {
  const kind = p.optional ? "Optional, not required" : p.priority <= 2 ? "Required" : p.priority === 3 && p.amount !== null ? "Not due yet" : "Needs checking";
  const when = p.optional ? (p.payBy ? `before ${formatDate(p.payBy)}` : "before the statement closes") : p.payBy ? `by ${formatDate(p.payBy)}` : "no date recorded";
  return esc(`${kind} · ${when}`);
}

function insightItem(i, compact = false) {
  if (compact) return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p class="do">${esc(i.action)}</p></li>`;
  return `<li class="insight ${i.tone}"><strong>${esc(i.title)}</strong><p>${esc(i.what)} ${esc(i.why)}</p><p class="do">${esc(i.action)}</p><span class="meta">${esc(i.account)}</span></li>`;
}

const share = (amount, total) => { const p = (100 * Math.max(0, amount)) / total; return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`; };

function spendingBars(spend, f, limit = 0) {
  if (!spend.hasData) return empty("No spending recorded", `Your sheet has no Spending rows for ${formatMonth(spend.month)}.`);
  let list = spend.categories.filter((c) => c.amount !== 0);
  if (limit && list.length > limit) {
    const rest = list.slice(limit - 1);
    list = [...list.slice(0, limit - 1), { category: `${rest.length} other categories`, amount: sumCents(rest.map((c) => c.amount)), housing: false, sources: [] }];
  }
  const max = Math.max(1, ...list.map((c) => c.amount));
  return `<ul class="bars">${list.map((c) => `<li>
    <div class="bar-line"><span>${esc(c.category)}${c.housing ? ' <span class="meta">Fixed</span>' : ""}</span><span class="num">${f.money(c.amount)}${spend.total > 0 && !f.masked ? ` <span class="meta share">${share(c.amount, spend.total)}</span>` : ""}</span></div>
    ${f.bar(c.amount / max, c.housing ? "fixed" : "")}</li>`).join("")}</ul>`;
}

// ---- Home -------------------------------------------------------------------

export function home(ctx) {
  const { model, today, f } = ctx;
  const sums = totals(model);
  const month = months(model)[0] ?? null;
  const spend = month ? monthSpending(model, month) : null;
  const dl = openDeadlines(buildDeadlines(model, today));
  const plan = paymentPlan(model, today, { masked: f.masked });
  const cardList = buildCards(model, today);
  const tips = insights(model, today, { masked: f.masked }).filter((i) => !i.tags.includes("bills")).slice(0, 3);

  const assets = Math.max(1, sums.cash + sums.investments, sums.debt);
  const seg = (value) => (f.masked ? 0 : (100 * Math.max(0, value)) / assets);
  const composition = `<svg class="mix" width="100%" height="28" aria-hidden="true" focusable="false">
      <rect class="mix-track" width="100%" height="12" rx="6"/>
      <rect class="mix-cash" width="${seg(sums.cash).toFixed(2)}%" height="12" rx="6"/>
      <rect class="mix-invest" x="${seg(sums.cash).toFixed(2)}%" width="${seg(sums.investments).toFixed(2)}%" height="12" rx="6"/>
      <rect class="mix-track" y="20" width="100%" height="6" rx="3"/>
      <rect class="mix-debt" y="20" width="${seg(sums.debt).toFixed(2)}%" height="6" rx="3"/>
    </svg>`;
  const summary = `<section class="summary" aria-label="Financial summary">
    <div class="worth">
      <span class="label">Tracked net worth</span>
      <strong class="figure num">${sums.hasAccounts ? f.money(sums.netWorth) : "No accounts"}</strong>
      <span class="note ${sums.partial ? "warn" : ""}">${sums.partial ? `Partial: ${sums.missing.length} balance${sums.missing.length > 1 ? "s" : ""} not recorded (${esc(sums.missing.map((a) => a.name).join(", "))})` : "All listed accounts have a recorded balance"}</span>
      ${composition}
    </div>
    <dl class="stats">
      <div><dt><i class="dot cash"></i>Bank cash</dt><dd class="num">${f.money(sums.cash)}</dd></div>
      <div><dt><i class="dot invest"></i>Investments</dt><dd class="num">${f.money(sums.investments)}</dd></div>
      <div><dt><i class="dot debt"></i>Card balances owed</dt><dd class="num">${f.money(sums.debt)}</dd></div>
      <div><dt>Spent in ${month ? esc(formatMonth(month).split(" ")[0]) : "this month"}${month && isPartialMonth(month, today) ? " so far" : ""}</dt><dd class="num">${spend ? f.money(spend.total) : "No data"}</dd></div>
    </dl>
  </section>`;

  const next = plan[0];
  const attention = panel("Needs attention", `
    ${next ? `<div class="next ${next.tone}"><span class="label">Pay next</span><strong>${esc(next.title)}</strong><p>${esc(next.why)}</p></div>` : ""}
    ${dl.length ? `<ul class="bills">${dl.slice(0, 4).map((d) => billRow(d, f)).join("")}</ul>` : empty("No open payments recorded", "Add due dates to the Deadlines tab to see them here.")}
    <p class="hint">Dates on the left are your target, two days before the official due date.</p>`,
    { cls: "area-attention", aside: '<a class="more" href="#/credit">Credit & Bills</a>' });

  const spending = panel(month ? `Where your money goes, ${formatMonth(month)}` : "Where your money goes",
    spend ? `<p class="lede"><strong class="num">${f.money(spend.total)}</strong> recorded${isPartialMonth(month, today) ? " so far" : ""}${spend.housing > 0 ? `, <span class="num">${f.money(spend.excludingHousing)}</span> outside housing` : ""}</p>${spendingBars(spend, f, 7)}`
      : empty("No spending recorded", "Your sheet has no Spending rows yet."),
    { cls: "area-spending", aside: '<a class="more" href="#/spending">All spending</a>' });

  const agg = aggregateUtilization(cardList);
  const credit = panel("Credit health", cardList.length ? `
    <ul class="util">${cardList.map((c) => `<li>
      <div class="bar-line"><span>${esc(c.name)}</span><span class="num ${c.utilization !== null && c.utilization > HIGH_UTILIZATION ? "warn-text" : ""}">${c.utilization === null ? `<span class="meta">${c.balance === null ? "Balance not recorded" : "Limit not recorded"}</span>` : f.percent(c.utilization)}</span></div>
      ${c.utilization === null ? "" : f.bar(c.utilization, c.utilization > HIGH_UTILIZATION ? "warn" : "")}</li>`).join("")}</ul>
    <p class="hint">${agg.ratio === null ? "No card has both a balance and a limit recorded." : `Combined ${f.percent(agg.ratio)} across ${agg.included.length} of ${cardList.length} cards.`} Based on current balances, not bureau-reported balances.</p>`
    : empty("No credit cards listed", "Add cards to the Accounts tab with type Credit."),
    { cls: "area-credit", aside: '<a class="more" href="#/credit">Plan payments</a>' });

  const insightPanel = panel("Insights", tips.length ? `<ul class="insights">${tips.map((t) => insightItem(t, true)).join("")}</ul>` : empty("Nothing needs attention", "No rule flagged anything in the current data."), { cls: "area-insights" });

  return `${summary}<div class="home-grid">${attention}${spending}${credit}${insightPanel}</div>`;
}

// ---- Spending ---------------------------------------------------------------

export function spending(ctx) {
  const { model, today, f, ui } = ctx;
  const all = months(model);
  if (!all.length) return panel("Spending", empty("No spending recorded", "Your sheet has no rows in the Spending tab yet."));
  const month = all.includes(ui.month) ? ui.month : all[0];
  const spend = monthSpending(model, month);
  const cmp = monthComparison(model, month, today);
  const partial = isPartialMonth(month, today);
  const only = limitedCoverage(model, month);

  const compareText = cmp.available
    ? `${cmp.delta === 0 ? "Same as" : `${f.money(Math.abs(cmp.delta))} ${cmp.delta > 0 ? "more" : "less"} than`} ${formatMonth(cmp.previous)} (${f.money(cmp.priorTotal)})`
    : `${esc(cmp.reason)}${cmp.priorTotal !== undefined ? ` ${formatMonth(cmp.previous)} full month: ${f.money(cmp.priorTotal)}.` : ""}`;

  const head = `<section class="strip" aria-label="Month totals">
    <label class="field"><span>Month</span><select id="month" data-change="month">${all.map((m) => `<option value="${m}"${m === month ? " selected" : ""}>${esc(formatMonth(m))}</option>`).join("")}</select></label>
    <div><span class="label">Recorded spending${partial ? " so far" : ""}</span><strong class="figure-md num">${f.money(spend.total)}</strong></div>
    <div><span class="label">Housing</span><strong class="figure-md num">${f.money(spend.housing)}</strong></div>
    <div><span class="label">Everything else</span><strong class="figure-md num">${f.money(spend.excludingHousing)}</strong></div>
  </section>
  <p class="hint wide">${compareText}${only ? ` ${esc(formatMonth(month))} holds ${esc(only)} card history only. Spending at other institutions is not recorded for this month.` : ""}</p>`;

  const sources = [...new Set(spend.rows.map((r) => r.source).filter(Boolean))];
  const breakdown = panel("By category", `${spendingBars(spend, f)}
    <p class="hint">Net of refunds and credits. Card repayments and transfers are not counted as spending. ${sources.length ? `Sources: ${esc(sources.join(", "))}.` : ""} The sheet holds category totals, not every merchant, so this is recorded spending only.</p>`);

  const activity = model.zolve.filter((r) => r.date && r.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
  const typeLabel = { purchase: "Purchase", refund: "Refund", payment: "Card payment, not spending", other: "Other" };
  const activityPanel = panel("Zolve card activity", !model.hasZolveTab
    ? empty("Card activity not available", "The sheet has no Zolve Activity tab, so merchant-level rows cannot be shown.")
    : activity.length ? `
      <label class="field search"><span>Search merchant</span><input id="merchant-search" type="search" data-input="search" autocomplete="off"></label>
      <div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Merchant</th><th scope="col">Category</th><th scope="col" class="r">Amount</th></tr></thead>
      <tbody>${activity.map((r) => `<tr data-search="${esc((r.merchant + " " + r.category).toLowerCase())}" class="${r.type === "payment" ? "muted-row" : ""}">
        <td>${esc(formatDate(r.date))}</td><td>${esc(r.merchant)}<span class="meta block">${typeLabel[r.type]}</span></td><td>${r.category ? esc(r.category) : '<span class="meta">Needs review</span>'}</td>
        <td class="r num">${r.type === "refund" ? "−" : ""}${f.money(r.amount === null ? null : Math.abs(r.amount))}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint" id="search-empty" hidden>No rows match that search.</p>
      <p class="hint">Manually supplied rows. They are already included in the category totals above, so they are not added again.</p>`
      : empty("No card activity this month", `No Zolve Activity rows are dated in ${formatMonth(month)}.`));

  const moved = model.transfers.filter((r) => r.date && r.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
  const remit = sumCents(moved.filter(isRemittance).map((r) => r.amount));
  const repaid = sumCents(moved.filter(isCardPayment).map((r) => r.amount));
  const transfers = panel("Transfers, kept out of spending", moved.length ? `
    <p class="lede"><span class="num">${f.money(remit)}</span> sent abroad, <span class="num">${f.money(repaid)}</span> in card repayments</p>
    <div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Type</th><th scope="col" class="r">Amount</th></tr></thead>
    <tbody>${moved.map((r) => `<tr><td>${esc(formatDate(r.date))}</td><td>${esc(r.description)}</td><td>${esc(r.type)}</td><td class="r num">${f.money(r.amount)}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">Money sent abroad is recorded as a transfer. Its purpose is not classified. A card repayment and the matching bank withdrawal are one payment, not two expenses.</p>`
    : empty("No transfers this month", `No Transfers rows are dated in ${formatMonth(month)}.`));

  return `${head}<div class="two-col">${breakdown}<div class="stack">${activityPanel}${transfers}</div></div>`;
}

// ---- Accounts ---------------------------------------------------------------

export function accounts(ctx) {
  const { model, today, f } = ctx;
  const sums = totals(model);
  const fresh = freshness(model, today);
  if (!sums.hasAccounts) return panel("Accounts", empty("No accounts listed", "Your sheet has no rows in the Accounts tab yet."));
  const lagging = new Set(fresh.lagging.map((a) => a.name));

  const row = (a) => `<li class="acct">
    <div class="acct-main"><strong>${esc(a.name)}</strong><span>${esc(a.typeLabel)} · ${a.manual ? "Entered manually" : "Connected"}${a.source && !/^(connected|manual( entry)?)$/i.test(a.source) ? ` · ${esc(a.source)}` : ""}</span></div>
    <div class="acct-side"><strong class="num ${a.balance === null ? "warn-text" : ""}">${f.money(a.balance, "Balance not recorded")}</strong>
      <span class="${lagging.has(a.name) ? "warn-text" : ""}">${a.snapshot ? `As of ${esc(formatDate(a.snapshot))}${lagging.has(a.name) ? ", older than the rest" : ""}` : "No snapshot date"}${a.type === "credit" ? ` · Limit ${f.money(a.limit, "not recorded")}` : ""}</span></div>
  </li>`;

  const group = (title, type, total, note) => {
    const list = model.accounts.filter((a) => a.type === type);
    if (!list.length) return "";
    const byInstitution = new Map();
    for (const a of list) byInstitution.set(a.institution, [...(byInstitution.get(a.institution) ?? []), a]);
    const body = [...byInstitution].map(([institution, items]) => {
      if (items.length === 1) return `<ul class="accts">${row(items[0])}</ul>`;
      const known = items.filter((a) => a.balance !== null);
      return `<details class="inst" open><summary><span><strong>${esc(institution)}</strong><span class="meta"> ${items.length} accounts</span></span><span class="num">${f.money(sumCents(known.map((a) => a.balance)))}${known.length < items.length ? ' <span class="meta">partial</span>' : ""}</span></summary><ul class="accts nested">${items.map(row).join("")}</ul></details>`;
    }).join("");
    return panel(title, `${body}${note ? `<p class="hint">${note}</p>` : ""}`, { aside: `<strong class="num total">${f.money(total)}</strong>` });
  };

  return `<div class="stack">
    ${group("Bank accounts", "bank", sums.cash, "Available cash. Investments are kept separate.")}
    ${group("Credit cards", "credit", sums.debt, "Total of recorded balances owed. A current balance is not the amount due.")}
    ${group("Investments", "investment", sums.investments, "Retirement and HSA balances. Not counted as spending cash.")}
    ${sums.partial ? `<p class="hint wide warn-text">${sums.missing.length} balance${sums.missing.length > 1 ? "s are" : " is"} not recorded and left out of every total. A missing balance is never shown as zero.</p>` : ""}
  </div>`;
}

// ---- Credit & Bills ---------------------------------------------------------

export function plannerSection(ctx) {
  const { model, today, f, ui } = ctx;
  const cardList = buildCards(model, today);
  const usable = cardList.filter((c) => c.utilization !== null);
  const agg = aggregateUtilization(cardList);
  const target = ui.target;
  const combined = sumCents(usable.map((c) => payToReach(c.balance, c.limit, target)));
  const body = usable.length ? `
    <div class="chips" role="group" aria-label="Target utilization">${[0.3, 0.2, 0.1].map((t) => `<button type="button" class="chip" data-action="target" data-value="${t}" aria-pressed="${t === target}">${t * 100}%</button>`).join("")}</div>
    <ul class="calc">${usable.map((c, i) => {
      const need = payToReach(c.balance, c.limit, target);
      return `<li>
        <div class="bar-line"><strong>${esc(c.name)}</strong><span class="num">${f.percent(c.utilization)} now</span></div>
        ${f.bar(c.utilization, c.utilization > HIGH_UTILIZATION ? "warn" : "")}
        <div class="calc-row"><span>${need === 0 ? `Already at or below ${target * 100}%` : `Reduce by <strong class="num">${f.money(need)}</strong> to reach ${target * 100}%`}</span>
          <label class="field inline"><span>Try a payment of</span><input type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" id="calc-${i}" data-input="calc" data-balance="${c.balance}" data-limit="${c.limit}" data-out="calc-out-${i}"></label>
          <output id="calc-out-${i}" for="calc-${i}" class="num" aria-live="polite"></output></div>
      </li>`;
    }).join("")}</ul>
    <p class="lede">Combined reduction to reach ${target * 100}% on each card: <strong class="num">${f.money(combined)}</strong></p>
    <p class="hint">${agg.ratio === null ? "" : `Combined utilization is ${f.percent(agg.ratio)} across the cards above.`} ${agg.excluded.length ? `${esc(agg.excluded.map((c) => c.name).join(", "))} ${agg.excluded.length > 1 ? "are" : "is"} left out because a balance or limit is not recorded.` : ""} These are planning figures from current balances. They are not required payments, and reaching a level does not guarantee any change in a credit score.</p>`
    : empty("Calculator needs a balance and a limit", "No card has both a recorded balance and a credit limit yet.");
  return panel("Utilization planner", body, { id: "planner" });
}

export function credit(ctx) {
  const { model, today, f } = ctx;
  const cardList = buildCards(model, today);
  const dl = buildDeadlines(model, today);
  const plan = paymentPlan(model, today, { masked: f.masked });
  const tips = insights(model, today, { masked: f.masked }).filter((i) => i.tags.includes("credit") && !i.tags.includes("bills") && !i.tags.includes("planner")).slice(0, 3);
  const score = setting(model, "Credit score");
  const hasScore = /^\d{3}$/.test(score.trim());

  const payNext = panel("What should I pay next?", plan.length ? `<ol class="plan">${plan.map((p, i) => `<li class="${p.tone}">
      <span class="meta">${planKind(p)}</span>
      <div class="plan-head"><strong>${i + 1}. ${esc(p.title)}</strong><span class="num">${p.amount === null ? "Check statement" : f.money(p.amount)}<span class="meta block">${esc(p.amount === null ? "Amount not confirmed" : p.amountLabel)}</span></span></div>
      <p>${esc(p.why)}</p><p class="do">${esc(p.action)}</p></li>`).join("")}</ol>
      <p class="hint">MoneySpace never makes a payment. You pay in the issuer's app.</p>`
    : empty("Nothing to pay right now", "No open due dates or high balances are recorded."));

  const bills = panel("Upcoming payments", dl.length ? `<ul class="bills">${dl.map((d) => billRow(d, f)).join("")}</ul>
      <p class="hint">Sorted by your target date. The target is the date in your sheet, or two days before the official due date when none is set. A payment is only shown as paid when your sheet says so.</p>`
    : empty("No due dates recorded", "Add rows to the Deadlines tab to see them here."));

  const fact = (label, value, missing = false) => `<div><dt>${label}</dt><dd class="num ${missing ? "warn-text" : ""}">${value}</dd></div>`;
  const cardPanels = cardList.map((c) => {
    const d = c.deadline;
    return `<article class="card-detail">
      <header><h3>${esc(c.name)}</h3><span class="num ${c.utilization !== null && c.utilization > HIGH_UTILIZATION ? "warn-text" : ""}">${c.utilization === null ? "Utilization unknown" : `${f.percent(c.utilization)} used`}</span></header>
      ${c.utilization === null ? "" : f.bar(c.utilization, c.utilization > HIGH_UTILIZATION ? "warn" : "")}
      <dl class="facts">
        ${fact("Current balance", f.money(c.balance), c.balance === null)}
        ${fact("Credit limit", f.money(c.limit), c.limit === null)}
        ${fact("Available credit", f.money(c.available, "Unknown"), c.available === null)}
        ${fact("Statement balance", d ? f.money(d.statement, "Check statement") : "Check statement", !d || d.statement === null)}
        ${fact("Minimum payment", d ? f.money(d.minimum, "Check statement") : "Check statement", !d || d.minimum === null)}
        ${fact("Official due date", d && d.due ? esc(formatDate(d.due, { year: true })) : "Not recorded", !d || !d.due)}
        ${fact("Your target date", d && d.payBy ? esc(formatDate(d.payBy, { year: true })) : "Not recorded", !d || !d.payBy)}
        ${fact("Statement closing date", c.closing ? esc(formatDate(c.closing, { year: true })) : "Check issuer", !c.closing)}
        ${c.activityThrough ? fact("Card activity", `${c.activityThrough.count} records through ${esc(formatDate(c.activityThrough.date))}`, false) : ""}
        ${fact("Last payment", c.lastPayment ? `${f.money(c.lastPayment.amount)} on ${esc(formatDate(c.lastPayment.date))}` : "None recorded", false)}
      </dl>
      ${c.missing.length ? `<p class="hint warn-text">Missing: ${esc(c.missing.join(", "))}.</p>` : ""}
    </article>`;
  }).join("");
  const cardsPanel = panel("Your cards", cardList.length ? `<div class="card-grid">${cardPanels}</div>
      <p class="hint">Balances are as of ${esc(formatDate(freshness(model, today).snapshot))}. The current balance is not the amount due.</p>`
    : empty("No credit cards listed", "Add cards to the Accounts tab with type Credit."));

  const scorePanel = panel("Credit score", hasScore
    ? `<p class="lede"><strong class="figure-md num">${f.masked ? "•••" : esc(score.trim())}</strong></p><p class="hint">${esc([setting(model, "Credit score source"), setting(model, "Credit score model"), setting(model, "Credit score date")].filter(Boolean).join(" · ") || "Source, model and report date are not recorded.")}</p>`
    : empty("Score not available", `${score ? `Your sheet says: ${score}. ` : ""}MoneySpace shows a score only when a verified one is in your sheet. It never estimates or projects one.`));

  const tipsPanel = panel("Tips for your accounts", tips.length ? `<ul class="insights">${tips.map((t) => insightItem(t)).join("")}</ul>` : empty("No tips right now", "Nothing in the current data calls for one."));

  const terms = `<details class="terms"><summary>What these terms mean</summary><dl>
    <div><dt>Payment due date</dt><dd>The last day to pay at least the minimum without a late mark.</dd></div>
    <div><dt>Statement closing date</dt><dd>The day the billing cycle ends. The balance on this day is usually what gets reported to the bureaus.</dd></div>
    <div><dt>Statement balance</dt><dd>What you owed on the closing date. Paying it in full by the due date avoids interest.</dd></div>
    <div><dt>Current balance</dt><dd>What you owe today, including purchases after the statement closed.</dd></div>
    <div><dt>Bureau-reported balance</dt><dd>The balance the issuer last sent to the credit bureaus. It can differ from all of the above.</dd></div>
  </dl><p class="hint">Carrying a balance or paying interest does not build credit. Paying in full and on time does.</p></details>`;

  return `<div class="two-col"><div class="stack">${payNext}${bills}</div><div class="stack">${plannerSection(ctx)}${scorePanel}</div></div>
    <div class="stack gap-top">${cardsPanel}<div class="two-col">${tipsPanel}<div class="panel">${terms}</div></div></div>`;
}

// ---- Settings ---------------------------------------------------------------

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
    <p class="hint">Paste card transactions or CSV rows. MoneySpace checks them against Zolve Activity, flags possible duplicates and prepares rows for you to paste into the sheet. It cannot write to the sheet, and nothing leaves this device.</p>
    <label class="field block"><span>Transactions</span><textarea id="import-text" rows="5" spellcheck="false" placeholder="2026-12-03, Example Store, 21.50"></textarea></label>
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

  return `<div class="two-col"><div class="stack">${data}${problems}</div><div class="stack">${importer}${install}${session}</div></div>`;
}

export function importResult(result, f) {
  if (!result) return "";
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

export function signIn({ busy, error, candidates, needLink, standalone }) {
  const chooser = candidates?.length ? `<div class="chooser"><p>More than one MoneySpace spreadsheet was found. Choose the one to use on this device.</p>
      <ul>${candidates.map((c) => `<li><button type="button" class="btn wide" data-action="choose-sheet" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="meta">${c.ownedByMe ? "Owned by this account" : "Shared with this account"} · edited ${esc(c.modified)}</span></button></li>`).join("")}</ul></div>` : "";
  const link = needLink ? `<form class="link-form" data-submit="sheet-link"><label class="field block"><span>Paste your private MoneySpace link or sheet link once</span><input id="sheet-link" type="url" autocomplete="off" required></label><button class="btn" type="submit">Use this sheet</button><p class="hint">It is remembered on this device only. Google permissions still decide who can read it.</p></form>` : "";
  return `<section class="signin">
    <div class="signin-box">
      <img src="./icons/icon.svg" width="48" height="48" alt="">
      <h1>MoneySpace</h1>
      <p>Sign in with the Google account that can open your finance sheet.</p>
      ${error ? `<div class="alert bad" role="alert"><strong>${esc(error.title)}</strong><p>${esc(error.text)}</p></div>` : ""}
      ${chooser}${link}
      ${chooser ? "" : `<button type="button" class="btn primary wide" data-action="signin"${busy ? " disabled" : ""}>${busy ? "Waiting for Google" : "Continue with Google"}</button>`}
      <button type="button" class="btn quiet wide" data-action="sample">View with sample data</button>
      ${standalone ? '<button type="button" class="btn quiet wide" data-action="signin-redirect">Google window not working? Use full-page sign-in</button>' : ""}
      <p class="hint">Read-only access to Google Sheets. No bank passwords are involved.</p>
    </div>
  </section>`;
}
