// MoneySpace refresh engine for Google Apps Script.
// Built by refresh-engine/build.mjs. Do not edit: change the modules and build again.

const __m = {};
// ---- src/money.mjs
__m.money = (function () {
// Money is held as integer cents everywhere. null means "unknown", never zero.

function toCents(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) : null;
  let text = String(value).trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  text = text.replace(/rs\.?|inr|usd/gi, "").replace(/[$₹,\s]/g, "");
  if (text.startsWith("-")) { negative = !negative; text = text.slice(1); }
  else if (text.startsWith("+")) text = text.slice(1);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const padded = (fraction + "000").slice(0, 3);
  let cents = Number(whole || "0") * 100 + Number(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1;
  return negative ? -cents : cents;
}

const sumCents = (values) => values.reduce((total, v) => total + (v ?? 0), 0);

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Rupees use Indian digit grouping (₹1,23,456.00). Amounts in different
// currencies are never added together or converted.
const FORMATS = { USD: usd, INR: new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }) };

function formatCents(cents, { masked = false, unknown = "Unknown", currency = "USD" } = {}) {
  if (cents === null || cents === undefined) return unknown;
  if (masked) return "••••";
  return (FORMATS[currency] ?? usd).format(cents / 100);
}

function formatPercent(ratio, { masked = false, unknown = "Unknown" } = {}) {
  if (ratio === null || ratio === undefined) return unknown;
  if (masked) return "••%";
  return (ratio * 100).toFixed(1) + "%";
}

return { toCents, sumCents, formatCents, formatPercent };
})();

// ---- src/dates.mjs
__m.dates = (function () {
// Dates are plain calendar days as "YYYY-MM-DD" strings. No time zones are
// involved in comparisons, so a due date never shifts by a day.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n) => String(n).padStart(2, "0");

function build(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

// Accepts ISO text, US m/d/yyyy, "Dec 18, 2026", or a Google Sheets serial number.
function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 1 || value > 80000) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return build(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const text = String(value).trim();
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (m) return build(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return build(+m[3], +m[1], +m[2]);
  m = text.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    return month < 0 ? null : build(+m[3], month + 1, +m[2]);
  }
  return null;
}

// Accepts "2026-12", a full date, or a Sheets serial. Returns "YYYY-MM" or null.
function parseMonth(value) {
  if (typeof value === "string") {
    const m = value.trim().match(/^(\d{4})-(\d{1,2})$/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad(+m[2])}`;
  }
  const date = parseDate(value);
  return date ? date.slice(0, 7) : null;
}

const dayNumber = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

function addDays(iso, days) {
  const d = new Date((dayNumber(iso) + days) * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// Whole calendar days from `from` to `to`. Negative when `to` is earlier.
const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function previousMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

const NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function formatDate(iso, { year = false } = {}) {
  if (!iso) return "Unknown";
  const [y, m, d] = iso.split("-").map(Number);
  return `${NAMES[m - 1]} ${d}${year ? `, ${y}` : ""}`;
}

function formatMonth(month) {
  if (!month) return "Unknown";
  const [y, m] = month.split("-").map(Number);
  return `${FULL[m - 1]} ${y}`;
}

function relativeDays(days) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

return { parseDate, parseMonth, addDays, daysBetween, todayISO, previousMonth, formatDate, formatMonth, relativeDays };
})();

// ---- src/merchants.mjs
__m.merchants = (function () {
// What kind of purchase a merchant usually is. General, public knowledge
// about well-known businesses: nothing here says which of them the user
// deals with, and no reward rate lives here. Rates and offers come only
// from the sheet's Card Benefits tab.
//
// A merchant can sell more than one kind of thing (an internet bill and a
// mobile plan from the same company), and issuers do not always treat them
// alike. Every service a merchant is known for is listed, the usual one
// first, so the page can say which it assumed and let the user change it.

// The kinds of purchase a reward rule can be about. `words` is what a rule's
// own text has to mention for the rule to cover that kind. Where a broader
// group may or may not include it (a phone bill under "utilities"), the
// group is listed too, and the match always carries the condition that the
// issuer decides.
const SERVICES = [
  { key: "groceries", label: "Groceries", words: /grocer|supermarket/i },
  { key: "restaurants", label: "Restaurants", words: /restaurant|dining|\bfood\b|cafe/i },
  { key: "delivery", label: "Food delivery", words: /deliver|restaurant|dining|take.?out/i },
  { key: "wholesale", label: "Wholesale clubs", words: /wholesale|warehouse club/i },
  { key: "department", label: "Department stores", words: /department/i },
  { key: "shopping", label: "Shopping", words: /shopping|department|retail|general merchandise/i },
  { key: "gas", label: "Gas", words: /\bgas\b(?! (bill|company|utility|service))|fuel|gas stations?/i },
  { key: "travel", label: "Travel", words: /travel|flight|airline|transit|rideshare|ride.?shar/i },
  { key: "hotels", label: "Hotels", words: /hotel|lodging/i },
  { key: "streaming", label: "Streaming", words: /stream|digital entertainment/i },
  { key: "entertainment", label: "Entertainment", words: /entertain|movie|streaming/i },
  { key: "internet", label: "Internet and cable", words: /internet|cable|broadband|telecom|utilit/i },
  { key: "phone", label: "Phone bill", words: /\bphone|wireless|cellular|cell ?phone|mobile (service|plan|phone)|telecom|utilit/i },
  { key: "utilities", label: "Utilities", words: /utilit|electric|\bwater\b|natural gas|\benergy\b|internet/i },
  { key: "software", label: "Subscriptions", words: /software|subscription|\bai\b/i },
];
const flatKey = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// A category by its key or its label. One the sheet names that is not in
// the list above is still a category: a rule covers it when the rule's own
// text or purchase types say the same words.
function serviceOf(key) {
  const name = String(key ?? "").trim();
  if (!name) return null;
  const known = SERVICES.find((s) => s.key === name.toLowerCase() || flatKey(s.label) === flatKey(name));
  return known ?? { key: name.toLowerCase(), label: name[0].toUpperCase() + name.slice(1), words: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i"), custom: true };
}

// Statement spellings and brand names to the services they are known for.
const CATALOG = [
  // Internet, cable and phone companies. The first service is the usual one.
  [/^(spectrum|charter)\b|^(xfinity|comcast)\b|^cox\b|^optimum\b|^frontier\b|^centurylink\b|^google fiber\b|^starlink\b/i, ["internet", "phone"]],
  [/^at ?& ?t\b|^att\b|^verizon\b/i, ["phone", "internet"]],
  [/^t-?mobile\b|^mint mobile\b|^visible\b|^cricket\b|^boost mobile\b|^us cellular\b|^google fi\b/i, ["phone"]],
  // Power, water and gas companies, by the words such names carry.
  [/\b(electric(ity)?|energy|power ?(&|and) ?light|utilit(y|ies)|water (district|dept|department|works|utility|company|authority|service)|sewer|gas (company|service|utility)|natural gas)\b|^(con ?ed(ison)?|pg ?& ?e|duke|dominion|national grid|pseg|entergy|xcel|socalgas|ladwp)\b/i, ["utilities"]],
  // Food delivery, restaurants and coffee.
  [/^(door ?dash|uber ?eats|grub ?hub|postmates|seamless|caviar)\b/i, ["delivery", "restaurants"]],
  [/^(mcdonald'?s|starbucks|chipotle|subway|taco bell|chick-?fil-?a|domino'?s|dunkin|panera|wendy'?s|burger king|kfc|pizza hut|shake shack|sweetgreen|panda express|five guys|olive garden)\b/i, ["restaurants"]],
  // Groceries, wholesale clubs, superstores and department stores.
  [/^(kroger|safeway|publix|trader joe'?s|whole ?foods|aldi|h-?e-?b|wegmans|albertsons|sprouts|food lion|giant|stop ?& ?shop|ralphs|meijer|instacart|fresh direct)\b/i, ["groceries"]],
  [/^(costco|sam'?s club|bj'?s)\b/i, ["wholesale"]],
  [/^(wal-?mart|target)\b/i, ["shopping", "groceries"]],
  [/^(macy'?s|nordstrom|kohl'?s|jc ?penney|dillard'?s|bloomingdale'?s|saks|neiman marcus)\b/i, ["department", "shopping"]],
  // Streaming and software subscriptions.
  [/^(netflix|hulu|disney ?(\+|plus)|spotify|hbo|max\b|peacock|paramount ?(\+|plus)|youtube (tv|premium|music)|apple (tv|music)|sling|fubo|pandora|audible)/i, ["streaming", "software"]],
  [/^(adobe|microsoft 365|office 365|dropbox|openai|chatgpt|claude|anthropic|github|notion|google one|icloud|canva|zoom|slack|1password|grammarly)\b/i, ["software"]],
  // Fuel, travel and hotels.
  [/^(shell|chevron|exxon|mobil|bp|texaco|sunoco|valero|marathon|speedway|circle k|76|arco|wawa)\b/i, ["gas"]],
  [/^(uber|lyft|delta|united|american airlines|southwest|jetblue|alaska air|amtrak|expedia|airbnb|booking\.com)\b/i, ["travel"]],
  [/^(marriott|hilton|hyatt|ihg|holiday inn|best western|wyndham|sheraton|westin)\b/i, ["hotels"]],
];

// The services a merchant is known for, the usual one first; empty when the
// name is not recognised. A word in the name that says the service outright
// ("Spectrum Mobile") moves that service to the front.
function merchantServices(name) {
  const clean = String(name ?? "").trim();
  if (!clean) return [];
  const hit = CATALOG.find(([pattern]) => pattern.test(clean));
  if (!hit) return [];
  const list = [...hit[1]];
  const said = /\b(mobile|wireless|cell(ular)?|phone)\b/i.test(clean) ? "phone" : /\b(internet|cable|broadband|fiber|wifi|tv)\b/i.test(clean) ? "internet" : "";
  return said && list.includes(said) ? [said, ...list.filter((k) => k !== said)] : list;
}

// The kind of purchase a recorded category describes, when its words say so.
function serviceFromCategory(category) {
  const text = String(category ?? "");
  if (!text.trim()) return null;
  const direct = [["internet", /internet|cable|broadband/i], ["phone", /\bphone|wireless|cellular|mobile (service|plan)/i], ["utilities", /utilit|electric|\bwater\b|natural gas|energy bill/i], ["delivery", /food delivery|delivery/i], ["restaurants", /restaurant|dining|cafe|coffee/i], ["groceries", /grocer|supermarket/i], ["wholesale", /wholesale|warehouse club/i], ["department", /department/i], ["gas", /\bgas\b|fuel/i], ["hotels", /hotel|lodging/i], ["travel", /travel|flight|airline|transit|rideshare/i], ["streaming", /stream/i], ["software", /software|subscription|\bai\b/i], ["entertainment", /entertain|movie/i], ["shopping", /shopping|retail|general merchandise/i]];
  return direct.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

// What kind of purchase past records say a store is, when they agree: at
// least two purchases, and three in four of the classified ones saying the
// same thing. Anything less is not relied on.
function serviceFromHistory(rows) {
  const counts = new Map();
  let known = 0;
  for (const r of rows) { const key = serviceFromCategory(`${r.subcategory ?? ""} ${r.category ?? ""}`); if (key) { counts.set(key, (counts.get(key) ?? 0) + 1); known += 1; } }
  if (known < 2) return null;
  const [key, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return n / known >= 0.75 ? key : null;
}

// One spelling per card network; anything else is kept as written.
const networkName = (value) => { const v = String(value ?? "").trim().toLowerCase(); return /visa/.test(v) ? "visa" : /master ?card|^mc$/.test(v) ? "mastercard" : /amex|american express/.test(v) ? "amex" : /discover/.test(v) ? "discover" : v; };

return { SERVICES, serviceOf, merchantServices, serviceFromCategory, serviceFromHistory, networkName };
})();

// ---- src/ledger.mjs
__m.ledger = (function () {
// The transaction ledger: what counts as spending, how a row is signed, what
// kind of movement it is, and how the ledger and the monthly summaries make
// one set of spending figures without ever adding the two together.
// No imports, so every other module can use it.

const NOT_SPENDING = /invest|transfer|card payment|repay|remittance/i;
const flat = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();

// Purchases and their refunds are spending. Repayments, transfers, deposits
// and investment purchases are not, whatever store they name.
// A row the sheet marks Excluded or Review is never spending; one it marks
// Included is, and that covers fees and interest too, whatever their type.
const isSpending = (row) => (row.status ? row.status === "included" : (row.type === "purchase" || row.type === "refund") && !NOT_SPENDING.test(row.category));

// Purchases count up, refunds count down, whatever sign the sheet used.
// A row the sheet classified keeps its own sign: money out is positive.
const signed = (row) => (row.amount === null ? 0 : row.type === "refund" ? -Math.abs(row.amount) : row.status && row.type !== "purchase" ? row.amount : Math.abs(row.amount));

// What kind of movement a row is. Finer than its type, and used only to
// show and group rows: a fee, a purchase, a refund, a card repayment, a
// payment reversal, income, money put into investments, or a transfer.
const KINDS = { purchase: "Purchase", fee: "Fee or interest", refund: "Refund", repayment: "Card repayment", reversal: "Payment reversal", income: "Income", investment: "Investment funding", transfer: "Transfer", other: "Other" };

function activityKind(rawType, category, type, status = "") {
  const own = flat(rawType), cat = flat(category);
  if (/revers|returned|bounced/.test(own) && /payment|repay/.test(`${own} ${cat}`)) return "reversal";
  if (/payment|repay/.test(own)) return "repayment";
  if (/\bfees?\b|finance charge|interest (charge|expense|paid)/.test(own)) return "fee";
  if (/\brefund|\breversal|\breturn(ed|s)?\b|\bchargeback|^credit$|statement credit|\bcredit (adjustment|memo|voucher)/.test(own)) return "refund";
  if (/invest|brokerage|contribution/.test(own)) return "investment";
  if (/transfer|remit|p2p|peer|zelle|venmo|wire/.test(own)) return /invest|brokerage|retirement/.test(cat) ? "investment" : "transfer";
  if (/income|salary|payroll|paycheck|interest|dividend|deposit/.test(own)) return "income";
  // A row the sheet keeps out of spending says what it is in its category.
  if (status && status !== "included") {
    if (/revers|returned payment/.test(cat)) return "reversal";
    if (/card payment|repay|credit card/.test(cat)) return "repayment";
    if (/invest|brokerage|retirement/.test(cat)) return "investment";
    if (/income|salary|payroll|paycheck|interest|dividend/.test(cat)) return "income";
    if (/transfer|remit|family|p2p|peer|zelle|venmo|wire|sent|internal/.test(cat)) return "transfer";
  }
  if (type === "payment") return "repayment";
  if (type === "transfer") return /invest/.test(cat) ? "investment" : "transfer";
  if (type === "deposit") return "income";
  if (type === "refund") return "refund";
  if (type === "purchase") return /\bfees?\b|interest charge/.test(cat) && !/bank fees? waiv/.test(cat) ? "fee" : "purchase";
  return "other";
}

// An unidentified record under one dollar is a minor adjustment: not worth a
// review, never spending. It is only set aside here; the source record is
// kept as written and can still be listed. A purchase, refund, fee or
// interest charge the source classified is never minor, whatever its size.
const MINOR_CENTS = 100;
const isMinor = (row) => row.status === "review" && row.amount !== null && Math.abs(row.amount) < MINOR_CENTS;

// Which group of activity a row belongs to. Every row is in exactly one, so
// a repayment or a transfer can never be read as spending.
function section(row) {
  if (isMinor(row)) return "ignored";
  if (row.status === "review") return "review";
  if (isSpending(row)) return "spending";
  if (row.kind === "repayment" || row.kind === "reversal") return "repayments";
  if (row.kind === "income") return "income";
  return "transfers";
}

// A card repayment or a move between the user's own accounts is often
// recorded twice: once leaving one account, once arriving in the other.
// Two records are one movement only when the evidence says so: the same
// kind of record, the same amount in opposite directions, two different
// listed accounts, and dates no more than PAIR_DAYS apart. A repayment must
// also leave an account that is not a card and arrive on one that is. An
// equal amount alone never pairs two records, and a record whose account is
// not known is never paired. A reversed payment is counted on its own and is
// not taken off anything.
//
// The records carry no shared payment reference, so a pair is inferred, not
// confirmed, and it is made only when it is the single possibility: the
// record leaving has exactly one record that could be its arrival, and that
// one has no other record it could belong to. Where two or more could fit,
// none is chosen, by date or otherwise; the records stay apart and each
// side is reported as recorded.
//
// `rows` is every record of the group, across months, so a movement that
// leaves on the last day of a month still finds its other side. A pair is
// counted in the month its money left. `accountOf(row)` gives the listed
// account, or null when it cannot be told.
const PAIR_DAYS = 5;
function moneyMoved(rows, month, accountOf = () => null) {
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const known = rows.filter((r) => r.date && r.amount !== null && r.amount !== 0);
  const reversed = known.filter((r) => r.kind === "reversal"), plain = known.filter((r) => r.kind !== "reversal");
  const outs = plain.filter((r) => r.amount > 0).sort((a, b) => a.date.localeCompare(b.date)), ins = plain.filter((r) => r.amount < 0);
  const fits = (o, i) => {
    if (-i.amount !== o.amount || i.kind !== o.kind || Math.abs(day(i.date) - day(o.date)) > PAIR_DAYS) return false;
    const from = accountOf(o), to = accountOf(i);
    if (!from || !to || to === from) return false;
    return o.kind !== "repayment" || (to.type === "credit" && from.type !== "credit");
  };
  const pairs = [];
  for (const o of outs) {
    const could = ins.filter((i) => fits(o, i));
    if (could.length === 1 && outs.filter((x) => fits(x, could[0])).length === 1) pairs.push([o, could[0]]);
  }
  const paired = new Set(pairs.flat()), here = (r) => r.date.startsWith(month);
  const sum = (list) => list.reduce((t, r) => t + Math.abs(r.amount), 0);
  const both = pairs.filter(([o]) => here(o)).map(([o]) => o);
  const outOnly = outs.filter((r) => here(r) && !paired.has(r)), inOnly = ins.filter((r) => here(r) && !paired.has(r));
  const back = reversed.filter(here);
  return {
    pairs: both.length, matched: sum(both), outOnly: { count: outOnly.length, total: sum(outOnly) }, inOnly: { count: inOnly.length, total: sum(inOnly) },
    reversed: { count: back.length, total: sum(back) },
    // Each side as recorded, for when the two cannot be told apart.
    out: sum(both) + sum(outOnly), in: sum(both) + sum(inOnly),
    records: both.length * 2 + outOnly.length + inOnly.length,
    // One figure is sound only when no record is left over on both sides at once.
    settled: !outOnly.length || !inOnly.length,
    total: sum(both) + sum(outOnly) + sum(inOnly),
  };
}

// One set of monthly spending rows from two sources, chosen by what is
// recorded and never by which figure is larger: a refund or a correction
// can rightly make the ledger smaller than an older summary.
//
// Coverage is only what the ledger actually holds. An account is covered
// for a month when the ledger has at least one row for that account in
// that month. Nothing is inferred for the months in between: rows in
// January and March say nothing about February.
//
// - An account and month the ledger holds: the ledger is the only source.
// - A summary row that names an account (Account ID) is used for every
//   month the ledger holds nothing for that account.
// - A summary row that names no account cannot be matched to anything. It
//   is used only for a month the ledger does not touch at all; otherwise it
//   is left out and reported, never added to transactions.
// The two sources are never added together for the same account and month.
function mergeSpending(summary, transactions) {
  const basis = new Map();
  const all = (transactions ?? []).filter((r) => r.status && r.date);
  const ledger = all.filter((r) => isSpending(r) && r.amount !== null);
  if (!all.length) return { spending: summary, basis };
  const touched = new Set(), held = new Set();
  for (const r of all) {
    const month = r.date.slice(0, 7);
    touched.add(month);
    if (r.accountId) held.add(`${month}|${flat(r.accountId)}`);
  }
  const covered = (id, month) => held.has(`${month}|${flat(id)}`);
  const cells = new Map(), led = new Map(), sum = new Map(), count = new Map();
  for (const r of ledger) {
    const month = r.date.slice(0, 7), category = r.category || "Needs review", amount = signed(r);
    const key = `${month}|${category}|${r.account}`;
    const cell = cells.get(key) ?? { month, category, amount: 0, source: r.account || "Transactions", accountId: r.accountId || "", fromLedger: true };
    cell.amount += amount;
    cells.set(key, cell);
    led.set(month, (led.get(month) ?? 0) + amount);
    count.set(month, (count.get(month) ?? 0) + 1);
  }
  for (const r of summary) sum.set(r.month, (sum.get(r.month) ?? 0) + r.amount);
  const total = (list) => list.reduce((t, r) => t + r.amount, 0);
  const spending = [];
  for (const month of new Set([...touched, ...sum.keys()])) {
    const rows = summary.filter((r) => r.month === month);
    if (!touched.has(month)) {
      basis.set(month, { basis: "summary", ledger: null, summary: sum.get(month) ?? null, count: 0, kept: 0, unallocated: 0 });
      spending.push(...rows);
      continue;
    }
    const kept = rows.filter((r) => r.accountId && !covered(r.accountId, month));
    const unnamed = rows.filter((r) => !r.accountId);
    basis.set(month, { basis: "ledger", ledger: led.get(month) ?? 0, summary: sum.has(month) ? sum.get(month) : null, count: count.get(month) ?? 0, kept: total(kept), unallocated: total(unnamed) });
    spending.push(...[...cells.values()].filter((c) => c.month === month), ...kept);
  }
  return { spending, basis };
}

return { isSpending, signed, KINDS, activityKind, MINOR_CENTS, isMinor, section, PAIR_DAYS, moneyMoved, mergeSpending };
})();

// ---- src/schema.mjs
__m.schema = (function () {
// Turns raw Google Sheets values into a validated model. Columns are found by
// header name, so extra or reordered columns never break the app. Nothing here
// invents a value: blank or unreadable cells become null and are reported.

const { toCents } = __m.money;
const { networkName } = __m.merchants;
const { parseDate, parseMonth } = __m.dates;
const { activityKind, mergeSpending } = __m.ledger;

class SchemaError extends Error {
  constructor(message) { super(message); this.name = "SchemaError"; }
}

// Which countries the app reads and shows. India is switched off for now:
// its tabs stay in the sheet untouched and are simply not asked for. Set
// india to true to bring the India view and its country switch back.
const REGIONS = { india: false };

// Ranges name whole columns, so a tab that grows is never cut off at a
// fixed row. Google returns rows up to the last one that holds anything.
const TABS = [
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

function accountType(raw) {
  const t = norm(raw);
  // Owed, but neither a card nor a loan: a broker's debit balance, dues.
  if (/liabilit|payable|outstanding|\bdues?\b|margin|broker (debit|balance)|debit balance/.test(t)) return "liability";
  if (/loan|mortgage|\bemi\b|overdraft/.test(t)) return "loan";
  if (/credit|card/.test(t)) return "credit";
  if (/invest|retire|ira|401|hsa|broker/.test(t)) return "investment";
  if (/bank|check|saving|cash/.test(t)) return "bank";
  return "other";
}

function activityType(raw, cents) {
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
function maskNumber(raw) {
  const clean = text(raw).replace(/[^A-Za-z0-9]/g, "");
  return clean ? `••••${clean.slice(-4)}` : "";
}

// Password managers a Vault item link may point to. A link anywhere else is
// not opened from the app: a look-alike address is how phishing works.
const VAULT_HOSTS = ["1password.com", "1password.ca", "1password.eu", "bitwarden.com", "bitwarden.eu", "dashlane.com", "proton.me", "keepersecurity.com", "lastpass.com", "nordpass.com", "passwords.google.com", "icloud.com", "enpass.io", "roboform.com"];
function vaultLink(raw) {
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
    // "Extra cashback" caps the bonus itself; "Spending" caps the purchases.
    capUnit: ((v) => (/reward|cash|bonus|earn/.test(v) ? "reward" : /spend|purchase/.test(v) ? "spend" : ""))(norm(row.find(/cap (type|unit|basis|applies)/))),
    capUnitText: text(row.find(/cap (type|unit|basis|applies)/)),
    excludes: list(/^(excluded merchants?|exclusions?|excludes?)$/),
    capRemaining: left === "" ? null : toCents(left),
    verified: !sure ? null : /^(yes|y|true|verified|confirmed)/.test(sure),
  };
}

// `byKey` maps a TABS key to its raw values array (header row first).
function decode(byKey) {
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
      if (fields.capUnitText && !fields.capUnit) warnings.push(`${src.name} row ${row.line}: cap type "${fields.capUnitText}" is not Extra cashback or Spending, so the cap is read from the rule's wording.`);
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
function setting(model, ...keys) {
  const wanted = keys.map(norm);
  for (const [key, value] of Object.entries(model.settings)) {
    if (wanted.includes(norm(key))) return value;
  }
  return "";
}

return { SchemaError, REGIONS, TABS, accountType, activityType, maskNumber, vaultLink, decode, setting };
})();

// ---- src/datastore.mjs
__m.datastore = (function () {
// The finance data file: `finance.json` in the MoneySpace Drive folder.
//
// It carries the same tables the app has always read, as named records:
//
//   { "format": "moneyspace-finance", "schema": 1, "revision": 42,
//     "updatedAt": "2026-12-11T14:00:00Z", "source": "daily refresh",
//     "tables": { "accounts": [ { "Account": "...", "Balance USD": 12.34 } ], ... } }
//
// Records are objects, not rows, so a value can never slide into the wrong
// column. Each table is turned back into the header-and-rows form the
// existing decoder reads, so every calculation stays exactly as it was.
//
// One writer: the finance refresh. The app only reads this file.

const { TABS } = __m.schema;

const FINANCE_FILE = "finance.json";
const FORMAT = "moneyspace-finance";
const SCHEMA = 1;
const MAX_RECORDS = 50_000, MAX_FIELDS = 80, MAX_TEXT = 4_000;
// Column names across one table, and the length of a name. Without these a
// small file could describe a table too wide to hold in memory.
const MAX_COLUMNS = 200, MAX_NAME = 80;
const MAX_FILE_BYTES = 20_000_000;
const KEYS = TABS.map((t) => t.key);
const REQUIRED = TABS.filter((t) => !t.optional).map((t) => t.key);

class StoreError extends Error {
  constructor(code, message, problems = []) { super(message); this.name = "StoreError"; this.code = code; this.problems = problems; }
}

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const scalar = (v) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_TEXT);

// Parses the file's text. Malformed JSON is reported as such, never read as empty.
function parseStore(text) {
  if (typeof text !== "string" || !text.trim()) throw new StoreError("empty", "The finance file is empty.");
  if (text.length > MAX_FILE_BYTES) throw new StoreError("invalid", "The finance file is too large to be a MoneySpace file.");
  let doc;
  try { doc = JSON.parse(text); } catch { throw new StoreError("corrupt", "The finance file is not valid JSON. It may have been cut off while being written."); }
  const problems = checkStore(doc);
  if (problems.length) throw new StoreError("invalid", `The finance file is not in the expected form: ${problems.slice(0, 3).join(" ")}`, problems);
  return doc;
}

// Every reason the document cannot be used. An empty list means it can.
function checkStore(doc) {
  if (!plain(doc)) return ["It is not an object."];
  const out = [];
  if (doc.format !== FORMAT) out.push(`format must be "${FORMAT}".`);
  if (doc.schema !== SCHEMA) out.push(`schema ${JSON.stringify(doc.schema)} is not supported; this version reads schema ${SCHEMA}.`);
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) out.push("revision must be a whole number, 1 or more.");
  if (typeof doc.updatedAt !== "string" || Number.isNaN(Date.parse(doc.updatedAt))) out.push("updatedAt must be a date and time.");
  if (!plain(doc.tables)) return [...out, "tables is missing."];
  for (const key of Object.keys(doc.tables)) if (!KEYS.includes(key)) out.push(`Table "${key.slice(0, 40)}" is not a MoneySpace table.`);
  for (const key of REQUIRED) if (!Array.isArray(doc.tables[key])) out.push(`Table "${key}" is missing.`);
  let total = 0;
  for (const [key, records] of Object.entries(doc.tables)) {
    if (!Array.isArray(records)) { if (!REQUIRED.includes(key)) out.push(`Table "${key.slice(0, 40)}" must be a list.`); continue; }
    total += records.length;
    const columns = new Set();
    records.some((record, i) => {
      const where = `${key} record ${i + 1}`;
      if (!plain(record)) { out.push(`${where}: not an object.`); return true; }
      const names = Object.keys(record);
      if (names.length > MAX_FIELDS) { out.push(`${where}: too many fields.`); return true; }
      const wrong = names.find((n) => !scalar(record[n]));
      if (wrong !== undefined) { out.push(`${where}: field "${wrong.slice(0, 40)}" must be text, a number, true, false or null.`); return true; }
      for (const n of names) { if (n.length > MAX_NAME) { out.push(`${where}: a field name is too long.`); return true; } columns.add(n); }
      if (columns.size > MAX_COLUMNS) { out.push(`Table "${key.slice(0, 40)}" has too many different fields.`); return true; }
      return false;
    });
  }
  if (total > MAX_RECORDS) out.push("Too many records.");
  return out;
}

// Records back to a header row and value rows, in first-seen column order.
function toRows(records) {
  const seen = new Set();
  for (const record of records) for (const name of Object.keys(record)) seen.add(name);
  const header = [...seen];
  if (!header.length) return [];
  return [header, ...records.map((record) => header.map((name) => (Object.hasOwn(record, name) ? record[name] ?? "" : "")))];
}

// The form the decoder reads. Reward rates in the file are the numbers as
// a person reads them (5 for 5%), so the displayed copy is the same table.
function toByKey(doc) {
  const byKey = {};
  for (const tab of TABS) {
    const records = doc.tables[tab.key];
    if (!Array.isArray(records)) continue;
    // A required table with no records yet is still a table: it keeps its column names.
    byKey[tab.key] = records.length || tab.optional ? toRows(records) : [[...tab.required]];
  }
  if (byKey.benefits?.length) byKey.benefitsFormatted = byKey.benefits.map((row, i) => (i === 0 ? row : row.map((cell) => String(cell ?? ""))));
  return { byKey, fingerprint: `${doc.revision}|${doc.updatedAt}` };
}

// Builds the document from what was read from the spreadsheet: the
// migration, done in the browser, with nothing passing through a third party.
function fromSheet(byKey, { revision = 1, updatedAt, source = "Migrated from the spreadsheet" } = {}) {
  const tables = {};
  for (const key of KEYS) {
    const values = byKey[key];
    if (!Array.isArray(values) || !values.length) continue;
    const header = values[0].map((h) => String(h ?? "").trim());
    // A percentage cell holds 0.05 and shows "5%". The file keeps what is shown.
    const rateAt = key === "benefits" ? header.findIndex((h) => /^(rate|reward rate|cashback)/i.test(h)) : -1;
    tables[key] = values.slice(1).filter((cells) => Array.isArray(cells) && cells.some((c) => String(c ?? "").trim() !== "")).map((cells, r) => {
      const record = {};
      header.forEach((name, i) => {
        if (!name) return;
        let value = cells[i] ?? "";
        if (i === rateAt && typeof value === "number") {
          const shown = String(byKey.benefitsFormatted?.[r + 1]?.[i] ?? "").trim(), asShown = Number(shown.replace(/[%,\s]/g, ""));
          if (/%\s*$/.test(shown) && Math.abs(asShown - value * 100) < 1e-6) value = Math.round(value * 10000) / 100;
        }
        if (value !== "") record[name] = value;
      });
      return record;
    });
  }
  return { format: FORMAT, schema: SCHEMA, revision, updatedAt: updatedAt ?? new Date().toISOString(), source, tables };
}

const monthOf = (record) => { const d = Object.entries(record).find(([k]) => /^date$/i.test(k.trim()))?.[1]; return typeof d === "string" && /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : ""; };
const counts = (doc, key) => { const out = new Map(); for (const r of doc.tables[key] ?? []) { const m = monthOf(r); if (m) out.set(m, (out.get(m) ?? 0) + 1); } return out; };

// Reasons a newer copy should not replace the last good one. The refresh
// rewrites the file, so the app checks that history was not lost on the way.
function regressions(previous, next, today) {
  if (!previous) return [];
  const out = [];
  if (next.revision < previous.revision) out.push(`The file went back from revision ${previous.revision} to ${next.revision}.`);
  const current = String(today ?? "").slice(0, 7);
  for (const key of ["transactions", "inTransactions", "zolve"]) {
    const before = counts(previous, key), after = counts(next, key);
    // Months already over do not lose records in a normal refresh.
    for (const [month, n] of before) if (month < current && (after.get(month) ?? 0) < n) out.push(`${month} had ${n} ${key === "transactions" ? "transactions" : `${key} records`} and now has ${after.get(month) ?? 0}.`);
  }
  for (const key of REQUIRED) if ((previous.tables[key]?.length ?? 0) > 0 && (next.tables[key]?.length ?? 0) === 0) out.push(`Table "${key}" was emptied.`);
  return out;
}

return { FINANCE_FILE, FORMAT, SCHEMA, MAX_FILE_BYTES, StoreError, parseStore, checkStore, toByKey, fromSheet, regressions };
})();

// ---- refresh-engine/staging.mjs
__m.staging = (function () {
// The staging contract: what every source delivers, whatever it is.
//
// A delivery is one run (a manifest) and its records. A record carries the
// source's own stable identifier, the account it belongs to, the date the
// source says the value is for, and the value itself as one line of JSON
// text, so a spreadsheet cell cannot reshape it on the way.
//
// Nothing here knows about a provider. Adapters turn a provider's answer
// into this form; the engine reads only this form.

const KINDS = ["balance", "transaction", "holding", "liability", "report"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const text = (v, max = 400) => typeof v === "string" && v.length > 0 && v.length <= max;
const cents = (v) => Number.isSafeInteger(v);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Dollars as a source gives them (12.34, "12.34") to whole cents, or null
// when the value is not an amount to the cent. Never rounds a third decimal away.
function toCentsExact(value) {
  const s = typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(6) : "") : String(value ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(2, "0");
  if (/[1-9]/.test(frac.slice(2))) return null;
  const n = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  return Number.isSafeInteger(n) ? (m[1] && n !== 0 ? -n : n) : null;
}

// What a payload of each kind must hold. Returns the reason it does not, or "".
const SHAPES = {
  // outflowCents: money that left the account is positive, money that arrived is negative.
  transaction: (p) => (!day(p.date) ? "date" : !cents(p.outflowCents) ? "outflowCents" : typeof p.description !== "string" || p.description.length > 400 ? "description" : p.pending === true ? "pending records are not staged" : ""),
  // role says which way the balance counts: money held, or money owed.
  balance: (p) => (!cents(p.balanceCents) ? "balanceCents" : p.role !== "asset" && p.role !== "debt" ? "role" : ""),
  holding: (p) => (!text(p.symbol, 40) ? "symbol" : typeof p.quantity !== "string" ? "quantity" : !cents(p.valueCents) ? "valueCents" : ""),
  liability: (p) => (p.dueDate !== undefined && !day(p.dueDate) ? "dueDate" : p.minimumCents !== undefined && !cents(p.minimumCents) ? "minimumCents" : ""),
  report: (p) => (!day(p.date) ? "date" : ""),
};

// One record, checked. Throws nothing: returns { ok, value } or { ok: false, why }.
function readRecord(record) {
  if (!plain(record)) return { ok: false, why: "not a record" };
  if (!KINDS.includes(record.kind)) return { ok: false, why: "unknown kind" };
  if (!text(record.sourceId, 200)) return { ok: false, why: "no source identifier" };
  if (!text(record.accountId, 200)) return { ok: false, why: "no account identifier" };
  if (!day(record.asOf)) return { ok: false, why: "no source date" };
  if (typeof record.payload !== "string" || record.payload.length > 4000) return { ok: false, why: "payload is not text" };
  let payload;
  try { payload = JSON.parse(record.payload); } catch { return { ok: false, why: "payload is not JSON" }; }
  if (!plain(payload)) return { ok: false, why: "payload is not an object" };
  const wrong = SHAPES[record.kind](payload);
  if (wrong) return { ok: false, why: `${record.kind}: ${wrong}` };
  return { ok: true, value: { kind: record.kind, sourceId: record.sourceId, accountId: record.accountId, asOf: record.asOf, payload } };
}

// Every reason a delivery cannot be used. An empty list means it can.
// A delivery that is cut off, miscounted or not fully paged is refused whole.
function checkRun(run, records) {
  if (!plain(run)) return ["The run has no manifest."];
  const out = [];
  if (!text(run.runId, 120)) out.push("The run has no identifier.");
  if (!text(run.provider, 40) || !/^[a-z0-9-]+$/.test(run.provider ?? "")) out.push("The run does not name its provider.");
  if (run.complete !== true) out.push("The run was not marked complete, so it may be cut off.");
  if (Number.isNaN(Date.parse(run.finishedAt ?? ""))) out.push("The run has no finish time.");
  if (!Array.isArray(run.accountsExpected) || !Array.isArray(run.accountsReturned)) out.push("The run does not say which accounts it covered.");
  if (!Array.isArray(run.pages) || run.pages.some((p) => !plain(p) || p.reachedEnd !== true || !(p.pages >= 1))) out.push("A paged request did not reach its last page.");
  if (!plain(run.declared)) out.push("The run does not declare its record counts.");
  if (!Array.isArray(records)) return [...out, "The run has no records."];
  const found = {};
  const seen = new Set();
  records.forEach((record, i) => {
    if (record?.runId !== run.runId) { out.push(`Record ${i + 1} belongs to another run.`); return; }
    const read = readRecord(record);
    if (!read.ok) { out.push(`Record ${i + 1}: ${read.why}.`); return; }
    const key = `${record.kind}|${record.accountId}|${record.sourceId}`;
    if (seen.has(key)) out.push(`Record ${i + 1} repeats an identifier in the same run.`);
    seen.add(key);
    found[record.kind] = (found[record.kind] ?? 0) + 1;
  });
  if (plain(run.declared)) for (const kind of KINDS) if ((run.declared[kind] ?? 0) !== (found[kind] ?? 0)) out.push(`The run declared ${run.declared[kind] ?? 0} ${kind} records and holds ${found[kind] ?? 0}.`);
  return out.slice(0, 20);
}

// A staged record from its parts. Adapters use this so every source writes the same form.
const stage = (runId, kind, accountId, sourceId, asOf, payload) => ({ runId, kind, accountId: String(accountId), sourceId: String(sourceId), asOf, payload: JSON.stringify(payload) });

// The manifest for records already staged: counts are taken from the records themselves.
function manifest({ runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped = 0, removedBySource = [] }, records) {
  const declared = {};
  for (const r of records) declared[r.kind] = (declared[r.kind] ?? 0) + 1;
  return { runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped, removedBySource, declared, complete: true };
}

// Rows as they sit in the two staging tabs, back to a run and its records.
const RUN_COLUMNS = ["run_id", "provider", "source", "started_at", "finished_at", "accounts_expected", "accounts_returned", "pages", "pending_skipped", "removed_by_source", "declared", "complete"];
const RECORD_COLUMNS = ["run_id", "kind", "account_id", "source_id", "as_of", "payload"];
const json = (v, fallback) => { try { return JSON.parse(String(v)); } catch { return fallback; } };
function runFromRow(row) {
  const get = (name) => row[RUN_COLUMNS.indexOf(name)];
  return { runId: String(get("run_id") ?? ""), provider: String(get("provider") ?? ""), source: String(get("source") ?? ""), startedAt: String(get("started_at") ?? ""), finishedAt: String(get("finished_at") ?? ""), accountsExpected: json(get("accounts_expected"), null), accountsReturned: json(get("accounts_returned"), null), pages: json(get("pages"), null), pendingSkipped: Number(get("pending_skipped") ?? 0) || 0, removedBySource: json(get("removed_by_source"), []), declared: json(get("declared"), null), complete: String(get("complete") ?? "").trim().toLowerCase() === "true" };
}
const runToRow = (run) => [run.runId, run.provider, run.source ?? "", run.startedAt ?? "", run.finishedAt, JSON.stringify(run.accountsExpected), JSON.stringify(run.accountsReturned), JSON.stringify(run.pages), String(run.pendingSkipped ?? 0), JSON.stringify(run.removedBySource ?? []), JSON.stringify(run.declared), "true"];
const recordFromRow = (row) => ({ runId: String(row[0] ?? ""), kind: String(row[1] ?? ""), accountId: String(row[2] ?? ""), sourceId: String(row[3] ?? ""), asOf: String(row[4] ?? ""), payload: String(row[5] ?? "") });
const recordToRow = (r) => [r.runId, r.kind, r.accountId, r.sourceId, r.asOf, r.payload];

return { KINDS, toCentsExact, readRecord, checkRun, stage, manifest, RUN_COLUMNS, RECORD_COLUMNS, runFromRow, runToRow, recordFromRow, recordToRow };
})();

// ---- refresh-engine/engine.mjs
__m.engine = (function () {
// The refresh engine: staged deliveries in, a checked proposal out.
//
// It decides nothing by judgment. Given the verified data, its own state,
// the deliveries waiting and the owner's private lists, it returns the same
// answer every time: what would change, what was held back and why, and
// whether the result may be written. It never writes; commit.mjs does.
//
// What it will not do: remove a record, change a record that already
// exists, write an account that is not on the list, or read a source's
// silence as "nothing happened".

const { checkStore, regressions } = __m.datastore;
const { checkRun, readRecord, toCentsExact } = __m.staging;

const ENGINE_VERSION = 1;
const T = "transactions", A = "accounts", ID = "Transaction ID";

const DEFAULTS = {
  accounts: {},        // "<provider>:<account id>" -> { name } or { protected: true }
  rules: [],           // [{ pattern, account?, set: { Category, Type, "Spending status" } }], first match wins
  decisions: {},       // "<provider>:<source id>" -> "new" or an existing Transaction ID
  matchDays: 3,        // how far apart two providers may date the same transaction
  autoMatchDays: 0,    // matched without asking only when the dates are this close
  staleDays: 4,
  reconcile: "report", // or "block": refuse a run whose balance movement does not add up
  ownerColumns: ["Category", "Subcategory", "Type", "Merchant", "Spending status", "Original category", "Category confidence", "Transfer reference", "Review note"],
};

const emptyState = () => ({ engine: ENGINE_VERSION, revision: 0, digest: "", aliases: {}, consumed: [], rejected: [], balances: {}, held: [], chain: "" });

const copy = (v) => JSON.parse(JSON.stringify(v));
// Keys in a fixed order, so the same data always gives the same text.
const canonical = (v) => JSON.stringify(v, (_, x) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const dayNumber = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const apart = (a, b) => Math.abs(dayNumber(a) - dayNumber(b));
const amountOf = (record) => toCentsExact(record["Amount USD"]);
const dateOf = (record) => String(record.Date ?? "");

// The part of the verified data the engine answers for: every transaction
// without the columns the owner corrects by hand, and each account's
// balance and its date. A change here that the engine did not make is
// somebody else's write.
function owned(doc, config = {}) {
  const skip = new Set(config.ownerColumns ?? DEFAULTS.ownerColumns);
  const transactions = (doc.tables[T] ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !skip.has(k)))).sort((a, b) => (String(a[ID]) < String(b[ID]) ? -1 : 1));
  const balances = (doc.tables[A] ?? []).map((r) => [r.Account ?? "", r["Balance USD"] ?? null, r.Snapshot ?? null]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return { transactions, balances };
}
const digestOf = (doc, config, hash) => hash(canonical(owned(doc, config)));

// The owner accepts the verified data as it stands (after a hand edit, or
// the first time the engine is attached). Nothing is written but the mark.
const adopt = (doc, state, config, hash) => ({ ...(state ?? emptyState()), digest: digestOf(doc, config, hash) });

function classify(record, rules) {
  const rule = rules.find((r) => (!r.account || r.account === record.Account) && new RegExp(r.pattern, "i").test(record.Description));
  if (!rule) return { ...record, "Spending status": "Review" };
  const out = { ...record, ...rule.set };
  // A purchase or a refund is stored as its size; the type carries the direction.
  if (/^(purchase|refund)$/i.test(String(out.Type ?? ""))) out["Amount USD"] = Math.abs(out["Amount USD"]);
  return out;
}

// plan({ doc, state, deliveries, config, today, now, hash })
//   deliveries: [{ run, records }] as staged. hash: text -> hex.
// Returns { status, reasons, changed, proposal, nextState, changes, checks, before, after }.
function plan({ doc, state, deliveries = [], config = {}, today, now, hash }) {
  const cfg = { ...DEFAULTS, ...config };
  const st = { ...emptyState(), ...copy(state ?? {}) };
  const fail = (reason, extra = {}) => ({ status: "FAILED", reasons: [reason], changed: false, proposal: null, nextState: st, changes: emptyChanges(), checks: { refused: [], ...extra }, before: "", after: "" });

  const unreadable = checkStore(doc);
  if (unreadable.length) return fail(`The verified data cannot be read: ${unreadable[0]}`);
  const before = digestOf(doc, cfg, hash);
  if (st.digest && st.digest !== before) return fail("The verified data was changed by something other than the engine since the last committed run.", { outside: true });

  const next = copy(doc);
  next.tables[T] ??= [];
  const rows = next.tables[T];
  const oldCount = rows.length;
  const byId = new Map(rows.map((r) => [String(r[ID]), r]));
  if (byId.size !== rows.length) return fail("The verified data already holds a repeated Transaction ID.");
  const aliases = { ...st.aliases };
  const changes = emptyChanges();
  const checks = { refused: [], missing: [], stale: [], reconcile: [], duplicates: 0, pendingSkipped: 0, carried: 0, removedBySource: 0, differsAtSource: 0 };
  const balances = { ...st.balances };
  const consumed = new Set(st.consumed), rejected = new Set(st.rejected);
  const accepted = [];

  // Records held earlier are looked at again first: the owner may have decided.
  const waiting = st.held.map((h) => ({ ...h, held: true }));
  const todo = deliveries.filter((d) => d?.run && !consumed.has(d.run.runId)).sort((a, b) => (String(a.run.finishedAt) < String(b.run.finishedAt) ? -1 : 1));

  for (const { run, records } of todo) {
    const problems = checkRun(run, records);
    const read = problems.length ? [] : records.map((r) => readRecord(r).value);
    if (!problems.length) {
      for (const r of read) {
        const entry = cfg.accounts[`${run.provider}:${r.accountId}`];
        if (!entry) { problems.push("The run holds a record for an account that is not on the list."); break; }
        if (entry.protected) { problems.push("The run holds a record for a protected account."); break; }
      }
    }
    const tx = read.filter((r) => r.kind === "transaction");
    const recon = problems.length ? [] : reconcile(run, read, balances, cfg);
    if (cfg.reconcile === "block" && recon.some((r) => r.differenceCents !== 0)) problems.push("The balance movement does not match the transactions delivered.");
    if (problems.length) { checks.refused.push({ runId: run.runId, problems: problems.slice(0, 5) }); rejected.add(run.runId); consumed.add(run.runId); continue; }

    accepted.push(run.runId); consumed.add(run.runId);
    checks.reconcile.push(...recon);
    checks.pendingSkipped += run.pendingSkipped ?? 0;
    checks.removedBySource += (run.removedBySource ?? []).length;
    checks.carried += read.filter((r) => !["transaction", "balance"].includes(r.kind)).length;
    for (const id of run.accountsExpected) if (!run.accountsReturned.includes(id)) checks.missing.push(cfg.accounts[`${run.provider}:${id}`]?.name ?? "an account");
    for (const r of tx) waiting.push({ provider: run.provider, accountId: r.accountId, sourceId: r.sourceId, date: r.payload.date, outflowCents: r.payload.outflowCents, description: r.payload.description, replaces: r.payload.replaces ?? "" });

    // Balances: the newest the run holds for each account. Unknown stays as it was.
    const latest = new Map();
    for (const r of read.filter((x) => x.kind === "balance")) if (!latest.has(r.accountId) || latest.get(r.accountId).asOf < r.asOf) latest.set(r.accountId, r);
    for (const [accountId, r] of latest) {
      const name = cfg.accounts[`${run.provider}:${accountId}`].name;
      const row = (next.tables[A] ?? []).find((a) => a.Account === name);
      if (!row) { changes.notices.push(`A balance arrived for "${name}", which has no row in Accounts. Nothing was written for it.`); continue; }
      balances[name] = { cents: r.payload.balanceCents, asOf: r.asOf, provider: run.provider };
      if (String(row.Snapshot ?? "") > r.asOf) continue; // never step back to an older date
      const value = r.payload.balanceCents / 100;
      if (row["Balance USD"] === value && row.Snapshot === r.asOf) continue;
      row["Balance USD"] = value; row.Snapshot = r.asOf;
      changes.balances.push(name);
    }
  }

  // Transactions. Known by identifier first; then by the owner's decision;
  // then compared with records another provider may already have delivered.
  const held = [];
  const unknown = [];
  const claimedBy = (provider) => new Set(Object.entries(aliases).filter(([k]) => k.startsWith(`${provider}:`)).map(([, v]) => v));
  const add = (w) => {
    const key = `${w.provider}:${w.sourceId}`;
    const name = cfg.accounts[`${w.provider}:${w.accountId}`]?.name;
    if (!name) { held.push(w); return; }
    const id = byId.has(w.sourceId) ? key : w.sourceId;
    if (byId.has(id)) { held.push(w); changes.notices.push("A new record's identifier is already in use. It was held."); return; }
    const record = classify({ Date: w.date, Description: w.description, "Amount USD": w.outflowCents / 100, Account: name, Source: w.provider, "Account ID": w.accountId, [ID]: id, Currency: "USD" }, cfg.rules);
    rows.push(record); byId.set(id, record); aliases[key] = id;
    changes.added.push(id);
  };
  const alias = (w, id, how) => { aliases[`${w.provider}:${w.sourceId}`] = id; changes.aliased.push({ source: `${w.provider}:${w.sourceId}`, id, how }); };

  for (const w of waiting) {
    const key = `${w.provider}:${w.sourceId}`;
    const known = aliases[key];
    if (known) {
      const r = byId.get(known);
      if (r && (dateOf(r) !== w.date || Math.abs(amountOf(r) ?? NaN) !== Math.abs(w.outflowCents))) checks.differsAtSource += 1;
      continue;
    }
    const decided = cfg.decisions[key];
    if (decided === "new") { add(w); continue; }
    if (decided && byId.has(decided)) { alias(w, decided, "decided"); continue; }
    if (w.replaces && aliases[`${w.provider}:${w.replaces}`]) { alias(w, aliases[`${w.provider}:${w.replaces}`], "posted"); continue; }
    const name = cfg.accounts[`${w.provider}:${w.accountId}`]?.name;
    const same = byId.get(w.sourceId);
    if (same && same.Account === name && !claimedBy(w.provider).has(w.sourceId)) { alias(w, w.sourceId, "same identifier"); continue; }
    unknown.push({ ...w, name });
  }

  // Same account, same amount, close in date, from a provider that has not
  // claimed the record: it may be one purchase seen twice. Equal counts with
  // equal dates are joined. Anything less certain is held for the owner,
  // because both wrong answers (counted twice, or lost) are silent ones.
  const groups = new Map();
  for (const w of unknown) { const k = `${w.provider}|${w.name}|${Math.abs(w.outflowCents)}`; groups.set(k, [...(groups.get(k) ?? []), w]); }
  for (const group of groups.values()) {
    const { provider, name } = group[0], size = Math.abs(group[0].outflowCents);
    const taken = claimedBy(provider);
    const existing = rows.slice(0, oldCount).filter((r) => r.Account === name && Math.abs(amountOf(r) ?? NaN) === size && !taken.has(String(r[ID])));
    const items = [...group.map((w) => ({ date: w.date, w })), ...existing.map((r) => ({ date: dateOf(r), r }))].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.w ? -1 : 1));
    let cluster = [];
    const settle = () => {
      const incoming = cluster.filter((i) => i.w), there = cluster.filter((i) => i.r);
      if (!there.length) incoming.forEach((i) => add(i.w));
      else if (incoming.length === there.length && incoming.every((i, n) => apart(i.date, there[n].date) <= cfg.autoMatchDays)) incoming.forEach((i, n) => alias(i.w, String(there[n].r[ID]), "matched"));
      else incoming.forEach((i) => { held.push(i.w); changes.held.push({ source: `${i.w.provider}:${i.w.sourceId}`, account: name, date: i.date, candidates: there.map((t) => String(t.r[ID])) }); });
      cluster = [];
    };
    for (const item of items) {
      if (cluster.length && apart(cluster[cluster.length - 1].date, item.date) > cfg.matchDays) settle();
      cluster.push(item);
    }
    if (cluster.length) settle();
  }

  // Freshness, for every account on the list.
  for (const name of new Set(Object.values(cfg.accounts).filter((a) => a.name).map((a) => a.name))) {
    const snapshot = String((next.tables[A] ?? []).find((a) => a.Account === name)?.Snapshot ?? "");
    if (!snapshot || (today && dayNumber(today) - dayNumber(snapshot) > cfg.staleDays)) checks.stale.push(name);
  }

  const changed = changes.added.length > 0 || changes.balances.length > 0;
  if (changed) { next.revision = doc.revision + 1; next.updatedAt = now; next.source = `MoneySpace refresh engine ${ENGINE_VERSION}`; }

  // The proposal is checked as a stranger's file would be.
  const wrong = [...checkStore(next), ...regressions(doc, next, today), ...guard(doc, next, cfg, new Set(changes.balances))];
  checks.duplicates = rows.length - new Set(rows.map((r) => String(r[ID]))).size;
  if (checks.duplicates) wrong.push("Two records share a Transaction ID.");
  if (wrong.length) return { ...fail(`The proposal did not pass its checks: ${wrong[0]}`, { ...checks, wrong }), before };

  const after = digestOf(next, cfg, hash);
  const nextState = { ...st, revision: next.revision, digest: after, aliases, consumed: [...consumed], rejected: [...rejected], balances, held: held.map(({ held: _, name: __, ...h }) => h) };
  const reasons = [];
  if (checks.refused.length) reasons.push(`${checks.refused.length} delivery refused.`);
  if (held.length) reasons.push(`${held.length} records held for a decision.`);
  if (checks.missing.length) reasons.push(`${checks.missing.length} accounts not covered.`);
  if (checks.stale.length) reasons.push(`${checks.stale.length} accounts out of date.`);
  if (checks.reconcile.some((r) => r.differenceCents !== 0)) reasons.push("A balance movement does not match the transactions delivered.");
  if (checks.differsAtSource) reasons.push(`${checks.differsAtSource} records differ at the source. They were left as they are.`);
  if (checks.removedBySource) reasons.push(`The source withdrew ${checks.removedBySource} records. Nothing was removed.`);
  const status = checks.refused.length && !accepted.length ? "FAILED" : reasons.length ? "PARTIAL" : "SUCCESS";
  return { status, reasons, changed, proposal: changed ? next : null, nextState, changes, checks: { ...checks, held: held.length, accepted }, before, after };
}

const emptyChanges = () => ({ added: [], aliased: [], held: [], balances: [], notices: [] });

// Between the last balance this provider gave for an account and the new
// one, the transactions it delivered should account for the movement.
function reconcile(run, read, balances, cfg) {
  const out = [];
  for (const b of read.filter((r) => r.kind === "balance")) {
    const name = cfg.accounts[`${run.provider}:${b.accountId}`]?.name;
    const prior = balances[name];
    if (!prior || prior.provider !== run.provider || prior.asOf >= b.asOf) continue;
    const moved = read.filter((r) => r.kind === "transaction" && r.accountId === b.accountId && r.payload.date > prior.asOf && r.payload.date <= b.asOf).reduce((sum, r) => sum + r.payload.outflowCents, 0);
    const expected = b.payload.role === "debt" ? prior.cents + moved : prior.cents - moved;
    out.push({ account: name, differenceCents: b.payload.balanceCents - expected });
  }
  return out;
}

// What must be true of any proposal, whatever led to it.
function guard(doc, next, cfg, balanceChanged) {
  const out = [];
  for (const key of new Set([...Object.keys(doc.tables), ...Object.keys(next.tables)])) {
    if (key === T || key === A) continue;
    if (canonical(doc.tables[key] ?? null) !== canonical(next.tables[key] ?? null)) out.push(`Table "${key}" is not the engine's to change.`);
  }
  const after = new Map((next.tables[T] ?? []).map((r) => [String(r[ID]), r]));
  for (const r of doc.tables[T] ?? []) if (canonical(after.get(String(r[ID])) ?? null) !== canonical(r)) { out.push("An existing transaction was changed or removed."); break; }
  const was = doc.tables[A] ?? [], now = next.tables[A] ?? [];
  if (was.length !== now.length) out.push("An account was added or removed.");
  else was.forEach((r, i) => {
    const { "Balance USD": b1, Snapshot: s1, ...rest1 } = r, { "Balance USD": b2, Snapshot: s2, ...rest2 } = now[i];
    if (canonical(rest1) !== canonical(rest2)) out.push("An account's details were changed.");
    else if ((b1 !== b2 || s1 !== s2) && !balanceChanged.has(r.Account)) out.push("A balance changed for an account outside this run.");
    else if (b2 === 0 && b1 !== 0 && !balanceChanged.has(r.Account)) out.push("A balance was set to zero.");
  });
  return out;
}

return { ENGINE_VERSION, DEFAULTS, emptyState, canonical, owned, digestOf, adopt, plan };
})();

// ---- refresh-engine/commit.mjs
__m.commit = (function () {
// One refresh run from start to finish, against a store.
//
// The store is whatever holds the data: the spreadsheet in Apps Script, a
// stand-in in the tests. It has two operations:
//
//   read()        -> { doc, state, deliveries, health }
//   apply(change) -> writes { doc?, state, health, audit } together, or nothing
//
// In the spreadsheet `apply` is one Sheets API batchUpdate, which Google
// applies as a whole or not at all. That closes the half-written case. It
// does not stop another writer: a change that lands between this run's
// last read and its write is not blocked, only found by the read-back or
// by the next run's check of the mark it left.

const { canonical, digestOf, emptyState, plan, ENGINE_VERSION } = __m.engine;

const count = (v) => (Array.isArray(v) ? v.length : 0);

// The record a person or the app reads to know whether the data can be trusted. No amounts but the reconciliation difference.
function healthOf(p, { now, committed, readBack, previous, note }) {
  const good = p.status !== "FAILED" && readBack !== "failed";
  const outside = p.checks?.outside === true;
  return {
    state: outside ? "changed outside the engine" : readBack === "failed" ? "failed" : p.status === "SUCCESS" ? "current" : p.status === "PARTIAL" ? "partial" : "failed",
    status: readBack === "failed" ? "FAILED" : p.status,
    checkedAt: now,
    lastGoodAt: good ? now : previous?.lastGoodAt ?? "",
    lastCommitAt: committed ? now : previous?.lastCommitAt ?? "",
    revision: good ? p.nextState.revision : previous?.revision ?? p.nextState.revision,
    runsAccepted: count(p.checks?.accepted), runsRefused: count(p.checks?.refused),
    accountsNotCovered: count(p.checks?.missing), accountsOutOfDate: count(p.checks?.stale),
    duplicateIds: p.checks?.duplicates ?? 0,
    reconciliationDifferenceCents: Math.max(0, ...(p.checks?.reconcile ?? []).map((r) => Math.abs(r.differenceCents))),
    recordsAdded: count(p.changes?.added), recordsMatched: count(p.changes?.aliased), recordsHeld: p.checks?.held ?? 0,
    protectedRecords: p.status === "FAILED" && !outside && count(p.checks?.refused) === 0 ? "failed" : "passed",
    writeVerification: readBack, committed,
    reasons: [...(note ? [note] : []), ...p.reasons].slice(0, 8),
    engine: ENGINE_VERSION,
  };
}

// One line per committed run. Each line carries the mark of the one before, so a removed or edited line shows.
function auditOf(p, state, now, hash) {
  const line = { at: now, runs: p.checks.accepted, status: p.status, revisionBefore: state.revision, revisionAfter: p.nextState.revision, before: p.before, after: p.after, added: p.changes.added.length, matched: p.changes.aliased.length, held: p.checks.held, balances: p.changes.balances.length, engine: ENGINE_VERSION, previous: state.chain ?? "" };
  return { ...line, mark: hash(canonical(line)) };
}
function verifyChain(lines, hash) {
  let previous = "";
  for (const [i, line] of lines.entries()) {
    const { mark, ...rest } = line;
    if (rest.previous !== previous || hash(canonical(rest)) !== mark) return { ok: false, at: i };
    previous = mark;
  }
  return { ok: true };
}

// run({ store, config, today, now, hash, dryRun }) -> { status, committed, health, plan }
function run({ store, config, today, now, hash, dryRun = false }) {
  const first = store.read();
  const p = plan({ doc: first.doc, state: first.state, deliveries: first.deliveries, config, today, now, hash });
  const previous = first.health;
  const report = (health, extra = {}) => ({ status: health.status, committed: false, health, plan: p, ...extra });

  if (dryRun) return report(healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "Dry run: nothing was written." }));

  const stateChanged = canonical(p.nextState) !== canonical({ ...emptyState(), ...(first.state ?? {}) });
  if (p.status === "FAILED" && !stateChanged) {
    // Nothing to keep but the health record itself.
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* the watchdog reports a health record that stops moving */ }
    return report(health);
  }

  // Look again just before writing. Not a lock: see the note at the top.
  const second = store.read();
  if (digestOf(second.doc, config, hash) !== p.before || canonical(second.state ?? null) !== canonical(first.state ?? null)) {
    const health = { ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "The data changed while the run was working. Nothing was written." }), state: "failed", status: "FAILED", lastGoodAt: previous?.lastGoodAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 };
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  // Nothing to write and nothing learned: only the health record moves.
  if (!p.changed && !stateChanged) {
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  const audit = auditOf(p, { revision: first.state?.revision ?? 0, chain: first.state?.chain ?? "" }, now, hash);
  const state = { ...p.nextState, chain: audit.mark };
  const expected = healthOf(p, { now, committed: p.changed, readBack: "passed", previous });
  let threw = false;
  try { store.apply({ doc: p.proposal ?? undefined, state, health: expected, audit }); } catch { threw = true; }

  // Read back. The write either landed whole, or not at all, or was altered by someone else.
  const third = store.read();
  const landed = third.state?.chain === audit.mark;
  const exact = landed && digestOf(third.doc, config, hash) === p.after && canonical(third.state) === canonical(state);
  if (exact) return { status: expected.status, committed: p.changed, health: expected, plan: p, recovered: threw };
  if (!landed) {
    // Nothing was written. The deliveries are still waiting; the next run takes them.
    const health = { ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "The write did not complete. Nothing was changed; the next run will try again." }), state: "failed", status: "FAILED", lastGoodAt: previous?.lastGoodAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 };
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  const health = healthOf(p, { now, committed: true, readBack: "failed", previous, note: "What was read back is not what was written. Another writer may have changed it." });
  try { store.apply({ health }); } catch { /* as above */ }
  return { status: "FAILED", committed: true, health, plan: p };
}

// The watchdog. It runs on its own timer and needs no delivery to arrive.
// Returns the state to show and whether to tell the owner (only when it changes).
function watchdog(health, { now, overdueHours = 36, lastNotified = "" }) {
  const age = (t) => (t ? (Date.parse(now) - Date.parse(t)) / 3_600_000 : Infinity);
  let state = "current", message = "The finance data is current.";
  if (!health || !health.lastGoodAt) { state = "never verified"; message = "No refresh has been verified yet."; }
  else if (age(health.lastGoodAt) > overdueHours) { state = "overdue"; message = `No verified refresh for ${Math.floor(age(health.lastGoodAt))} hours. The last verified data is still in place.`; }
  else if (health.state === "changed outside the engine") { state = health.state; message = "The verified data was changed by something other than the engine. The engine has stopped until this is looked at."; }
  else if (health.status === "FAILED") { state = "failed"; message = "The last refresh failed. The last verified data is still in place."; }
  else if (health.accountsOutOfDate > 0) { state = "stale"; message = `${health.accountsOutOfDate} accounts are out of date.`; }
  else if (health.status === "PARTIAL") { state = "partial"; message = "The last refresh was partial."; }
  return { state, message, notify: state !== lastNotified && state !== "current" || (state === "current" && lastNotified !== "" && lastNotified !== "current") };
}

return { healthOf, auditOf, verifyChain, run, watchdog };
})();

// ---- refresh-engine/apps-script/main.js
/**
 * The part that only runs in Google Apps Script: reading the spreadsheet,
 * writing it in one request, the lock, the timers and the email.
 *
 * @OnlyCurrentDoc
 *
 * Needs the advanced Sheets service switched on (Services, Sheets API).
 * Holds no secret and no account data: the private lists are read from the
 * "Engine Config" tab of the spreadsheet it is attached to.
 *
 * Not yet run on Google. Tested only against a stand-in spreadsheet.
 */

var ENGINE_TABS = { state: "Engine State", config: "Engine Config", health: "Refresh Health", audit: "Refresh Runs", runs: "Staging Runs", records: "Staging Records" };
var CHUNK = 40000, STATE_ROWS = 60, HEALTH_ROWS = 30;

function hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, "0"); }).join("");
}
function sheet_(ss, name) { var s = ss.getSheetByName(name); if (!s) throw new Error('The tab "' + name + '" is missing.'); return s; }
function values_(ss, name) { var s = ss.getSheetByName(name); return s ? s.getDataRange().getValues() : []; }
function chunks_(ss, name) { return values_(ss, name).map(function (r) { return String(r[0] == null ? "" : r[0]); }).join(""); }
function json_(text, fallback) { try { return text ? JSON.parse(text) : fallback; } catch (e) { return fallback; } }

// A date cell comes back as a Date. The engine reads days as text.
function plain_(ss, rows) {
  var zone = ss.getSpreadsheetTimeZone();
  return rows.map(function (row) { return row.map(function (c) { return c instanceof Date ? Utilities.formatDate(c, zone, "yyyy-MM-dd") : c; }); });
}

function store_(ss) {
  var seen = null;
  return {
    read: function () {
      var byKey = {};
      __m.schema.TABS.forEach(function (tab) { var rows = plain_(ss, values_(ss, tab.name)); if (rows.length) byKey[tab.key] = rows; });
      var state = json_(chunks_(ss, ENGINE_TABS.state), null);
      var health = json_(chunks_(ss, ENGINE_TABS.health), null);
      var doc = __m.datastore.fromSheet(byKey, { revision: (state && state.revision) || 1, updatedAt: (health && health.lastCommitAt) || "2000-01-01T00:00:00Z", source: "spreadsheet" });
      __m.schema.TABS.forEach(function (tab) { if (!tab.optional && !doc.tables[tab.key]) doc.tables[tab.key] = []; });
      var runs = values_(ss, ENGINE_TABS.runs).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.runFromRow(r.map(String)); });
      var records = values_(ss, ENGINE_TABS.records).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.recordFromRow(r.map(String)); });
      var deliveries = runs.map(function (run) { return { run: run, records: records.filter(function (r) { return r.runId === run.runId; }) }; });
      seen = { byKey: byKey, doc: doc };
      return { doc: doc, state: state, deliveries: deliveries, health: health };
    },
    // Everything in one request: Google applies all of it or none of it.
    apply: function (change) {
      var requests = [];
      var cell = function (v) { return { userEnteredValue: typeof v === "number" ? { numberValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: String(v == null ? "" : v) } }; };
      var column = function (name, text, rows) {
        var parts = []; for (var i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
        if (parts.length > rows) throw new Error('"' + name + '" has outgrown its tab.');
        while (parts.length < rows) parts.push("");
        requests.push({ updateCells: { start: { sheetId: sheet_(ss, name).getSheetId(), rowIndex: 0, columnIndex: 0 }, rows: parts.map(function (p) { return { values: [cell(p)] }; }), fields: "userEnteredValue" } });
      };
      if (change.doc) {
        var T = __m.schema.TABS.find(function (t) { return t.key === "transactions"; }), A = __m.schema.TABS.find(function (t) { return t.key === "accounts"; });
        var header = seen.byKey.transactions[0].map(String), was = {};
        (seen.doc.tables.transactions || []).forEach(function (r) { was[String(r["Transaction ID"])] = true; });
        var added = change.doc.tables.transactions.filter(function (r) { return !was[String(r["Transaction ID"])]; });
        var unknown = added.length ? Object.keys(added[0]).filter(function (k) { return header.indexOf(k) < 0; }) : [];
        if (unknown.length) throw new Error('The transactions tab has no column "' + unknown[0] + '".');
        if (added.length) requests.push({ appendCells: { sheetId: sheet_(ss, T.name).getSheetId(), rows: added.map(function (r) { return { values: header.map(function (h) { return cell(r[h]); }) }; }), fields: "userEnteredValue" } });
        var head = seen.byKey.accounts[0].map(String), bc = head.indexOf("Balance USD"), sc = head.indexOf("Snapshot"), nameAt = head.indexOf("Account");
        change.doc.tables.accounts.forEach(function (r) {
          var old = seen.doc.tables.accounts.find(function (o) { return o.Account === r.Account; });
          if (!old || (old["Balance USD"] === r["Balance USD"] && old.Snapshot === r.Snapshot)) return;
          var row = seen.byKey.accounts.findIndex(function (cells, i) { return i > 0 && cells[nameAt] === r.Account; });
          if (row < 1 || bc < 0 || sc < 0) throw new Error("The Accounts tab does not have the row or columns for a balance.");
          var id = sheet_(ss, A.name).getSheetId();
          requests.push({ updateCells: { start: { sheetId: id, rowIndex: row, columnIndex: bc }, rows: [{ values: [cell(r["Balance USD"])] }], fields: "userEnteredValue" } });
          requests.push({ updateCells: { start: { sheetId: id, rowIndex: row, columnIndex: sc }, rows: [{ values: [cell(r.Snapshot)] }], fields: "userEnteredValue" } });
        });
      }
      if (change.state) column(ENGINE_TABS.state, JSON.stringify(change.state), STATE_ROWS);
      if (change.health) column(ENGINE_TABS.health, JSON.stringify(change.health, null, 1), HEALTH_ROWS);
      if (change.audit) requests.push({ appendCells: { sheetId: sheet_(ss, ENGINE_TABS.audit).getSheetId(), rows: [{ values: [cell(change.audit.at), cell(change.audit.status), cell(JSON.stringify(change.audit))] }], fields: "userEnteredValue" } });
      if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
      SpreadsheetApp.flush();
    },
  };
}

function run_(dryRun) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: "BUSY" };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), now = new Date();
    var config = json_(chunks_(ss, ENGINE_TABS.config), {});
    var today = Utilities.formatDate(now, ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
    return __m.commit.run({ store: store_(ss), config: config, today: today, now: now.toISOString(), hash: hex_, dryRun: dryRun });
  } finally { lock.releaseLock(); }
}

// Timer: looks for deliveries and commits what passes.
function refreshRun() { return run_(false).status; }
// By hand: shows what a run would do and writes nothing.
function refreshDryRun() { var out = run_(true); Logger.log(JSON.stringify({ status: out.status, reasons: out.health && out.health.reasons, added: out.plan && out.plan.changes.added.length, held: out.plan && out.plan.checks.held })); return out.status; }
// By hand, once, and after any deliberate hand edit: accept the data as it stands.
function adoptCurrent() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), store = store_(ss), a = store.read();
  store.apply({ state: __m.engine.adopt(a.doc, a.state, json_(chunks_(ss, ENGINE_TABS.config), {}), hex_) });
}
// Timer of its own: says so when no verified refresh arrived. States and counts only.
function watchdogRun() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), props = PropertiesService.getScriptProperties();
  var config = json_(chunks_(ss, ENGINE_TABS.config), {});
  var out = __m.commit.watchdog(json_(chunks_(ss, ENGINE_TABS.health), null), { now: new Date().toISOString(), overdueHours: config.overdueHours || 36, lastNotified: props.getProperty("lastNotified") || "" });
  if (out.notify) { MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "MoneySpace refresh: " + out.state, out.message); props.setProperty("lastNotified", out.state); }
  return out.state;
}
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("refreshRun").timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger("watchdogRun").timeBased().everyHours(1).create();
}
