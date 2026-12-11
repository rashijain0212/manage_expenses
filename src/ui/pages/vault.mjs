// Vault directory: where the full details of each account are kept.

import { avatar, esc, panel, empty } from "../html.mjs";

// A directory, not a store. It lists each account with the last four
// characters the sheet holds and the name of the password-manager entry
// that keeps the full details. Nothing confidential is read, kept or
// shown here, so there is nothing for this page to lock or leak.
export function vault(ctx) {
  const { model, f } = ctx;
  const KIND = { bank: "Bank accounts", credit: "Credit cards", investment: "Investment accounts", loan: "Loans" };
  const list = (model.accounts ?? []).filter((a) => !a.derived);
  if (!list.length) return panel("Vault directory", empty("No accounts listed", "Accounts from your sheet appear here once it has an Accounts tab."));
  const groups = new Map();
  for (const a of list) { const key = a.institution || a.name; groups.set(key, [...(groups.get(key) ?? []), a]); }
  const linked = list.filter((a) => a.vault).length;
  // A link is offered only when it points to a recognised password manager.
  const ref = (a) => (!a.vault ? '<span class="meta">No entry named yet</span>' : f.masked ? "Hidden" : a.vaultUrl ? `<a href="${esc(a.vaultUrl)}" target="_blank" rel="noopener noreferrer">Open in ${esc(new URL(a.vaultUrl).hostname.replace(/^(www|my|app|start|vault)\./, ""))}</a>` : a.vaultBlocked ? '<span class="warn-text">Link not opened: it is not a recognised password manager address</span>' : esc(a.vault));
  const row = (a) => `<li class="vault-row" data-search="${esc(`${a.name} ${a.institution} ${a.typeLabel}`.toLowerCase())}">
      <div class="vault-main"><strong>${esc(a.name)}</strong><span class="meta">${esc(a.typeLabel)}${a.network ? ` · ${esc(a.network[0].toUpperCase() + a.network.slice(1))}` : ""}</span></div>
      <div class="vault-num num">${a.number ? (f.masked ? "Hidden" : esc(a.number)) : '<span class="meta">Last 4 not recorded</span>'}${a.cardRef ? `<span class="meta">Virtual card ${f.masked ? "hidden" : esc(a.cardRef)}</span>` : ""}</div>
      <div class="vault-ref"><span class="meta">Full details</span>${ref(a)}</div></li>`;
  const body = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([name, rows]) => `<section class="vault-group"><h3>${avatar(name)}<span>${esc(name)}</span><span class="meta">${esc(rows.map((a) => KIND[a.type] ?? a.typeLabel).filter((v, i, all) => all.indexOf(v) === i).join(", "))}</span></h3><ul class="vault-list">${rows.map(row).join("")}</ul></section>`).join("");
  return `<section class="panel vault"><header class="panel-head"><h2>Where your full details are kept</h2><span class="meta">${linked} of ${list.length} linked to an entry</span></header>
    <p class="vault-lede"><strong>A directory, not a vault of its own.</strong> MoneySpace holds the last four characters and the name of the password-manager entry. The full numbers, codes and passwords are only in your password manager.</p>
    <div class="tx-tools"><label class="field search"><span class="sr">Search accounts</span><input id="merchant-search" type="search" placeholder="Search accounts and cards" data-input="search" autocomplete="off"></label></div>
    ${body}<p class="hint" id="search-empty" hidden>No account matches that search.</p></section>
  ${panel("What is kept where", `<ul class="plain">
      <li>Full card numbers, expiry dates, security codes, account and routing numbers and passwords stay in your password manager. MoneySpace never reads, stores or shows them.</li>
      <li>This page shows only the last four characters from your sheet and the name of, or link to, the entry that holds the rest.</li>
      <li>Revealing, copying, adding, editing, deleting, locking, backup and recovery all happen in the password manager, behind its own sign-in. A 15-digit card number and a four-digit security code fit in any of them.</li>
      <li>To link an account, put the entry's name in the Vault item column of the Accounts tab, or its https link at a recognised password manager. Any other link is shown as not opened. Never put the number itself there.</li>
    </ul>`)}`;
}
