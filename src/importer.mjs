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
export function parseImport(input, { dayFirst = false } = {}) {
  const rows = [], errors = [];
  const lines = String(input ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { rows, errors: ["Nothing to import. Paste transactions or CSV rows first."] };
  const delimiter = lines[0].includes("\t") ? "\t" : lines[0].includes(",") && !DATE_AT_START.test(lines[0].replace(/,/g, "")) ? "," : null;

  let columns = null, start = 0;
  if (delimiter) {
    const head = splitCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
    const find = (...names) => head.findIndex((h) => names.some((n) => h.includes(n)));
    // A bank statement may give one amount, or separate money-out and money-in columns.
    const out = find("withdrawal", "debit", "paid out", "money out"), into = find("deposit", "credit", "paid in", "money in");
    if (find("date") >= 0 && (find("amount") >= 0 || out >= 0 || into >= 0)) {
      columns = { date: find("date"), merchant: find("merchant", "description", "narration", "particulars", "details", "remarks", "name"), amount: find("amount"), out, into, type: find("type"), category: find("category") };
      start = 1;
      if (columns.merchant < 0) return { rows, errors: ["The header needs a Description, Narration or Merchant column."] };
    }
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    let rawDate, rawMerchant, rawAmount, rawType = "", rawCategory = "";
    if (delimiter) {
      const cells = splitCsvLine(line, delimiter);
      if (columns) {
        rawDate = cells[columns.date]; rawMerchant = cells[columns.merchant]; rawAmount = columns.amount >= 0 ? cells[columns.amount] : "";
        rawType = columns.type >= 0 ? cells[columns.type] ?? "" : "";
        const paid = columns.out >= 0 ? cells[columns.out] ?? "" : "", got = columns.into >= 0 ? cells[columns.into] ?? "" : "";
        if (columns.amount < 0 || !String(rawAmount).trim()) {
          if (toCents(paid)) rawAmount = paid;
          else if (toCents(got)) { rawAmount = got; rawType = rawType || "deposit"; }
          else continue; // a line with no money on it (opening balance, page total)
        }
        rawCategory = columns.category >= 0 ? cells[columns.category] ?? "" : "";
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
    const guess = classify(merchant, amount, rawType);
    rows.push({
      line: i + 1, date, merchant, original: String(rawMerchant ?? "").trim(),
      amount: Math.abs(amount),
      category: rawCategory || guess.category,
      type: guess.type,
      needsReview: !rawCategory && !guess.confident,
    });
  }
  return { rows, errors };
}

const key = (row) => `${row.date}|${Math.abs(row.amount ?? 0)}|${normalizeMerchant(row.merchant).toLowerCase().replace(/[^a-z0-9]/g, "")}`;
const looseKey = (row) => `${row.date}|${Math.abs(row.amount ?? 0)}`;

// Flags rows as "duplicate" (same date, amount and merchant), "possible"
// (same date and amount) or "new". Flagging only: the caller decides.
// A row is a duplicate only as often as it is already in the sheet. Two
// real purchases of the same amount at the same store on one day stay two:
// the second is flagged only if the sheet already holds two. A statement's
// own transaction ID, when both sides have one, decides on its own.
export function flagDuplicates(rows, existing) {
  const count = (map, k) => map.set(k, (map.get(k) ?? 0) + 1);
  const exact = new Map(), loose = new Map(), ids = new Set();
  const full = (row) => `${key(row)}|${row.type ?? ""}|${String(row.account ?? "").toLowerCase()}`;
  for (const row of existing) {
    if (row.ref) ids.add(String(row.ref).toLowerCase());
    if (row.date) { count(exact, key(row)); count(loose, looseKey(row)); }
  }
  const used = new Map(), usedLoose = new Map();
  return rows.map((row) => {
    if (row.ref && ids.size) return { ...row, duplicate: ids.has(String(row.ref).toLowerCase()) ? "duplicate" : "new" };
    const k = key(row), l = looseKey(row);
    let duplicate = "new";
    if ((used.get(k) ?? 0) < (exact.get(k) ?? 0)) { duplicate = "duplicate"; count(used, k); }
    else if ((usedLoose.get(l) ?? 0) < (loose.get(l) ?? 0) - (used.get(k) ?? 0)) { duplicate = "possible"; count(usedLoose, l); }
    return { ...row, duplicate, repeat: rows.filter((r) => full(r) === full(row)).length > 1 };
  });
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

// Tab-separated rows in the Zolve Activity column order, ready to paste.
// Text that a spreadsheet would run as a formula is pasted as plain text.
// Statement descriptions are not trusted input.
export const safeCell = (value) => { const s = String(value ?? "").replace(/[\t\r\n]+/g, " "); return /^[=+\-@]/.test(s) && !/^-?\d[\d,]*(\.\d+)?$/.test(s) ? `'${s}` : s; };

export function toSheetRows(rows, source = "Manual import") {
  const label = { purchase: "Purchase", refund: "Refund", payment: "Payment", transfer: "Transfer", deposit: "Deposit" };
  return rows.map((r) => [r.date, "", r.merchant, (r.amount / 100).toFixed(2), r.category, label[r.type] ?? "Purchase", source, ""].map(safeCell).join("\t")).join("\n");
}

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
