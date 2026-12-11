// Turns raw Google Sheets values into a validated model. Columns are found by
// header name, so extra or reordered columns never break the app. Nothing here
// invents a value: blank or unreadable cells become null and are reported.

import { toCents } from "./money.mjs";
import { parseDate, parseMonth } from "./dates.mjs";

export class SchemaError extends Error {
  constructor(message) { super(message); this.name = "SchemaError"; }
}

// Which countries the app reads and shows. India is switched off for now:
// its tabs stay in the sheet untouched and are simply not asked for. Set
// india to true to bring the India view and its country switch back.
export const REGIONS = { india: false };

export const TABS = [
  { key: "accounts", name: "Accounts", range: "Accounts!A1:Z1000", required: ["account", "type", "balance usd"] },
  { key: "spending", name: "Spending", range: "Spending!A1:Z2000", required: ["month", "category", "net usd"] },
  { key: "deadlines", name: "Deadlines", range: "Deadlines!A1:Z500", required: ["account", "due date"] },
  { key: "transfers", name: "Transfers", range: "Transfers!A1:Z2000", required: ["date", "description", "amount usd"] },
  { key: "settings", name: "Settings", range: "Settings!A1:B200", required: ["key", "value"] },
  { key: "zolve", name: "Zolve Activity", range: "'Zolve Activity'!A1:Z2000", required: ["date", "merchant", "amount usd"], optional: true },
  { key: "benefits", name: "Card Benefits", range: "'Card Benefits'!A1:Z500", required: ["card", "rate"], optional: true },
  { key: "offers", name: "Account Offers", range: "'Account Offers'!A1:Z500", required: ["account"], optional: true },
  // India: the same columns with INR in place of USD. All optional.
  { key: "inAccounts", name: "India Accounts", range: "'India Accounts'!A1:Z1000", required: ["account", "type", "balance usd"], optional: true, inr: true },
  { key: "inSpending", name: "India Spending", range: "'India Spending'!A1:Z2000", required: ["month", "category", "net usd"], optional: true, inr: true },
  { key: "inDeadlines", name: "India Deadlines", range: "'India Deadlines'!A1:Z500", required: ["account", "due date"], optional: true, inr: true },
  { key: "inTransfers", name: "India Transfers", range: "'India Transfers'!A1:Z2000", required: ["date", "description", "amount usd"], optional: true, inr: true },
  { key: "inHoldings", name: "India Investments", range: "'India Investments'!A1:Z1000", required: [], optional: true, inr: true },
  { key: "inTransactions", name: "India Transactions", range: "'India Transactions'!A1:Z3000", required: ["date", "amount usd"], optional: true, inr: true },
  { key: "inCashFlow", name: "India Cash Flow", range: "'India Cash Flow'!A1:Z1000", required: [], optional: true, inr: true },
  // Every account's individual transactions, in one tab.
  { key: "transactions", name: "US Transactions", range: "'US Transactions'!A1:Z20000", required: ["date", "amount usd"], optional: true },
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
  return { rows, money, date };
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
  if (/refund|credit|reversal/.test(t)) return "refund";
  if (/\bfees?\b|finance charge|interest (charge|expense|paid)/.test(t)) return "purchase";
  if (/transfer|invest|remit/.test(t)) return "transfer";
  if (/deposit|income|salary|interest/.test(t)) return "deposit";
  if (/purchase|debit|charge/.test(t)) return "purchase";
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

function directory(row, tabName, warnings) {
  const number = row.find(/^(account|card|loan) (number|no\.?)|last ?(4|four)/);
  if (text(number).replace(/[^A-Za-z0-9]/g, "").length > 4) warnings.push(`${tabName} row ${row.line}: a full account number is in the sheet. Keep only the last 4 there and the full number in your password manager.`);
  return {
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
    out.spending.push({ month, category: category || "Uncategorized", amount, source: text(row.get("source")) });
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
  for (const row of t.rows) {
    const amount = t.money(row, "amount usd");
    const described = text(row.find(/description|narration|particulars|details|payee/));
    const merchant = text(row.get("merchant")) || described;
    if (!merchant && amount === null) continue;
    const status = norm(row.find(/spending status/));
    let type = activityType(row.get("type"), amount);
    // Amounts may be signed: money out is positive, a credit is negative.
    if (type === "purchase" && amount !== null && amount < 0) type = "refund";
    list.push({
      // A merchant name the sheet has already tidied is used as written.
      named: Boolean(text(row.get("merchant")) && described),
      description: described,
      // Included, Excluded or Review, when the sheet classifies each row.
      status: /^incl/.test(status) ? "included" : /^excl/.test(status) ? "excluded" : /review/.test(status) ? "review" : "",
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
    method: /wallet|apple pay|google pay|contactless phone/.test(pay) ? "wallet" : /card|number|physical|titanium/.test(pay) ? "card" : /any|either|all/.test(pay) ? "any" : "",
    activation: !act ? "" : /not (needed|required)|none|n\/a|automatic/.test(act) ? "none" : /^(activated|active|yes|on|done|enrolled)/.test(act) ? "done" : "required",
    capGroup: text(row.find(/cap group/)),
    // "Extra cashback" caps the bonus itself; "Spending" caps the purchases.
    capUnit: ((v) => (/reward|cash|bonus|earn/.test(v) ? "reward" : /spend|purchase/.test(v) ? "spend" : ""))(norm(row.find(/cap (type|unit|basis|applies)/))),
    capRemaining: left === "" ? null : toCents(left),
    verified: !sure ? null : /^(yes|y|true|verified|confirmed)/.test(sure),
  };
}

// `byKey` maps a TABS key to its raw values array (header row first).
export function decode(byKey) {
  const warnings = [];
  const model = { accounts: [], spending: [], deadlines: [], transfers: [], settings: {}, transactions: [], cashFlow: [], zolve: [], hasZolveTab: false, benefits: [], hasBenefitsTab: false, offers: [], warnings, currency: "USD", holdings: [], india: null };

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
    model.transactions = unified.filter((r) => { const k = r.id.toLowerCase(); if (!k) return true; if (seen.has(k)) { warnings.push(`US Transactions lists transaction ${r.id} twice. It is counted once.`); return false; } seen.add(k); return true; });
  }
  t = table(TABS[6], byKey.benefits, warnings);
  if (t) {
    model.hasBenefitsTab = true;
    for (const row of t.rows) {
      const card = text(row.get("card"));
      if (!card) continue;
      const unit = text(row.get("unit"));
      const rawRate = row.get("rate");
      let rate = text(rawRate) === "" ? null : Number(String(rawRate).replace(/[^0-9.]/g, ""));
      if (rate !== null && !Number.isFinite(rate)) { rate = null; warnings.push(`Card Benefits row ${row.line}: rate is not a number, shown as not recorded.`); }
      // A cell formatted as a percentage arrives as a fraction (0.05 for 5%).
      if (rate !== null && typeof rawRate === "number" && rate > 0 && rate < 1 && !/point|mile|x|×/i.test(unit)) rate = Math.round(rate * 10000) / 100;
      const endRaw = text(row.find(/^end|duration|expir/));
      const end = endRaw ? parseDate(row.find(/^end|duration|expir/)) : null;
      model.benefits.push({
        card,
        category: text(row.find(/benefit|category/)),
        rate, unit,
        start: text(row.get("start")) ? parseDate(row.get("start")) : null,
        end, endText: end ? "" : endRaw,
        cap: text(row.get("cap")),
        notes: text(row.find(/condition|note/)),
        status: text(row.get("status")),
        source: text(row.find(/source/)),
        checked: text(row.get("checked")),
        ...ruleFields(row),
      });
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

  // A promotional rate with no end date of its own takes the date recorded
  // for that card's promotion in Account Offers, and says when it is an estimate.
  linkAccounts(model.accounts, model.offers, "account", "Account Offers", [], false);
  for (const rule of model.benefits) {
    if (rule.end || !/promo|double|intro|first.year|bonus|limited/i.test(`${rule.category} ${rule.notes} ${rule.status} ${rule.endText}`)) continue;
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
