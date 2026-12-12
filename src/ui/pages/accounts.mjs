// Accounts: every account by kind, with holdings under investments.

import { accountKind, accountTitle } from "../../accountnames.mjs";
import { avatar, esc, rich, panel, empty } from "../html.mjs";
import { formatDate } from "../../dates.mjs";
import { sumCents } from "../../money.mjs";
import { freshness, sourceKind, totals } from "../../calc.mjs";
import { assignOffers } from "../../benefits.mjs";
import { plural, offerList, fold, note, groupMoney, VAULT_LINK , ageText } from "./shared.mjs";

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
    <div class="acct-main"><strong>${esc(accountTitle(a))}</strong><span>${esc(accountKind(a))}</span></div>
    <div class="acct-side"><strong class="num ${a.balance === null ? "warn-text" : ""}">${f.money(a.balance, "Balance not recorded")}</strong>
      <span class="${lagging.has(a.name) ? "warn-text" : ""}">${esc(ageText(a.snapshot, today))}</span></div></summary>
    <dl class="facts">
      ${fact("Institution", esc(a.institution || "Not recorded"))}
      ${a.number ? fact("Account number", `<span class="num">${f.masked ? "Hidden" : esc(a.number)}</span>`) : ""}
      ${a.routing ? fact("Routing number", `<span class="num">${f.masked ? "Hidden" : esc(a.routing)}</span>`) : ""}
      ${a.ifsc ? fact("IFSC", `<span class="num">${f.masked ? "Hidden" : esc(a.ifsc)}</span>`) : ""}
      ${a.cardRef ? fact("Virtual card", `<span class="num">${f.masked ? "Hidden" : esc(a.cardRef)}</span>`) : ""}
      ${a.vault ? fact("Full details", `In your password manager${a.vaultUrl || a.vaultBlocked || f.masked ? "" : `: ${esc(a.vault)}`} · <a href="#/vault">Vault</a>`) : a.number ? fact("Full details", "Kept in your password manager, not here") : ""}
      ${a.derived ? fact("Balance", "Added up from the holdings listed below") : ""}
      ${fact("How it is updated", `${sourceKind(a.source)}${a.source && sourceKind(a.source).toLowerCase() !== a.source.toLowerCase() && !/^(connected|manual( entry)?|statement)$/i.test(a.source) ? (f.masked ? " · details hidden" : ` · ${rich(a.source)}`) : ""}`)}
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
