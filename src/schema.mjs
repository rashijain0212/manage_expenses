// Turns raw Google Sheets values into a validated model. Columns are found by
// header name, so extra or reordered columns never break the app. Nothing here
// invents a value: blank or unreadable cells become null and are reported.

import { toCents } from "./money.mjs";
import { parseDate, parseMonth } from "./dates.mjs";

export class SchemaError extends Error {
  constructor(message) { super(message); this.name = "SchemaError"; }
}

export const TABS = [
  { key: "accounts", name: "Accounts", range: "Accounts!A1:Z1000", required: ["account", "type", "balance usd"] },
  { key: "spending", name: "Spending", range: "Spending!A1:Z2000", required: ["month", "category", "net usd"] },
  { key: "deadlines", name: "Deadlines", range: "Deadlines!A1:Z500", required: ["account", "due date"] },
  { key: "transfers", name: "Transfers", range: "Transfers!A1:Z2000", required: ["date", "description", "amount usd"] },
  { key: "settings", name: "Settings", range: "Settings!A1:B200", required: ["key", "value"] },
  { key: "zolve", name: "Zolve Activity", range: "'Zolve Activity'!A1:Z2000", required: ["date", "merchant", "amount usd"], optional: true },
  { key: "benefits", name: "Card Benefits", range: "'Card Benefits'!A1:Z500", required: ["card", "rate"], optional: true },
  { key: "offers", name: "Account Offers", range: "'Account Offers'!A1:Z500", required: ["account"], optional: true },
];

const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const text = (v) => String(v ?? "").trim();

function table(tab, values, warnings) {
  if (!Array.isArray(values) || values.length === 0) {
    if (tab.optional) return null;
    throw new SchemaError(`The "${tab.name}" tab is empty or missing its header row.`);
  }
  const header = values[0].map(norm);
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
  if (/credit|card/.test(t)) return "credit";
  if (/invest|retire|ira|401|hsa|broker/.test(t)) return "investment";
  if (/bank|check|saving|cash/.test(t)) return "bank";
  return "other";
}

export function activityType(raw, cents) {
  const t = norm(raw);
  if (/payment|repay/.test(t)) return "payment";
  if (/refund|credit|reversal/.test(t)) return "refund";
  if (/purchase|debit|charge/.test(t)) return "purchase";
  if (t === "" && cents !== null) return cents < 0 ? "refund" : "purchase";
  return "other";
}

// `byKey` maps a TABS key to its raw values array (header row first).
export function decode(byKey) {
  const warnings = [];
  const model = { accounts: [], spending: [], deadlines: [], transfers: [], settings: {}, zolve: [], hasZolveTab: false, benefits: [], hasBenefitsTab: false, offers: [], warnings };

  let t = table(TABS[0], byKey.accounts, warnings);
  for (const row of t.rows) {
    const name = text(row.get("account"));
    if (!name) continue;
    const type = accountType(row.get("type"));
    if (type === "other") warnings.push(`Accounts row ${row.line}: type "${text(row.get("type"))}" is not Bank, Investment or Credit, so it is left out of totals.`);
    const source = text(row.get("source"));
    model.accounts.push({
      name,
      institution: text(row.get("institution")) || name,
      type,
      typeLabel: text(row.get("type")),
      balance: t.money(row, "balance usd"),
      limit: type === "credit" ? t.money(row, "credit limit usd") : null,
      snapshot: t.date(row, "snapshot"),
      source,
      manual: /manual|statement|pasted/i.test(source),
    });
  }

  t = table(TABS[1], byKey.spending, warnings);
  for (const row of t.rows) {
    const month = parseMonth(row.get("month"));
    const category = text(row.get("category"));
    if (!month) { warnings.push(`Spending row ${row.line}: month is not readable, row skipped.`); continue; }
    const amount = t.money(row, "net usd");
    if (amount === null) { warnings.push(`Spending row ${row.line}: amount is missing, row skipped.`); continue; }
    model.spending.push({ month, category: category || "Uncategorized", amount, source: text(row.get("source")) });
  }

  t = table(TABS[2], byKey.deadlines, warnings);
  for (const row of t.rows) {
    const account = text(row.get("account"));
    if (!account) continue;
    model.deadlines.push({
      account,
      due: t.date(row, "due date"),
      statement: t.money(row, "statement usd"),
      minimum: t.money(row, "minimum usd"),
      status: text(row.get("status")),
      notes: text(row.get("notes")),
      payBy: t.date(row, "pay/check by"),
    });
  }

  t = table(TABS[3], byKey.transfers, warnings);
  for (const row of t.rows) {
    model.transfers.push({
      date: t.date(row, "date"),
      description: text(row.get("description")),
      amount: t.money(row, "amount usd"),
      type: text(row.get("type")),
    });
  }

  t = table(TABS[4], byKey.settings, warnings);
  for (const row of t.rows) {
    const key = text(row.get("key"));
    if (key) model.settings[key] = text(row.get("value"));
  }

  t = table(TABS[5], byKey.zolve, warnings);
  if (t) {
    model.hasZolveTab = true;
    for (const row of t.rows) {
      const amount = t.money(row, "amount usd");
      model.zolve.push({
        date: t.date(row, "date"),
        time: text(row.get("time")),
        merchant: text(row.get("merchant")),
        amount,
        category: text(row.get("category")),
        type: activityType(row.get("type"), amount),
        source: text(row.get("source")),
        coverage: text(row.get("coverage")),
      });
    }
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
