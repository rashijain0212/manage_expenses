// Spending: four views of one month. Overview answers how much and where;
// Transactions lists every record by type; Recurring holds subscriptions
// and bills; Insights says what stands out. Detail opens on request.

import { donut, esc, icon, panel, empty } from "../html.mjs";
import { formatDate, formatMonth } from "../../dates.mjs";
import { isPartialMonth, regionSetting, limitedCoverage, monthComparison, monthSpending, months } from "../../calc.mjs";
import { analyze, isSpending, observations, periodOf, recurring, samePeriod, signed } from "../../analytics.mjs";
import { KINDS } from "../../ledger.mjs";
import { displayLabel } from "../../labels.mjs";
import { accountNamer } from "../../accountnames.mjs";
import { plural, colorOf, share, housingSwitch, note, hintMore } from "./shared.mjs";

// The month control lives in the page header: earlier, the list, later.
export function monthPicker(ctx) {
  const { model, ui } = ctx;
  const all = months(model);
  if (all.length < 2) return "";
  const month = all.includes(ui.month) ? ui.month : all[0];
  const i = all.indexOf(month), earlier = all[i + 1], later = all[i - 1];
  const step = (to, name, glyph) => `<button type="button" class="icon-btn" data-action="month-step" data-value="${to ?? ""}" aria-label="${name}"${to ? "" : " disabled"}>${icon(glyph)}</button>`;
  return `<div class="month-nav">${step(earlier, "Earlier month", "left")}<label class="select"><span class="sr">Month</span><select id="month" data-change="month">${all.map((m) => { const one = limitedCoverage(model, m); return `<option value="${m}"${m === month ? " selected" : ""}>${esc(formatMonth(m))}${one ? ` (${esc(one)} only)` : ""}</option>`; }).join("")}</select></label>${step(later, "Later month", "right")}</div>`;
}

const TABS = [["overview", "Overview"], ["transactions", "Transactions"], ["recurring", "Recurring"], ["insights", "Insights"]];
const TX_PERIODS = [["", "This month"], ["3", "Last 3 completed months"], ["6", "Last 6 completed months"]];
// Longer and custom ranges sit with the other filters.
const TX_MORE = [["all", "Full history"], ["custom", "Custom dates"]];
// Purchases and refunds first: this is the Spending page. Every other kind
// of record is one choice away and never mixed into a spending figure.
const TX_TYPES = [["", "Purchases and refunds"], ["purchase", "Purchases"], ["refund", "Refunds"], ["fee", "Fees and interest"], ["income", "Income"], ["transfer", "Transfers"], ["repayment", "Card repayments"], ["review", "Needs review"], ["ignored", "Ignored transactions"], ["all", "Everything"]];
const SPEND_TYPES = new Set(["", "purchase", "refund", "fee"]);
const PAGE = 100;
const flatText = (v) => String(v ?? "").toLowerCase();

// The analysis for the filters in view. Worked out once per data read and
// set of filters, so typing in the search box or opening a row never
// recalculates thousands of transactions.
const memo = new WeakMap();
function cached(model, key, make) {
  if (!memo.has(model)) memo.set(model, new Map());
  const cache = memo.get(model);
  if (!cache.has(key)) { if (cache.size > 32) cache.clear(); cache.set(key, make()); }
  return cache.get(key);
}
const hasLedger = (model) => (model.transactions ?? []).some((r) => r.date);
// One month, no filters: what Overview and Insights read.
const monthDetail = (model, month, noHousing) => (hasLedger(model) ? cached(model, `m|${month}|${noHousing}`, () => analyze(model, { months: [month], noHousing, type: "spending" })) : null);

function detailOf(ctx, month, noHousing) {
  const { model, ui } = ctx;
  const tx = ui.tx ?? {};
  if (!hasLedger(model)) return null;
  return cached(model, JSON.stringify([month, noHousing, tx.period, tx.from, tx.to, tx.account, tx.category, tx.subcategory, tx.merchant, tx.type]), () => {
    const every = [...new Set([...months(model), ...model.transactions.filter((r) => r.date).map((r) => r.date.slice(0, 7))])].sort();
    // Each year the data holds is its own choice, newest first.
    const years = [...new Set(every.map((m) => m.slice(0, 4)))].sort().reverse();
    const more = [TX_MORE[0], ...years.map((y) => [`y${y}`, y]), TX_MORE[1]];
    const periods = [...TX_PERIODS, ...more];
    const period = periods.some(([k]) => k === tx.period) ? tx.period : "";
    const from = every.includes(tx.from) ? tx.from : every[Math.max(0, every.length - 6)], to = every.includes(tx.to) ? tx.to : month;
    const list = periodOf(month, period, every, from, to, ctx.today);
    const label = period === "" ? formatMonth(month) : period === "all" ? "full history" : /^y/.test(period) ? period.slice(1) : list.length > 1 ? `${formatMonth(list[0])} to ${formatMonth(list[list.length - 1])}` : formatMonth(list[0] ?? month);
    const type = TX_TYPES.some(([k]) => k === tx.type) ? tx.type : "";
    const a = analyze(model, { months: list, account: tx.account, category: tx.category, subcategory: tx.subcategory, merchant: tx.merchant, type: type || "spending", noHousing });
    return { a, every, more, period, from, to, list, label, type };
  });
}

// The rows for the filters and the search box, newest first. The search
// looks through every row, not only the ones on screen.
// The account is searched by its full name, institution included, so the
// institution finds its transactions even when the source wrote only the
// product. While amounts are hidden, amounts are not searched: a search
// that matched on a figure would give the figure away.
function found(ctx, detail, q) {
  const rows = detail.a.rows;
  const term = flatText(q).trim();
  if (!term) return rows;
  const words = term.split(/\s+/), named = accountNamer(ctx.model), masked = ctx.f.masked;
  return rows.filter((r) => { const hay = flatText(`${r.name} ${r.merchant} ${r.description} ${r.category} ${displayLabel(r.category)} ${r.sub} ${r.account} ${named(r.account, r.accountId)} ${masked || r.amount === null ? "" : (Math.abs(r.amount) / 100).toFixed(2)}`); return words.every((w) => hay.includes(w)); });
}

// What a set of rows adds up to: spending as gross, refunds and net;
// anything else as money in and money out, never called spending.
function sumsOf(ctx, detail, rows, searched) {
  const { f } = ctx, { type } = detail;
  const box = (name, value, tone = "") => `<div><dt>${name}</dt><dd class="num ${tone}">${value}</dd></div>`;
  const spend = rows.filter(isSpending), bought = spend.filter((r) => signed(r) > 0), back = spend.filter((r) => signed(r) < 0);
  const add = (list) => list.reduce((t, r) => t + signed(r), 0);
  const out = rows.filter((r) => (r.amount ?? 0) > 0).reduce((t, r) => t + r.amount, 0), into = rows.filter((r) => (r.amount ?? 0) < 0).reduce((t, r) => t - r.amount, 0);
  const head = searched ? `<p class="hint tx-scope">Totals for the ${plural(rows.length, "search result")} below, not for the whole period.</p>` : "";
  return SPEND_TYPES.has(type)
    ? `${head}<dl class="net-line">${box(plural(bought.length, "purchase"), f.money(add(bought)))}${box(plural(back.length, "refund"), back.length ? `−${f.money(-add(back))}` : f.money(0), back.length ? "good-text" : "")}${box("Net spending", f.money(add(spend)))}</dl>`
    : `${head}<dl class="net-line">${box(plural(rows.length, "record"), "")}${box("Money out", f.money(out))}${box("Money in", f.money(into))}</dl>`;
}

const catName = (name) => esc(displayLabel(name) || "No category");
// A refund is green and signed; money that is not spending says which way
// it moved instead of posing as a purchase.
function amountOf(r, f) {
  const figure = f.money(r.amount === null ? null : Math.abs(r.amount));
  if (isSpending(r)) return signed(r) < 0 ? `<span class="num good-text">−${figure}</span>` : `<span class="num">${figure}</span>`;
  return `<span class="num">${figure}</span><span class="meta">${(r.amount ?? 0) < 0 ? "in" : "out"}</span>`;
}
const TAGS = { repayments: ["later", "Repayment"], transfers: ["later", "Transfer"], income: ["good", "Income"], review: ["check", "Needs review"], ignored: ["later", "Ignored"] };
function tagOf(r) {
  if (isSpending(r)) return signed(r) < 0 ? '<span class="tag good">Refund</span>' : r.kind === "fee" ? '<span class="tag later">Fee</span>' : "";
  const [tone, text] = TAGS[r.where] ?? ["later", "Other"];
  return `<span class="tag ${tone}">${text}</span>`;
}

// One compact row per transaction, the same on a phone and a desktop. The
// row opens to the account, the full classification and the source text.
function txRow(r, ctx, wide) {
  const { f } = ctx, named = accountNamer(ctx.model);
  const fact = (name, value) => (value ? `<div><dt>${name}</dt><dd>${value}</dd></div>` : "");
  const cat = r.category ? `${catName(r.category)}${r.sub ? ` · ${esc(r.sub)}` : ""}` : "";
  return `<li><details class="tx-row"><summary>
      <span class="tx-main"><strong>${esc(r.name || r.merchant || "No description")}</strong>${tagOf(r)}<span class="meta">${esc(formatDate(r.date, { year: wide }))}${r.category && isSpending(r) ? ` · ${catName(r.category)}` : ""}${r.account ? ` · ${esc(named(r.account, r.accountId))}` : ""}</span></span>
      <span class="tx-amt">${amountOf(r, f)}</span></summary>
    <dl class="facts">${fact("Paid with", r.account ? esc(named(r.account, r.accountId)) : "Not recorded")}${fact("Category", cat || "Not classified")}${fact("Type", esc(KINDS[r.kind] ?? r.typeLabel ?? ""))}${fact("As recorded", (r.description || r.merchant) && (r.description || r.merchant) !== r.name ? esc(r.description || r.merchant) : "")}${fact("Note", r.where === "ignored" ? "Under $1 and unidentified, so it is set aside as a minor adjustment. The record is kept as written." : r.note && !f.masked ? esc(r.note) : "")}</dl></details></li>`;
}

// The list under the filters: found rows, a page at a time.
function listHtml(ctx, detail) {
  const tx = ctx.ui.tx ?? {};
  const rows = found(ctx, detail, tx.q);
  const wide = detail.list.length > 1;
  const shown = Math.max(PAGE, Number(tx.shown) || PAGE);
  // The totals are worked out from the very rows listed under them, so a
  // search changes both together.
  const sums = sumsOf(ctx, detail, rows, Boolean(flatText(tx.q).trim()));
  if (!rows.length) return sums + empty(tx.q ? "No transactions match that search" : "No transactions match", tx.q ? "Every transaction in this range was searched." : "Change the date range or a filter above to see more.");
  return `${sums}<p class="hint tx-count">${tx.q ? `${rows.length} ${rows.length === 1 ? "match" : "matches"} in ${esc(detail.label)}` : `${plural(rows.length, "transaction")} in ${esc(detail.label)}`}${rows.length > shown ? `, showing the latest ${shown}` : ""}</p>
    <ul class="tx-list">${rows.slice(0, shown).map((r) => txRow(r, ctx, wide)).join("")}</ul>
    ${rows.length > shown ? `<div class="actions"><button type="button" class="btn" data-action="tx-more">Show ${Math.min(PAGE, rows.length - shown)} more</button><span class="hint">${rows.length - shown} not shown yet</span></div>` : ""}`;
}

// Re-drawn on its own while the user types in the search box.
export function transactionList(ctx) {
  const view = pageState(ctx);
  return view.detail ? listHtml(ctx, view.detail) : "";
}

// The rows the list is showing, all of them, for a CSV file. Categories go
// out as the source wrote them, not as they are shown.
export function transactionExport(ctx) {
  const view = pageState(ctx);
  if (!view.detail) return null;
  const rows = found(ctx, view.detail, ctx.ui.tx?.q);
  return {
    header: ["Date", "Description", "Merchant", "Category", "Subcategory", "Account", "Type", "Amount USD", "Transaction ID"],
    rows: rows.map((r) => [r.date, r.description || r.merchant, r.name, r.category, r.subcategory || r.sub, r.account, KINDS[r.kind] ?? r.typeLabel, (signed(r) / 100).toFixed(2), r.id]),
  };
}

function pageState(ctx) {
  const { model, ui } = ctx;
  const all = months(model);
  const month = all.includes(ui.month) ? ui.month : all[0] ?? null;
  if (!month) return { month, detail: null };
  const full = monthSpending(model, month);
  // The choice holds for every month and range. A month with no housing
  // of its own does not switch it off: a longer range may still hold some.
  const noHousing = Boolean(ui.noHousing);
  const anyHousing = cached(model, "any-housing", () => all.some((m) => monthSpending(model, m).housing !== 0));
  return { month, full, noHousing, anyHousing, detail: detailOf(ctx, month, noHousing) };
}

const open = (attrs, body, cls = "link") => `<button type="button" class="${cls}" data-action="tx-open"${Object.entries(attrs).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${body}</button>`;

export function spending(ctx) {
  const { model, ui } = ctx;
  if (!months(model).length) return panel("Spending", empty("No spending recorded", "No spending is recorded yet."));
  const state = pageState(ctx);
  const tab = TABS.some(([k]) => k === ui.spendTab) ? ui.spendTab : "overview";
  const bar = `<div class="spend-bar"><div class="tabs" role="group" aria-label="Spending views">${TABS.map(([k, name]) => `<button type="button" data-action="spend-tab" data-value="${k}" aria-pressed="${k === tab}">${name}</button>`).join("")}</div>${(state.anyHousing || state.noHousing) && tab !== "recurring" ? housingSwitch(state.noHousing) : ""}</div>`;
  const body = tab === "transactions" ? transactionsView(ctx, state) : tab === "recurring" ? recurringView(ctx) : tab === "insights" ? insightsView(ctx, state) : overview(ctx, state);
  return `${bar}<div class="stack spend-${tab}">${body}</div>`;
}

// ---- Overview ----------------------------------------------------------------
// How much, where it went, and how the month sits beside the others.
function overview(ctx, { month, full, noHousing }) {
  const { model, today, f } = ctx;
  const spend = noHousing ? { ...full, categories: full.categories.filter((c) => !c.housing), total: full.excludingHousing, housing: 0 } : full;
  const a = monthDetail(model, month, noHousing);
  const partial = isPartialMonth(month, today);
  const only = limitedCoverage(model, month);
  const india = model.currency === "INR";
  const colorKey = colorOf(model);
  const basis = model.spendingBasis?.get(month) ?? null;
  const short = (m) => formatMonth(m).split(" ")[0];

  // A month in progress is set against the same days of the month before,
  // and only when both months are dated transactions throughout.
  const same = partial ? samePeriod(model, month, today, { noHousing }) : { available: false };
  const cmp = monthComparison(model, month, today, { noHousing });
  // A comparison is of what is recorded. The records cannot show that no
  // account or day is missing, so it is never worded as all spending.
  const versus = (delta, text) => `Recorded spending is ${delta === 0 ? "the same as" : `${f.money(Math.abs(delta))} ${delta > 0 ? "more" : "less"} than`} ${text}`;
  const compareText = same.available ? versus(same.delta, `the same days of ${short(same.previous)} (${f.money(same.prior)} through ${esc(formatDate(same.through))}${same.stale ? `; data recorded to ${esc(formatDate(same.asOf))}` : ""})`)
    : cmp.available ? versus(cmp.delta, `${formatMonth(cmp.previous)} (${f.money(cmp.priorTotal)})`)
    : partial ? "Still in progress, so it is not set against a full month" : esc(cmp.reason);
  // Purchases, refunds and the net figure, when the transactions account
  // for the whole month.
  const net = a && a.refundCount && a.total === spend.total ? `<dl class="net-line"><div><dt>${plural(a.count, "purchase")}</dt><dd class="num">${f.money(a.gross)}</dd></div><div><dt>${plural(a.refundCount, "refund")}</dt><dd class="num good-text">−${f.money(a.refunds)}</dd></div><div><dt>Net</dt><dd class="num">${f.money(a.total)}</dd></div></dl>` : "";
  const stat = (key, label, cents) => `<div class="stat tint-${key}"><dt>${label}</dt><dd class="num">${f.money(cents)}</dd></div>`;
  const head = `<section class="panel summary hero spend-summary" aria-label="Month total">
    <div class="summary-main">
      <span class="label">${only ? `${esc(only)} card spending` : noHousing ? "Net spending without housing" : "Net spending"} · ${esc(formatMonth(month))}${partial ? " so far" : ""}</span>
      <strong class="figure num">${f.money(spend.total)}</strong>
      <span class="meta">After refunds · ${compareText}</span>
      ${net}
    </div>
    ${noHousing || !full.housing ? "" : `<dl class="stats">${stat("housing", "Housing", full.housing)}${stat("other", "Everyday spending", full.excludingHousing)}</dl>`}
  </section>
  ${only ? `<p class="callout coral"><strong>${esc(only)} card history only</strong> ${esc(formatMonth(month))} holds spending from one card. Other institutions are not recorded for this month, so this is not a full monthly total.</p>` : ""}
  ${india ? `<p class="callout butter"><strong>Recorded spending only</strong> ${regionSetting(model, "Spending coverage", "Spending history coverage", "Spending notes") ? note(regionSetting(model, "Spending coverage", "Spending history coverage", "Spending notes"), f) : "Only purchases that have been categorised are counted here, so this is not everything spent in India."}</p>` : ""}`;

  // Records waiting for a decision are one tap away, never buried.
  const waiting = a?.sections.review.length ?? 0;
  const review = waiting ? `<p class="callout coral review-flag"><strong>${plural(waiting, "record")} ${waiting === 1 ? "needs" : "need"} review</strong> Not counted as spending until classified. ${open({ type: "review" }, "Review")}</p>` : "";

  // Top-level categories only. A category opens to its subcategories; a
  // subcategory opens its transactions. The month's own figures set every
  // amount, so the list always adds up to the total above.
  const cats = spend.categories.filter((c) => c.amount !== 0);
  const top = Math.max(1, ...cats.map((c) => c.amount));
  const ring = `<div class="donut">${donut(cats.filter((c) => c.amount > 0).map((c) => ({ value: c.amount, key: colorKey(c.category) })), f.masked)}<div class="donut-mid"><span>${noHousing ? "Everyday" : "Net"}</span><strong class="num">${f.money(spend.total)}</strong></div></div>`;
  const catRow = (c) => {
    const led = a?.categories.find((x) => x.category === c.category);
    const line = `<span class="rank-name"><strong class="cat"><i class="sw ${colorKey(c.category)}"></i>${catName(c.category)}</strong></span>
      <span class="rank-bar ${colorKey(c.category)}">${f.bar(c.amount / top)}</span>
      <span class="rank-sum"><strong class="num">${f.money(c.amount)}</strong><span class="meta">${spend.total > 0 && !f.masked ? share(c.amount, spend.total) : ""}</span></span>`;
    if (!led) return `<li><div class="rank-row">${line}</div></li>`;
    const rest = c.amount - led.subs.reduce((t, [, v]) => t + v, 0);
    return `<li><details class="rank-row" data-keep="c-${esc(c.category)}"><summary>${line}</summary><div class="rank-body">
      ${led.subs.length ? `<ul class="sub-list">${led.subs.map(([name, v]) => `<li>${open({ category: c.category, sub: name }, `<span>${esc(name)}${v === 0 ? ' <span class="meta">net</span>' : ""}</span><span class="num">${f.money(v)}</span>`, "sub-row")}</li>`).join("")}${rest ? `<li><div class="sub-row"><span>Other ${catName(c.category).toLowerCase()}</span><span class="num">${f.money(rest)}</span></div></li>` : ""}</ul>` : ""}
      ${open({ category: c.category }, `View ${plural(led.rows.length, "transaction")}`)}</div></details></li>`;
  };
  const where = panel("Where your money went", cats.length ? `<div class="cat-chart">${ring}<ul class="rank">${cats.map(catRow).join("")}</ul></div>` : empty("No spending recorded", `Nothing is recorded for ${formatMonth(month)}.`));

  // Up to six months ending at the one in view.
  const all = months(model), at = all.indexOf(month);
  const span = all.slice(at, at + 6).reverse().map((m) => { const s = monthSpending(model, m); return { m, value: noHousing ? s.excludingHousing : s.total, partial: isPartialMonth(m, today), limited: limitedCoverage(model, m) }; });
  const peak = Math.max(1, ...span.map((x) => x.value));
  const trend = span.length > 1 ? panel("Monthly spending", `<ul class="rank flat trend">${span.map((x) => `<li><div class="rank-row${x.m === month ? " current" : ""}"><span class="rank-name">${esc(formatMonth(x.m))}${x.partial ? '<span class="meta">In progress</span>' : x.limited ? `<span class="meta">${esc(x.limited)} only</span>` : ""}</span><span class="rank-bar">${f.bar(x.value / peak)}</span><span class="rank-sum"><strong class="num">${f.money(x.value)}</strong></span></div></li>`).join("")}</ul>`) : "";

  const recent = a ? a.spend.filter((r) => signed(r) > 0).slice(0, 5) : [];
  const latest = recent.length ? panel("Recent purchases", `<ul class="tx-list">${recent.map((r) => txRow(r, ctx, false)).join("")}</ul>`, { aside: `<button type="button" class="more link" data-action="spend-tab" data-value="transactions">View all transactions</button>` }) : "";

  // Where the figure comes from: closed until asked for.
  const basisText = !basis ? "" : basis.basis === "ledger" ? `Added up from ${plural(basis.count, "transaction")}, net of refunds${basis.kept ? `, plus ${f.money(basis.kept)} from the monthly summary for accounts with no transactions here` : ""}.` : basis.ledger === null ? "From the monthly summary. No individual transactions are recorded for this month, so no merchant detail is shown or estimated." : `From the monthly summary. Transactions cover ${f.money(basis.ledger)} of it; the rest has no merchant detail.`;
  const cov = a?.coverage;
  const recRow = (name, r) => `<tr><th scope="row">${name}</th><td class="r num">${r.recorded === null ? '<span class="meta">No summary</span>' : f.money(r.recorded)}</td><td class="r num">${r.detailed === null ? '<span class="meta">No transactions</span>' : f.money(r.detailed)}</td><td class="r num ${r.difference ? "warn-text" : ""}">${r.difference === null ? "" : r.difference === 0 ? "Matches" : `${r.difference > 0 ? "+" : "−"}${f.money(Math.abs(r.difference))}`}</td></tr>`;
  const recon = cov && cov.recorded > 0 && cov.detailed < cov.recorded ? `<p class="hint">Merchant detail covers <span class="num">${f.money(cov.detailed)}</span> of <span class="num">${f.money(cov.recorded)}</span> recorded. The rest is known as monthly totals only.</p>
    <div class="table-wrap"><table class="recon"><thead><tr><th scope="col">Category</th><th scope="col" class="r">Monthly summary</th><th scope="col" class="r">Transactions</th><th scope="col" class="r">Difference</th></tr></thead><tbody>${cov.byCategory.map((r) => recRow(catName(r.key), r)).join("")}</tbody></table></div>` : "";
  const about = basisText || recon || (partial && same.previous) ? `<details class="more-facts about" data-keep="about-figures"><summary>About these figures</summary><p class="hint">${basisText ? `${basisText} ` : ""}Card repayments, transfers, investments and income are never counted as spending.</p>${same.available ? `<p class="hint">Compared with the same days of ${esc(formatMonth(same.previous))} across the ${plural(same.accounts, "account")} recorded in both months${same.stale ? `, up to ${esc(formatDate(same.asOf))}, when the data was last refreshed` : ""}. This sets recorded spending against recorded spending. The records cannot show whether a purchase or an account is missing from either month, so it is not a statement of everything spent.</p>` : partial && same.reason ? `<p class="hint">Not compared with the same days of ${esc(formatMonth(same.previous))}: ${esc(same.reason)}.</p>` : ""}${recon}</details>` : "";

  return `${head}${review}${where}${trend}${latest}${about}`;
}

// ---- Transactions ------------------------------------------------------------
function transactionsView(ctx, { month, detail }) {
  const { f, ui } = ctx;
  if (!detail) return panel("Transactions", empty("No individual transactions recorded", "Only monthly totals are recorded, so there is nothing to list."));
  const { a, every, more, period, from, to, label, type } = detail;
  const tx = ui.tx ?? {};
  const select = (key, name, any, values, current, show = (v) => v) => (values.length < 2 && !current ? "" : `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}"><option value="">${any}</option>${values.map((v) => `<option value="${esc(v)}"${current === v ? " selected" : ""}>${esc(show(v))}</option>`).join("")}</select></label>`);
  const fixed = (key, name, pairs, current) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${pairs.map(([k, text]) => `<option value="${k}"${(current ?? "") === k ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
  const monthPick = (key, name, value) => `<label class="select"><span class="sr">${name}</span><select data-change="tx-${key}">${every.map((m) => `<option value="${m}"${m === value ? " selected" : ""}>${esc(formatMonth(m))}</option>`).join("")}</select></label>`;
  const active = ["account", "category", "subcategory", "merchant"].filter((k) => tx[k]).length;
  // Accounts are chosen by stable ID where the records carry one. Two that
  // still read the same are told apart by the end of their ID.
  const naming = accountNamer(ctx.model), choices = a.options.accountChoices.map((c) => ({ ...c, text: naming(c.account, c.accountId) }));
  const twice = (text) => choices.filter((c) => c.text === text).length > 1;
  const accountSelect = choices.length < 2 && !tx.account ? "" : `<label class="select"><span class="sr">Account or card</span><select data-change="tx-account"><option value="">All accounts</option>${choices.sort((x, y) => x.text.localeCompare(y.text)).map((c) => `<option value="${esc(c.value)}"${tx.account === c.value ? " selected" : ""}>${esc(c.text)}${twice(c.text) && c.accountId ? ` (ID ending ${esc(c.accountId.slice(-4))})` : ""}</option>`).join("")}</select></label>`;
  const advanced = more.some(([k]) => k === period);
  // Date and type are always in view; the rest sits behind one control.
  const filters = `<div class="tx-tools">
    ${fixed("period", "Date range", [...TX_PERIODS.map(([k, text]) => [k, k === "" ? formatMonth(month) : text]), ...(advanced ? [[period, `${label.replace(/^./, (c) => c.toUpperCase())} (set in Filters)`]] : [])], period)}
    ${fixed("type", "Transaction type", TX_TYPES, type)}
    ${active || type ? `<button type="button" class="link" data-action="tx-clear">Clear filters</button>` : ""}
  </div>
  <details class="filters" data-keep="filters"${active || advanced ? " open" : ""}><summary>Filters${active || advanced ? ` · ${active + (advanced ? 1 : 0)} on` : ""}</summary><div class="tx-tools">
    ${fixed("period", "Longer date range", [[advanced ? "" : period, advanced ? "Back to this month" : "Longer date range"], ...more], period)}
    ${period === "custom" ? `${monthPick("from", "From", from)}${monthPick("to", "To", to)}` : ""}
    ${select("category", "Category", "All categories", a.options.categories, tx.category, displayLabel)}
    ${select("subcategory", "Subcategory", "All subcategories", a.options.subcategories, tx.subcategory)}
    ${select("merchant", "Merchant", "All merchants", a.options.merchants, tx.merchant)}
    ${accountSelect}
  </div></details>`;

  // What kind of money the chosen type is, in a sentence.
  // One line about the kind of record in view; a longer explanation sits behind "More detail".
  const aboutKind = ([first, rest]) => (rest ? hintMore(first, rest) : `<p class="hint">${first}</p>`);
  const about = SPEND_TYPES.has(type) ? "" : aboutKind({ income: ["Pay, interest and other money in, as recorded. Not spending."], transfer: ["Money moved to family, between your own accounts, abroad or into investments. Not spending."], repayment: ["Paying a card settles spending that is already counted.", "When both sides are recorded, the bank withdrawal and the card credit are one payment, so these two figures are not added together."], review: ["What these are for is not clear from the records, so they are not counted as spending until classified."], ignored: ["Unidentified records under $1, set aside as minor adjustments.", "They are not spending and not waiting for review. The records are kept as written."], all: ["Every kind of record together. Money out here includes repayments and transfers, so it is not a spending figure."] }[type] ?? [""]);

  const search = `<div class="tx-tools tx-search"><label class="field search"><span class="sr">Search transactions</span><input id="tx-search" type="search" placeholder="${f.masked ? "Search names and categories" : `Search ${esc(label)}`}" data-input="tx-search" autocomplete="off" value="${esc(tx.q ?? "")}"></label>
    <button type="button" class="btn quiet" data-action="tx-export"${f.masked ? " disabled" : ""}>${f.masked ? "Show amounts to export" : "Export CSV"}</button><span id="tx-exported" class="hint" role="status"></span></div>${f.masked ? '<p class="hint">Amounts are hidden, so a search does not look at amounts.</p>' : ""}`;
  return `<section class="panel tx-panel" aria-label="Transactions">${filters}${search}${about}<div id="tx-list">${listHtml(ctx, detail)}</div></section>`;
}

// ---- Recurring ---------------------------------------------------------------
// Charges that come back each month, from the whole history. What the data
// confirms and what is only a pattern are kept apart.
const BILL = /hous|\brent\b|mortgage|utilit|insur|phone|internet|electric|water|\bbills?\b/i;
function recurringView(ctx) {
  const { model, f } = ctx;
  if (!hasLedger(model)) return panel("Recurring", empty("No individual transactions recorded", "Recurring charges are found from transactions, and only monthly totals are recorded."));
  const all = recurring(model);
  const running = all.filter((r) => !r.ended);
  const bills = running.filter((r) => BILL.test(r.category)), subs = running.filter((r) => r.kind === "confirmed" && !BILL.test(r.category)), maybe = running.filter((r) => r.kind === "possible" && !BILL.test(r.category)), past = all.filter((r) => r.ended);
  if (!all.length) return panel("Recurring", empty("No recurring charges found", "Nothing has been charged in enough months to show a pattern."));
  const row = (r, sure) => `<li><div class="tx-row plain"><span class="tx-main"><strong>${esc(r.name)}</strong>${r.ended ? '<span class="tag later">No recent charge</span>' : sure ? "" : '<span class="tag check">Pattern only</span>'}<span class="meta">${r.monthly ? "Monthly" : "Recurring"} · ${plural(r.months, "month")} · last charged ${esc(formatDate(r.last, { year: r.ended }))}${sure && r.next ? ` · expected around ${esc(formatDate(r.next))}` : ""}${r.several ? " · one of several charges" : ""}</span></span><span class="tx-amt"><span class="num">${f.money(r.typical)}</span></span></div></li>`;
  const group = (title, rows, sure, hint, rest = "", total = false) => (rows.length ? panel(title, `<ul class="tx-list">${rows.map((r) => row(r, sure)).join("")}</ul>${rest ? hintMore(hint, rest) : `<p class="hint">${hint}</p>`}`, { aside: total ? `<span class="panel-figure"><strong class="num">${f.money(rows.reduce((t, r) => t + r.typical, 0))}</strong><span class="meta">a month</span></span>` : `<span class="meta">${rows.length}</span>` }) : "");
  return `${group("Active subscriptions", subs, true, "Worked out from your records, not confirmed with the merchant: filed under subscriptions or memberships and charged in at least two months.", "The expected date is an estimate, the same day of the month after the last charge.", true)}
    ${group("Recurring bills", bills, true, "Worked out from your records: housing, utilities and similar charges that returned in several months.", "", true)}
    ${group("Possible subscriptions", maybe, false, "Charged once a month for three months or more at nearly the same amount.", "A pattern in the data, not a confirmed subscription, so no renewal date is given.")}
    ${group("Possibly ended", past, true, "No charge in the last two months of records.", "That is not proof of a cancellation: the account may not have been refreshed, the charge may have moved to another card, or billing may be yearly. Check with the merchant before relying on it.")}`;
}

// ---- Insights ----------------------------------------------------------------
// What stands out this month, in sentences. Merchant ranking lives here.
function insightsView(ctx, { month, noHousing }) {
  const { model, today, f } = ctx;
  if (!hasLedger(model)) return panel("Insights", empty("No individual transactions recorded", "Insights are worked out from transactions, and only monthly totals are recorded."));
  const o = cached(model, `o|${month}|${noHousing}|${today}`, () => observations(model, month, today, { noHousing }));
  const pct = (ratio) => (ratio === null || f.masked ? "" : ` (${Math.round(ratio * 100)}% of everyday spending)`);
  const short = (m) => formatMonth(m).split(" ")[0];
  const partial = isPartialMonth(month, today);
  const same = partial ? samePeriod(model, month, today, { noHousing }) : { available: false };
  const cmp = monthComparison(model, month, today, { noHousing });
  const items = [];
  const add = (tone, title, text) => items.push(`<li class="insight ${tone}"><strong>${title}</strong><p>${text}</p></li>`);
  const change = (delta) => (delta > 0 ? "up" : "down");
  if (same.available && same.delta !== 0) add(same.delta > 0 ? "warn" : "good", `Recorded spending is ${change(same.delta)} ${f.money(Math.abs(same.delta))} on the same days of ${short(same.previous)}`, `${f.money(same.current)} so far, against ${f.money(same.prior)} through ${esc(formatDate(same.through))}.`);
  else if (cmp.available && cmp.delta !== 0) add(cmp.delta > 0 ? "warn" : "good", `Recorded spending is ${change(cmp.delta)} ${f.money(Math.abs(cmp.delta))} on ${short(cmp.previous)}`, `${f.money(cmp.priorTotal + cmp.delta)} this month, against ${f.money(cmp.priorTotal)}.`);
  for (const c of o.movers.slice(0, 2)) add(c.delta > 0 ? "warn" : "good", `${catName(c.category)} is ${change(c.delta)} ${f.money(Math.abs(c.delta))}`, `${f.money(c.now)} this month, ${f.money(c.before)} in ${short(cmp.previous)}.`);
  if (o.topCategory) add("", `${catName(o.topCategory.category)} is the largest everyday category`, `${f.money(o.topCategory.total)}${pct(o.topCategory.share)}. ${open({ category: o.topCategory.category }, "View transactions")}`);
  if (o.topMerchant) add("", `${esc(o.topMerchant.name)} took the most`, `${f.money(o.topMerchant.total)}${pct(o.topMerchant.share)}.${o.topThree !== null && !f.masked ? ` The top three merchants make up ${Math.round(o.topThree * 100)}%.` : ""}`);
  if (o.fees.count) add("warn", `${f.money(o.fees.total)} in bank fees and interest`, `${plural(o.fees.count, "charge")} this month. ${open({ type: "fee" }, "View charges")}`);
  if (o.subscriptions.count) add("", `${plural(o.subscriptions.count, "active subscription")}`, `About ${f.money(o.subscriptions.total)} a month. <button type="button" class="link" data-action="spend-tab" data-value="recurring">View recurring</button>`);
  if (o.refunds.count) add("good", `${f.money(o.refunds.total)} came back in ${plural(o.refunds.count, "refund")}`, `Already taken off the totals.${o.zeroNet.length ? ` ${plural(o.zeroNet.length, "merchant")} netted to zero and ${o.zeroNet.length === 1 ? "is" : "are"} left out of the ranking.` : ""} ${open({ type: "refund" }, "View refunds")}`);
  const list = items.length ? `<ul class="insights">${items.join("")}</ul>` : empty("Nothing stands out", "No change, fee or refund is recorded for this month.");

  const top = Math.max(1, ...o.merchants.map((m) => m.total));
  const merchantRow = (m) => `<li>${open({ merchant: m.name }, `<span class="rank-name"><strong>${esc(m.name)}</strong><span class="meta">${m.mixed ? "Several categories" : catName(m.category)} · ${plural(m.count, "purchase")}</span></span>
      <span class="rank-bar ${colorOf(model)(m.category)}">${f.bar(m.total / top)}</span>
      <span class="rank-sum"><strong class="num">${f.money(m.total)}</strong><span class="meta">${o.everyday > 0 && !f.masked ? share(m.total, o.everyday) : ""}</span></span>`, "rank-row as-button")}</li>`;
  const SHOWN = 5;
  const merchants = o.merchants.length ? panel("Where everyday spending went", `<ul class="rank">${o.merchants.slice(0, SHOWN).map(merchantRow).join("")}</ul>
    ${o.merchants.length > SHOWN ? `<details class="more-facts" data-keep="more-merchants"><summary>View all ${o.merchants.length} merchants</summary><ul class="rank">${o.merchants.slice(SHOWN).map(merchantRow).join("")}</ul></details>` : ""}
    <p class="hint">Net of refunds, housing left out. Choose a merchant to see its transactions.</p>`) : "";
  const cardTop = Math.max(1, ...o.a.accounts.map((x) => x.total));
  const used = o.a.accounts.length > 1 ? `<details class="panel fold" data-keep="used"><summary><h2>Cards and accounts used</h2><span class="meta">${o.a.accounts.length}</span></summary><div class="fold-body"><ul class="rank flat">${o.a.accounts.map((x) => `<li><div class="rank-row"><span class="rank-name">${esc(accountNamer(model)(x.account))}<span class="meta">${plural(x.count, "purchase")}</span></span><span class="rank-bar">${f.bar(x.total / cardTop)}</span><span class="rank-sum"><strong class="num">${f.money(x.total)}</strong></span></div></li>`).join("")}</ul></div></details>` : "";
  return `${panel(`${formatMonth(month)}${partial ? " so far" : ""}`, list)}${merchants}${used}`;
}
