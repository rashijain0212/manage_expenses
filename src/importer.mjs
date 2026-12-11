// Review-only import helper for pasted card activity or CSV. It parses,
// normalizes, classifies and flags possible duplicates. It never writes to the
// sheet and never drops a row on its own: the user reviews, then copies rows.

import { toCents } from "./money.mjs";
import { parseDate } from "./dates.mjs";

const CATEGORY_RULES = [
  [/cybrid|crobo/i, { category: "International transfer", type: "transfer" }],
  [/international\s*trai/i, { category: "Health & Wellness", type: "purchase" }],
  [/claude|anthropic|openai|chatgpt|cursor|github|notion|figma/i, { category: "Software & AI", type: "purchase" }],
  [/payment\s*(received|thank)|autopay|card\s*repayment/i, { category: "Card payment", type: "payment" }],
  [/whole\s*foods|trader\s*joe|costco|kroger|aldi|safeway|patel|grocery/i, { category: "Groceries", type: "purchase" }],
  [/uber\s*eats|doordash|grubhub|restaurant|cafe|coffee|starbucks|pizza/i, { category: "Dining", type: "purchase" }],
  [/amazon|target|walmart|best\s*buy/i, { category: "Shopping", type: "purchase" }],
  [/zomato|swiggy|eatclub|dominos/i, { category: "Dining", type: "purchase" }],
  [/bigbasket|blinkit|zepto|dmart|instamart|jiomart/i, { category: "Groceries", type: "purchase" }],
  [/irctc|\bola\b|rapido|metro|redbus|makemytrip|indigo|air india/i, { category: "Travel", type: "purchase" }],
  [/electricity|bescom|recharge|airtel|\bjio\b|vodafone|\bvi\b|broadband|\bgas\b|water bill/i, { category: "Utilities", type: "purchase" }],
  [/\bemi\b|loan (repay|instal)/i, { category: "Loan payment", type: "payment" }],
  [/\bsalary\b|payroll/i, { category: "Income", type: "deposit" }],
  [/\bsip\b|mutual fund|zerodha|groww|gullak|\bnps\b|\bppf\b/i, { category: "Investment", type: "transfer" }],
  [/\binterest (paid|credit)/i, { category: "Interest", type: "deposit" }],
  [/\bfee\b|charges?\b/i, { category: "Fees", type: "purchase" }],
];

export function normalizeMerchant(raw) {
  return String(raw ?? "")
    .replace(/\s+/g, " ")
    .replace(/^(sq|tst|pp|paypal|sp)\s*\*\s*/i, "")
    .replace(/\s*#\s*\d+.*$/, "")
    .replace(/\s+\d{3}-\d{3}-\d{4}.*$/, "")
    .trim();
}

export function classify(merchant, amount, givenType = "") {
  const t = String(givenType).toLowerCase();
  if (t === "deposit") { const known = CATEGORY_RULES.find(([pattern, result]) => result.type === "deposit" && pattern.test(merchant)); return { category: known ? known[1].category : "Money in", type: "deposit", confident: Boolean(known) }; }
  // What the statement says a row is comes first. The store only decides
  // the category, so a refund from a known store stays a refund.
  const known = CATEGORY_RULES.find(([pattern]) => pattern.test(merchant))?.[1] ?? null;
  if (/payment|repay/.test(t)) return { category: known?.type === "payment" ? known.category : "Card payment", type: "payment", confident: true };
  if (/transfer/.test(t)) return { category: known?.type === "transfer" ? known.category : "Transfer", type: "transfer", confident: true };
  const moneyBack = /refund|credit|reversal|return|cashback/.test(t) || (amount !== null && amount < 0);
  if (known && known.type !== "purchase") return { ...known, confident: true };
  if (moneyBack) return { category: known?.category ?? "", type: "refund", confident: Boolean(known) };
  if (known) return { ...known, confident: true };
  return { category: "", type: "purchase", confident: false };
}

function splitCsvLine(line, delimiter) {
  const cells = [];
  let cell = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(cell); cell = ""; }
    else cell += ch;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

const DATE_AT_START = /^((?:\d{4}-\d{1,2}-\d{1,2})|(?:\d{1,2}\/\d{1,2}\/\d{4})|(?:[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}))\s+(.*)$/;
const AMOUNT_AT_END = /^(.*?)\s+(\(?[-+]?\$?\s?[\d,]*\.?\d+\)?)$/;

// Indian statements write the day first (31/12/26, 31-Dec-2026, 31 Dec 2026).
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null);
export function statementDate(raw, dayFirst) {
  const text = String(raw ?? "").trim();
  let m = text.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-,]+(\d{2,4})$/);
  if (m) return iso(+m[3], MON.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  m = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (m) return dayFirst || +m[1] > 12 ? iso(+m[3], +m[2], +m[1]) : iso(+m[3], +m[1], +m[2]);
  return parseDate(raw);
}

// Returns { rows, errors }. Each row: { line, date, merchant, amount, category, type, needsReview }.
export function parseImport(input, { dayFirst = false, card = false, flip = null } = {}) {
  const rows = [], errors = [], parsed = [];
  const lines = String(input ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { rows, errors: ["Nothing to import. Paste transactions or CSV rows first."] };
  // Commas separate columns when the first line has three or more cells and
  // starts with a date or a Date heading. "Dec 3, 2026 Store 21.50" does not.
  const firstCells = splitCsvLine(lines[0], ",");
  const commas = firstCells.length >= 3 && (/date/i.test(firstCells[0]) || statementDate(firstCells[0], dayFirst) !== null || firstCells.some((c) => /\bdate\b/i.test(c)));
  const delimiter = lines[0].includes("\t") ? "\t" : commas ? "," : null;

  let columns = null, start = 0;
  if (delimiter) {
    const head = splitCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
    // Names are tried in order, so Description wins over Details or Name.
    const find = (...names) => { for (const n of names) { const i = head.findIndex((h) => h.includes(n)); if (i >= 0) return i; } return -1; };
    // A bank statement may give one amount, or separate money-out and money-in columns.
    const out = find("withdrawal", "debit", "paid out", "money out"), into = find("deposit", "credit", "paid in", "money in");
    if (find("date") >= 0 && (find("amount") >= 0 || out >= 0 || into >= 0)) {
      columns = { date: find("date"), merchant: find("description", "merchant", "narration", "particulars", "details", "remarks", "name"), amount: find("amount"), out, into, type: find("type"), category: find("category"), ref: find("transaction id", "reference", "ref no", "confirmation") };
      start = 1;
      if (columns.merchant < 0) return { rows, errors: ["The header needs a Description, Narration or Merchant column."] };
    }
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    let rawDate, rawMerchant, rawAmount, rawType = "", rawCategory = "", rawRef = "", split = false;
    if (delimiter) {
      const cells = splitCsvLine(line, delimiter);
      if (columns) {
        rawDate = cells[columns.date]; rawMerchant = cells[columns.merchant]; rawAmount = columns.amount >= 0 ? cells[columns.amount] : "";
        rawType = columns.type >= 0 ? cells[columns.type] ?? "" : "";
        const paid = columns.out >= 0 ? cells[columns.out] ?? "" : "", got = columns.into >= 0 ? cells[columns.into] ?? "" : "";
        if (columns.amount < 0 || !String(rawAmount).trim()) {
          if (toCents(paid)) { rawAmount = paid; split = true; }
          // Money in on a card is a refund or a repayment, never income.
          else if (toCents(got)) { rawAmount = got; rawType = rawType || (card ? "refund" : "deposit"); split = true; }
          else continue; // a line with no money on it (opening balance, page total)
        }
        rawCategory = columns.category >= 0 ? cells[columns.category] ?? "" : "";
        rawRef = columns.ref >= 0 ? cells[columns.ref] ?? "" : "";
      } else {
        [rawDate, rawMerchant, rawAmount, rawType = ""] = cells;
      }
    } else {
      const withDate = line.match(DATE_AT_START);
      const withAmount = withDate && withDate[2].match(AMOUNT_AT_END);
      if (!withAmount) { errors.push(`Line ${i + 1}: expected "date merchant amount", got "${line.slice(0, 60)}".`); continue; }
      rawDate = withDate[1]; rawMerchant = withAmount[1]; rawAmount = withAmount[2];
    }
    const date = statementDate(rawDate, dayFirst);
    const amount = toCents(rawAmount);
    const merchant = normalizeMerchant(rawMerchant);
    if (!date) { errors.push(`Line ${i + 1}: "${rawDate ?? ""}" is not a readable date.`); continue; }
    if (amount === null) { errors.push(`Line ${i + 1}: "${rawAmount ?? ""}" is not an amount.`); continue; }
    if (!merchant) { errors.push(`Line ${i + 1}: merchant is empty.`); continue; }
    parsed.push({ line: i + 1, date, merchant, rawMerchant, amount, rawType, rawCategory, rawRef, split });
  }
  // Some card exports write purchases as negative numbers. When most plain
  // lines (not payments, refunds or deposits by their own wording) are
  // negative, the whole statement is read that way. `flip` overrides it.
  const plain = parsed.filter((p) => !p.split && !MONEY_IN_WORDS.test(`${p.rawType} ${p.rawCategory} ${p.merchant}`));
  const negative = plain.filter((p) => p.amount < 0).length;
  const detected = plain.length >= 3 && negative * 2 > plain.length;
  const flipped = flip ?? detected;
  // A reference identifies a line only when it is long enough to be one
  // and no other line of this statement carries it.
  const refCount = new Map();
  for (const p of parsed) { const r = cleanRef(p.rawRef); if (r) refCount.set(r, (refCount.get(r) ?? 0) + 1); }
  for (const p of parsed) {
    const amount = flipped && !p.split ? -p.amount : p.amount;
    // A statement's own category says when a line is not spending at all.
    const fromCategory = /payment|repay/i.test(p.rawCategory) ? "payment" : /transfer/i.test(p.rawCategory) ? "transfer" : /income|salary|payroll|paycheck|deposit|interest earned/i.test(p.rawCategory) ? "deposit" : "";
    const statedType = /payment|repay|transfer|deposit|refund|return|reversal/i.test(p.rawType) ? p.rawType : fromCategory || p.rawType;
    const guess = classify(p.merchant, amount, statedType);
    const ref = cleanRef(p.rawRef);
    rows.push({
      line: p.line, date: p.date, merchant: p.merchant, original: String(p.rawMerchant ?? "").trim(),
      amount: Math.abs(amount),
      // The amount as the statement wrote it, sign included (after the
      // statement's sign convention is applied).
      raw: amount, ref: ref && refCount.get(ref) === 1 ? ref : "", statedType: String(p.rawType).trim(),
      category: fromCategory && guess.type !== "purchase" && guess.type !== "refund" ? guess.category : p.rawCategory || guess.category,
      type: guess.type,
      needsReview: !p.rawCategory && !guess.confident,
    });
  }
  return { rows, errors, flipped, signUnclear: flip === null && plain.length >= 4 && negative > 0 && negative < plain.length && Math.min(negative, plain.length - negative) * 4 >= plain.length };
}

const MONEY_IN_WORDS = /payment|repay|autopay|refund|return|reversal|credit|deposit|salary|payroll|interest|cashback|transfer/i;
const cleanRef = (v) => { const r = String(v ?? "").replace(/[^A-Za-z0-9]+/g, ""); return r.length >= 6 ? r : ""; };

const flatText = (v) => normalizeMerchant(v).toLowerCase().replace(/[^a-z0-9]/g, "");
// A statement line is compared by its own wording. A ledger row keeps that
// wording in Description and a tidied name in Merchant, so either may match.
const texts = (row) => [...new Set([row.original, row.description, row.merchant].filter(Boolean).map(flatText))];
const key = (row, t = texts(row)[0] ?? "") => `${row.date}|${Math.abs(row.amount ?? 0)}|${t}`;
const looseKey = (row) => `${row.date}|${Math.abs(row.amount ?? 0)}`;

// Flags rows as "duplicate" (same date, amount and wording), "possible"
// (same date and amount) or "new". Flagging only: the caller decides.
// A row is a duplicate only as often as it is already in the sheet. Two
// real purchases of the same amount at the same store on one day stay two:
// the second is flagged only if the sheet already holds two. A transaction
// ID, when both sides have one, decides on its own. With `account`, only
// that account's rows in the sheet are compared.
export function flagDuplicates(rows, existing, account = null) {
  const count = (map, k) => map.set(k, (map.get(k) ?? 0) + 1);
  const exact = new Map(), loose = new Map(), ids = new Set();
  const full = (row) => `${key(row)}|${row.type ?? ""}`;
  const same = (row) => !account || !row.account || row.account === account.name || (account.id && String(row.accountId ?? "").toLowerCase() === account.id.toLowerCase());
  for (const row of existing.filter(same)) {
    for (const id of [row.ref, row.id]) if (id) ids.add(String(id).toLowerCase());
    if (row.date) { for (const t of texts(row)) count(exact, key(row, t)); count(loose, looseKey(row)); }
  }
  const seen = new Map(), totals = new Map();
  for (const row of rows) count(totals, full(row));
  const used = new Map(), usedByLoose = new Map(), usedLoose = new Map();
  // First the certain matches: by transaction ID, then by date, amount and
  // wording, each only as often as the sheet holds that line.
  const out = rows.map((row) => {
    // The n-th identical line of one statement, so its ID stays the same
    // each time that statement is imported.
    count(seen, full(row));
    const id = importId(row, account, seen.get(full(row)));
    const k = key(row), l = looseKey(row);
    let duplicate = "new";
    if ((row.ref && ids.has(String(row.ref).toLowerCase())) || ids.has(id.toLowerCase())) duplicate = "duplicate";
    else if ((used.get(k) ?? 0) < (exact.get(k) ?? 0)) duplicate = "duplicate";
    if (duplicate === "duplicate") { count(used, k); count(usedByLoose, l); }
    return { ...row, id, duplicate, repeat: duplicate === "duplicate" ? false : totals.get(full(row)) > 1 };
  });
  // Then the doubtful ones: same date and amount as a sheet row that no
  // certain match above has already accounted for.
  for (const row of out) {
    if (row.duplicate !== "new") continue;
    const l = looseKey(row);
    if ((usedLoose.get(l) ?? 0) < (loose.get(l) ?? 0) - (usedByLoose.get(l) ?? 0)) { row.duplicate = "possible"; count(usedLoose, l); }
  }
  return out;
}

// A short, stable fingerprint of some text (FNV-1a). Not a secret.
function hash(value) {
  let h = 0x811c9dc5;
  for (const ch of String(value)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).padStart(7, "0");
}

// The same statement line always gets the same ID: the statement's own
// reference when it has one, otherwise the account, date, amount, wording
// and its position among identical lines.
export function importId(row, account, nth = 1) {
  const who = String(account?.id || account?.name || "account").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (cleanRef(row.ref)) return `IMP-${who}-${cleanRef(row.ref)}`;
  return `IMP-${who}-${row.date.replace(/-/g, "")}-${hash(`${row.raw ?? row.amount}|${flatText(row.original || row.merchant)}`)}-${nth}`;
}

export function summarize(rows) {
  const count = (fn) => rows.filter(fn).length;
  const sum = (type) => rows.filter((r) => r.type === type && r.duplicate === "new").reduce((t, r) => t + r.amount, 0);
  return {
    total: rows.length,
    fresh: count((r) => r.duplicate === "new"),
    duplicates: count((r) => r.duplicate === "duplicate"),
    possible: count((r) => r.duplicate === "possible"),
    needsReview: count((r) => r.needsReview),
    purchases: sum("purchase"), refunds: sum("refund"), payments: sum("payment"),
  };
}

// Text that a spreadsheet would run as a formula is pasted as plain text.
// Statement descriptions are not trusted input.
export const safeCell = (value) => { const s = String(value ?? "").replace(/[\t\r\n]+/g, " "); return /^["\s]*[=+\-@]/.test(s) && !/^-?\d[\d,]*(\.\d+)?$/.test(s) ? `'${s}` : s; };

// The US Transactions tab, column for column.
export const LEDGER_HEADER = ["Date", "Description", "Amount USD", "Category", "Type", "Account", "Source", "Account ID", "Transaction ID", "Merchant", "Subcategory", "Spending status", "Original category", "Category confidence", "Transfer reference", "Currency", "Review note"];
const LEDGER_TYPE = { purchase: "Purchase", refund: "Refund", payment: "Card repayment", transfer: "Transfer", deposit: "Income" };

// What the ledger should hold for an imported row. Money out is positive
// and money in is negative, as in the rest of the tab. Anything not clearly
// classified is marked Review, so it is listed but never counted.
export function ledgerRow(row, account) {
  const card = account?.type === "credit";
  const fee = row.type === "purchase" && /\bfees?\b|interest charge|finance charge/i.test(`${row.category} ${row.statedType ?? ""}`);
  const out = row.type === "purchase" || (row.type === "payment" && !card) || (row.type === "transfer" && !((row.raw ?? 1) < 0));
  const reasons = [];
  if (row.needsReview || (!row.category && (row.type === "purchase" || row.type === "refund"))) reasons.push("Category not recognised");
  if (row.duplicate === "possible") reasons.push("Same date and amount as a row already in the sheet");
  const status = reasons.length ? "Review" : row.type === "purchase" || row.type === "refund" ? "Included" : "Excluded";
  return [
    row.date, row.original || row.merchant, ((out ? 1 : -1) * Math.abs(row.amount) / 100).toFixed(2), row.category, fee ? "Fee" : LEDGER_TYPE[row.type] ?? "Purchase",
    account?.name ?? "", "MoneySpace import", account?.id ?? "", row.id ?? importId(row, account), row.merchant, "", status,
    row.category, row.needsReview || !row.category ? "Low" : "Rule match", "", "USD", reasons.join("; "),
  ];
}

// Tab-separated rows in the US Transactions column order, ready to paste.
export const toLedgerRows = (rows, account) => rows.map((r) => ledgerRow(r, account).map(safeCell).join("\t")).join("\n");

// The same rows as a CSV file, for keeping or checking outside the sheet.
const csvCell = (value) => { const s = safeCell(value); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (header, rows) => [header, ...rows].map((cells) => cells.map(csvCell).join(",")).join("\r\n");

// ---- Investment holdings ----------------------------------------------------
// A holdings export (a Zerodha Console CSV, or any sheet with a name and a
// quantity per line) becomes rows for the India Investments tab.

export const HOLDINGS_HEADER = ["Source", "Type", "Name", "ISIN", "Quantity", "Average price INR", "Invested INR", "Last price INR", "Current value INR", "Profit/loss INR", "As of"];

const holdingColumns = (head) => {
  const find = (...patterns) => head.findIndex((h) => patterns.some((p) => p.test(h)));
  return {
    name: find(/^(symbol|instrument|tradingsymbol|scrip|scheme|fund|security|name|asset)/), isin: find(/isin/), type: find(/^(type|asset class|sector)$/),
    quantity: find(/^(quantity available|quantity|qty|units|grams)/), average: find(/average|avg|buy price|purchase price|nav at/), invested: find(/invested|cost value|buy value/),
    last: [find(/previous closing|closing price|ltp|last price|current price|current nav|^nav$/), find(/^(?!.*(average|avg|buy|purchase)).*price$/)].find((i) => i >= 0) ?? -1, value: find(/current value|market value|present value|cur\.? val/), gain: find(/unreali[sz]ed p&?l$|p&l$|profit|gain/), date: find(/date/),
  };
};

export function looksLikeHoldings(input) {
  const first = String(input ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  const delimiter = first.includes("\t") ? "\t" : ",";
  const c = holdingColumns(splitCsvLine(first, delimiter).map((h) => h.toLowerCase()));
  return c.name >= 0 && c.quantity >= 0 && c.date < 0;
}

export function parseHoldings(input, { source = "", asOf = "" } = {}) {
  const errors = [];
  const lines = String(input ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const delimiter = (lines[0] ?? "").includes("\t") ? "\t" : ",";
  const c = holdingColumns(splitCsvLine(lines[0] ?? "", delimiter).map((h) => h.toLowerCase()));
  if (c.name < 0 || c.quantity < 0) return { rows: [], errors: ["The first line needs a name (Symbol, Scheme or Name) and a Quantity or Units column."] };
  const number = (cells, index) => { if (index < 0) return null; const n = Number(String(cells[index] ?? "").replace(/[₹,\s]|rs\.?/gi, "")); return String(cells[index] ?? "").trim() !== "" && Number.isFinite(n) ? n : null; };
  const merged = new Map();
  lines.slice(1).forEach((line, i) => {
    const cells = splitCsvLine(line, delimiter);
    const name = (cells[c.name] ?? "").trim(), quantity = number(cells, c.quantity);
    if (!name || /^total/i.test(name)) return;
    if (quantity === null) { errors.push(`Line ${i + 2}: quantity for "${name}" is not a number.`); return; }
    if (quantity === 0) return;
    const average = number(cells, c.average), last = number(cells, c.last);
    const invested = number(cells, c.invested) ?? (average !== null ? average * quantity : null);
    const value = number(cells, c.value) ?? (last !== null ? last * quantity : null);
    const isin = c.isin >= 0 ? (cells[c.isin] ?? "").trim() : "";
    const key = (isin || name).toLowerCase();
    const e = merged.get(key) ?? { name, isin, type: c.type >= 0 ? (cells[c.type] ?? "").trim() : "", quantity: 0, invested: null, value: null, last };
    // The same security on two lines is one holding.
    e.quantity += quantity;
    if (invested !== null) e.invested = (e.invested ?? 0) + invested;
    if (value !== null) e.value = (e.value ?? 0) + value;
    e.last = last ?? e.last;
    merged.set(key, e);
  });
  const r2 = (n) => (n === null ? "" : (Math.round(n * 100) / 100).toFixed(2));
  const rows = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)).map((e) => ({
    ...e, source, asOf, average: e.invested !== null && e.quantity ? e.invested / e.quantity : null, gain: e.invested !== null && e.value !== null ? e.value - e.invested : null,
  }));
  return { rows, errors, cells: (e) => [e.source, e.type, e.name, e.isin, String(Math.round(e.quantity * 10000) / 10000), r2(e.average), r2(e.invested), r2(e.last), r2(e.value), r2(e.gain), e.asOf] };
}

export function holdingsToSheetRows(result) {
  return result.rows.map((e) => result.cells(e).map(safeCell).join("\t")).join("\n");
}
