// Card reward rules read from the sheet's "Card Benefits" tab, and a small
// recommender on top of them. No reward rate lives in this file: every rule
// comes from the sheet. Unknown stays unknown, expired rules are never used,
// and credit health is weighed before any reward.

import { cards as buildCards, sameAccount } from "./calc.mjs";
import { formatCents } from "./money.mjs";
import { daysBetween, formatDate } from "./dates.mjs";
import { normalizeMerchant } from "./importer.mjs";

export const HEALTHY_UTILIZATION = 0.3;
const SOON_DAYS = 30;

// Everyday purchase types offered as quick picks. These are generic words for
// matching rule text, not reward data.
export const PURCHASES = [
  { key: "groceries", label: "Groceries", words: /grocer|supermarket/i },
  { key: "restaurants", label: "Restaurants", words: /restaurant|dining|\bfood\b|cafe/i },
  { key: "amazon", label: "Amazon", words: /amazon/i, store: true },
  { key: "whole foods", label: "Whole Foods", words: /whole foods/i, store: true },
  { key: "shopping", label: "Shopping", words: /shopping|department|retail/i },
  { key: "gas", label: "Gas", words: /\bgas\b|fuel/i },
  { key: "travel", label: "Travel", words: /travel|flight|airline|transit/i },
  { key: "hotels", label: "Hotels", words: /hotel/i },
  { key: "entertainment", label: "Entertainment", words: /entertain|movie|streaming/i },
  { key: "utilities", label: "Utilities", words: /utilit|electric|internet/i },
  { key: "software", label: "Subscriptions", words: /software|subscription|\bai\b/i },
  { key: "apple", label: "Apple purchases", words: /\bapple\b(?! pay)/i, store: true },
  { key: "other", label: "Everything else", words: null },
];

const GENERAL = /\b(other|everything|elsewhere|all purchases|all other|general|any purchase)\b/i;
// A label in brackets such as "(standard)" or "(promotional)" describes the
// rate, not where it applies, so it does not make a store rule an everyday one.
// Words such as "standard", "base" or "promotional" describe the rate, not
// where it applies. They are set aside first, so "Standard: Brand and
// partners" stays a store rule and a bare "Standard rate" is an everyday one.
const RATE_WORDS = /\b(standard|regular|base|normal|ordinary|usual|default|promo(tion(al)?)?|doubled?|double daily cash|daily cash|rate|rewards?|cash ?back|\d+(\.\d+)?\s*%)\b/gi;
const isGeneral = (covered) => { const c = covered.replace(RATE_WORDS, " ").replace(/[^a-z0-9&' ]/gi, " ").replace(/\s+/g, " ").trim(); return !c || GENERAL.test(c) || CARD_ONLY.test(c); };
// A rate for paying with the card itself rather than a phone wallet is the
// card's everyday rate.
const CARD_ONLY = /card number|physical card|titanium|plastic card|without (apple|google|samsung) pay|non[- ]?apple pay/i;
// Merchants an issuer publishes as partners of a rate that the sheet records
// only as "X and partners". Public lists, and they can change.
const PARTNERS = [[/\bapple\b/i, /^(uber( eats)?|nike|walgreens|duane reade|exxon(mobil)?|mobil|t-mobile|ace hardware|booking\.com|chargepoint|hertz)\b/i]];
const trim = (n) => String(Math.round(n * 100) / 100);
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

// A rule counts as confirmed unless its own status says otherwise. Standard
// issuer terms with a plain or empty status are not flagged.
export const isConfirmed = (rule) => rule.verified ?? !/unverif|unconfirm|not (yet )?(verified|confirmed)|to be (confirmed|verified)|needs? (confirm|verif)|(pending|awaiting) (confirm|verif)|verify|tentative|assum|user.?report|\breported\b|estimate/i.test(rule.status);

const WALLET = /\b(apple pay|google pay|samsung pay|paypal|mobile wallet)\b/i;

// A "Cashback Match" style rule multiplies what a card already earned. It is
// not a rate of its own, so it is never ranked or added to another rate.
export const isMultiplier = (rule) => /cash ?back match|\bmatch(es|ed|ing)?\b.*cash ?back|\bmultiplier\b/i.test(`${rule.category} ${rule.unit ?? ""}`);

// A cashback match is a promise about the future. It counts only when the
// sheet says it is verified: a blank status is unknown, not confirmed.
const matchConfirmed = (rule) => rule.verified === true || (rule.verified !== false && /\b(verified|confirmed)\b/i.test(rule.status ?? "") && isConfirmed(rule));

// The sheet says the rule's cap is used up: it no longer applies.
export const isExhausted = (rule) => rule.capRemaining === 0 || /cap (is |was )?(reached|exhausted|used|met)|exhausted|fully used|maxed out/i.test(`${rule.status}`);
// A note counts only when it says the rate needs the wallet, not when it
// says the wallet is left out or merely also works.
const walletNote = (notes) => String(notes ?? "").split(/[.;]/).some((part) => WALLET.test(part) && !/\b(not|no|never|except|excluding|also|without)\b/i.test(part));
const usesWallet = (rule) => (rule.method ? rule.method === "wallet" : (WALLET.test(rule.category) || walletNote(rule.notes)) && !CARD_ONLY.test(rule.category));
// A rate earned only with the card itself, never through a phone wallet.
const usesCard = (rule) => (rule.method ? rule.method === "card" : CARD_ONLY.test(rule.category));
// A promotional rate: time-limited, capped or described as a promotion. It
// is never the standard rate a purchase falls back to.
export const isPromo = (rule) => Boolean(rule.cap || rule.capGroup || rule.end || /promo|double|intro|first.year|bonus|(?<!un)limited|welcome/i.test(`${rule.category} ${rule.notes} ${rule.status} ${rule.endText ?? ""}`));

// One spelling per store, for comparing a store with the names a rule
// lists. Exact names only: "Apple Services" is not "Apple".
const SPELLINGS = [[/^(amzn|amazon)( ?mktp| marketplace)?$/, "amazon"], [/^(whole ?foods( market)?|wholefds)$/, "wholefoods"], [/^(wal ?mart|wm supercenter)$/, "walmart"], [/^(apple store|apple com)$/, "apple"], [/^uber ?(trip|rides?)$/, "uber"], [/^trader joe ?s$/, "traderjoes"], [/^costco( wholesale)?$/, "costco"]];
export function canonical(name) {
  const clean = String(name ?? "").toLowerCase().replace(/\.(com|net|org|ai|io)\b/g, "").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  return SPELLINGS.find(([pattern]) => pattern.test(clean))?.[1] ?? clean.replace(/ /g, "");
}
// Services and sister brands that carry a store's name but are not the store.
const SUB_BRAND = "services?|eats|one|music|tv\\+?|arcade|care|cash|card|prime|fresh|plus|pay|web services";

// Where a store limits how you can pay. General, public facts about the
// store, not about the user.
const ACCEPTANCE = [
  [/^walmart|^sam'?s ?club/i, { wallet: false, note: "This store does not take Apple Pay, so rates that need it are left out." }],
  [/^costco/i, { networks: ["visa"], note: "Costco warehouses take Visa cards only." }],
];
const acceptance = (query) => ACCEPTANCE.find(([pattern]) => pattern.test(query.trim()) || pattern.test(canonical(query)))?.[1] ?? {};
const cardNetwork = (card, account) => (account?.network || (/visa/i.test(card) ? "visa" : /amex|american express|hilton|delta/i.test(card) ? "amex" : /discover/i.test(card) ? "discover" : /apple card|master/i.test(card) ? "mastercard" : "")).toLowerCase();

// A rule that names only a way to pay ("Apple Pay purchases") applies at any
// store that takes it, so it is treated as an everyday rate with a condition.
const walletOnly = (rule) => WALLET.test(rule.category) && !rule.category.replace(new RegExp(WALLET.source, "gi"), " ").replace(RATE_WORDS, " ").replace(/[:;,.()\-–]/g, " ").replace(/\b(eligible|standard|all|other|purchases?|payments?|with|using|via|paid|through|made|when|you|pay|everywhere|else|daily cash)\b/gi, " ").replace(/[^a-z]/gi, "");

// The conditions that come with a rule, most important first.
export function ruleConditions(rule, { masked = false, method = "any" } = {}) {
  const out = [];
  if (!isConfirmed(rule)) out.push(rule.status ? `Not confirmed (${rule.status})` : "Not confirmed");
  if (needsActivation(rule)) out.push("Activation required");
  const wallet = `${rule.category} ${rule.notes}`.match(WALLET);
  if (wallet && method !== "wallet" && !usesCard(rule)) out.push(`Only when paying with ${wallet[1].replace(/\b\w/g, (c) => c.toUpperCase())}`);
  if (rule.end) out.push(`Ends ${formatDate(rule.end, { year: true })}${rule.endEstimated ? " (estimated)" : ""}`);
  else if (rule.endText) out.push(rule.endText);
  if (rule.capRemaining !== null && rule.capRemaining !== undefined && !masked) out.push(`${formatCents(rule.capRemaining)} of the cap is left`);
  if (rule.capGroup) out.push("The cap is shared with this card's other rates in the same promotion");
  if (rule.cap && !masked) out.push(`Cap: ${rule.cap}${/remaining|used|left/i.test(`${rule.notes} ${rule.status}`) ? "" : " (how much is used is not recorded)"}`);
  return out;
}
export const isPoints = (rule) => /point|mile|×|\bx\b/i.test(rule.unit);
export const needsActivation = (rule) => (rule.activation ? rule.activation === "required" : /activat/i.test(`${rule.notes} ${rule.category}`) && !/\bactivated\b|no activation|activation (is )?not|not? (need|requir)\w* activation|without activation/i.test(`${rule.notes} ${rule.category}`));

export function ruleState(rule, today) {
  if (rule.end && rule.end < today) return "expired";
  if (rule.start && rule.start > today) return "upcoming";
  return "active";
}

export const formatRate = (rule) => (rule.rate === null ? "Rate not recorded" : isPoints(rule) ? `${rule.rate}× points` : `${rule.rate}%`);

// Does this rule apply to what the user typed or picked? "name" means the
// rule names the store or purchase type itself. "category" means it only fits
// through the kind of spending the store usually falls under, which the
// issuer may code differently, so it always carries a condition.
function match(rule, query, category = "") {
  const { covered, excluded } = scope(rule);
  const term = query.trim();
  if (!term) return null;
  const words = term.split(/\s+/);
  const names = [term];
  for (let n = words.length - 1; n >= 2; n -= 1) names.push(words.slice(0, n).join(" "));
  // The store's name as a whole word, and not as the start of a service
  // or sister brand the query did not ask for.
  const named = (hay) => names.some((name) => new RegExp(`\\b${escapeRe(name)}\\b(?! (${SUB_BRAND})\\b)`, "i").test(hay));
  // What a rule leaves out applies however the rule is written.
  if (excluded && named(excluded)) return null;
  if (rule.excludes?.some((m) => canonical(m) === canonical(term))) return null;
  // Structured columns decide on their own when they are filled in.
  if (rule.merchants?.length || rule.types?.length) {
    const flat = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
    const q = flat(term);
    // A store matches only a name or alias the rule lists, compared whole.
    if (rule.merchants?.some((m) => canonical(m) && canonical(m) === canonical(term))) return { kind: "name" };
    // Every purchase type the rule lists is tried, not only the first.
    const types = PURCHASES.filter((p) => rule.types?.some((t) => flat(t) === flat(p.label) || flat(t) === flat(p.key)));
    if (types.some((type) => flat(type.label) === q || flat(type.key) === q)) return { kind: "name" };
    const via = types.find((type) => type.words && !type.store && (type.words.test(term) || (category && type.words.test(category))));
    return via ? { kind: "category", label: via.label } : null;
  }
  // "Apple Pay" in a rule is a way to pay, not the Apple store.
  const text = /\bpay\b/i.test(term) ? covered : covered.replace(/(apple|google|samsung) pay/gi, " ");
  const group = PURCHASES.find((p) => p.key === term.toLowerCase() || p.label.toLowerCase() === term.toLowerCase());
  // A store picked from the list is still the store itself, not a service
  // or sister brand that carries its name.
  if (group) return group.words && (group.store ? new RegExp(`(?:${group.words.source})(?! (${SUB_BRAND})\\b)`, "i") : group.words).test(text) ? { kind: "name" } : null;
  if (named(text)) return { kind: "name" };
  if (/partner|participating|select merchants?/i.test(text) && PARTNERS.some(([brand, list]) => brand.test(text) && list.test(term))) return { kind: "name", partner: true };
  const via = PURCHASES.find((p) => p.words && !p.store && (p.words.test(term) || (category && p.words.test(category))) && p.words.test(text));
  return via ? { kind: "category", label: via.label } : null;
}

// Ranked options for one purchase: the store or purchase type, an optional
// amount, and how the user will pay ("any", "wallet" or "card").
//
// Per card, a rule that names the store wins. Otherwise the best of the
// category rules and the everyday rates applies. Rules that have ended, whose
// cap is used up, or that need a way to pay the store does not take or the
// user did not choose, are left out, so the ordinary rates take over.
export function recommend(model, today, query, amount = null, { masked = false, category = "", method = "any" } = {}) {
  // A cap group is one allowance shared by several rules of a card. What
  // any one of them records about it holds for all: used up ends them all,
  // and a recorded remainder is the remainder for each.
  const groupKey = (r) => (r.capGroup ? `${r.card}|${r.capGroup}`.toLowerCase() : "");
  const groups = new Map();
  for (const r of model.benefits ?? []) {
    if (!r.capGroup) continue;
    const g = groups.get(groupKey(r)) ?? { spent: false, remaining: null };
    if (isExhausted(r)) g.spent = true;
    if (r.capRemaining !== null && r.capRemaining !== undefined) g.remaining = g.remaining === null ? r.capRemaining : Math.min(g.remaining, r.capRemaining);
    groups.set(groupKey(r), g);
  }
  const capLeft = (r) => (r.capGroup ? groups.get(groupKey(r)).remaining : r.capRemaining ?? null);
  // Only a recorded figure makes the allowance known. Words in a note
  // ("remaining cap unknown") never do.
  const capKnown = (r) => capLeft(r) !== null;
  // What the cap limits: the extra reward itself (a bonus of up to $X) or
  // the spending that earns the rate (the first $X of purchases).
  const capUnit = (r) => r.capUnit || (/\$[\d,.]+\s*(in |of )?(extra |bonus |additional )*(daily cash|cash ?back|rewards?|bonus)/i.test(`${r.cap} ${r.notes}`) ? "reward" : "spend");
  const spent = (r) => isExhausted(r) || (r.capGroup && (groups.get(groupKey(r)).spent || groups.get(groupKey(r)).remaining === 0));
  const active = (model.benefits ?? []).filter((r) => r.rate !== null && !r.invalid && ruleState(r, today) === "active" && !spent(r));
  const rules = active.filter((r) => !isMultiplier(r));
  const accounts = buildCards(model, today);
  const money = (cents) => formatCents(cents, { masked, currency: model.currency });
  const store = acceptance(query);
  // How the purchase will be paid. A store that takes no phone wallet is
  // paid with the card, whatever was picked.
  const pay = store.wallet === false ? "card" : method;
  const byCard = new Map();
  for (const rule of rules) byCard.set(rule.card, [...(byCard.get(rule.card) ?? []), rule]);

  const options = [];
  for (const [card, all] of byCard) {
    const everyday = (r) => (r.appliesTo ? r.appliesTo === "everyday" : r.merchants?.length || r.types?.length ? false : isGeneral(scope(r).covered) || walletOnly(r));
    const kinds = new Map(all.map((r) => [r, everyday(r) ? null : match(r, query, category)]));
    // A payment method rules a rate in or out in both directions: paying
    // with the card leaves out wallet rates, and paying by phone leaves
    // out rates that need the card itself. A partner rate needs the wallet.
    const fits = (r, how) => !(how === "card" && (usesWallet(r) || kinds.get(r)?.partner)) && !(how === "wallet" && usesCard(r));
    const tier = (how) => {
      const list = all.filter((r) => fits(r, how));
      const named = list.filter((r) => kinds.get(r)?.kind === "name");
      const byCategory = list.filter((r) => kinds.get(r)?.kind === "category");
      const general = list.filter(everyday);
      // A rule that names the store is the one that applies there.
      return { pool: named.length ? named : [...byCategory, ...general], every: [...new Set([...named, ...byCategory, ...general])] };
    };
    const { pool, every } = tier(pay);
    if (!pool.length) continue;
    const account = accounts.find((a) => sameAccount(card, a)) ?? null;
    const cautions = [];
    let blocked = false, networkUnknown = false;
    const network = cardNetwork(card, account);
    if (store.networks && network && !store.networks.includes(network)) { blocked = true; cautions.push(store.note); }
    else if (store.networks && !network) { networkUnknown = true; cautions.push(`${store.note} Check that this card is one.`); }
    if (account && !blocked) {
      if (amount !== null && account.available !== null && amount > account.available) { blocked = true; cautions.push("This purchase is more than the available credit recorded for this card."); }
      else if (account.utilization !== null && account.utilization > HEALTHY_UTILIZATION) cautions.push("This card is above 30% of its limit, a common planning reference. Fine for a planned purchase; for a large one, compare the next card.");
      else if (amount !== null && account.balance !== null && account.limit && (account.balance + amount) / account.limit > HEALTHY_UTILIZATION) cautions.push("This purchase would take the card above 30% of its limit, a common planning reference.");
      if (account.deadline && ["overdue", "past-target"].includes(account.deadline.state)) cautions.push("A payment on this card is past its date. Settle that first.");
    }
    // The cashback match is a separate offer with its own conditions. It
    // counts towards the ranking only when every one of them is met.
    const matchRule = active.find((r) => isMultiplier(r) && r.card === card) ?? null;
    const matchOpen = matchRule ? [!matchConfirmed(matchRule) ? "the match is not confirmed" : "", needsActivation(matchRule) ? "the match needs activation" : "", (matchRule.cap || matchRule.capGroup) && !capKnown(matchRule) ? "how much of the match cap is used is not recorded" : ""].filter(Boolean) : [];
    const build = (rule, how = pay) => {
      const conditions = ruleConditions(rule, { masked, method: how });
      // A store matched only through its usual category may not code that way.
      const viaCategory = kinds.get(rule)?.kind === "category";
      if (viaCategory) conditions.unshift(`Only if the issuer counts this purchase as ${kinds.get(rule).label.toLowerCase()}`);
      if (kinds.get(rule)?.partner) conditions.unshift(`Partner merchants are set by the issuer and can change${how === "wallet" ? "" : "; pay with the phone wallet"}`);
      if (usesCard(rule) && how !== "card") conditions.unshift("Only when paying with the card itself, not a phone wallet");
      // Choosing to pay by phone says how the user wants to pay, not that the
      // store takes it. Only a rule that names the store settles that.
      const takesWallet = kinds.get(rule)?.kind === "name" && !kinds.get(rule)?.partner;
      const needsWallet = usesWallet(rule) && !(how === "wallet" && takesWallet);
      if (usesWallet(rule) && how === "wallet" && !takesWallet) conditions.unshift("Only if this store takes the phone wallet");
      // A capped rate with no record of how much is used may already be gone.
      const capUnknown = Boolean(rule.cap || rule.capGroup) && !capKnown(rule);
      if (capLeft(rule) !== null && !masked && rule.capGroup && rule.capRemaining === null) conditions.push(`${formatCents(capLeft(rule))} of the shared cap is left`);
      const conditional = viaCategory || needsActivation(rule) || !isConfirmed(rule) || needsWallet || capUnknown || networkUnknown || Boolean(rule.endUnreadable);
      const points = isPoints(rule);
      const factor = !matchRule || points ? null : (matchRule.rate === 2 && !/%/.test(matchRule.unit ?? "")) || (matchRule.rate === 100 && /%/.test(matchRule.unit ?? "")) || (matchRule.rate === 1 && !/%/.test(matchRule.unit ?? "")) ? 2 : null;
      // The standard rate for this same purchase paid the same way: the
      // best rule that fits it, is not a promotion, and needs nothing this
      // rule does not. A wallet rate is never the base of a card rate.
      const standard = every.filter((r) => r !== rule && !isPromo(r) && !isPoints(r) && r.rate <= rule.rate && (usesWallet(rule) || !usesWallet(r)) && (usesCard(rule) || !usesCard(r) || how === "card"));
      const next = [...standard].sort((a, b) => (kinds.get(b)?.kind === "name") - (kinds.get(a)?.kind === "name") || Number(isConfirmed(b) && !needsActivation(b)) - Number(isConfirmed(a) && !needsActivation(a)) || b.rate - a.rate)[0] ?? null;
      const base = next?.rate ?? 0;
      // A purchase larger than what is left of a cap earns the promotional
      // rate only on the part that fits; the rest earns the standard rate.
      const left = capLeft(rule);
      let cents = amount === null ? null : (amount * rule.rate) / 100, blended = rule.rate;
      if (amount !== null && amount > 0 && left !== null && !points) {
        const room = capUnit(rule) === "reward" ? (rule.rate > base ? (left * 100) / (rule.rate - base) : Infinity) : left;
        if (amount > room) {
          cents = (room * rule.rate + (amount - room) * base) / 100;
          blended = (cents / amount) * 100;
          conditions.push(`Only ${money(Math.round(room))} of this purchase earns ${trim(rule.rate)}% before the cap is reached. ${next ? `The rest earns ${trim(base)}%` : "The rest earns the card's standard rate, which is not recorded, so it is left out of this estimate"}`);
        }
      }
      const reward = amount === null ? null : points ? `${Math.round((amount / 100) * rule.rate).toLocaleString("en-US")} points` : money(Math.round(cents));
      const matchedRate = factor ? blended * factor : null;
      const later = matchRule && !points ? {
        rate: matchedRate, sure: matchOpen.length === 0, reward: matchedRate === null || amount === null ? null : money(Math.round(cents * factor)),
        text: `${matchedRate === null ? "A cashback match applies later to what this card earns" : `${trim(matchedRate)}% in total once the cashback match is paid`}${matchRule.end ? ` (match ends ${formatDate(matchRule.end, { year: true })})` : ""}${matchOpen.length ? `, but ${matchOpen.join(" and ")}` : ""}`,
      } : null;
      const isNamed = kinds.get(rule)?.kind === "name";
      const reason = isNamed ? `This card has a rate for ${query.trim()} itself` : viaCategory ? `${query.trim()} usually counts as ${kinds.get(rule).label.toLowerCase()}` : walletOnly(rule) ? "A pay-method rate that works at any store taking it" : "This card's everyday rate";
      // The rate shown is the one this purchase really earns: the blended
      // rate when it runs past a cap, the rule's own rate otherwise.
      const crossed = Math.abs(blended - rule.rate) > 0.001;
      const rateText = crossed ? `${trim(blended)}% on this purchase` : formatRate(rule);
      return { card, rule, specific: isNamed || viaCategory, named: isNamed, viaCategory, conditional, points, rate: rule.rate, blended, crossed, effective: later?.sure && matchedRate !== null ? matchedRate : blended, rateText, fullRate: formatRate(rule), reward, match: later, reason, conditions, cautions, blocked, confirmed: isConfirmed(rule), notes: rule.notes, method: how };
    };
    // Every rule that applies is worked out for this purchase, and the one
    // that earns the most is the card's answer: not the highest headline.
    const worth = (a, b) => Number(a.points) - Number(b.points) || b.blended - a.blended || b.rate - a.rate;
    const built = pool.map((r) => build(r)).sort(worth);
    const top = built[0];
    // The card's best rate that depends on nothing unconfirmed. It may be a
    // lower rule of the same card, or the same card paid with its number.
    const plain = top.conditional ? [...every.filter((r) => r !== top.rule).map((r) => build(r)), ...(pay === "wallet" ? tier("card").every.filter((r) => !every.includes(r)).map((r) => build(r, "card")) : [])].filter((o) => !o.conditional).sort(worth)[0] ?? null : null;
    options.push({ ...top, fallback: plain });
  }
  // Cash back is ranked by what it is worth in the end, match included.
  // Points are listed after, never converted.
  const order = (a, b) => Number(a.blocked) - Number(b.blocked) || Number(a.points) - Number(b.points) || b.effective - a.effective || b.rate - a.rate;
  options.sort(order);
  const matched = options.some((o) => o.specific);
  // The pick is the best cash-back option on a card that can take the purchase.
  // 30% of the limit is a planning reference: it adds a note, it does not
  // rule a card out. Only a purchase beyond the available credit does that.
  const usable = options.filter((o) => !o.blocked);
  const best = usable.find((o) => !o.points) ?? usable[0] ?? null;
  const notes = [store.wallet === false && method !== "card" ? store.note : "", store.networks ? store.note : ""].filter(Boolean);
  // When the best rate depends on something not confirmed (activation, how
  // the store is coded, whether it takes the phone wallet), also name the
  // best rate that needs none of that: the card itself, at a confirmed rate.
  const sure = best?.conditional ? usable.map((o) => (o.conditional ? o.fallback : o)).filter((o) => o && !o.points).sort(order)[0] ?? null : null;
  return { query, options, matched, best, sure, notes };
}

// The strongest active rules per card, for display under each card.
export function cardBenefits(model, today, account) {
  const mine = (model.benefits ?? []).filter((r) => sameAccount(r.card, account));
  return mine.map((rule) => ({ rule, state: ruleState(rule, today) })).sort((a, b) => (a.state === "expired") - (b.state === "expired") || (b.rule.rate ?? -1) - (a.rule.rate ?? -1));
}

// Short reminders, only from dates and notes that are in the sheet.
export function reminders(model, today) {
  // Several rules of one card that end, start or need activation together
  // make one reminder, not one each.
  const groups = new Map();
  const add = (key, rule, make) => { const g = groups.get(key) ?? { rules: [], make }; g.rules.push(rule); groups.set(key, g); };
  for (const rule of model.benefits ?? []) {
    const state = ruleState(rule, today);
    if (state === "active" && rule.end && daysBetween(today, rule.end) <= SOON_DAYS) {
      add(`end|${rule.card}|${rule.end}`, rule, (rs) => ({ tone: "warn", title: rs.length > 1 ? `${rule.card}: ${rs.length} reward rates end ${formatDate(rule.end)}` : `${rule.card}: ${rule.category} ends ${formatDate(rule.end)}`, text: rs.length > 1 ? rs.map((r) => `${formatRate(r)} ${r.category}`).join(" · ") : `${formatRate(rule)} until then.` }));
    }
    if (state === "upcoming" && daysBetween(today, rule.start) <= SOON_DAYS) {
      add(`start|${rule.card}|${rule.start}`, rule, (rs) => ({ tone: "", title: rs.length > 1 ? `${rule.card}: ${rs.length} reward rates start ${formatDate(rule.start)}` : `${rule.card}: ${rule.category} starts ${formatDate(rule.start)}`, text: rs.some(needsActivation) ? "Activation is required before it counts." : rs.map((r) => `${formatRate(r)} ${r.category}`).join(" · ") }));
    } else if (state === "active" && needsActivation(rule)) {
      add(`activate|${rule.card}`, rule, (rs) => ({ tone: "", title: rs.length > 1 ? `${rule.card}: ${rs.length} rewards need activation` : `${rule.card}: ${rule.category} needs activation`, text: "Check in the issuer's app that this is switched on." }));
    }
  }
  return [...groups.values()].map((g) => g.make(g.rules));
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

// What kind of record this is. The Account Offers tab holds welcome offers,
// fee rules, the user's own goals and money that is merely expected, and they
// must not be mixed up.
//   goal      a voluntary target, never an obligation
//   fee       a maintenance fee and how to avoid it
//   expected  money on its way; not an offer and not completed
//   completed the reward was earned or used
//   ended     expired or closed without that
//   open      still available
export function offerState(offer, today) {
  const words = `${offer.status} ${offer.offer} ${offer.requirement}`;
  if (/\b(goal|habit|voluntary)\b/i.test(words)) return "goal";
  if (/\bfees?\b|maintenance|waiver|\bwaive/i.test(`${offer.offer} ${offer.reward}`)) return "fee";
  if (/expect|incoming|awaiting|in transit|on its way|pending (deposit|funds|transfer|payout)/i.test(`${offer.offer} ${offer.status}`)) return "expected";
  if (/used|complete|done|earned|received|redeemed|applied/i.test(offer.status)) return "completed";
  if (/expired|ended|closed|cancel/i.test(offer.status) || (offer.deadline && offer.deadline < today)) return "ended";
  return "open";
}

// Whether a fee's waiver looks met, from the sheet's own Status and Progress
// only. Anything unclear is "check", never a guess.
export function feeStatus(offer) {
  const s = `${offer.status} ${offer.progress}`;
  if (/not (yet )?(met|waived|qualif)|unmet|charged|at risk|missed|missing|action needed|fee (was )?posted/i.test(s)) return "unmet";
  if (/\bmet\b|waived|qualif(ies|ied|ying)|no fee|\$0\b|avoided|satisfied/i.test(s)) return "met";
  return "check";
}

// "$10/month" is $120 a year; "$5 per quarter" is $20. Null when not stated.
export function feeYearly(offer) {
  const m = `${offer.reward} ${offer.offer}`.match(/\$\s*([\d,.]+)\s*(?:\/|per|a|each)?\s*(month|mo\b|quarter|qtr|year|yr|annual)/i);
  if (!m) return null;
  const amount = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const times = /^mo/i.test(m[2]) ? 12 : /^q/i.test(m[2]) ? 4 : 1;
  return Math.round(amount * 100) * times;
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
  const money = (cents) => formatCents(cents, { currency: model.currency });
  // A fee that is not being avoided comes first: it costs money every month.
  const fees = (model.offers ?? []).filter((o) => offerState(o, today) === "fee" && feeStatus(o) === "unmet" && feeYearly(o))
    .map((o) => ({ tone: "warn", title: `${o.account}: avoid the maintenance fee`, text: `${o.requirement || "Check the waiver rules"} · up to ${money(feeYearly(o))} a year otherwise`, page: "accounts" }));
  const open = (model.offers ?? []).filter((o) => offerState(o, today) === "open" && (o.requirement || o.deadline))
    .sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"))
    .map((o) => ({
      tone: o.deadline && daysBetween(today, o.deadline) <= 14 ? "warn" : "",
      title: `${o.account}: ${o.offer || "offer"}`,
      text: `${o.requirement || "Check what is needed"}${o.deadline ? ` · by ${formatDate(o.deadline)}` : ""}${offerConfirmed(o) ? "" : " · terms not confirmed"}`,
      page: "accounts",
    }));
  const dated = reminders(model, today).map((r) => ({ ...r, page: "credit" }));
  return [...fees, ...open, ...dated].slice(0, limit);
}

// ---- Usual stores -----------------------------------------------------------
// The stores and apps that appear most often in recorded card activity, with
// the category they usually fall under. Optional favourites come from a
// "Favorite stores" row in Settings. Nothing here is a list written in code.

// Statement text to the name people use. General spellings only; whose
// stores they are comes from the sheet.
const ALIASES = [
  [/^uber\s*\*?\s*eats/i, "Uber Eats"], [/^uber\b/i, "Uber"], [/^lyft\b/i, "Lyft"],
  [/whole\s*f(oo)?ds|wholefds/i, "Whole Foods"], [/anthropic|claude/i, "Claude"],
  [/^amzn|^amazon/i, "Amazon"], [/^wal-?mart|^wm supercenter/i, "Walmart"],
  [/^apple(\.com)?\b/i, "Apple"], [/^trader joe/i, "Trader Joe's"], [/^h-?e-?b\b/i, "H-E-B"],
  [/^super(\.com)?\b/i, "Super.com"], [/^costco/i, "Costco"], [/^target\b/i, "Target"],
];
const tidy = (raw) => normalizeMerchant(raw).replace(/\.(com|net|org|ai|io)\b.*$/i, "").replace(/[^A-Za-z&' -]/g, " ").split(/\s+/).filter((w) => w.length > 1).slice(0, 2);
const title = (word) => (/^([A-Z]-)+[A-Z]$/.test(word) ? word : word[0].toUpperCase() + word.slice(1).toLowerCase());
const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");

export function storeName(raw, favourites = []) {
  const clean = normalizeMerchant(raw);
  const alias = ALIASES.find(([pattern]) => pattern.test(clean));
  const name = alias ? alias[1] : tidy(raw).map(title).join(" ");
  // A favourite spelled a little differently in the sheet wins.
  const fav = favourites.find((f) => flat(f) === flat(name) || (flat(name).length >= 4 && flat(f).startsWith(flat(name)) && flat(f).length - flat(name).length <= 4));
  return fav ?? name;
}

export function usualStores(model, limit = 20) {
  const favourites = String(model.settings ? Object.entries(model.settings).find(([k]) => /^favou?rite (stores|merchants)/i.test(k))?.[1] ?? "" : "")
    .split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const groups = new Map();
  for (const row of model.transactions ?? []) {
    if (row.type !== "purchase" || !row.merchant || row.status === "excluded" || row.status === "review") continue;
    // A name the sheet has already tidied is used as written.
    const name = row.named ? row.merchant : storeName(row.merchant, favourites);
    if (!name) continue;
    const g = groups.get(name.toLowerCase()) ?? { name, count: 0, categories: new Map() };
    g.count += 1;
    if (row.category) g.categories.set(row.category, (g.categories.get(row.category) ?? 0) + 1);
    groups.set(name.toLowerCase(), g);
  }
  const top = (g) => [...g.categories].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const ranked = [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).map((g) => ({ name: g.name, count: g.count, category: top(g) }));
  // Favourites lead, busiest first; then other stores from recorded activity.
  const favs = favourites.filter((f, i) => favourites.findIndex((x) => x.toLowerCase() === f.toLowerCase()) === i)
    .map((f) => ranked.find((r) => r.name.toLowerCase() === f.toLowerCase()) ?? { name: f, count: 0, category: "" })
    .map((s, i) => ({ ...s, favourite: true, order: i })).sort((a, b) => b.count - a.count || a.order - b.order);
  const others = ranked.filter((r) => !favs.some((f) => f.name.toLowerCase() === r.name.toLowerCase())).slice(0, limit);
  return [...favs, ...others];
}
