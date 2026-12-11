// Spending: month totals, analytics from transactions and the transaction list.

import { donut, esc, icon, rich, panel, empty } from "../html.mjs";
import { formatDate, formatMonth } from "../../dates.mjs";
import { sumCents } from "../../money.mjs";
import { completeMonths, isCardPayment, isPartialMonth, regionSetting, isRemittance, limitedCoverage, monthComparison, monthSpending, months, totals } from "../../calc.mjs";
import { analyze, isSpending, periodOf, recurring, signed } from "../../analytics.mjs";
import { KINDS } from "../../ledger.mjs";
import { plural, colorOf, share, fold, housingSwitch, note, spendingChart } from "./shared.mjs";

// ---- Spending ----------------// The month control lives in the page header, next to the title.
export function monthPicker(ctx) {
  const { model, ui } = ctx;
  const all = months(model);
  if (all.length < 2) return "";
  const month = all.includes(ui.month) ? ui.month : all[0];
  return `<label class="select"><span class="sr">Month</span><select id="month" data-change="month">${all.map((m) => { const one = limitedCoverage(model, m); return `<option value="${m}"${m === month ? " selected" : ""}>${esc(formatMonth(m))}${one ? ` (${esc(one)} only)` : ""}</option>`; }).join("")}</select></label>`;
}

const TX_PERIODS = [["", "This month"], ["3", "Last 3 completed months"], ["6", "Last 6 completed months"]];
// Longer and custom ranges sit with the other filters.
const TX_MORE = [["all", "Full history"], ["custom", "Custom dates"]];
const TX_TYPES = [["", "Purchases, fees and refunds"], ["purchase", "Purchases and fees"], ["refund", "Refunds"], ["fee", "Fees and interest"]];
const TX_SORTS = [["", "Highest spending"], ["count", "Most purchases"], ["average", "Highest average"]];
const PAGE = 100;
const flatText = (v) => String(v ?? "").toLowerCase();

// The analysis for the filters in view. Worked out once per sheet read and
// set of filters, so typing in the search box or opening a row never
// recalculates thousands of transactions.
const memo = new WeakMap();
function detailOf(ctx, month, noHousing) {
  const { model, ui } = ctx;
  const tx = ui.tx ?? {};
  const dated = (model.transactions ?? []).filter((r) => r.date);
  if (!dated.length) return null;
  const key = JSON.stringify([month, noHousing, tx.period, tx.from, tx.to, tx.account, tx.category, tx.subcategory, tx.merchant, tx.type]);
  if (!memo.has(model)) memo.set(model, new Map());
  const cache = memo.get(model);
  if (cache.has(key)) return cache.get(key);
  const every = [...new Set([...months(model), ...dated.map((r) => r.date.slice(0, 7))])].sort();
  // Each year the sheet holds is its own choice, newest first.
  const years = [...new Set(every.map((m) => m.slice(0, 4)))].sort().reverse();
  const more = [TX_MORE[0], ...years.map((y) => [`y${y}`, y]), TX_MORE[1]];
  const periods = [...TX_PERIODS, ...more];
  const period = periods.some(([k]) => k === tx.period) ? tx.period : "";
  const from = every.includes(tx.from) ? tx.from : every[Math.max(0, every.length - 6)], to = every.includes(tx.to) ? tx.to : month;
  const list = periodOf(month, period, every, from, to, ctx.today);
  const label = period === "" ? formatMonth(month) : period === "all" ? "full history" : /^y/.test(period) ? period.slice(1) : list.length > 1 ? `${formatMonth(list[0])} to ${formatMonth(list[list.length - 1])}` : formatMonth(list[0] ?? month);
  const type = TX_TYPES.some(([k]) => k === tx.type) ? tx.type : "";
  const a = analyze(model, { months: list, account: tx.account, category: tx.category, subcategory: tx.subcategory, merchant: tx.merchant, type, noHousing });
  const out = { a, every, periods, more, period, from, to, list, label, type };
  if (cache.size > 24) cache.clear();
  cache.set(key, out);
  return out;
}

// The spending rows for the filters and the search box, newest first. The
// search looks through every row, not only the ones on screen.
function found(detail, q) {
  const rows = detail.a.rows.filter(isSpending);
  const term = flatText(q).trim();
  if (!term) return rows;
  const words = term.split(/\s+/);
  return rows.filter((r) => { const hay = flatText(`${r.name} ${r.merchant} ${r.description} ${r.category} ${r.sub} ${r.account} ${r.amount === null ? "" : (Math.abs(r.amount) / 100).toFixed(2)}`); return words.every((w) => hay.includes(w)); });
}

const amountCell = (r, f) => `<td class="r num ${signed(r) < 0 ? "good-text" : ""}">${signed(r) < 0 ? "−" : ""}${f.money(r.amount === null ? null : Math.abs(r.amount))}</td>`;

// The list under the filters: found rows, a page at a time.
function listHtml(ctx, detail) {
  const { model, f, ui } = ctx;
  const tx = ui.tx ?? {};
  const colorKey = colorOf(model);
  const rows = found(detail, tx.q);
  const wide = detail.list.length > 1;
  const shown = Math.max(PAGE, Number(tx.shown) || PAGE);
  if (!rows.length) return empty(tx.q ? "No transactions match that search" : "No transactions match", tx.q ? "Every transaction in this range was searched." : "Change the date range or a filter above to see more.");
  return `<p class="hint tx-count">${tx.q ? `${plural(rows.length, "match")} in ${esc(detail.label)}` : `${plural(rows.length, "transaction")} in ${esc(detail.label)}`}${rows.length > shown ? `, showing the latest ${shown}` : ""}</p>
    <div class="table-wrap"><table class="activity"><thead><tr><th scope="col">Date</th><th scope="col">Merchant</th><th scope="col">Account</th><th scope="col">Category</th><th scope="col" class="r">Amount</th></tr></thead>
    <tbody>${rows.slice(0, shown).map((r) => `<tr>
      <td>${esc(formatDate(r.date, { year: wide }))}</td><td><strong>${esc(r.merchant || "No description")}</strong>${signed(r) < 0 ? '<span class="tag good">Refund</span>' : r.kind === "fee" ? '<span class="tag later">Fee</span>' : ""}</td><td>${r.account ? esc(r.account) : '<span class="meta">Not recorded</span>'}</td>
      <td>${r.category ? `<span class="cat"><i class="sw ${colorKey(r.category)}"></i>${esc(r.category)}${r.sub ? ` <span class="meta">${esc(r.sub)}</span>` : ""}</span>` : '<span class="meta">No category</span>'}</td>
      ${amountCell(r, f)}</tr>`).join("")}</tbody></table></div>
    ${rows.length > shown ? `<div class="actions"><button type="button" class="btn" data-action="tx-more">Show ${Math.min(PAGE, rows.length - shown)} more</button><span class="hint">${rows.length - shown} not shown yet</span></div>` : ""}`;
}

// Re-drawn on its own while the user types in the search box.
export function transactionList(ctx) {
  const view = pageState(ctx);
  return view.detail ? listHtml(ctx, view.detail) : "";
}

// The rows the list is showing, all of them, for a CSV file.
export function transactionExport(ctx) {
  const view = pageState(ctx);
  if (!view.detail) return null;
  const rows = found(view.detail, ctx.ui.tx?.q);
  return {
    header: ["Date", "Description", "Merchant", "Category", "Subcategory", "Account", "Type", "Amount USD", "Transaction ID"],
    rows: rows.map((r) => [r.date, r.description || r.merchant, r.name, r.category, r.sub, r.account, KINDS[r.kind] ?? r.typeLabel, (signed(r) / 100).toFixed(2), r.id]),
  };
}

function pageState(ctx) {
  const { model, ui } = ctx;
  const all = months(model);
  const month = all.includes(ui.month) ? ui.month : all[0] ?? null;
  if (!month) return { month, detail: null };
  const full = monthSpending(model, month);
  const noHousing = Boolean(ui.noHousing) && full.housing !== 0;
  return { month, full, noHousing, detail: detailOf(ctx, month, noHousing) };
}

// One group of rows that are not spending. Closed until asked for.
function group(key, title, about, rows, ctx, wide) {
  const { f } = ctx;
  if (!rows.length) return "";
  const out = rows.filter((r) => (r.amount ?? 0) > 0).reduce((sum, r) => sum + r.amount, 0), into = rows.filter((r) => (r.amount ?? 0) < 0).reduce((sum, r) => sum - r.amount, 0);
  const figure = key === "income" ? into || out : key === "review" ? out + into : out || into;
  const LIMIT = 150;
  return `<details class="panel fold sect sect-${key}" data-keep="sect-${key}"><summary><span class="sect-icon">${icon({ repayments: "credit", transfers: "swap", income: "income", review: "flag" }[key])}</span><span class="sect-name"><h2>${title}</h2><span class="meta">${plural(rows.length, key === "review" ? "record" : "transaction")} · ${about}</span></span><strong class="num">${f.money(figure)}</strong></summary><div class="fold-body">
    <div class="table-wrap"><table class="activity"><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Account</th><th scope="col">Kind</th><th scope="col" class="r">Amount</th></tr></thead>
    <tbody>${rows.slice(0, LIMIT).map((r) => `<tr><td>${esc(formatDate(r.date, { year: wide }))}</td><td><strong>${esc(r.merchant || r.description || "No description")}</strong>${r.note && !f.masked ? `<span class="meta block">${esc(r.note)}</span>` : ""}</td><td>${r.account ? esc(r.account) : '<span class="meta">Not recorded</span>'}</td><td>${esc(r.category || KINDS[r.kind] || "")}</td>
      <td class="r num">${f.money(r.amount === null ? null : Math.abs(r.amount))}<span class="meta block">${(r.amount ?? 0) < 0 ? "in" : "out"}</span></td></tr>`).join("")}</tbody></table></div>
    ${rows.length > LIMIT ? `<p class="hint">Latest ${LIMIT} of ${rows.length}. Pick a shorter date range to see the rest.</p>` : ""}
    <p class="hint">${{ repayments: "Paying a card settles spending that is already counted, so a repayment is never spending. When both sides are recorded, the bank withdrawal and the card credit are one payment.", transfers: "Money moved to family, between your own accounts, abroad or into investments. It stays in this history and out of the spending figures.", income: "Pay, interest and other money in, as recorded.", review: "What these are for is not clear from the records, so they are listed here and not counted as spending until the sheet classifies them." }[key]}</p></div></details>`;
}

export function spending(ctx) {
  const { model, today, f, ui } = ctx;
  const all = months(model);
  if (!all.length) return panel("Spending", empty("No spending recorded", "Your sheet has no rows in the Spending tab yet."));
  const { month, full, noHousing, detail } = pageState(ctx);
  // Exclude housing is one switch for the whole app: totals, shares, the
  // chart and the comparison all drop housing together.
  const spend = noHousing ? { ...full, categories: full.categories.filter((c) => !c.housing), total: full.excludingHousing, housing: 0 } : full;
  const cmp = monthComparison(model, month, today, { noHousing });
  const partial = isPartialMonth(month, today);
  const india = model.currency === "INR";
  const coverage = regionSetting(model, "Spending coverage", "Spending history coverage", "Spending notes");
  const only = limitedCoverage(model, month);
  const colorKey = colorOf(model);
  const basis = model.spendingBasis?.get(month) ?? null;

  const compareText = cmp.available
    ? `${cmp.delta === 0 ? "Same as" : `${f.money(Math.abs(cmp.delta))} ${cmp.delta > 0 ? "more" : "less"} than`} ${formatMonth(cmp.previous)} (${f.money(cmp.priorTotal)})`
    : `${esc(cmp.reason)}${cmp.priorTotal !== undefined ? ` ${formatMonth(cmp.previous)}${cmp.priorLimited ? `, ${esc(cmp.priorLimited)} card only` : ""}: ${f.money(cmp.priorTotal)}.` : ""}`;
  // Where this month's figure comes from, in one line.
  const basisText = !basis ? "" : basis.basis === "ledger" ? `Added up from ${plural(basis.count, "transaction")}, net of refunds${basis.kept ? `, plus ${f.money(basis.kept)} from the monthly summary for accounts with no transactions here` : ""}` : basis.ledger === null ? "From the monthly summary. No individual transactions are recorded for this month" : `From the monthly summary. Transactions cover ${f.money(basis.ledger)} of it; the rest has no merchant detail`;

  const stat = (key, label, cents) => `<div class="stat tint-${key}"><dt>${label}</dt><dd class="num">${f.money(cents)}</dd></div>`;
  const head = `<section class="panel summary hero spend-summary" aria-label="Month totals">
    <div class="summary-main">
      <span class="label">${only ? `${esc(only)} card spending` : noHousing ? "Spending without housing" : "Spending"} · ${esc(formatMonth(month))}${partial ? " so far" : ""}</span>
      <strong class="figure num">${f.money(spend.total)}</strong>
      <span class="meta">${compareText}</span>
      ${basisText ? `<span class="meta">${basisText}</span>` : ""}
    </div>
    <dl class="stats">
      ${noHousing || !full.housing ? "" : `${stat("housing", "Housing", full.housing)}${stat("other", "Other spending", full.excludingHousing)}`}
    </dl>
    ${full.housing ? `<div class="summary-tools">${housingSwitch(noHousing)}</div>` : ""}
  </section>
  ${only ? `<p class="callout coral"><strong>${esc(only)} card history only</strong> ${esc(formatMonth(month))} holds spending from one card. Other institutions are not recorded for this month, so this is not a full monthly total.</p>` : ""}
  ${india ? `<p class="callout butter"><strong>Recorded spending only</strong> ${coverage ? note(coverage, f) : "Only purchases that have been categorised are counted here, so this is not everything spent in India. Bank money in and out is listed separately below."}</p>` : ""}`;

  const flow = cashFlowPanel(ctx);
  // Without individual transactions there is one overview: the category
  // chart from the monthly totals, and the Transfers tab as recorded.
  if (!detail) {
    const moved = model.transfers.filter((r) => r.date && r.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
    const remit = sumCents(moved.filter(isRemittance).map((r) => r.amount));
    const repaid = sumCents(moved.filter(isCardPayment).map((r) => r.amount));
    const transfers = !moved.length ? "" : fold("Transfers and card repayments", `${moved.length} in ${formatMonth(month)}, not counted as spending`, `
      <p class="lede"><span class="num">${f.money(remit)}</span> sent abroad, <span class="num">${f.money(repaid)}</span> in card repayments</p>
      <div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Type</th><th scope="col" class="r">Amount</th></tr></thead>
      <tbody>${moved.map((r) => `<tr><td>${esc(formatDate(r.date))}</td><td>${esc(r.description)}</td><td>${esc(r.type)}</td><td class="r num">${f.money(r.amount)}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint">A card repayment and the matching bank withdrawal are one payment, not two expenses.</p>`);
    return `${head}<div class="stack">${panel("By category", `${spendingChart(spend, f, colorKey)}<p class="hint">Net of refunds and credits. The sheet holds category totals for this month, not individual transactions, so no merchant detail is shown or estimated.</p>`)}${flow}${transfers}</div>`;
  }

  const { a, every, more, period, from, to, list, label, type } = detail;
  const tx = ui.tx ?? {};
  const select = (key, name, any, values, current) => (values.length < 2 && !current ? "" : `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}"><option value="">${any}</option>${values.map((v) => `<option value="${esc(v)}"${current === v ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`);
  const fixed = (key, name, pairs, current) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${pairs.map(([k, text]) => `<option value="${k}"${(current ?? "") === k ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
  const monthPick = (key, name, value) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${every.map((m) => `<option value="${m}"${m === value ? " selected" : ""}>${esc(formatMonth(m))}</option>`).join("")}</select></label>`;
  const active = ["account", "category", "subcategory", "merchant", "type"].filter((k) => tx[k]).length;
  // Full history, a single year or custom dates: chosen under Filters.
  const advanced = more.some(([k]) => k === period);
  // The date range is always in view; the rest sits behind one control.
  const filters = `<div class="tx-tools">
    ${fixed("period", "Date range", [...TX_PERIODS.map(([k, text]) => [k, k === "" ? formatMonth(month) : text]), ...(advanced ? [[period, `${label.replace(/^./, (c) => c.toUpperCase())} (set in Filters)`]] : [])], period)}
    ${active ? `<button type="button" class="link" data-action="tx-clear">Clear ${plural(active, "filter")}</button>` : ""}
  </div>
  <details class="filters" data-keep="filters"${active || advanced ? " open" : ""}><summary>Filters${active || advanced ? ` · ${active + (advanced ? 1 : 0)} on` : ""}</summary><div class="tx-tools">
    ${fixed("period", "Longer date range", [[advanced ? "" : period, advanced ? "Back to this month" : "Longer date range"], ...more], period)}
    ${period === "custom" ? `${monthPick("from", "From", from)}${monthPick("to", "To", to)}` : ""}
    ${select("category", "Category", "All categories", a.options.categories, tx.category)}
    ${select("subcategory", "Subcategory", "All subcategories", a.options.subcategories, tx.subcategory)}
    ${select("merchant", "Merchant", "All merchants", a.options.merchants, tx.merchant)}
    ${select("account", "Account or card", "All accounts", a.options.accounts, tx.account)}
    ${fixed("type", "Transaction type", TX_TYPES, type)}
  </div></details>`;

  // Said only when part of the range is known as monthly totals alone.
  const cov = a.coverage;
  const recRow = (name, r) => `<tr><th scope="row">${name}</th><td class="r num">${r.recorded === null ? '<span class="meta">No summary</span>' : f.money(r.recorded)}</td><td class="r num">${r.detailed === null ? '<span class="meta">No transactions</span>' : f.money(r.detailed)}</td><td class="r num ${r.difference ? "warn-text" : ""}">${r.difference === null ? "" : r.difference === 0 ? "Matches" : `${r.difference > 0 ? "+" : "−"}${f.money(Math.abs(r.difference))}`}</td></tr>`;
  const recTable = (title, first, rows, name) => (rows.length ? `<h4>${title}</h4><div class="table-wrap"><table class="recon"><thead><tr><th scope="col">${first}</th><th scope="col" class="r">Monthly summary</th><th scope="col" class="r">Transactions</th><th scope="col" class="r">Difference</th></tr></thead><tbody>${rows.map((r) => recRow(name(r), r)).join("")}</tbody></table></div>` : "");
  const coverageNote = cov && cov.recorded > 0 && cov.detailed < cov.recorded ? `<details class="more-facts cover" data-keep="coverage"><summary>About the data · merchant detail covers part of this range</summary><div class="cover-line"><span>Merchant detail covers <strong class="num">${f.money(cov.detailed)}</strong> of <span class="num">${f.money(cov.recorded)}</span> recorded${f.masked ? "" : ` (${Math.floor(cov.ratio * 100)}%)`}</span></div>${f.bar(cov.ratio)}
      <p class="hint">The rest is recorded as monthly totals only, so it has no merchant breakdown and none is estimated.</p>
      <details class="more-facts recon-more"><summary>Compare with the monthly summaries</summary>
      ${recTable("By month", "Month", cov.byMonth, (r) => esc(formatMonth(r.key)))}${recTable("By category", "Category", cov.byCategory, (r) => esc(r.key))}${recTable("By account", "Account", cov.byAccount, (r) => esc(r.key))}
      <p class="hint">Each month uses whichever of the two records more, never both added together.</p></details></details>` : "";

  const statBox = (name, value, sub = "") => `<div class="stat"><dt>${name}</dt><dd class="num">${value}</dd>${sub ? `<span class="meta">${sub}</span>` : ""}</div>`;
  // An average only over months the sheet declares complete, so a month
  // with missing accounts never drags it down.
  const declared = completeMonths(model);
  const monthSum = (mo) => a.spend.filter((r) => r.date.startsWith(mo)).reduce((sum, r) => sum + signed(r), 0);
  const whole = declared ? a.months.filter((mo) => declared.has(mo) && a.present.has(mo)) : [];
  const wholeTotal = whole.reduce((sum, mo) => sum + monthSum(mo), 0);
  const narrowed = a.filtered || period !== "";
  const stats = `<dl class="stats ${narrowed ? "four" : "three"}">
    ${narrowed ? statBox("Net spending here", f.money(a.total), esc(label)) : ""}
    ${statBox("Purchases", String(a.count), plural(a.merchants.length, "merchant"))}
    ${statBox("Average purchase", a.average === null ? "None" : f.money(a.average))}
    ${a.months.length > 1 && whole.length ? statBox("Average complete month", f.money(Math.round(wholeTotal / whole.length)), `${plural(whole.length, "month")} marked complete`) : statBox("Refunds", f.money(a.refunds), a.refunds ? "already taken off" : "none")}
  </dl>`;

  const txRows = (rows, limit = 8) => `<ul class="mini-tx">${rows.slice(0, limit).map((r) => `<li><span class="meta">${esc(formatDate(r.date, { year: a.months.length > 12 }))}</span><span>${esc(r.merchant || "No description")}${signed(r) < 0 ? '<span class="tag good">Refund</span>' : ""}</span><span class="num ${signed(r) < 0 ? "good-text" : ""}">${signed(r) < 0 ? "−" : ""}${f.money(r.amount === null ? null : Math.abs(r.amount))}</span></li>`).join("")}</ul>${rows.length > limit ? `<p class="hint">Latest ${limit} of ${rows.length}. Pick this in the filters to list them all below.</p>` : ""}`;
  const fact = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
  const top = Math.max(1, ...a.merchants.map((m) => m.total));
  const sort = TX_SORTS.some(([k]) => k === tx.sort) ? tx.sort : "";
  const ranked = [...a.merchants].sort((x, y) => (sort === "count" ? y.count - x.count || y.total - x.total : sort === "average" ? (y.average ?? 0) - (x.average ?? 0) : y.total - x.total));
  const merchantRow = (m) => `<li><details class="rank-row" data-keep="m-${esc(m.name)}"><summary>
      <span class="rank-name"><strong>${esc(m.name)}</strong><span class="meta">${esc(m.mixed ? "Several categories" : m.category)} · ${plural(m.count, "purchase")}${m.average === null ? "" : ` · ${f.money(m.average)} average`}</span></span>
      <span class="rank-bar ${colorKey(m.category)}">${f.bar(m.total / top)}</span>
      <span class="rank-sum"><strong class="num">${f.money(m.total)}</strong><span class="meta">${m.share === null || f.masked ? "" : share(m.total, a.total)}</span></span></summary>
    <div class="rank-body"><dl class="facts">
      ${fact("Refunds received", m.refundCount ? `<span class="num">${f.money(m.refunds)}</span> in ${plural(m.refundCount, "refund")}` : "None")}
      ${fact("Paid with", m.accounts.length ? esc(m.accounts.join(", ")) : "Not recorded")}
      ${m.mixed ? fact("Categories", [...m.categories].map(([c, v]) => `${esc(c)} <span class="num">${f.money(v)}</span>`).join(" · ")) : ""}
      ${a.months.length > 1 ? fact("By month", a.months.map((mo, i) => `${esc(formatMonth(mo).split(" ")[0].slice(0, 3))} <span class="num">${f.money(m.byMonth[i])}</span>`).join(" · ")) : ""}
    </dl>${txRows(m.rows)}</div></details></li>`;
  const SHOWN = 5;
  const merchants = a.merchants.length ? `<div class="rank-head"><h3>Merchants</h3>${fixed("sort", "Sort merchants", TX_SORTS, sort)}</div>
    <ul class="rank">${ranked.slice(0, SHOWN).map(merchantRow).join("")}</ul>
    ${ranked.length > SHOWN ? `<details class="more-facts" data-keep="more-merchants"><summary>View all ${ranked.length} merchants</summary><ul class="rank">${ranked.slice(SHOWN).map(merchantRow).join("")}</ul></details>` : ""}`
    : empty("No spending matches", "No purchases in the sheet match these filters.");

  // One category overview: the chart, with the list beside it as its key.
  const catTop = Math.max(1, ...a.categories.map((c) => c.total));
  const ring = a.categories.length ? `<div class="donut">${donut(a.categories.filter((c) => c.total > 0).map((c) => ({ value: c.total, key: colorKey(c.category) })), f.masked)}<div class="donut-mid"><span>${narrowed ? "In view" : "Spent"}</span><strong class="num">${f.money(a.total)}</strong></div></div>` : "";
  const categories = a.categories.length ? `<div class="rank-head"><h3>Categories</h3></div><div class="cat-chart">${ring}<ul class="rank">${a.categories.map((c) => `<li><details class="rank-row" data-keep="c-${esc(c.category)}"><summary>
      <span class="rank-name"><strong class="cat"><i class="sw ${colorKey(c.category)}"></i>${esc(c.category)}</strong><span class="meta">${plural(c.count, "purchase")} · ${plural(c.merchants.length, "merchant")}</span></span>
      <span class="rank-bar ${colorKey(c.category)}">${f.bar(c.total / catTop)}</span>
      <span class="rank-sum"><strong class="num">${f.money(c.total)}</strong><span class="meta">${c.share === null || f.masked ? "" : share(c.total, a.total)}</span></span></summary>
    <div class="rank-body">
      ${c.subs.length ? `<dl class="facts">${c.subs.map(([name, v]) => fact(esc(name), `<span class="num">${f.money(v)}</span>`)).join("")}${fact("Not sub-divided", `<span class="num">${f.money(c.total - c.subs.reduce((s, [, v]) => s + v, 0))}</span>`)}</dl>` : ""}
      <dl class="facts">${c.merchants.slice(0, 8).map(([name, v]) => fact(esc(name), `<span class="num">${f.money(v)}</span>`)).join("")}${c.merchants.length > 8 ? fact(`${c.merchants.length - 8} more`, `<span class="num">${f.money(c.merchants.slice(8).reduce((s, [, v]) => s + v, 0))}</span>`) : ""}</dl>
      ${txRows(c.rows, 6)}</div></details></li>`).join("")}</ul></div>` : "";

  // One bar per month, only when the range holds more than one.
  const sums = a.months.map(monthSum);
  const peak = Math.max(1, ...sums);
  const trend = a.months.length > 1 ? `<div class="rank-head"><h3>By month</h3></div><ul class="rank flat">${a.months.map((mo, i) => `<li><div class="rank-row"><span class="rank-name">${esc(formatMonth(mo))}</span><span class="rank-bar">${a.present.has(mo) ? f.bar(sums[i] / peak) : ""}</span><span class="rank-sum">${a.present.has(mo) ? `<strong class="num">${f.money(sums[i])}</strong>` : '<span class="meta">No records</span>'}</span></div></li>`).join("")}</ul>
    <p class="hint">A month with no records is missing data, not a month without spending.</p>` : "";

  const cardTop = Math.max(1, ...a.accounts.map((x) => x.total));
  const used = a.accounts.length > 1 ? `<details class="more-facts" data-keep="used"><summary>Cards and accounts used</summary><ul class="rank flat">${a.accounts.map((x) => `<li><div class="rank-row"><span class="rank-name">${esc(x.account)}<span class="meta">${plural(x.count, "purchase")}</span></span><span class="rank-bar">${f.bar(x.total / cardTop)}</span><span class="rank-sum"><strong class="num">${f.money(x.total)}</strong></span></div></li>`).join("")}</ul></details>` : "";

  // Charges that return month after month, from the whole history.
  const repeat = recurring(model);
  const sure = repeat.filter((r) => r.kind === "confirmed" && !r.ended), maybe = repeat.filter((r) => r.kind === "possible" && !r.ended).slice(0, 8), past = repeat.filter((r) => r.ended).slice(0, 8);
  const repeatList = (rows) => `<dl class="facts">${rows.map((r) => fact(`${esc(r.name)}${r.several ? ` <span class="meta">one of several charges</span>` : ""} <span class="meta">${plural(r.months, "month")}, last ${esc(formatDate(r.last, { year: r.ended }))}</span>`, `<span class="num">${f.money(r.typical)}</span>`)).join("")}</dl>`;
  const subs = repeat.length ? `<details class="more-facts" data-keep="subs"><summary>Subscriptions and recurring charges · ${sure.length} current${maybe.length ? `, ${maybe.length} possible` : ""}${past.length ? `, ${past.length} ended` : ""}</summary>
      ${sure.length ? `<h4>Subscriptions</h4>${repeatList(sure)}<p class="hint">Filed under subscriptions or memberships in the sheet and charged in at least two months. A store that bills more than one thing has a line for each.</p>` : ""}
      ${maybe.length ? `<h4>Possibly recurring</h4>${repeatList(maybe)}<p class="hint">Charged once a month for three months or more at nearly the same amount. A pattern in the data, not a confirmed subscription.</p>` : ""}
      ${past.length ? `<h4>No longer charged</h4>${repeatList(past)}<p class="hint">Not charged in the last two months of records.</p>` : ""}</details>` : "";

  const search = `<div class="tx-tools tx-search"><label class="field search"><span class="sr">Search transactions</span><input id="tx-search" type="search" placeholder="Search every transaction in ${esc(label)}" data-input="tx-search" autocomplete="off" value="${esc(tx.q ?? "")}"></label>
    <button type="button" class="btn quiet" data-action="tx-export"${f.masked ? " disabled" : ""}>${f.masked ? "Show amounts to export" : "Export CSV"}</button><span id="tx-exported" class="hint" role="status"></span></div>`;
  const main = `<details class="panel fold sect sect-spend analytics" data-keep="sect-spend" open><summary><span class="sect-icon">${icon("bag")}</span><span class="sect-name"><h2>Spending and refunds</h2><span class="meta">${plural(a.count, "purchase")} · ${esc(label)}</span></span><strong class="num">${f.money(a.total)}</strong></summary><div class="fold-body">
    ${filters}${stats}
    <div class="an-grid"><div>${categories}${trend}</div><div>${merchants}${used}</div></div>${subs}${coverageNote}
    <div class="rank-head"><h3>Transactions</h3></div>${search}<div id="tx-list">${listHtml(ctx, detail)}</div></div></details>`;

  const s = a.sections, wide = list.length > 1;
  return `${head}<div class="stack">${main}
    ${group("repayments", "Card repayments", "paying off card balances, not spending", s.repayments, ctx, wide)}
    ${group("transfers", "Money transfers", "family, between accounts, abroad and investments", s.transfers, ctx, wide)}
    ${group("income", "Income", "pay, interest and other money in", s.income, ctx, wide)}
    ${group("review", "Needs review", "not counted until classified", s.review, ctx, wide)}
    ${flow}</div>`;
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
    <p class="hint">${many ? "" : `${esc(list[0].account || "One account")}. `}Money out includes transfers, repayments and investments, so it is not a spending figure.${coverage && !f.masked ? ` ${rich(coverage)}` : ""}</p>`, true);
}
