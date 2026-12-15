// Turns raw Google Sheets values into a validated model. Columns are found by
// header name, so extra or reordered columns never break the app. Nothing here
// invents a value: blank or unreadable cells become null and are reported.

import { toCents } from "./money.mjs";
import { networkName } from "./merchants.mjs";
import { parseDate, parseMonth } from "./dates.mjs";
import { activityKind, mergeSpending } from "./ledger.mjs";

export class SchemaError extends Error {
  constructor(message) { super(message); this.name = "SchemaError"; }
}

// Which countries the app reads and shows. India is switched off for now:
// its tabs stay in the sheet untouched and are simply not asked for. Set
// india to true to bring the India view and its country switch back.
export const REGIONS = { india: false };

// Ranges name whole columns, so a tab that grows is never cut off at a
// fixed row. Google returns rows up to the last one that holds anything.
export const TABS = [
  { key: "accounts", name: "Accounts", range: "Accounts!A:AZ", required: ["account", "type", "balance usd"] },
  { key: "spending", name: "Spending", range: "Spending!A:AZ", required: ["month", "category", "net usd"] },
  { key: "deadlines", name: "Deadlines", range: "Deadlines!A:AZ", required: ["account", "due date"] },
  { key: "transfers", name: "Transfers", range: "Transfers!A:AZ", required: ["date", "description", "amount usd"] },
  { key: "settings", name: "Settings", range: "Settings!A:B", required: ["key", "value"] },
  { key: "zolve", name: "Zolve Activity", range: "'Zolve Activity'!A:AZ", required: ["date", "merchant", "amount usd"], optional: true },
  { key: "benefits", name: "Card Benefits", range: "'Card Benefits'!A:AZ", required: ["card", "rate"], optional: true },
  { key: "offers", name: "Account Offers", range: "'Account Offers'!A:AZ", required: ["account"], optional: true },
  // India: the same columns with INR in place of USD. All optional.
  { key: "inAccounts", name: "India Accounts", range: "'India Accounts'!A:AZ", required: ["account", "type", "balance usd"], optional: true, inr: true },
  { key: "inSpending", name: "India Spending", range: "'India Spending'!A:AZ", required: ["month", "category", "net usd"], optional: true, inr: true },
  { key: "inDeadlines", name: "India Deadlines", range: "'India Deadlines'!A:AZ", required: ["account", "due date"], optional: true, inr: true },
  { key: "inTransfers", name: "India Transfers", range: "'India Transfers'!A:AZ", required: ["date", "description", "amount usd"], optional: true, inr: true },
  { key: "inHoldings", name: "India Investments", range: "'India Investments'!A:AZ", required: [], optional: true, inr: true },
  { key: "inTransactions", name: "India Transactions", range: "'India Transactions'!A:AZ", required: ["date", "amount usd"], optional: true, inr: true },
  { key: "inCashFlow", name: "India Cash Flow", range: "'India Cash Flow'!A:AZ", required: [], optional: true, inr: true },
  // Every account's individual transactions, in one tab.
  { key: "transactions", name: "US Transactions", range: "'US Transactions'!A:AZ", required: ["date", "amount usd"], optional: true },
  // What each merchant sells, how it can be paid and what paying by card
  // costs or forgoes there. Maintained in the sheet; the app only reads it.
  // Cards of other people in the household, for payment recommendations
  // only. Same columns as Card Benefits, plus who owns the card.
  { key: "household", name: "Household Card Benefits", range: "'Household Card Benefits'!A:AZ", required: ["card", "rate"], optional: true },
  { key: "merchants", name: "Merchant Directory", range: "'Merchant Directory'!A:AZ", required: ["merchant"], optional: true },
];
const tab = (key) => TABS.find((t) => t.key === key);

const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const text = (v) => String(v ?? "").trim();

function table(tab, values, warnings) {
  if (!Array.isArray(values) || values.length === 0) {
    if (tab.optional) return null;
    throw new SchemaError(`The "${tab.name}" tab is empty or missing its header row.`);
  }
  // An INR tab is read with the same column names as its USD twin.
  const header = values[0].map(norm).map((h) => (tab.inr ? h.replace(/\b(inr|rs)\b|₹/g, "usd").replace(/\s+/g, " ").trim() : h));
  const missing = tab.required.filter((column) => !header.includes(column));
  if (missing.length) {
    throw new SchemaError(`The "${tab.name}" tab is missing the column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`);
  }
  const rows = [];
  values.slice(1).forEach((cells, index) => {
    if (!Array.isArray(cells) || cells.every((c) => text(c) === "")) return;
    const get = (column) => { const i = header.indexOf(column); return i < 0 ? undefined : cells[i]; };
    // Looser lookup for headers like "Benefit / category" or "End / duration".
    const find = (pattern) => { const i = header.findIndex((h) => pattern.test(h)); return i < 0 ? undefined : cells[i]; };
    rows.push({ get, find, line: index + 2 });
  });
  const money = (row, column) => {
    const raw = row.get(column);
    if (text(raw) === "") return null;
    const cents = toCents(raw);
    if (cents === null) warnings.push(`${tab.name} row ${row.line}: "${column}" is not a number, shown as unknown.`);
    return cents;
  };
  const date = (row, column) => {
    const raw = row.get(column);
    if (text(raw) === "") return null;
    const iso = parseDate(raw);
    if (iso === null) warnings.push(`${tab.name} row ${row.line}: "${column}" is not a readable date.`);
    return iso;
  };
  return { rows, money, date, has: (pattern) => header.some((h) => pattern.test(h)) };
}

export function accountType(raw) {
  const t = norm(raw);
  // Owed, but neither a card nor a loan: a broker's debit balance, dues.
  if (/liabilit|payable|outstanding|\bdues?\b|margin|broker (debit|balance)|debit balance/.test(t)) return "liability";
  if (/loan|mortgage|\bemi\b|overdraft/.test(t)) return "loan";
  if (/credit|card/.test(t)) return "credit";
  if (/invest|retire|ira|401|hsa|broker/.test(t)) return "investment";
  if (/bank|check|saving|cash/.test(t)) return "bank";
  return "other";
}

export function activityType(raw, cents) {
  const t = norm(raw);
  if (/payment|repay/.test(t)) return "payment";
  // "Credit card purchase" is a purchase: only a credit on its own is money back.
  if (/\brefund|\breversal|\breturn(ed|s)?\b|\bchargeback|^credit$|statement credit|\bcredit (adjustment|memo|voucher)/.test(t)) return "refund";
  if (/\bfees?\b|finance charge|interest (charge|expense|paid)/.test(t)) return "purchase";
  if (/transfer|invest|remit/.test(t)) return "transfer";
  if (/deposit|income|salary|interest/.test(t)) return "deposit";
  if (/purchase|debit|charge|\bsale\b/.test(t)) return "purchase";
  if (t === "" && cents !== null) return cents < 0 ? "refund" : "purchase";
  return "other";
}

// Account numbers are shown as their last four characters only, whatever the
// sheet holds. Full numbers belong in a password manager, not in the sheet;
// the "Vault item" column says which entry holds them.
export function maskNumber(raw) {
  const clean = text(raw).replace(/[^A-Za-z0-9]/g, "");
  return clean ? `••••${clean.slice(-4)}` : "";
}

// Password managers a Vault item link may point to. A link anywhere else is
// not opened from the app: a look-alike address is how phishing works.
const VAULT_HOSTS = ["1password.com", "1password.ca", "1password.eu", "bitwarden.com", "bitwarden.eu", "dashlane.com", "proton.me", "keepersecurity.com", "lastpass.com", "nordpass.com", "passwords.google.com", "icloud.com", "enpass.io", "roboform.com"];
export function vaultLink(raw) {
  const value = text(raw);
  if (!/^https?:\/\//i.test(value)) return { url: "", blocked: false };
  let url;
  try { url = new URL(value); } catch { return { url: "", blocked: true }; }
  const host = url.hostname.toLowerCase();
  const trusted = url.protocol === "https:" && !url.username && !url.password && !url.port && VAULT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  return trusted ? { url: url.href, blocked: false } : { url: "", blocked: true };
}

function directory(row, tabName, warnings) {
  const number = row.find(/^(account|card|loan) (number|no\.?)|last ?(4|four)/);
  if (text(number).replace(/[^A-Za-z0-9]/g, "").length > 4) warnings.push(`${tabName} row ${row.line}: a full account number is in the sheet. Keep only the last 4 there and the full number in your password manager.`);
  const link = vaultLink(row.find(/vault/));
  if (link.blocked) warnings.push(`${tabName} row ${row.line}: the Vault item link does not point to a recognised password manager, so it is not opened from the app. Use the entry's name instead.`);
  return {
    vaultUrl: link.url, vaultBlocked: link.blocked,
    number: maskNumber(number),
    routing: text(row.find(/routing|aba\b/)),
    ifsc: text(row.find(/ifsc/)).toUpperCase(),
    cardRef: maskNumber(row.find(/virtual card|card ref/)),
    vault: text(row.find(/vault/)),
    network: text(row.find(/network/)).toLowerCase(),
  };
}

// Accounts, spending, deadlines and transfers for one country.
function readCore(tabs, values, warnings) {
  const out = { accounts: [], spending: [], deadlines: [], transfers: [] };
  let t = table(tabs[0], values[0], warnings);
  for (const row of t?.rows ?? []) {
    const name = text(row.get("account"));
    if (!name) continue;
    let type = accountType(row.get("type"));
    // A broker's debit balance entered as a loan is money owed, not a loan.
    if (type === "loan" && /broker|demat|trading|margin|ledger|debit balance/i.test(`${name} ${text(row.get("institution"))} ${text(row.find(/note/))}`)) type = "liability";
    if (type === "other") warnings.push(`${tabs[0].name} row ${row.line}: type "${text(row.get("type"))}" is not Bank, Investment, Credit, Loan or Other liability, so it is left out of totals.`);
    const source = text(row.get("source"));
    out.accounts.push({
      name,
      institution: text(row.get("institution")) || name,
      type,
      typeLabel: text(row.get("type")),
      balance: t.money(row, "balance usd"),
      limit: type === "credit" ? t.money(row, "credit limit usd") : null,
      snapshot: t.date(row, "snapshot"),
      source,
      manual: /manual|statement|pasted/i.test(source),
      notes: text(row.find(/note/)),
      id: text(row.find(/^(account )?id$/)),
      ...directory(row, tabs[0].name, warnings),
    });
  }

  t = table(tabs[1], values[1], warnings);
  for (const row of t?.rows ?? []) {
    const month = parseMonth(row.get("month"));
    const category = text(row.get("category"));
    if (!month) { warnings.push(`Spending row ${row.line}: month is not readable, row skipped.`); continue; }
    const amount = t.money(row, "net usd");
    if (amount === null) { warnings.push(`Spending row ${row.line}: amount is missing, row skipped.`); continue; }
    out.spending.push({ month, category: category || "Uncategorized", amount, source: text(row.get("source")), accountId: text(row.find(/account id/)) });
  }

  t = table(tabs[2], values[2], warnings);
  for (const row of t?.rows ?? []) {
    const account = text(row.get("account"));
    if (!account) continue;
    out.deadlines.push({
      account, accountId: text(row.find(/account id/)),
      due: t.date(row, "due date"),
      statement: t.money(row, "statement usd"),
      minimum: t.money(row, "minimum usd"),
      status: text(row.get("status")),
      notes: text(row.get("notes")),
      payBy: t.date(row, "pay/check by"),
    });
  }

  t = table(tabs[3], values[3], warnings);
  for (const row of t?.rows ?? []) {
    out.transfers.push({
      date: t.date(row, "date"),
      description: text(row.get("description")),
      amount: t.money(row, "amount usd"),
      type: text(row.get("type")),
    });
  }

  linkAccounts(out.accounts, out.deadlines, "account", tabs[2].name, warnings);
  return out;
}

const flatName = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Rows that refer to an account are tied to exactly one: by Account ID, then
// by the exact name, then by a partial name only when one account fits. A
// reference that fits several is reported instead of guessed.
function linkAccounts(accounts, rows, key, tabName, warnings, loose = true) {
  for (const a of accounts) a.others = accounts.filter((o) => o !== a).map((o) => flatName(o.name));
  const issuer = (a) => String(a.institution ?? "").trim().toLowerCase().split(/\s+/)[0] || "";
  for (const a of accounts) a.soleIssuer = !accounts.some((o) => o !== a && o.type === "credit" && issuer(o) === issuer(a));
  const told = new Set();
  for (const row of rows) {
    const ref = row[key];
    if (!ref) continue;
    const hit = accounts.find((a) => a.id && flatName(a.id) === flatName(row.accountId || ref)) ?? accounts.find((a) => flatName(a.name) === flatName(ref));
    if (hit) { row[key] = hit.name; continue; }
    if (!loose) continue;
    const partial = accounts.filter((a) => flatName(a.name).includes(flatName(ref)) || flatName(ref).includes(flatName(a.name)));
    if (partial.length === 1) row[key] = partial[0].name;
    else if (partial.length > 1 && !told.has(ref)) { told.add(ref); warnings.push(`${tabName}: "${ref}" fits more than one account (${partial.map((a) => a.name).join(", ")}). Use the exact account name or its Account ID.`); }
  }
}

// Individual transactions from one tab. Shown as a list only: spending
// totals come from the Spending tab, so nothing here is counted twice.
function readActivity(tabDef, values, warnings, account = "") {
  const t = table(tabDef, values, warnings);
  if (!t) return null;
  const list = [];
  // The column's header decides, so a tab whose status cells are all blank
  // is still held for review instead of being counted by type.
  const statusColumn = t.has(/spending status/);
  let unclear = 0, unreadable = 0;
  for (const row of t.rows) {
    const amount = t.money(row, "amount usd");
    const described = text(row.find(/description|narration|particulars|details|payee/));
    const merchant = text(row.get("merchant")) || described;
    if (!merchant && amount === null) continue;
    const status = norm(row.find(/spending status/));
    let type = activityType(row.get("type"), amount);
    // Amounts may be signed: money out is positive, a credit is negative.
    if (type === "purchase" && amount !== null && amount < 0) type = "refund";
    // In a tab that has a Spending status column, a blank or misspelt
    // status is not a decision: the row waits in Needs review.
    const hasStatus = t.rows.length > 0 && statusColumn;
    let rowStatus = /^incl/.test(status) ? "included" : /^excl/.test(status) ? "excluded" : /review/.test(status) ? "review" : "";
    if (!rowStatus && hasStatus) { rowStatus = "review"; unclear += 1; }
    else if (rowStatus === "included" && (amount === null || !parseDate(row.get("date")))) { rowStatus = "review"; unreadable += 1; }
    list.push({
      kind: activityKind(row.get("type"), row.get("category"), type, rowStatus), typeLabel: text(row.get("type")),
      note: text(row.find(/review note/)), reference: text(row.find(/transfer reference/)),
      // A merchant name the sheet has already tidied is used as written.
      named: Boolean(text(row.get("merchant")) && described),
      description: described,
      // Included, Excluded or Review, when the sheet classifies each row.
      status: rowStatus,
      date: t.date(row, "date"),
      time: text(row.get("time")),
      merchant,
      amount,
      category: text(row.get("category")),
      type,
      source: text(row.get("source")),
      coverage: text(row.get("coverage")),
      account: text(row.find(/^(account|card|bank)$/)) || account,
      accountId: text(row.find(/account id/)),
      subcategory: text(row.find(/sub-?categor/)),
      id: text(row.find(/transaction id|^(txn|tx) id$|^id$/)),
    });
  }
  const name = tabDef.title ?? tabDef.name ?? "Transactions";
  if (unclear) warnings.push(`${name}: ${unclear} ${unclear === 1 ? "row has" : "rows have"} a blank or unrecognised Spending status. ${unclear === 1 ? "It is" : "They are"} listed under Needs review and not counted. Use Included, Excluded or Review.`);
  if (unreadable) warnings.push(`${name}: ${unreadable} Included ${unreadable === 1 ? "row has" : "rows have"} no readable date or amount, so ${unreadable === 1 ? "it is" : "they are"} listed under Needs review and not counted.`);
  return list;
}

// Monthly bank activity: money in, money out and the closing balance. It is
// bank movement, not spending, and is never added to spending.
function readCashFlow(values, warnings) {
  const t = table(tab("inCashFlow"), values, warnings);
  const list = [];
  const amount = (row, pattern) => { const raw = row.find(pattern); return text(raw) === "" ? null : toCents(raw); };
  for (const row of t?.rows ?? []) {
    const month = parseMonth(row.find(/^(month|period)/));
    if (!month) continue;
    list.push({
      month, account: text(row.find(/^(account|bank|institution)/)),
      credits: amount(row, /credit|deposit|inflow|money in|received/), debits: amount(row, /debit|withdraw|outflow|money out|paid out/),
      opening: amount(row, /opening/), closing: amount(row, /closing|ending|end balance|^balance/),
      notes: text(row.find(/note|coverage|source/)),
    });
  }
  return list.sort((a, b) => b.month.localeCompare(a.month) || a.account.localeCompare(b.account));
}

// Holdings from the India Investments tab. Columns are found by meaning, and
// a security listed twice for one source is kept once.
function readHoldings(values, warnings) {
  const t = table(tab("inHoldings"), values, warnings);
  const list = [], seen = new Set();
  const amount = (row, pattern) => { const raw = row.find(pattern); return text(raw) === "" ? null : toCents(raw); };
  for (const row of t?.rows ?? []) {
    const name = text(row.find(/^(name|holding|symbol|security|scheme|fund|instrument|asset)/));
    if (!name) continue;
    const source = text(row.find(/^(source|platform|broker|institution|account|app)/)) || "India investments";
    const isin = text(row.find(/isin/));
    const key = `${source}|${isin || name}`.toLowerCase();
    if (seen.has(key)) { warnings.push(`India Investments row ${row.line}: "${name}" is listed twice for ${source}; the second row is ignored.`); continue; }
    seen.add(key);
    const quantity = Number(text(row.find(/quantity|units|qty|grams/)).replace(/,/g, ""));
    list.push({
      source, name, isin, type: text(row.find(/^(type|asset class|kind)/)),
      quantity: Number.isFinite(quantity) && text(row.find(/quantity|units|qty|grams/)) !== "" ? quantity : null,
      invested: amount(row, /invested|cost/), value: amount(row, /current value|market value|^value/), gain: amount(row, /profit|p&l|gain|return(?!.*%)/),
      asOf: parseDate(row.find(/synced|as of|updated|^date/)),
      notes: text(row.find(/note|detail|status/)),
    });
    // A lease certificate or a past transfer is a record about the
    // investment. It is shown, never counted as what is held now.
    const h = list[list.length - 1];
    h.record = /lease|certificate|contribution|transfer|deposit|instal?ment|historic/i.test(`${h.type} ${h.name}`);
  }
  return list;
}

// Optional structured columns for a reward rule. Where one is filled in, the
// engine uses it and does not read meaning out of the rule's wording.
//   Rule ID · Merchants (comma list of names and aliases) · Purchase types
//   Applies to (Everyday / Merchants / Purchase types) · Payment method
//   Activation (Activated / Required / Not needed) · Cap group
//   Cap remaining · Verified (Yes / No)
function ruleFields(row) {
  const list = (pattern) => text(row.find(pattern)).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const applies = text(row.find(/^(applies to|scope)$/)).toLowerCase();
  const pay = text(row.find(/payment method|pay method|^method$/)).toLowerCase();
  const act = text(row.find(/^activat/)).toLowerCase();
  const sure = text(row.find(/^verif/)).toLowerCase();
  const left = text(row.find(/cap (remaining|left)|remaining (cap|allowance)/));
  return {
    ruleId: text(row.find(/^rule id$/)),
    merchants: list(/^merchants?( aliases| list)?$/),
    types: list(/^purchase types?$/),
    appliesTo: /every|all|other|general/.test(applies) ? "everyday" : /merchant|store/.test(applies) ? "merchants" : /type|categor/.test(applies) ? "types" : "",
    owner: text(row.find(/^owner$/)),
    connection: text(row.find(/^connection$/)),
    // The card's network, as recorded: the engine reads this rather than
    // working it out from the card's name.
    network: networkName(row.find(/^(card )?network$/)),
    // Whether this account qualifies: yes, no, or not established.
    eligibility: ((v) => (!v ? "" : /not eligible|ineligible|^no\b|declined|closed/.test(v) ? "no" : /^(eligible|confirmed|verified|yes|enrolled|active)\b/.test(v) ? "yes" : "unknown"))(norm(row.find(/^eligibility( state| status)?$/))),
    eligibilityText: text(row.find(/^eligibility( state| status)?$/)),
    walletName: (pay.match(/apple pay|samsung (pay|wallet)|google pay|paypal/) ?? [""])[0].replace("samsung wallet", "samsung pay"),
    currency: ((v) => (!v ? "" : /point|mile/.test(v) ? "points" : /statement credit|credit/.test(v) ? "credit" : /cash ?back|^cash$|daily cash/.test(v) ? "cash" : "restricted"))(norm(row.find(/^reward (currency|kind|type)$/))),
    currencyText: text(row.find(/^reward (currency|kind|type)$/)),
    // Days the rule runs on: days of the month ("1") or weekday names.
    days: list(/^(active days?|recurs( on)?|recurring( days?)?)$/).map((d) => d.toLowerCase()),
    method: /wallet|apple pay|google pay|samsung pay|contactless phone/.test(pay) ? "wallet" : /card|number|physical|titanium/.test(pay) ? "card" : /any|either|all/.test(pay) ? "any" : "",
    activation: !act ? "" : /not (needed|required)|none|n\/a|automatic/.test(act) ? "none" : /unknown|unverif|unconfirm|not (confirmed|verified|known|recorded)|\?/.test(act) ? "unknown" : /^(activated|active|yes|on|done|enrolled)/.test(act) ? "done" : "required",
    // How the rule combines with the card's other rates: on its own (the
    // default), added on top of them, or multiplying what the card earned.
    stacking: ((v) => (/add|plus|on top|stack/.test(v) ? "adds" : /multipl|match/.test(v) ? "multiplies" : ""))(norm(row.find(/^stack/))),
    // Paid with the purchase, or later (a year-end match, a statement credit).
    timing: ((v) => (/defer|later|year|annual|anniversary|certificate|end of/.test(v) ? "deferred" : /immediate|purchase|statement|daily/.test(v) ? "immediate" : ""))(norm(row.find(/^(reward )?timing$|^paid$/))),
    membership: text(row.find(/^membership( required| needed)?$/)),
    membershipHeld: ((v) => (!v ? null : /^(yes|y|true|held|active|member)/.test(v) ? true : /^(no|n|false|none|not)/.test(v) ? false : null))(norm(row.find(/^membership (held|status)$/))),
    channel: ((v) => (/portal|booking/.test(v) ? "portal" : /online|web|app|direct/.test(v) ? "online" : /store|person|physical/.test(v) ? "store" : ""))(norm(row.find(/^(purchase )?channel$/))),
    nextReview: text(row.find(/^next review/)) ? parseDate(row.find(/^next review/)) : null,
    capGroup: text(row.find(/cap group/)),
    // "Extra cashback" caps the bonus itself; "Spending" caps the purchases;
    // "Statement credit" caps the credit paid out, which is neither of them.
    capUnit: ((v) => (/\bstatement credits?\b|^credits?( (amount|allowance|cap))?$/.test(v) ? "credit" : /reward|cash|bonus|earn/.test(v) ? "reward" : /spend|purchase/.test(v) ? "spend" : ""))(norm(row.find(/cap (type|unit|basis|applies)/))),
    capUnitText: text(row.find(/cap (type|unit|basis|applies)/)),
    excludes: list(/^(excluded merchants?|exclusions?|excludes?)$/),
    capRemaining: left === "" ? null : toCents(left),
    verified: !sure ? null : /^(yes|y|true|verified|confirmed)/.test(sure),
  };
}

// `byKey` maps a TABS key to its raw values array (header row first).
export function decode(byKey) {
  const warnings = [];
  const model = { merchants: [], householdBenefits: [], accounts: [], spending: [], deadlines: [], transfers: [], settings: {}, transactions: [], cashFlow: [], zolve: [], hasZolveTab: false, benefits: [], hasBenefitsTab: false, offers: [], warnings, currency: "USD", holdings: [], india: null };

  Object.assign(model, readCore([tab("accounts"), tab("spending"), tab("deadlines"), tab("transfers")], [byKey.accounts, byKey.spending, byKey.deadlines, byKey.transfers], warnings));

  let t = table(TABS[4], byKey.settings, warnings);
  for (const row of t.rows) {
    const key = text(row.get("key"));
    if (key) model.settings[key] = text(row.get("value"));
  }

  // The activity tab is one source of transactions among possible others.
  const activity = readActivity(TABS[5], byKey.zolve, warnings, TABS[5].name.replace(/\s+activity$/i, ""));
  if (activity) {
    model.hasZolveTab = true;
    model.zolve = activity;
    model.transactions = activity;
  }
  // When the sheet holds the unified tab it is the only source of
  // individual transactions: the older card tab is not added to it, so no
  // purchase can be listed twice.
  let unified = null;
  try { unified = readActivity(tab("transactions"), byKey.transactions, warnings); } catch (error) { warnings.push(`${error.message} That tab is skipped.`); }
  if (unified?.length) {
    for (const row of unified) { const a = model.accounts.find((x) => x.id && row.accountId && flatName(x.id) === flatName(row.accountId)); if (a) row.account = a.name; }
    const seen = new Set();
    model.hasLedger = true;
    model.transactions = unified.filter((r) => { if (!r.id) return true; // The same ID is the same transaction. IDs that differ only by letter
      // case are the same one only when the date and amount agree as well:
      // bank feeds issue case-sensitive IDs.
      const who = flatName(r.accountId || r.account), loose = `${who}|${r.id.toLowerCase()}|${r.date}|${r.amount}`;
      const k = seen.has(loose) ? loose : `${who}|${r.id}`; seen.add(loose); if (seen.has(k)) { warnings.push(`US Transactions lists transaction ${r.id} twice. It is counted once.`); return false; } seen.add(k); return true; });
  }
  // The Spending tab as recorded, kept apart. Where the ledger covers a
  // month, that month's figures come from the ledger instead.
  model.summary = model.spending;
  const merged = mergeSpending(model.summary, model.hasLedger ? model.transactions : []);
  model.spending = merged.spending;
  model.spendingBasis = merged.basis;
  for (const [month, b] of merged.basis) {
    if (b.basis === "ledger" && b.unallocated && b.summary !== null && b.ledger + b.kept !== b.summary) warnings.push(`Spending tab, ${month}: a combined figure with no Account ID cannot be matched to the transactions, so it is not added to them. The month's total comes from the transactions${b.kept ? " and the summaries that name an account" : ""}.`);
  }

  // The user's own cards, then cards of other people in the household. The
  // second list is kept apart: it is used only to compare rewards, and never
  // reaches balances, limits, spending or deadlines.
  const sources = [{ def: TABS[6], values: byKey.benefits, shown: byKey.benefitsFormatted, into: model.benefits, name: "Card Benefits" },
    { def: tab("household"), values: byKey.household, shown: byKey.householdFormatted, into: model.householdBenefits, name: "Household Card Benefits", household: true }];
  for (const src of sources) {
  try { t = table(src.def, src.values, warnings); } catch (error) { if (!src.household) throw error; warnings.push(`${error.message} That tab is skipped.`); t = null; }
  if (t) {
    // The same tab as the sheet displays it, when the reader fetched it.
    const formatted = Array.isArray(src.shown) ? src.shown : null;
    const rateColumn = formatted ? (formatted[0] ?? []).findIndex((h) => norm(h) === "rate") : -1;
    const formattedRate = (line) => (rateColumn < 0 ? null : String(formatted[line - 1]?.[rateColumn] ?? "").trim());
    if (!src.household) model.hasBenefitsTab = true;
    for (const row of t.rows) {
      const card = text(row.get("card"));
      if (!card) continue;
      const unit = text(row.get("unit"));
      const rawRate = row.get("rate");
      let rate = text(rawRate) === "" ? null : Number(String(rawRate).replace(/[^0-9.]/g, ""));
      // A fixed amount of money ("$7 statement credit") is not a rate: it is
      // never read as a percentage and never ranked against one.
      // "points / USD" is a rate per dollar spent, "%" is a percentage and
      // "x" a multiple: none of those is a fixed amount, whatever else the
      // unit says. A stated reward currency of points or cash back rules it out too.
      const perDollar = /(\/|\bper\b|\bfor every\b)\s*(usd|\$|dollar)/i.test(unit);
      const kind = norm(row.find(/^reward (currency|kind|type)$/));
      const fixed = !perDollar && !/%|point|mile|^\s*[x×]\s*$/i.test(unit) && !/point|mile|cash ?back/.test(kind) && (/\$|\busd\b|dollar|fixed|flat/i.test(unit) || /^\s*\$/.test(String(rawRate)));
      if (rate !== null && !Number.isFinite(rate)) { rate = null; warnings.push(`${src.name} row ${row.line}: rate is not a number, shown as not recorded.`); }
      if (rate !== null && /^\s*[-−(]/.test(String(rawRate))) { rate = null; warnings.push(`${src.name} row ${row.line}: a reward rate cannot be negative, so this rule is not used.`); }
      // A cell formatted as a percentage arrives as a fraction (0.05 for 5%).
      // Only the cell's own formatting says so: the size of the number never
      // does. With the formatted text to hand, a cell shown as "5%" is 5%;
      // any other number is the rate as written, so 0.5 is 0.5%.
      const shown = formattedRate(row.line);
      if (rate !== null && typeof rawRate === "number" && !fixed && !/point|mile|x|×/i.test(unit)) {
        // "5%" over a stored 0.05 is a percentage cell. "3%" over a stored 3
        // is a number with a percent sign in its format: 3 as written.
        const asShown = shown === null ? NaN : Number(shown.replace(/[%,\s]/g, ""));
        if (shown !== null && /%\s*$/.test(shown) && Math.abs(asShown - rate * 100) < 1e-6) rate = Math.round(rate * 10000) / 100;
        else if (shown === null && rate > 0 && rate < 1) warnings.push(`${src.name} row ${row.line}: the rate ${rate} is read as ${rate}%. If the cell is formatted as a percentage, type the number instead (5 for 5%).`);
      }
      if (rate !== null && !fixed && !/point|mile|x|×/i.test(unit) && rate > 100) { rate = null; warnings.push(`${src.name} row ${row.line}: a cash-back rate above 100% is not possible, so this rule is not used.`); }
      const endRaw = text(row.find(/^end|duration|expir/));
      const end = endRaw ? parseDate(row.find(/^end|duration|expir/)) : null;
      // A date that cannot be read is not "no end date": the rule may be over.
      const endUnreadable = !end && /\b(19|20)\d{2}\b|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d/i.test(endRaw);
      if (endUnreadable) warnings.push(`${src.name} row ${row.line}: the end date "${endRaw}" could not be read, so this rate is shown as unconfirmed. Use a date such as 2026-12-31.`);
      const fields = ruleFields(row);
      const begins = text(row.get("start")) ? parseDate(row.get("start")) : null;
      let invalid = false;
      if (text(row.get("start")) && !begins) { invalid = true; warnings.push(`${src.name} row ${row.line}: the start date is not readable, so this rule is not used.`); }
      if (begins && end && end < begins) { invalid = true; warnings.push(`${src.name} row ${row.line}: the rule ends before it starts, so it is not used.`); }
      if (fields.capRemaining !== null && fields.capRemaining < 0) { fields.capRemaining = null; warnings.push(`${src.name} row ${row.line}: the cap remaining is negative, so it is treated as not recorded.`); }
      if (fields.capUnitText && !fields.capUnit) warnings.push(`${src.name} row ${row.line}: cap type "${fields.capUnitText}" is not Spending, Extra cashback or Statement credit, so the cap is read from the rule's wording.`);
      if (/^-|\(\$?\d/.test(text(row.get("cap")))) warnings.push(`${src.name} row ${row.line}: the cap is negative and is ignored.`);
      src.into.push({
        invalid, fixed, household: Boolean(src.household),
        card,
        category: text(row.find(/benefit|category/)),
        rate, unit,
        start: begins,
        end, endText: end ? "" : endRaw, endUnreadable,
        cap: /^-|\(\$?\d/.test(text(row.get("cap"))) ? "" : text(row.get("cap")),
        notes: text(row.find(/condition|note/)),
        status: text(row.get("status")),
        source: text(row.find(/source/)),
        checked: text(row.get("checked")),
        ...fields,
      });
    }
  }
  }
  t = table(TABS[7], byKey.offers, warnings);
  if (t) {
    for (const row of t.rows) {
      const account = text(row.get("account"));
      if (!account) continue;
      const whenRaw = text(row.find(/deadline|renewal|expir/));
      const deadline = whenRaw ? parseDate(row.find(/deadline|renewal|expir/)) : null;
      model.offers.push({
        account,
        offer: text(row.find(/offer|benefit/)),
        reward: text(row.get("reward")),
        requirement: text(row.get("requirement")),
        deadline, deadlineText: deadline ? "" : whenRaw,
        progress: text(row.get("progress")),
        status: text(row.get("status")),
        notes: text(row.find(/note/)),
        source: text(row.find(/^source/)),
      });
    }
  }

  t = table(tab("merchants"), byKey.merchants, warnings);
  if (t) {
    const list = (v) => text(v).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
    const walletsIn = (v) => [...new Set((norm(v).match(/apple pay|samsung (pay|wallet)|google pay|paypal/g) ?? []).map((w) => w.replace("samsung wallet", "samsung pay")))];
    const yesNo = (v) => { const s = norm(v); return !s ? null : /^(yes|y|true|accepted|taken)/.test(s) ? true : /^(no|n|false|not)/.test(s) ? false : null; };
    for (const row of t.rows) {
      const name = text(row.get("merchant"));
      if (!name) continue;
      const feeRaw = text(row.find(/card (fee|surcharge)/));
      let cardFee = feeRaw === "" ? null : Number(feeRaw.replace(/[^0-9.]/g, ""));
      if (cardFee !== null && (!Number.isFinite(cardFee) || /^\s*[-−(]/.test(feeRaw) || cardFee > 100)) { cardFee = null; warnings.push(`Merchant Directory row ${row.line}: the card fee is not a percentage between 0 and 100, so it is not used.`); }
      const offRaw = text(row.find(/(non.?card|autopay|bank) discount/));
      let discount = offRaw === "" ? null : toCents(offRaw);
      if (discount !== null && discount < 0) { discount = null; warnings.push(`Merchant Directory row ${row.line}: the discount is negative, so it is not used.`); }
      model.merchants.push({
        name, aliases: list(row.find(/^alias/)),
        services: list(row.find(/^(services?|purchase (types?|categor\w+)|categor\w+)$/)),
        subcategory: text(row.find(/^subcategor/)),
        // "Yes", "No", or the wallets it takes by name. Anything else (a
        // rollout in progress, a blank) is not known either way.
        wallet: yesNo(row.find(/wallet/)) ?? (walletsIn(row.find(/wallet/)).length && !/\b(no|not|except)\b/.test(norm(row.find(/wallet/))) ? true : null),
        wallets: walletsIn(row.find(/wallet/)),
        networks: list(row.find(/^(card )?networks?/)).map(networkName),
        cardFee, discount, discountNeeds: text(row.find(/discount (requires|needs|condition)/)),
        notes: text(row.find(/note/)), source: text(row.find(/^source/)), checked: text(row.get("checked")),
        nextReview: text(row.find(/^next review/)) ? parseDate(row.find(/^next review/)) : null,
      });
    }
  }

  // A promotional rate with no end date of its own takes the date recorded
  // for that card's promotion in Account Offers, and says when it is an estimate.
  linkAccounts(model.accounts, model.offers, "account", "Account Offers", [], false);
  for (const rule of model.benefits) {
    if (rule.end || !/promo|double|intro|first.year|bonus|(?<!un)limited/i.test(`${rule.category} ${rule.notes} ${rule.status} ${rule.endText}`) || rule.appliesTo === "everyday") continue;
    const offer = model.offers.find((o) => o.deadline && flatName(o.account) && (flatName(o.account).includes(flatName(rule.card)) || flatName(rule.card).includes(flatName(o.account))) && /promo|double|daily cash|intro|first.year|match/i.test(`${o.offer} ${o.reward}`));
    if (offer) { rule.end = offer.deadline; rule.endEstimated = /estimat|approx|about|expected/i.test(`${offer.deadlineText} ${offer.notes} ${offer.status} ${offer.offer} ${rule.endText}`); }
  }

  // India is a second, separate set of figures in rupees. A problem in an
  // India tab is reported and that tab skipped; it never stops the US data.
  if ([byKey.inAccounts, byKey.inSpending, byKey.inDeadlines, byKey.inTransfers, byKey.inHoldings, byKey.inTransactions, byKey.inCashFlow].some((v) => Array.isArray(v) && v.length)) {
    const safe = (key) => { try { table(tab(key), byKey[key] ?? [], []); return byKey[key]; } catch (error) { warnings.push(`${error.message} That tab is skipped.`); return []; } };
    const core = readCore(["inAccounts", "inSpending", "inDeadlines", "inTransfers"].map(tab), ["inAccounts", "inSpending", "inDeadlines", "inTransfers"].map(safe), warnings);
    const holdings = readHoldings(byKey.inHoldings, warnings);
    // A source that has holdings but no row in India Accounts still counts,
    // as one investment account worth the sum of its recorded values.
    for (const source of [...new Set(holdings.map((h) => h.source))]) {
      const flat = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
      const mine = holdings.filter((h) => h.source === source);
      const valued = mine.filter((h) => h.value !== null && !h.record);
      // One valuation per account. A balance typed into India Accounts is
      // the total and holdings are its detail; where that balance is blank,
      // the verified holdings values are the total. Never both.
      const listed = core.accounts.filter((a) => a.type === "investment" && [a.name, a.institution].some((n) => flat(n) && (flat(n).includes(flat(source)) || flat(source).includes(flat(n)))));
      if (listed.length) {
        const blank = listed.filter((a) => a.balance === null);
        if (valued.length && blank.length === listed.length) {
          Object.assign(blank[0], { balance: valued.reduce((sum, h) => sum + h.value, 0), derived: true, snapshot: blank[0].snapshot ?? valued.map((h) => h.asOf).filter(Boolean).sort().pop() ?? null });
          if (valued.length < mine.filter((h) => !h.record).length) warnings.push(`India Investments: ${source} has holdings without a value, so its total covers only the valued ones.`);
        }
        continue;
      }
      core.accounts.push({ name: source, institution: source, type: "investment", typeLabel: "Investment", balance: valued.length ? valued.reduce((sum, h) => sum + h.value, 0) : null, limit: null, snapshot: (mine.some((h) => !h.record) ? mine.filter((h) => !h.record) : mine).map((h) => h.asOf).filter(Boolean).sort().pop() ?? null, source: "Holdings", manual: true, number: "", routing: "", ifsc: "", cardRef: "", vault: "", derived: true });
    }
    let inTransactions = [], cashFlow = [];
    try { inTransactions = readActivity(tab("inTransactions"), byKey.inTransactions, warnings) ?? []; } catch (error) { warnings.push(`${error.message} That tab is skipped.`); }
    try { cashFlow = readCashFlow(byKey.inCashFlow, warnings); } catch (error) { warnings.push(`${error.message} That tab is skipped.`); }
    model.india = { ...core, holdings, settings: model.settings, transactions: inTransactions, cashFlow, zolve: [], hasZolveTab: false, benefits: [], hasBenefitsTab: false, offers: [], warnings, currency: "INR" };
  }
  return model;
}

// Case-insensitive Settings lookup. Returns "" when the key is absent.
export function setting(model, ...keys) {
  const wanted = keys.map(norm);
  for (const [key, value] of Object.entries(model.settings)) {
    if (wanted.includes(norm(key))) return value;
  }
  return "";
}
