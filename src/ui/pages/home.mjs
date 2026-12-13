// Home: net worth, the spending overview and what to do next.

import { esc, rich, panel, empty, icon } from "../html.mjs";
import { formatDate, formatMonth } from "../../dates.mjs";
import { deadlines as buildDeadlines, isCardPayment, isRemittance, isPartialMonth, regionSetting, monthSpending, periodMonths, periodSpending, months, openDeadlines, totals } from "../../calc.mjs";
import { insights, paymentPlan } from "../../planner.mjs";
import { alerts, ledgerAge, sortAlerts } from "../../alerts.mjs";
import { accountFinder, accountNamer, accountTitle } from "../../accountnames.mjs";
import { moneyMoved, section } from "../../ledger.mjs";
import { analyze } from "../../analytics.mjs";
import { sumCents } from "../../money.mjs";
import { bankActivity, billRow, colorOf, groupMoney, housingSwitch, note, plural, share, spendingChart } from "./shared.mjs";

// ---- Home -------------------------------------------------------------------

// Full history, single years and custom dates are on the Spending page,
// under Filters.
const PERIODS = [["month", "This month"], ["3", "Last 3 completed months"], ["6", "Last 6 completed months"]];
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
  const caveat = `<p class="hint">Recorded spending only, not every account for every month.${notes.length ? ` ${esc(notes.join(". "))}.` : ""}${coverage && !f.masked ? ` ${rich(coverage)}` : ""}</p>`;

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

// Money that moved without being spent: income, card repayments and
// transfers for the latest month. Each line stands alone. They are never
// added to each other or to spending, because a repayment and a transfer
// move money between the user's own accounts.
function cashFlow(ctx, month) {
  const { model, f } = ctx;
  if (!month) return "";
  const go = (type, body) => `<button type="button" class="flow-row" data-action="tx-open" data-type="${type}" data-month="${month}">${body}</button>`;
  const line = (name, sub, value) => `<span class="flow-name"><strong>${name}</strong><span class="meta">${sub}</span></span><strong class="num">${value}</strong>`;
  const dated = (model.transactions ?? []).some((r) => r.date);
  let rows = "", extra = "";
  if (dated) {
    const s = analyze(model, { months: [month] }).sections;
    const who = accountFinder(model), of = (r) => who(r.account, r.accountId);
    const group = (name) => model.transactions.filter((r) => r.date && section(r) === name);
    const li = (type, name, sub, value) => `<li>${go(type, line(name, sub, value))}</li>`;
    // Both sides of one movement are counted once only when the records
    // show they belong together. When records are left over on both sides,
    // nothing proves they are the same money, so each side is shown apart.
    const moved = (type, name, each, m) => {
      if (!m.records) return "";
      if (!m.inOnly.count && !m.pairs) return li(type, name, `${plural(m.records, "record")} · money out`, f.money(m.out));
      if (!m.outOnly.count && !m.pairs) return li(type, name, `${plural(m.records, "record")} · money in`, f.money(m.in));
      if (m.settled) return li(type, name, `${plural(m.pairs + m.outOnly.count + m.inOnly.count, each)} · ${m.pairs} matched on both sides (inferred), counted once`, f.money(m.total));
      return li(type, name, `${plural(m.records, "record")} · money out and money in as recorded, not combined`, `<span class="flow-two">${f.money(m.out)} <span class="meta">out</span></span> <span class="flow-two">${f.money(m.in)} <span class="meta">in</span></span>`);
    };
    const repaid = moneyMoved(group("repayments"), month, of), sent = moneyMoved(group("transfers"), month, of);
    const paidIn = s.income.filter((r) => (r.amount ?? 0) < 0).reduce((t, r) => t - r.amount, 0), paidOut = s.income.filter((r) => (r.amount ?? 0) > 0).reduce((t, r) => t + r.amount, 0);
    const income = !s.income.length ? "" : li("income", "Income", plural(s.income.length, "record"), paidIn && paidOut ? `<span class="flow-two">${f.money(paidIn)} <span class="meta">in</span></span> <span class="flow-two">${f.money(paidOut)} <span class="meta">out</span></span>` : f.money(paidIn || paidOut));
    const undone = repaid.reversed.count ? li("repayment", "Reversed payments", `${plural(repaid.reversed.count, "record")} · not taken off the repayments above`, f.money(repaid.reversed.total)) : "";
    rows = `${income}${moved("repayment", "Card repayments", "payment", repaid)}${undone}${moved("transfer", "Transfers", "transfer", sent)}`;
    if (s.review.length) extra = `<p class="callout coral review-flag"><strong>${plural(s.review.length, "record")} ${s.review.length === 1 ? "needs" : "need"} review</strong> Not counted until classified. <button type="button" class="link" data-action="tx-open" data-type="review" data-month="${month}">Review</button></p>`;
  } else {
    const moved = model.transfers.filter((r) => r.date && r.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
    if (moved.length) {
      const remit = sumCents(moved.filter(isRemittance).map((r) => r.amount)), repaid = sumCents(moved.filter(isCardPayment).map((r) => r.amount));
      rows = `<li><div class="flow-row">${line("Card repayments", "as recorded", f.money(repaid))}</div></li><li><div class="flow-row">${line("Sent abroad", "as recorded", f.money(remit))}</div></li>`;
      extra = `<details class="more-facts" data-keep="home-transfers"><summary>View ${plural(moved.length, "transfer")}</summary><ul class="tx-list">${moved.map((r) => `<li><div class="tx-row plain"><span class="tx-main"><strong>${esc(r.description)}</strong><span class="meta">${esc(formatDate(r.date))} · ${esc(r.type)}</span></span><span class="tx-amt"><span class="num">${f.money(r.amount)}</span></span></div></li>`).join("")}</ul></details>`;
    }
  }
  const bank = bankActivity(ctx);
  if (!rows && !extra && !bank) return "";
  return `${rows || extra ? panel("Cash flow", `<p class="ov-title">${esc(formatMonth(month))}</p>${rows ? `<ul class="flow-rows">${rows}</ul>` : ""}${extra}
    <p class="hint">Money moved, not money spent. A card repayment settles spending that is already counted. A transfer may go between your own accounts, to family, abroad or into investments. These lines are not added together or to spending. Two records are treated as one movement only when they are the single possible match on amount, accounts and dates; that match is inferred from the records, not confirmed by a payment reference.</p>`, { cls: "area-flow" }) : ""}${bank}`;
}

// Needs attention: price changes, new recurring charges, possible duplicates,
// reward rules that need checking, and the fee, offer and reward-date
// reminders. Each one opens to the records or rules it rests on. Marking one
// reviewed, resolved or dismissed changes only this list, never a record.
const SHOWN = 4;
function needsAttention(ctx) {
  const { model, today, f, ui } = ctx;
  const { open, reviewed, hidden } = sortAlerts(alerts(model, today, { money: f.money, masked: f.masked }), ui.alerts ?? {});
  if (!open.length && !reviewed.length && !hidden.length) return "";
  // Records that stop well before today say nothing about the days since.
  const age = ledgerAge(model, today);
  const stale = age.stale ? `<p class="hint">Transactions end on ${esc(formatDate(age.newest, { year: true }))}, ${age.days} days ago. Charges after that day are not checked yet.</p>` : "";
  const act = (a, status, label) => `<button type="button" class="link" data-action="alert-set" data-id="${a.id}" data-value="${status}">${label}</button>`;
  const item = (a) => {
    const rows = a.rows.length ? `<ul class="attn-rows">${a.rows.map((r) => `<li><span>${esc(formatDate(r.date))} · ${esc(r.name)}${r.account ? ` · ${esc(r.account)}` : ""}</span><strong class="num">${f.money(r.amount)}</strong></li>`).join("")}</ul>` : "";
    const facts = a.facts.length ? `<ul class="attn-facts">${a.facts.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "";
    const go = a.merchant ? `<button type="button" class="link" data-action="tx-open" data-merchant="${esc(a.merchant)}" data-month="${esc(a.month)}">See in transactions</button>` : a.page ? `<a class="link" href="#/${esc(a.page)}">Open ${a.page === "credit" ? "Credit & Bills" : "Accounts"}</a>` : "";
    return `<li class="insight ${a.tone}"><details class="attn" data-keep="alert-${a.id}"><summary><strong>${esc(a.title)}</strong><p>${esc(a.text)}</p>${a.impact ? `<p class="meta">${esc(a.impact)}</p>` : ""}</summary>
      <div class="attn-body">${facts}${rows}<p class="attn-acts">${go}${a.status === "reviewed" ? act(a, "", "Reopen") : act(a, "reviewed", "Mark reviewed")}${act(a, "resolved", "Resolved")}${act(a, "dismissed", "Dismiss")}</p></div></details></li>`;
  };
  const list = (items) => `<ul class="insights">${items.map(item).join("")}</ul>`;
  const more = open.length > SHOWN ? `<details class="more-facts" data-keep="alerts-more"><summary>${open.length - SHOWN} more</summary>${list(open.slice(SHOWN))}</details>` : "";
  const seen = reviewed.length ? `<details class="more-facts" data-keep="alerts-reviewed"><summary>Reviewed (${reviewed.length})</summary>${list(reviewed)}</details>` : "";
  const put = hidden.length ? `<p class="hint">${plural(hidden.length, "alert")} resolved or dismissed. <button type="button" class="link" data-action="alert-restore">Show again</button></p>` : "";
  return panel("Needs attention", `${open.length ? list(open.slice(0, SHOWN)) : empty("Nothing open", "Everything raised has been reviewed, resolved or dismissed.")}${more}${seen}${put}${stale}
    <p class="hint">Worked out on this device from your records and reward rules. Nothing is changed in your sheet.</p>`, { cls: "area-alerts" });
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
  const ICON = { cash: "accounts", invest: "trend", debt: "credit", spent: "bag" };
  const stat = (key, label, value, sub) => `<div class="stat tint-${key}"><dt><span class="stat-icon">${icon(ICON[key])}</span>${label}</dt><dd class="num">${value}</dd><span class="meta">${sub}</span></div>`;
  const creditCards = count("credit");
  const owedParts = [creditCards.length ? plural(creditCards.length, "card") : "", sums.counts.loan ? plural(sums.counts.loan, "loan") : "", sums.counts.liability ? plural(sums.counts.liability, "other balance") : ""].filter(Boolean).join(", ");
  const summary = `<section class="panel summary hero" aria-label="Financial summary">
    <div class="summary-main">
      <span class="label">Tracked net worth</span>
      <strong class="figure num">${!sums.hasAccounts ? "No accounts" : Object.values(sums.coverage).some((g) => g.known > 0) ? f.money(sums.netWorth) : "Not recorded"}</strong>
      ${mix}
      <span class="meta">${sums.partial ? `Known balances only · ${esc(sums.missing.map(accountTitle).join(", "))} not recorded` : "All listed accounts have a recorded balance"}</span>
    </div>
    <dl class="stats">
      ${stat("cash", "In the bank", groupMoney(sums, "bank", sums.cash, f), plural(count("bank").length, "account"))}
      ${stat("invest", "Investments", groupMoney(sums, "investment", sums.investments, f), plural(count("investment").length, "account"))}
      ${stat("debt", sums.counts.loan || sums.counts.liability ? "Owed" : "Card balances", ["credit", "loan", "liability"].some((g) => sums.coverage[g].known > 0) || !["credit", "loan", "liability"].some((g) => sums.coverage[g].count > 0) ? f.money(sums.debt + sums.loans + sums.liabilities) : "Not recorded", sums.counts.loan || sums.counts.liability ? owedParts : `${creditCards.filter((a) => a.balance !== null).length} of ${plural(creditCards.length, "card")} recorded`)}
      ${stat("spent", `Spent in ${month ? esc(formatMonth(month).split(" ")[0]) : "this month"}`, spend ? f.money(spend.total) : "No data", month && isPartialMonth(month, today) ? "so far" : "recorded")}
    </dl>
  </section>`;

  const attention = panel("Upcoming payments", `
    ${dl.length ? `<ul class="bills">${dl.slice(0, 3).map((d) => billRow(d, f, accountNamer(model))).join("")}</ul>` : empty("No open payments recorded", "Add due dates to the Deadlines tab to see them here.")}
    <p class="hint">The date on the left is your pay-by date, two days before the official due date.</p>`,
    { cls: "area-attention", aside: '<a class="more" href="#/credit/payments">All payments</a>' });

  const spending = `<details class="panel fold area-spending" data-keep="home-spending"><summary><h2>Spending overview</h2><span class="meta">Optional detail</span></summary><div class="fold-body">${overview(ctx)}<p><a class="more" href="#/spending">All spending and transactions</a></p></div></details>`;

  // At most three things to do: the next payment first, then what the data flags.
  const next = plan[0];
  const todo = [
    ...(next ? [{ tone: next.tone, title: next.title, action: next.why, page: "credit/payments" }] : []),
    // Not the same advice twice: skip a tip about the card the payment step covers.
    ...tips.filter((t) => !(next && t.account === next.account && /utilization/i.test(`${t.title} ${next.title} ${next.why}`))).map((t) => ({ tone: t.tone, title: t.title, action: t.action, page: t.page })),
  ].slice(0, 3);
  const todoPanel = panel("Actions and reminders", todo.length
    ? `<ul class="insights todo">${todo.map((t) => `<li class="insight ${t.tone}"><a href="#/${esc(t.page === "credit" ? "credit/health" : t.page || "credit/payments")}"><strong>${esc(t.title)}</strong><p>${esc(t.action)}</p></a></li>`).join("")}</ul>`
    : empty("Nothing needs attention", "No rule flagged anything in the current data."), { cls: "area-insights" });

  // Fee, offer and reward-date reminders are part of Needs attention.
  const attentionPanel = needsAttention(ctx);

  // Refunds being waited for, as the sheet's Settings tab records them by
  // hand: a row named "Refund follow-up - store" with what is expected.
  const waiting = Object.entries(model.settings ?? {}).filter(([key, value]) => /^(refund (follow.?up|due|pending|expected|to chase)|(outstanding|pending|expected|open) refund)/i.test(key.trim()) && String(value).trim());
  const refundPanel = waiting.length ? panel("Refunds to follow up", `<ul class="followups">${waiting.map(([key, value]) => `<li><strong>${esc(key.replace(/^(refund (follow.?up|due|pending|expected|to chase)|(outstanding|pending|expected|open) refund)s?\s*[-–—:·]*\s*/i, "") || "Refund")}</strong><span>${note(value, f)}</span></li>`).join("")}</ul>
    <p class="hint">Tracked by hand in your sheet. Not counted as received until the refund appears in your transactions.</p>`, { cls: "area-refunds" }) : "";

  return `${summary}<div class="home-grid"><div class="stack">${cashFlow(ctx, month)}${todoPanel}${spending}</div><div class="stack home-side">${attention}${attentionPanel}${refundPanel}</div></div>`;
}
