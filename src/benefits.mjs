// Card reward rules read from the sheet's "Card Benefits" tab, and a small
// recommender on top of them. No reward rate lives in this file: every rule
// comes from the sheet. Unknown stays unknown, expired rules are never used,
// and credit health is weighed before any reward.

import { cards as buildCards, sameAccount } from "./calc.mjs";
import { formatCents } from "./money.mjs";
import { daysBetween, formatDate } from "./dates.mjs";
import { normalizeMerchant } from "./importer.mjs";
import { SERVICES, networkName, merchantServices, serviceFromCategory, serviceFromHistory, serviceOf } from "./merchants.mjs";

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

const WALLET = /\b(apple pay|google pay|samsung pay|samsung wallet|paypal|mobile wallet)\b/i;
// Which phone wallet a rule needs, when it names one.
export const walletName = (rule) => rule.walletName || (`${rule.category} ${rule.notes}`.match(WALLET)?.[1] ?? "").toLowerCase().replace("samsung wallet", "samsung pay").replace("mobile wallet", "");
// A reward that is not cash back and not points: a statement credit, or a
// currency that can only be spent in certain places. Never added to, or
// ranked against, cash back.
export const isRestricted = (rule) => (rule.currency ? rule.currency === "credit" || rule.currency === "restricted" : !isPoints(rule) && /credit|restricted|voucher|\b(?!daily\b|cash\b)[a-z]+ cash\b(?! ?back)/i.test(rule.unit ?? ""));
const soft = (rule) => (rule.currency === "cash" ? false : rule.currency === "points" || isPoints(rule) || isRestricted(rule));
// A rule that runs only on certain days: days of the month or weekdays.
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export const runsOn = (rule, today) => !rule.days?.length || rule.days.some((d) => (/^\d+/.test(d) ? Number(d.match(/^\d+/)[0]) === Number(today.slice(8)) : WEEKDAYS[new Date(`${today}T12:00:00Z`).getUTCDay()].startsWith(d.slice(0, 3))));

// A "Cashback Match" style rule multiplies what a card already earned. It is
// not a rate of its own, so it is never ranked or added to another rate.
export const isMultiplier = (rule) => rule.stacking === "multiplies" || /cash ?back match|\bmatch(es|ed|ing)?\b.*cash ?back|\bmultiplier\b/i.test(`${rule.category} ${rule.unit ?? ""}`);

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
// A card's network: the sheet's own column first, then the account's
// record. A name is read only for the user's own cards, as before; for a
// household card only a network written out in the name counts.
const cardNetwork = (card, account, rules = []) => {
  const recorded = rules.find((r) => r.network)?.network || networkName(account?.network ?? "");
  if (recorded) return recorded;
  if (rules[0]?.household) return /visa/i.test(card) ? "visa" : /master ?card/i.test(card) ? "mastercard" : /amex|american express/i.test(card) ? "amex" : /discover/i.test(card) ? "discover" : "";
  return /visa/i.test(card) ? "visa" : /amex|american express|hilton|delta/i.test(card) ? "amex" : /discover/i.test(card) ? "discover" : /apple card|master/i.test(card) ? "mastercard" : "";
};

// A rule that names only a way to pay ("Apple Pay purchases") applies at any
// store that takes it, so it is treated as an everyday rate with a condition.
const walletOnly = (rule) => WALLET.test(rule.category) && !rule.category.replace(new RegExp(WALLET.source, "gi"), " ").replace(RATE_WORDS, " ").replace(/[:;,.()\-–]/g, " ").replace(/\b(eligible|standard|all|other|purchases?|payments?|with|using|via|paid|through|made|when|you|pay|everywhere|else|daily cash)\b/gi, " ").replace(/[^a-z]/gi, "");

// An allowance of statement credit: a limit on the credit paid out, never on
// what is spent and never on extra cash back.
const creditCap = (rule) => rule.capUnit === "credit";

// The conditions that come with a rule, most important first.
export function ruleConditions(rule, { masked = false, method = "any" } = {}) {
  const out = [];
  if (!isConfirmed(rule)) out.push(rule.status ? `Not confirmed (${rule.status})` : "Not confirmed");
  if (needsActivation(rule)) out.push(rule.activation === "unknown" ? "Activation not confirmed" : "Activation required");
  if (rule.membership && rule.membershipHeld !== true) out.push(`Needs ${rule.membership}, not recorded as held`);
  if (rule.channel) out.push(rule.channel === "portal" ? "Only when booked through the issuer's portal" : rule.channel === "online" ? "Direct online purchases only" : "In-store purchases only");
  if (rule.eligibility === "unknown") out.push(`Eligibility not confirmed${rule.eligibilityText ? ` (${rule.eligibilityText})` : ""}`);
  if (rule.days?.length) out.push(`Only on ${rule.days.map((d) => (/^\d+$/.test(d) ? `day ${d} of the month` : d[0].toUpperCase() + d.slice(1))).join(", ")}`);
  if (rule.timing === "deferred" && !isMultiplier(rule)) out.push("Paid later, not with the purchase");
  const wallet = `${rule.category} ${rule.notes}`.match(WALLET);
  if (wallet && method !== "wallet" && !usesCard(rule)) out.push(`Only when paying with ${wallet[1].replace(/\b\w/g, (c) => c.toUpperCase())}`);
  if (rule.end) out.push(`Ends ${formatDate(rule.end, { year: true })}${rule.endEstimated ? " (estimated)" : ""}`);
  else if (rule.endText) out.push(rule.endText);
  if (rule.capRemaining !== null && rule.capRemaining !== undefined && !masked) out.push(`${formatCents(rule.capRemaining)} of the ${creditCap(rule) ? "statement credit" : "cap"} is left`);
  if (rule.capGroup) out.push(creditCap(rule) ? "The statement credit allowance is shared by this card's credits in the same group" : "The cap is shared with this card's other rates in the same promotion");
  if (rule.cap && !masked) out.push(`${creditCap(rule) ? "Statement credit limit" : "Cap"}: ${rule.cap}${/remaining|used|left/i.test(`${rule.notes} ${rule.status}`) ? "" : " (how much is used is not recorded)"}`);
  return out;
}
export const isPoints = (rule) => /point|mile|×|\bx\b/i.test(rule.unit);
export const needsActivation = (rule) => (rule.activation ? rule.activation === "required" || rule.activation === "unknown" : /activat/i.test(`${rule.notes} ${rule.category}`) && !/\bactivated\b|no activation|activation (is )?not|not? (need|requir)\w* activation|without activation/i.test(`${rule.notes} ${rule.category}`));

export function ruleState(rule, today) {
  if (rule.end && rule.end < today) return "expired";
  if (rule.start && rule.start > today) return "upcoming";
  return "active";
}

export const formatRate = (rule) => (rule.rate === null ? "Rate not recorded" : isRestricted(rule) ? `${rule.rate}${/x|×/i.test(rule.unit ?? "") ? "×" : "%"} ${rule.currencyText || String(rule.unit ?? "").replace(/[%x×]/gi, "").trim() || "credit"}` : rule.currency !== "cash" && (rule.currency === "points" || isPoints(rule)) ? `${rule.rate}× points` : `${rule.rate}%`);

// Does this rule apply to what the user typed or picked? "name" means the
// rule names the store or purchase type itself. "category" means it only fits
// through the kind of spending the store usually falls under, which the
// issuer may code differently, so it always carries a condition.
// `service` is the kind of purchase the store is taken to be (an internet
// bill, a phone bill, food delivery), from the user's own choice, what the
// merchant is known for, or past records. It lets a rule about a kind of
// spending apply to a store whose name says nothing about it.
const EXCLUDED = { kind: "excluded" };
// The store may be known by more than one name (the Merchant Directory's
// name and aliases). A rule that names any of them names the store, and a
// rule that leaves any of them out leaves the store out.
function match(rule, names, category = "", service = "", exact = false) {
  const hits = names.map((name) => matchOne(rule, name, category, service, exact));
  if (hits.includes(EXCLUDED)) return null;
  return hits.find((h) => h?.kind === "name") ?? hits.find(Boolean) ?? null;
}
// With `exact`, a name and its web address are different merchants (a
// warehouse and its online store), because the sheet lists them apart.
const dirKey = (name) => String(name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "");
function matchOne(rule, query, category = "", service = "", exact = false) {
  const sameStore = (a, b) => (exact ? dirKey(a) === dirKey(b) : canonical(a) === canonical(b));
  const { covered, excluded } = scope(rule);
  const term = query.trim();
  if (!term) return null;
  const svc = service ? serviceOf(service) : null;
  // "Our utilities rate covers this kind of purchase", said by the rule's
  // own words. Whether the issuer agrees is always a condition.
  const asService = (text) => (svc && svc.words.test(text) ? { kind: "category", label: svc.label, service: svc.key } : null);
  // A kind of purchase the rule leaves out is left out for every store of that kind.
  if (svc && excluded && excluded.split(/,|\band\b|\bor\b|&/).some((part) => serviceFromCategory(part) === svc.key)) return EXCLUDED;
  const words = term.split(/\s+/);
  const names = [term];
  for (let n = words.length - 1; n >= 2; n -= 1) names.push(words.slice(0, n).join(" "));
  // The store's name as a whole word, and not as the start of a service
  // or sister brand the query did not ask for.
  const named = (hay) => names.some((name) => new RegExp(`\\b${escapeRe(name)}\\b(?! (${SUB_BRAND})\\b)${exact ? "(?!\\.[a-z]{2,}\\b)" : ""}`, "i").test(hay));
  // What a rule leaves out applies however the rule is written.
  if (excluded && named(excluded)) return EXCLUDED;
  if (rule.excludes?.some((m) => sameStore(m, term) || (svc && serviceOf(m).key === svc.key))) return EXCLUDED;
  // Structured columns decide on their own when they are filled in.
  if (rule.merchants?.length || rule.types?.length) {
    const flat = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
    const q = flat(term);
    // A store matches only a name or alias the rule lists, compared whole.
    if (rule.merchants?.some((m) => canonical(m) && sameStore(m, term))) return { kind: "name" };
    // Every purchase type the rule lists is tried, not only the first.
    const types = PURCHASES.filter((p) => rule.types?.some((t) => flat(t) === flat(p.label) || flat(t) === flat(p.key)));
    if (types.some((type) => flat(type.label) === q || flat(type.key) === q)) return { kind: "name" };
    const via = types.find((type) => type.words && !type.store && (type.words.test(term) || (category && type.words.test(category))));
    return via ? { kind: "category", label: via.label } : asService(rule.types.join(" "));
  }
  // "Apple Pay" in a rule is a way to pay, not the Apple store.
  const text = /\bpay\b/i.test(term) ? covered : covered.replace(/(apple|google|samsung) pay/gi, " ");
  const group = PURCHASES.find((p) => p.key === term.toLowerCase() || p.label.toLowerCase() === term.toLowerCase());
  // A store picked from the list is still the store itself, not a service
  // or sister brand that carries its name.
  if (group) return group.words && (group.store ? new RegExp(`(?:${group.words.source})(?! (${SUB_BRAND})\\b)`, "i") : group.words).test(text) ? { kind: "name" } : null;
  if (named(text)) return { kind: "name" };
  if (/partner|participating|select merchants?/i.test(text) && PARTNERS.some(([brand, list]) => brand.test(text) && list.test(term))) return { kind: "name", partner: true };
  const byService = asService(text);
  if (byService) return byService;
  const via = PURCHASES.find((p) => p.words && !p.store && (p.words.test(term) || (category && p.words.test(category))) && p.words.test(text));
  return via ? { kind: "category", label: via.label } : null;
}

// The phone wallets named by the rules being compared, and who else in the
// household has cards recorded. Both come from the sheet.
export function guideChoices(model) {
  const all = [...(model.benefits ?? []), ...(model.householdBenefits ?? [])];
  const wallets = [...new Set(all.filter((r) => usesWallet(r)).map(walletName).filter(Boolean))];
  const owners = [...new Set((model.householdBenefits ?? []).map((r) => r.owner).filter(Boolean))];
  const channels = [...new Set(all.map((r) => r.channel).filter(Boolean))];
  return { wallets, owners, channels, household: (model.householdBenefits ?? []).length > 0 };
}

// The Merchant Directory row for a store: by its name or an alias, or the
// longest listed name the typed text starts with ("Brand Internet" for "Brand").
export function findMerchant(model, query) {
  const q = canonical(query);
  if (!q) return null;
  // The name as written decides first, web address included, so a store
  // and its online shop stay two merchants when the sheet lists both.
  const asWritten = (model.merchants ?? []).find((m) => [m.name, ...m.aliases].some((n) => dirKey(n) === dirKey(query)));
  if (asWritten) return asWritten;
  const list = (model.merchants ?? []).map((m) => ({ m, keys: [m.name, ...m.aliases].map(canonical).filter(Boolean) }));
  const exact = list.find(({ keys }) => keys.includes(q));
  if (exact) return exact.m;
  const words = String(query).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/);
  let best = null, size = 0;
  for (const { m, keys } of list) for (let n = words.length - 1; n >= 1; n -= 1) { const head = canonical(words.slice(0, n).join(" ")); if (head.length > size && keys.includes(head)) { best = m; size = head.length; } }
  return best;
}

// What kind of purchase a store is, and how that is known. In order: what
// the user chose for it, what the merchant is publicly known for (with past
// records settling which of its services), then past records alone when
// they agree. When none of these says, `key` is empty and the page asks:
// nothing is assumed, and an everyday rate is never passed off as the answer.
export function purchaseKind(model, query, chosen = "") {
  const term = String(query ?? "").trim();
  const none = { key: "", label: "", source: "", choices: SERVICES.map((s) => s.key) };
  if (!term) return none;
  // A purchase type picked from the list already says what it is.
  if (PURCHASES.some((p) => p.key === term.toLowerCase() || p.label.toLowerCase() === term.toLowerCase())) return { ...none, source: "query", choices: [] };
  const made = (key, source, choices = SERVICES.map((s) => s.key)) => ({ key, label: serviceOf(key).label, source, choices });
  const entry = findMerchant(model, term);
  const listed = (entry?.services ?? []).map((x) => serviceOf(x).key);
  const all = (first) => [...new Set([...first, ...SERVICES.map((x) => x.key)])];
  if (chosen && serviceOf(chosen)) return made(chosen, "choice", all(listed));
  // The sheet's own directory says what this merchant sells.
  if (listed.length) return made(listed[0], "directory", all(listed));
  const favourites = String(Object.entries(model.settings ?? {}).find(([k]) => /^favou?rite (stores|merchants)/i.test(k))?.[1] ?? "").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const rows = (model.transactions ?? []).filter((r) => r.type === "purchase" && r.merchant && r.status !== "excluded" && r.status !== "review" && (r.named ? r.merchant : storeName(r.merchant, favourites)).toLowerCase() === term.toLowerCase());
  const past = serviceFromHistory(rows);
  const known = merchantServices(term);
  if (known.length) return made(past && known.includes(past) ? past : known[0], past && known.includes(past) ? "history" : "merchant", [...known, ...SERVICES.map((x) => x.key).filter((k) => !known.includes(k))]);
  if (past) return made(past, "history");
  return none;
}

// Ranked options for one purchase: the store or purchase type, an optional
// amount, and how the user will pay ("any", "wallet" or "card").
//
// Per card, a rule that names the store wins. Otherwise the best of the
// category rules and the everyday rates applies. Rules that have ended, whose
// cap is used up, or that need a way to pay the store does not take or the
// user did not choose, are left out, so the ordinary rates take over.
export function recommend(model, today, query, amount = null, { masked = false, category = "", method: asked = "any", service = "", scope: who = "mine", channel: where = "any" } = {}) {
  // Whose cards are compared: the user's own, the whole household, or only
  // the cards of others in it. Household cards come from their own tab and
  // carry no balance, limit or deadline: those stay unknown.
  const source = who === "household" ? [...(model.benefits ?? []), ...(model.householdBenefits ?? [])] : who === "others" ? model.householdBenefits ?? [] : model.benefits ?? [];
  // "wallet:samsung pay" names the wallet; plain "wallet" is any of them.
  const method = asked.startsWith("wallet") ? "wallet" : asked;
  const walletAsked = asked.startsWith("wallet:") ? asked.slice(7) : "";
  // A cap group is one allowance shared by several rules of a card. What
  // any one of them records about it holds for all: used up ends them all,
  // and a recorded remainder is the remainder for each. An allowance of
  // statement credit is kept apart from a cap of another kind, even under
  // the same group name: what is left of one says nothing of the other.
  const groupKey = (r) => (r.capGroup ? `${r.household ? r.owner : ""}|${r.card}|${r.capGroup}|${creditCap(r) ? "credit" : ""}`.toLowerCase() : "");
  const groups = new Map();
  for (const r of source) {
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
  // What the cap limits: the extra reward itself (a bonus of up to $X), the
  // spending that earns the rate (the first $X of purchases), or the
  // statement credit paid out. Only the sheet's own column says the last.
  const capUnit = (r) => r.capUnit || (/\$[\d,.]+\s*(in |of )?(extra |bonus |additional )*(daily cash|cash ?back|rewards?|bonus)/i.test(`${r.cap} ${r.notes}`) ? "reward" : "spend");
  const spent = (r) => isExhausted(r) || (r.capGroup && (groups.get(groupKey(r)).spent || groups.get(groupKey(r)).remaining === 0));
  const entry = findMerchant(model, query);
  // Where the purchase is made: chosen, or plain from the merchant's name
  // (a web address). A rule limited to one channel is left out of the others.
  // The sheet lists a store and a near-namesake apart: keep them apart.
  const exact = Boolean(entry && (model.merchants ?? []).some((m) => m !== entry && canonical(m.name) === canonical(entry.name)));
  const web = /\.(com|net|org|io|co)\b|\bonline\b/i.test(entry?.name ?? query);
  // When the sheet lists the website as its own merchant, the plain name is the physical store.
  const place = where !== "any" ? where : web ? "online" : exact ? "store" : "any";
  const current = source.filter((r) => r.eligibility !== "no" && runsOn(r, today) && !(r.channel && place !== "any" && r.channel !== place)).filter((r) => r.rate !== null && !r.invalid && ruleState(r, today) === "active" && !spent(r));
  const active = current.filter((r) => r.membershipHeld !== false);
  // A rate that adds to the card's other rates is not an answer on its
  // own: it is added to whichever rate applies.
  const rules = active.filter((r) => !isMultiplier(r) && r.stacking !== "adds" && !r.fixed);
  // Fixed amounts of money (a $7 credit) are listed beside a card, never ranked as a rate.
  const fixedRules = active.filter((r) => r.fixed && !isMultiplier(r));
  const names = [...new Set([query, ...(entry ? [entry.name, ...entry.aliases] : [])].map((n) => n.trim()).filter(Boolean))];
  const accounts = buildCards(model, today);
  const welcomeOffers = assignOffers(model).byAccount;
  const money = (cents) => formatCents(cents, { masked, currency: model.currency });
  // How the store can be paid: the sheet's directory first, then the few
  // public facts the app knows.
  // A directory row replaces what the app assumes about the store; a blank
  // in it means not known, never yes or no.
  const known = entry ? {} : acceptance(query);
  const store = { ...known, ...(entry?.wallet === false ? { wallet: false, note: `${entry.name} does not take phone wallets, so rates that need one are left out.` } : entry?.wallet === true ? { wallet: true } : {}), ...(entry?.networks.length ? { networks: entry.networks, note: `${entry.name} takes ${entry.networks.map((n) => n[0].toUpperCase() + n.slice(1)).join(" or ")} cards only.` } : {}) };
  // How the purchase will be paid. A store that takes no phone wallet is
  // paid with the card, whatever was picked.
  const pay = store.wallet === false ? "card" : method;
  const adds = active.filter((r) => r.stacking === "adds" && !isMultiplier(r));
  const byCard = new Map();
  // A household card with the same name as one of the user's stays its own card.
  const keyOf = (r) => `${r.household ? `${r.owner}\u0000` : ""}${r.card}`;
  for (const rule of rules) byCard.set(keyOf(rule), [...(byCard.get(keyOf(rule)) ?? []), rule]);

  const options = [];
  for (const [cardKey, all] of byCard) {
    const card = all[0].card;
    const mine = (r) => keyOf(r) === cardKey;
    const everyday = (r) => (r.appliesTo ? r.appliesTo === "everyday" : r.merchants?.length || r.types?.length ? false : isGeneral(scope(r).covered) || walletOnly(r));
    const kinds = new Map(all.map((r) => [r, everyday(r) ? null : match(r, names, category, service, exact)]));
    // A payment method rules a rate in or out in both directions: paying
    // with the card leaves out wallet rates, and paying by phone leaves
    // out rates that need the card itself. A partner rate needs the wallet.
    const fits = (r, how) => !(how === "card" && (usesWallet(r) || kinds.get(r)?.partner)) && !(how === "wallet" && usesCard(r)) && !(how === "wallet" && walletAsked && usesWallet(r) && walletName(r) && walletName(r) !== walletAsked);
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
    // A household card is not one of the user's accounts: nothing about
    // its balance or limit is known or looked up.
    const household = all[0].household;
    const account = household ? null : accounts.find((a) => sameAccount(card, a)) ?? null;
    const cautions = [];
    let blocked = false, networkUnknown = false;
    const network = cardNetwork(card, account, all);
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
    // A multiplier is its own offer with its own limits. It is used for a
    // rate only when it fits how the purchase is paid, covers this kind of
    // purchase when it names any, and is the same kind of reward. Otherwise
    // it is left out rather than worked out wrongly.
    const multipliers = active.filter((r) => isMultiplier(r) && mine(r));
    const multKinds = new Map(multipliers.map((m) => [m, m.merchants?.length || m.types?.length || m.appliesTo === "merchants" || m.appliesTo === "types" ? match(m, names, category, service, exact) : "all"]));
    const matchFor = (rule, how) => multipliers.find((m) => fits(m, how) && multKinds.get(m) && (m.currency ? !["points", "credit", "restricted"].includes(m.currency) : true)) ?? null;
    const openOf = (matchRule) => (matchRule ? [!matchConfirmed(matchRule) ? "the match is not confirmed" : "", needsActivation(matchRule) ? "the match needs activation" : "", (matchRule.cap || matchRule.capGroup) && !capKnown(matchRule) ? "how much of the match cap is used is not recorded" : "", matchRule.eligibility === "unknown" ? "eligibility for the match is not confirmed" : "", matchRule.membership && matchRule.membershipHeld !== true ? `the match needs ${matchRule.membership}` : ""].filter(Boolean) : []);
    // A welcome offer this card still has open, when the sheet confirms it:
    // the purchase counts towards it. Said beside the rate, never added to it.
    const listed = household ? null : (model.accounts ?? []).find((a) => sameAccount(card, a));
    const welcome = (listed ? welcomeOffers.get(listed) ?? [] : []).find((o) => offerState(o, today) === "open" && offerConfirmed(o) && /spend|purchas/i.test(`${o.requirement} ${o.offer}`) && /bonus|welcome|sign.?up|intro/i.test(`${o.offer} ${o.reward} ${o.status}`)) ?? null;
    const bonus = welcome ? `Also counts towards this card's welcome offer${welcome.requirement ? `: ${welcome.requirement}` : ""}${welcome.progress && !masked ? ` (progress recorded: ${welcome.progress})` : ""}${welcome.deadline ? `, by ${formatDate(welcome.deadline, { year: true })}` : ""}` : "";
    const addKinds = new Map(adds.filter(mine).map((r) => [r, everyday(r) ? "everyday" : match(r, names, category, service, exact)]));
    const creditKinds = new Map(fixedRules.filter(mine).map((r) => [r, everyday(r) ? "everyday" : match(r, names, category, service, exact)]));
    const build = (rule, how = pay) => {
      const points = soft(rule);
      const matchRule = points ? null : matchFor(rule, how);
      const matchOpen = openOf(matchRule);
      const conditions = ruleConditions(rule, { masked, method: how });
      // A store matched only through its usual category may not code that way.
      const viaCategory = kinds.get(rule)?.kind === "category";
      if (viaCategory) conditions.unshift(kinds.get(rule).service ? `Only if the issuer treats this as ${kinds.get(rule).label.toLowerCase()} and counts it under “${rule.category}”` : `Only if the issuer counts this purchase as ${kinds.get(rule).label.toLowerCase()}`);
      if (kinds.get(rule)?.partner) conditions.unshift(`Partner merchants are set by the issuer and can change${how === "wallet" ? "" : "; pay with the phone wallet"}`);
      if (usesCard(rule) && how !== "card") conditions.unshift("Only when paying with the card itself, not a phone wallet");
      // Choosing to pay by phone says how the user wants to pay, not that the
      // store takes it. Only a rule that names the store settles that.
      const takesWallet = (kinds.get(rule)?.kind === "name" && !kinds.get(rule)?.partner) || (store.wallet === true && (!entry?.wallets?.length || !walletName(rule) || entry.wallets.includes(walletName(rule))));
      const needsWallet = usesWallet(rule) && !(how === "wallet" && takesWallet);
      // Whether the store takes this wallet is said as a condition however
      // the purchase is paid: one wallet being taken says nothing of another.
      if (usesWallet(rule) && !takesWallet) {
        const wanted = walletName(rule) ? walletName(rule).replace(/\b\w/g, (c) => c.toUpperCase()) : "the phone wallet";
        const listed = store.wallet === true && entry?.wallets?.length && walletName(rule) && !entry.wallets.includes(walletName(rule)) ? ` (your Merchant Directory lists ${entry.wallets.map((w) => w.replace(/\b\w/g, (c) => c.toUpperCase())).join(", ")} there, not ${wanted})` : "";
        conditions.unshift(`Only if ${entry?.name ?? "this store"} takes ${wanted}${listed}`);
      }
      // A capped rate with no record of how much is used may already be gone.
      const capUnknown = Boolean(rule.cap || rule.capGroup) && !capKnown(rule);
      if (capLeft(rule) !== null && !masked && rule.capGroup && rule.capRemaining === null) conditions.push(`${formatCents(capLeft(rule))} of the shared ${creditCap(rule) ? "statement credit" : "cap"} is left`);
      if (rule.nextReview && rule.nextReview < today) conditions.push(`Due for review since ${formatDate(rule.nextReview, { year: true })}${rule.checked ? ` (last checked ${rule.checked})` : ""}`);
      // Rates recorded as adding to the card's other rates for this purchase.
      // Each is checked on its own: it must fit how the purchase is paid,
      // be the same kind of reward and be paid at the same time. One that is
      // not is named, and not added.
      const stackable = adds.filter((r) => mine(r) && r !== rule && fits(r, how) && addKinds.get(r));
      const alike = (r) => soft(r) === points && isRestricted(r) === isRestricted(rule) && (r.timing === "deferred") === (rule.timing === "deferred") && !points;
      const extras = stackable.filter(alike);
      for (const r of stackable.filter((x) => !alike(x))) conditions.push(`A separate reward, not added in: ${formatRate(r)} from “${r.category}”${r.timing === "deferred" ? ", paid later" : ""}`);
      const credits = [...creditKinds].filter(([r, k]) => k && fits(r, how)).map(([r]) => { const c = ruleConditions(r, { masked, method: how }); return `${money(Math.round(r.rate * 100))} ${r.currencyText || (/credit/i.test(r.unit ?? "") ? "statement credit" : "credit")} for “${r.category}”${c.length ? ` (${c.join("; ")})` : ""}: a fixed amount, not a rate`; });
      const extraOpen = (r) => needsActivation(r) || !isConfirmed(r) || (Boolean(r.cap || r.capGroup) && !capKnown(r)) || (r.membership && r.membershipHeld !== true) || addKinds.get(r)?.kind === "category";
      for (const r of extras) { const c = ruleConditions(r, { masked, method: how }); conditions.push(`Includes +${trim(r.rate)}% from “${r.category}”${c.length ? ` (${c.join("; ")})` : ""}`); }
      const extra = extras.reduce((sum, r) => sum + r.rate, 0);
      const conditional = rule.eligibility === "unknown" || extras.some(extraOpen) || Boolean(rule.membership && rule.membershipHeld !== true) || Boolean(rule.channel && place === "any") || viaCategory || needsActivation(rule) || !isConfirmed(rule) || needsWallet || capUnknown || networkUnknown || Boolean(rule.endUnreadable);
      const factor = !matchRule || points ? null : (matchRule.rate === 2 && !/%/.test(matchRule.unit ?? "")) || (matchRule.rate === 100 && /%/.test(matchRule.unit ?? "")) || (matchRule.rate === 1 && !/%/.test(matchRule.unit ?? "")) ? 2 : null;
      // The standard rate for this same purchase paid the same way: the
      // best rule that fits it, is not a promotion, and needs nothing this
      // rule does not. A wallet rate is never the base of a card rate.
      const standard = every.filter((r) => r !== rule && !isPromo(r) && !soft(r) && r.rate <= rule.rate && (usesWallet(rule) || !usesWallet(r)) && (usesCard(rule) || !usesCard(r) || how === "card"));
      const next = [...standard].sort((a, b) => (kinds.get(b)?.kind === "name") - (kinds.get(a)?.kind === "name") || Number(isConfirmed(b) && !needsActivation(b)) - Number(isConfirmed(a) && !needsActivation(a)) || b.rate - a.rate)[0] ?? null;
      const base = next?.rate ?? 0;
      // A purchase larger than what is left of a cap earns the promotional
      // rate only on the part that fits; the rest earns the standard rate.
      const left = capLeft(rule);
      let cents = amount === null ? null : (amount * rule.rate) / 100, blended = rule.rate;
      if (amount !== null && amount > 0 && left !== null && !points) {
        const kind = capUnit(rule);
        const room = kind === "credit" ? (left * 100) / rule.rate : kind === "reward" ? (rule.rate > base ? (left * 100) / (rule.rate - base) : Infinity) : left;
        if (amount > room && kind === "credit") {
          // The credit stops at what is left of it. Whether the rest earns
          // the card's standard rate is not part of the rule: nothing is added.
          cents = left;
          blended = (cents / amount) * 100;
          conditions.push(`The statement credit stops at ${money(left)}. What the rest of this purchase earns is not recorded, so it is left out of this estimate`);
        } else if (amount > room) {
          cents = (room * rule.rate + (amount - room) * base) / 100;
          blended = (cents / amount) * 100;
          conditions.push(`Only ${money(Math.round(room))} of this purchase earns ${trim(rule.rate)}% before the cap is reached. ${next ? `The rest earns ${trim(base)}%` : "The rest earns the card's standard rate, which is not recorded, so it is left out of this estimate"}`);
        }
      }
      const crossed = Math.abs(blended - rule.rate) > 0.001;
      // Each added rate is held to its own cap: only the part of the
      // purchase that fits earns it.
      if (extra && amount !== null && amount > 0) {
        for (const r of extras) {
          const own = capLeft(r);
          const room = own === null ? amount : capUnit(r) === "spend" ? own : (own * 100) / r.rate;
          const part = Math.min(amount, room);
          cents += (part * r.rate) / 100;
          if (part < amount) conditions.push(`Only ${money(Math.round(part))} of this purchase earns the +${trim(r.rate)}% from “${r.category}” before its cap is reached`);
        }
        blended = (cents / amount) * 100;
      } else if (extra) blended += extra;
      const unitName = rule.currencyText && !/^restricted$/i.test(rule.currencyText) ? rule.currencyText : String(rule.unit ?? "").replace(/[%x×]/gi, "").trim() || "restricted credit";
      const reward = amount === null ? null : isRestricted(rule) ? (/x|×/i.test(rule.unit ?? "") ? null : `${money(Math.round(cents))} in ${unitName}`) : points ? `${Math.round((amount / 100) * rule.rate).toLocaleString("en-US")} points` : money(Math.round(cents));
      const matchedRate = factor ? blended * factor : null;
      const later = matchRule && !points ? {
        rate: matchedRate, sure: matchOpen.length === 0, reward: matchedRate === null || amount === null ? null : money(Math.round(cents * factor)),
        text: `${matchedRate === null ? "A cashback match applies later to what this card earns" : `${trim(matchedRate)}% in total once the cashback match is paid`}${matchRule.end ? ` (match ends ${formatDate(matchRule.end, { year: true })})` : ""}${matchOpen.length ? `, but ${matchOpen.join(" and ")}` : ""}`,
      } : null;
      const isNamed = kinds.get(rule)?.kind === "name";
      const reason = isNamed ? `This card has a rate for ${query.trim()} itself` : viaCategory ? (kinds.get(rule).service ? `${query.trim()} taken as ${kinds.get(rule).label.toLowerCase()}, which “${rule.category}” covers` : `${query.trim()} usually counts as ${kinds.get(rule).label.toLowerCase()}`) : walletOnly(rule) ? "A pay-method rate that works at any store taking it" : "This card's everyday rate";
      // The rate shown is the one this purchase really earns: the blended
      // rate when it runs past a cap, the rule's own rate otherwise.
      const rateText = crossed ? `${trim(blended)}% on this purchase` : extra ? `${trim(blended)}%${Math.abs(blended - rule.rate - extra) > 0.001 ? " on this purchase" : ""}` : formatRate(rule);
      return { card, rule, specific: isNamed || viaCategory, named: isNamed, viaCategory, conditional, points, rate: rule.rate, blended, crossed, effective: later?.sure && matchedRate !== null ? matchedRate : blended,
        // What the card could come to in the end if every condition holds,
        // match included, and whether all of that is confirmed.
        potential: matchedRate ?? blended, potentialSure: !conditional && (later ? later.sure : true), bonus, rateText,
        owner: rule.owner ?? "", household: Boolean(rule.household), restricted: isRestricted(rule), credits,
        needs: usesWallet(rule) ? (walletName(rule) ? walletName(rule).replace(/\b\w/g, (c) => c.toUpperCase()) : "a phone wallet") : usesCard(rule) ? "the card itself" : "",
        timing: rule.timing === "deferred" ? "Paid later" : later ? "Paid with the purchase; the match is paid later" : rule.timing === "immediate" ? "Paid with the purchase" : "",
        deferred: rule.timing === "deferred", earned: amount === null || points ? null : Math.round(cents), fullRate: formatRate(rule), reward, match: later, reason, conditions, cautions, blocked, confirmed: isConfirmed(rule), notes: rule.notes, method: how };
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
  const notes = [entry?.notes ?? "", store.wallet === false && method !== "card" ? store.note : "", store.networks ? store.note : ""].filter(Boolean);
  // When the best rate depends on something not confirmed (activation, how
  // the store is coded, whether it takes the phone wallet), also name the
  // best rate that needs none of that: the card itself, at a confirmed rate.
  const sure = best?.conditional ? usable.map((o) => (o.conditional ? o.fallback : o)).filter((o) => o && !o.points).sort(order)[0] ?? null : null;
  // Two separate orders, never blended into one figure: what the purchase
  // earns now, and what it could come to in the end once a later match or
  // doubling is paid. The second lists unconfirmed promises too, each with
  // its conditions, so "highest possible" is never read as "certain".
  const cash = usable.filter((o) => !o.points);
  // A reward that is only paid later (a yearly certificate) is not money back now.
  const now = cash.filter((o) => !o.deferred).sort((a, b) => b.blended - a.blended || b.rate - a.rate);
  const later = [...cash].sort((a, b) => b.potential - a.potential || b.blended - a.blended);
  // The best answer that depends on nothing unconfirmed, and the best that does.
  // A second, different card. When the first choice hangs on something
  // unconfirmed, the backup is the one with nothing unresolved if there is one.
  const spare = usable.filter((o) => o !== best && !(o.card === best?.card && o.owner === best?.owner));
  // Each other card is judged by what it is sure to pay: its confirmed
  // rate, which may be lower than its headline offer. Only when no other
  // card has a confirmed rate is a conditional one offered as backup.
  const solid = spare.map((o) => (o.conditional ? o.fallback : o)).filter((o) => o && !o.points && !o.blocked).sort(order);
  const backup = solid[0] ?? spare.find((o) => !o.points) ?? spare[0] ?? null;
  const verified = best && !best.conditional ? best : sure;
  const conditionalBest = best?.conditional ? best : null;
  const pointsBest = usable.find((o) => o.points && !o.restricted) ?? null;
  // Promotions that could beat the answer if the purchase turns out to be
  // of their kind. Named so an everyday rate is never the silent answer.
  const shown = new Set(options.map((o) => o.rule));
  const possible = matched ? [] : rules.filter((r) => !shown.has(r) && !soft(r) && r.appliesTo !== "everyday" && r.rate > (best?.blended ?? 0) && !(r.merchants?.length && !r.types?.length) && !isGeneral(scope(r).covered) && !walletOnly(r))
    .sort((a, b) => b.rate - a.rate).slice(0, 3).map((r) => ({ card: r.card, owner: r.household ? r.owner || "Household" : "", rate: r.rate, category: r.category, end: r.end }));
  // What paying by card costs or forgoes at this merchant, from the sheet:
  // a card fee, or a discount for paying another way. A reward is only
  // worth what is left after them.
  let savings = null;
  if (entry && (entry.cardFee || entry.discount)) {
    const top = [...cash].sort((a, b) => b.blended - a.blended)[0] ?? null;
    const fee = entry.cardFee ?? 0, off = entry.discount ?? 0;
    const netRate = top ? top.blended - fee : null;
    const net = top && top.earned !== null ? top.earned - Math.round((amount * fee) / 100) - off : null;
    // The bill size above which a card comes out ahead of the discount.
    const breakEven = off && netRate !== null && netRate > 0 ? Math.ceil((off * 100) / netRate) : null;
    savings = { merchant: entry.name, fee: entry.cardFee, discount: entry.discount, needs: entry.discountNeeds, card: top?.card ?? null, rate: top?.blended ?? null, netRate, net, netText: net === null ? null : money(Math.abs(net)), ahead: net === null ? (off ? null : netRate !== null && netRate > 0) : net > 0, breakEven: breakEven === null ? null : money(breakEven), discountText: off ? money(off) : null, sure: Boolean(top && !top.conditional) };
  }
  return { query, options, matched, best, sure, notes, now, later, verified, conditional: conditionalBest, points: pointsBest, possible, savings, merchant: entry, backup, scope: who };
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
