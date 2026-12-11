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
  [/\bfee\b/i, { category: "Fees", type: "purchase" }],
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
  for (const [pattern, result] of CATEGORY_RULES) {
    if (pattern.test(merchant)) return { ...result, confident: true };
  }
  if (/payment|repay/.test(t)) return { category: "Card payment", type: "payment", confident: true };
  if (/refund|credit|reversal/.test(t) || (amount !== null && amount < 0)) return { category: "", type: "refund", confident: false };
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

// Returns { rows, errors }. Each row: { line, date, merchant, amount, category, type, needsReview }.
export function parseImport(input) {
  const rows = [], errors = [];
  const lines = String(input ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { rows, errors: ["Nothing to import. Paste transactions or CSV rows first."] };
  const delimiter = lines[0].includes("\t") ? "\t" : lines[0].includes(",") && !DATE_AT_START.test(lines[0].replace(/,/g, "")) ? "," : null;

  let columns = null, start = 0;
  if (delimiter) {
    const head = splitCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
    const find = (...names) => head.findIndex((h) => names.some((n) => h.includes(n)));
    if (find("date") >= 0 && find("amount") >= 0) {
      columns = { date: find("date"), merchant: find("merchant", "description", "name"), amount: find("amount"), type: find("type"), category: find("category") };
      start = 1;
      if (columns.merchant < 0) return { rows, errors: ["The header needs a Merchant or Description column."] };
    }
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    let rawDate, rawMerchant, rawAmount, rawType = "", rawCategory = "";
    if (delimiter) {
      const cells = splitCsvLine(line, delimiter);
      if (columns) {
        rawDate = cells[columns.date]; rawMerchant = cells[columns.merchant]; rawAmount = cells[columns.amount];
        rawType = columns.type >= 0 ? cells[columns.type] ?? "" : "";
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
    const date = parseDate(rawDate);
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
export function flagDuplicates(rows, existing) {
  const exact = new Set(), loose = new Set();
  for (const row of existing) { if (row.date) { exact.add(key(row)); loose.add(looseKey(row)); } }
  return rows.map((row) => {
    let duplicate = "new";
    if (exact.has(key(row))) duplicate = "duplicate";
    else if (loose.has(looseKey(row))) duplicate = "possible";
    exact.add(key(row)); loose.add(looseKey(row));
    return { ...row, duplicate };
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
export function toSheetRows(rows, source = "Manual import") {
  const label = { purchase: "Purchase", refund: "Refund", payment: "Payment", transfer: "Transfer" };
  return rows.map((r) => [r.date, "", r.merchant, (r.amount / 100).toFixed(2), r.category, label[r.type] ?? "Purchase", source, ""].join("\t")).join("\n");
}
