// Card reward rules read from the sheet's "Card Benefits" tab, and a small
// recommender on top of them. No reward rate lives in this file: every rule
// comes from the sheet. Unknown stays unknown, expired rules are never used,
// and credit health is weighed before any reward.

import { cards as buildCards, sameAccount } from "./calc.mjs";
import { formatCents } from "./money.mjs";
import { daysBetween, formatDate } from "./dates.mjs";

export const HEALTHY_UTILIZATION = 0.3;
const SOON_DAYS = 30;

// Everyday purchase types offered as quick picks. These are generic words for
// matching rule text, not reward data.
export const PURCHASES = [
  { key: "groceries", label: "Groceries", words: /grocer|supermarket/i },
  { key: "restaurants", label: "Restaurants", words: /restaurant|dining|\bfood\b|cafe/i },
  { key: "amazon", label: "Amazon", words: /amazon/i },
  { key: "whole foods", label: "Whole Foods", words: /whole foods/i },
  { key: "shopping", label: "Shopping", words: /shopping|department|retail/i },
  { key: "gas", label: "Gas", words: /\bgas\b|fuel/i },
  { key: "travel", label: "Travel", words: /travel|flight|airline|transit/i },
  { key: "hotels", label: "Hotels", words: /hotel/i },
  { key: "entertainment", label: "Entertainment", words: /entertain|movie|streaming/i },
  { key: "utilities", label: "Utilities", words: /utilit|electric|internet/i },
  { key: "software", label: "Software and AI", words: /software|subscription|\bai\b/i },
  { key: "apple", label: "Apple purchases", words: /\bapple\b(?! pay)/i },
  { key: "other", label: "Everything else", words: null },
];

const GENERAL = /\b(other|everything|elsewhere|all purchases|general|regular|base|standard)\b/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Splits "grocery stores (excluding Walmart and Target)" into what a rule
// covers and what it names as left out.
function scope(rule) {
  const full = `${rule.category} ${rule.notes}`;
  const cut = rule.category.search(/\(?\s*exclud/i);
  const covered = cut < 0 ? rule.category : rule.category.slice(0, cut);
  const excluded = (full.match(/exclud\w*\s+([^.)]*)/i) ?? [])[1] ?? "";
  return { covered, excluded };
}

export const isConfirmed = (rule) => /verif|confirmed|published/i.test(rule.status) && !/unverif|not |to be|needs|tentative|assum|report/i.test(rule.status);
export const isPoints = (rule) => /point|mile|×|\bx\b/i.test(rule.unit);
export const needsActivation = (rule) => /activat/i.test(`${rule.notes} ${rule.category}`);

export function ruleState(rule, today) {
  if (rule.end && rule.end < today) return "expired";
  if (rule.start && rule.start > today) return "upcoming";
  return "active";
}

export const formatRate = (rule) => (rule.rate === null ? "Rate not recorded" : isPoints(rule) ? `${rule.rate}× points` : `${rule.rate}%`);

// Does this rule apply to what the user typed or picked?
function applies(rule, query) {
  const { covered, excluded } = scope(rule);
  const term = query.trim();
  if (!term) return false;
  const group = PURCHASES.find((p) => p.key === term.toLowerCase() || p.label.toLowerCase() === term.toLowerCase());
  const tests = [new RegExp(`\\b${escapeRe(term)}`, "i")];
  if (group?.words) tests.push(group.words);
  else for (const p of PURCHASES) if (p.words && p.words.test(term)) tests.push(p.words);
  if (excluded && tests.some((t) => t.test(excluded))) return false;
  return tests.some((t) => t.test(covered));
}

// Ranked options for one purchase. `amount` is optional, in cents.
export function recommend(model, today, query, amount = null, { masked = false } = {}) {
  const rules = (model.benefits ?? []).filter((r) => r.rate !== null && ruleState(r, today) === "active");
  const accounts = buildCards(model, today);
  const money = (cents) => formatCents(cents, { masked });
  const byCard = new Map();
  for (const rule of rules) byCard.set(rule.card, [...(byCard.get(rule.card) ?? []), rule]);

  const options = [];
  for (const [card, list] of byCard) {
    const specific = list.filter((r) => !GENERAL.test(scope(r).covered) && applies(r, query));
    const general = list.filter((r) => GENERAL.test(scope(r).covered));
    const pool = specific.length ? specific : general;
    if (!pool.length) continue;
    const rule = [...pool].sort((a, b) => b.rate - a.rate)[0];
    const account = accounts.find((a) => sameAccount(card, a)) ?? null;
    const cautions = [];
    let blocked = false;
    if (account) {
      if (amount !== null && account.available !== null && amount > account.available) { blocked = true; cautions.push("This purchase is more than the available credit recorded for this card."); }
      else if (account.utilization !== null && account.utilization > HEALTHY_UTILIZATION) cautions.push("This card is above 30% of its limit, a common planning reference. Fine for a planned purchase; for a large one, compare the next card.");
      else if (amount !== null && account.balance !== null && account.limit && (account.balance + amount) / account.limit > HEALTHY_UTILIZATION) cautions.push("This purchase would take the card above 30% of its limit, a common planning reference.");
      if (account.deadline && ["overdue", "past-target"].includes(account.deadline.state)) cautions.push("A payment on this card is past its date. Settle that first.");
    }
    const conditions = [];
    if (needsActivation(rule)) conditions.push("Activation required");
    if (rule.cap && !masked) conditions.push(`Cap: ${rule.cap}`);
    if (rule.end) conditions.push(`Ends ${formatDate(rule.end)}`);
    else if (rule.endText) conditions.push(rule.endText);
    if (!isConfirmed(rule)) conditions.push(rule.status ? `Status: ${rule.status}` : "Not confirmed");
    const points = isPoints(rule);
    const reward = amount === null ? null : points ? `${Math.round((amount / 100) * rule.rate).toLocaleString("en-US")} points` : money(Math.round((amount * rule.rate) / 100));
    options.push({ card, rule, specific: specific.length > 0, points, rate: rule.rate, rateText: formatRate(rule), reward, conditions, cautions, blocked, confirmed: isConfirmed(rule), notes: rule.notes });
  }
  // Cash back is ranked by rate. Points are listed after, never converted.
  const order = (a, b) => Number(a.blocked) - Number(b.blocked) || Number(a.points) - Number(b.points) || b.rate - a.rate;
  options.sort(order);
  const matched = options.some((o) => o.specific);
  // The pick is the best cash-back rate on a card that can take the purchase.
  // 30% of the limit is a planning reference: it adds a note, it does not
  // rule a card out. Only a purchase beyond the available credit does that.
  const usable = options.filter((o) => !o.blocked);
  const best = usable.find((o) => !o.points) ?? usable[0] ?? null;
  return { query, options, matched, best };
}

// The strongest active rules per card, for display under each card.
export function cardBenefits(model, today, account) {
  const mine = (model.benefits ?? []).filter((r) => sameAccount(r.card, account));
  return mine.map((rule) => ({ rule, state: ruleState(rule, today) })).sort((a, b) => (a.state === "expired") - (b.state === "expired") || (b.rule.rate ?? -1) - (a.rule.rate ?? -1));
}

// Short reminders, only from dates and notes that are in the sheet.
export function reminders(model, today) {
  const out = [];
  for (const rule of model.benefits ?? []) {
    const state = ruleState(rule, today);
    const name = `${rule.card}: ${rule.category}`;
    if (state === "active" && rule.end && daysBetween(today, rule.end) <= SOON_DAYS) out.push({ tone: "warn", title: `${name} ends ${formatDate(rule.end)}`, text: `${formatRate(rule)} until then.` });
    if (state === "upcoming" && daysBetween(today, rule.start) <= SOON_DAYS) out.push({ tone: "", title: `${name} starts ${formatDate(rule.start)}`, text: needsActivation(rule) ? "Activation is required before it counts." : `${formatRate(rule)} from that date.` });
    else if (state === "active" && needsActivation(rule)) out.push({ tone: "", title: `${name} needs activation`, text: "Check in the issuer's app that this is switched on." });
  }
  return out;
}

// A few everyday picks for Home: only purchase types where some card has a
// rule that names them.
export function todayPicks(model, today, limit = 4) {
  const picks = [];
  for (const purchase of PURCHASES) {
    if (!purchase.words) continue;
    const result = recommend(model, today, purchase.key);
    if (result.matched && result.best?.specific) picks.push({ label: purchase.label, option: result.best });
    if (picks.length === limit) break;
  }
  return picks;
}

// ---- Account offers ---------------------------------------------------------
// Welcome bonuses, interest rates and personal goals from the "Account Offers"
// tab. Shown inside the account they belong to. Nothing here is computed from
// a balance: progress is only what the sheet's Progress column says.

const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const first = (s) => String(s ?? "").trim().toLowerCase().split(/\s+/)[0] || "";

export function offerState(offer, today) {
  const words = `${offer.status} ${offer.offer} ${offer.requirement}`;
  if (/\b(goal|habit|voluntary)\b/i.test(words)) return "goal";
  if (/used|complete|done|earned|received|redeemed|applied|expired|ended|closed/i.test(offer.status)) return "closed";
  if (offer.deadline && offer.deadline < today) return "closed";
  return "open";
}

export const offerConfirmed = (offer) => !/unconfirm|unverif|tentative|report|assum|to be|needs|pending/i.test(`${offer.status} ${offer.notes}`);

// "$120 of $500" or "120 / 500" or "40%": a ratio only when the sheet gives one.
export function offerProgress(offer) {
  const pair = offer.progress.match(/([\d,.]+)\s*(?:of|\/)\s*\$?\s*([\d,.]+)/i);
  if (pair) { const done = Number(pair[1].replace(/,/g, "")), goal = Number(pair[2].replace(/,/g, "")); if (goal > 0) return Math.max(0, Math.min(1, done / goal)); }
  const pct = offer.progress.match(/([\d.]+)\s*%/);
  return pct ? Math.max(0, Math.min(1, Number(pct[1]) / 100)) : null;
}

// Which account each offer belongs to: by name first, then by institution,
// using the offer's own words to tell a bank account from a card.
export function assignOffers(model) {
  const byAccount = new Map(), unplaced = [];
  for (const offer of model.offers ?? []) {
    const label = squash(offer.account);
    // A longer label only matches a shorter account name when it also names
    // that account's institution ("Alpha Checking" is not another bank's "Checking").
    let hits = model.accounts.filter((a) => { const n = squash(a.name); return n && (n === label || n.includes(label) || (label.includes(n) && label.includes(squash(first(a.institution))))); });
    if (!hits.length) hits = model.accounts.filter((a) => first(a.institution) === first(offer.account) && first(offer.account).length > 2);
    if (hits.length > 1) {
      const bankish = /sav|interest|apy|deposit|checking|bank/i.test(`${offer.account} ${offer.offer} ${offer.requirement}`);
      hits = hits.filter((a) => (a.type === "credit") !== bankish).slice(0, 1).concat(hits).slice(0, 1);
    }
    if (hits.length) byAccount.set(hits[0], [...(byAccount.get(hits[0]) ?? []), offer]);
    else unplaced.push(offer);
  }
  return { byAccount, unplaced };
}

// Up to three benefits that need a decision or a step. Goals are never here.
export function benefitActions(model, today, limit = 3) {
  const open = (model.offers ?? []).filter((o) => offerState(o, today) === "open" && (o.requirement || o.deadline))
    .sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"))
    .map((o) => ({
      tone: o.deadline && daysBetween(today, o.deadline) <= 14 ? "warn" : "",
      title: `${o.account}: ${o.offer || "offer"}`,
      text: `${o.requirement || "Check what is needed"}${o.deadline ? ` · by ${formatDate(o.deadline)}` : ""}${offerConfirmed(o) ? "" : " · terms not confirmed"}`,
      page: "accounts",
    }));
  const dated = reminders(model, today).map((r) => ({ ...r, page: "credit" }));
  return [...open, ...dated].slice(0, limit);
}
