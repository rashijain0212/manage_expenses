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
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;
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
//     "tables": { "accounts": [ { "Account": "...", "Balance USD": 12.34 } ], ... },
//     "columns": { "accounts": ["Account", "Type", "Balance USD", "Notes"], ... } }
//
// "columns" is each tab's header row as the sheet has it. A record leaves out
// its blank cells, so without this list a column that is blank in every row,
// or a tab with no rows yet, would disappear. It is optional: a file written
// before it existed reads exactly as it did.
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
const MAX_RECORDS = 50000, MAX_FIELDS = 80, MAX_TEXT = 4000;
// Column names across one table, and the length of a name. Without these a
// small file could describe a table too wide to hold in memory.
const MAX_COLUMNS = 200, MAX_NAME = 80;
const MAX_FILE_BYTES = 20000000;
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
  const heads = headersOf(doc.columns, doc.tables, out);
  let total = 0;
  for (const [key, records] of Object.entries(doc.tables)) {
    if (!Array.isArray(records)) { if (!REQUIRED.includes(key)) out.push(`Table "${key.slice(0, 40)}" must be a list.`); continue; }
    total += records.length;
    const columns = new Set(heads.get(key));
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

// Checks the header lists and returns the named columns of each table.
// A heading may be longer than a field name: nothing is stored under it.
function headersOf(columns, tables, out) {
  const named = new Map();
  if (columns === undefined) return named;
  if (!plain(columns)) { out.push("columns must be an object."); return named; }
  for (const [key, header] of Object.entries(columns)) {
    const where = `columns for "${key.slice(0, 40)}"`;
    if (!KEYS.includes(key) || !Array.isArray(tables[key])) out.push(`${where}: there is no such table in the file.`);
    else if (!Array.isArray(header) || header.length > MAX_COLUMNS || !header.every((h) => typeof h === "string" && h.length <= MAX_TEXT)) out.push(`${where}: must be a list of at most ${MAX_COLUMNS} column names.`);
    else named.set(key, header.map((h) => h.trim()).filter(Boolean));
  }
  return named;
}

// Records back to a header row and value rows. With the sheet's own header
// the columns keep their order, their wording and their blanks, and a field
// the header does not name follows at the end. Without it, the columns are
// the fields found, in first-seen order.
function toRows(records, original) {
  const names = (original ?? []).map((h) => h.trim());
  // Under a repeated heading the first column holds the value, as in fromSheet.
  const fields = names.map((name, i) => (name && names.indexOf(name) === i ? name : null));
  const seen = new Set(names);
  for (const record of records) for (const name of Object.keys(record)) if (!seen.has(name)) { seen.add(name); fields.push(name); }
  if (!original && !fields.length) return [];
  const header = [...(original ?? []), ...fields.slice(names.length)];
  return [header, ...records.map((record) => fields.map((name) => (name !== null && Object.hasOwn(record, name) ? record[name] ?? "" : "")))];
}

// The form the decoder reads. Reward rates in the file are the numbers as
// a person reads them (5 for 5%), so the displayed copy is the same table.
function toByKey(doc) {
  const byKey = {};
  for (const tab of TABS) {
    const records = doc.tables[tab.key];
    if (!Array.isArray(records)) continue;
    const original = plain(doc.columns) && Object.hasOwn(doc.columns, tab.key) ? doc.columns[tab.key] : null;
    // A required table with no records yet is still a table: a file with no
    // header list gives it the column names the app needs.
    byKey[tab.key] = original || records.length || tab.optional ? toRows(records, original) : [[...tab.required]];
  }
  if (byKey.benefits?.length) byKey.benefitsFormatted = byKey.benefits.map((row, i) => (i === 0 ? row : row.map((cell) => String(cell ?? ""))));
  return { byKey, fingerprint: `${doc.revision}|${doc.updatedAt}` };
}

// Builds the document from what was read from the spreadsheet: the
// migration, done in the browser, with nothing passing through a third party.
function fromSheet(byKey, { revision = 1, updatedAt, source = "Migrated from the spreadsheet" } = {}) {
  const tables = {}, columns = {};
  for (const key of KEYS) {
    const values = byKey[key];
    if (!Array.isArray(values) || !values.length) continue;
    const original = headerOf(values), header = original.map((h) => h.trim());
    columns[key] = original;
    // A percentage cell holds 0.05 and shows "5%". The file keeps what is shown.
    const rateAt = key === "benefits" ? header.findIndex((h) => /^(rate|reward rate|cashback)/i.test(h)) : -1;
    tables[key] = values.slice(1).filter((cells) => Array.isArray(cells) && cells.some((c) => String(c ?? "").trim() !== "")).map((cells, r) => {
      const record = {};
      header.forEach((name, i) => {
        // No heading, or a heading already used further left: see unstored().
        if (!name || header.indexOf(name) !== i) return;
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
  return { format: FORMAT, schema: SCHEMA, revision, updatedAt: updatedAt ?? new Date().toISOString(), source, tables, columns };
}

// A tab's header row as written, without the empty cells after its last heading.
function headerOf(values) {
  const header = (values[0] ?? []).map((h) => String(h ?? ""));
  while (header.length && !header.at(-1).trim()) header.pop();
  return header;
}

// Cells a record cannot hold, because their column has no heading of its own
// or repeats one further left. fromSheet leaves them out, so whoever calls it
// asks here first and says so. [{ key, column (1 = A), heading, cells }]
function unstored(byKey) {
  const out = [];
  for (const key of KEYS) {
    const values = byKey[key];
    if (!Array.isArray(values) || !values.length) continue;
    const header = headerOf(values).map((h) => h.trim()), count = new Map();
    for (const cells of values.slice(1)) if (Array.isArray(cells)) cells.forEach((c, i) => {
      const name = header[i] ?? "";
      if (String(c ?? "").trim() !== "" && (!name || header.indexOf(name) !== i)) count.set(i, (count.get(i) ?? 0) + 1);
    });
    for (const [i, cells] of [...count].sort((a, b) => a[0] - b[0])) out.push({ key, column: i + 1, heading: header[i] ?? "", cells });
  }
  return out;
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

return { FINANCE_FILE, FORMAT, SCHEMA, MAX_FILE_BYTES, StoreError, parseStore, checkStore, toByKey, fromSheet, unstored, regressions };
})();

// ---- src/calc.mjs
__m.calc = (function () {
// Pure financial calculations over the decoded model. All amounts are integer
// cents; null always means "unknown" and is never silently treated as zero.

const { sumCents } = __m.money;
const { addDays, daysBetween, parseDate, previousMonth, formatMonth } = __m.dates;
const { setting } = __m.schema;

const DEFAULT_BUFFER_DAYS = 2;
const DUE_SOON_DAYS = 7;

const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const firstWord = (s) => String(s ?? "").trim().toLowerCase().split(/\s+/)[0] || "";

function sameAccount(label, account) {
  const a = squash(label), b = squash(account.name);
  if (!a || !b) return false;
  // An Account ID or the exact name is the account. A partial name is only
  // accepted when it is not exactly some other account.
  if (a === b || (account.id && a === squash(account.id))) return true;
  if (account.others?.includes(a)) return false;
  if (a.includes(b) || b.includes(a)) return true;
  // The issuer alone names a card only when it has one card.
  return account.type === "credit" && account.soleIssuer !== false && firstWord(label) === firstWord(account.institution) && firstWord(label).length > 2;
}

// ---- Balances -------------------------------------------------------------

function totals(model) {
  const of = (type) => model.accounts.filter((a) => a.type === type);
  const known = (list) => list.filter((a) => a.balance !== null);
  const bank = of("bank"), investment = of("investment"), credit = of("credit");
  const missing = model.accounts.filter((a) => a.type !== "other" && a.balance === null);
  const cash = sumCents(known(bank).map((a) => a.balance));
  const investments = sumCents(known(investment).map((a) => a.balance));
  const debt = sumCents(known(credit).map((a) => a.balance));
  const loans = sumCents(known(of("loan")).map((a) => a.balance));
  const liabilities = sumCents(known(of("liability")).map((a) => a.balance));
  // Per group: how many balances are recorded. A group with none recorded has
  // no total to show, which is different from a total of zero.
  const coverage = Object.fromEntries(["bank", "investment", "credit", "loan", "liability"].map((type) => [type, { count: of(type).length, known: known(of(type)).length }]));
  return {
    cash, investments, debt, loans, liabilities, coverage,
    netWorth: cash + investments - debt - loans - liabilities,
    partial: missing.length > 0,
    missing,
    hasAccounts: model.accounts.some((a) => a.type !== "other"),
    counts: { bank: bank.length, investment: investment.length, credit: credit.length, loan: of("loan").length, liability: of("liability").length },
  };
}

// ---- Credit ---------------------------------------------------------------

function utilization(balance, limit) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance) / limit;
}

// Smallest balance reduction that brings the card to `target` (0.3 = 30%).
function payToReach(balance, limit, target) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance - Math.floor(limit * target));
}

function utilizationAfter(balance, limit, payment) {
  if (balance === null || limit === null || limit <= 0) return null;
  return Math.max(0, balance - Math.max(0, payment)) / limit;
}

function aggregateUtilization(cards) {
  const included = cards.filter((c) => c.utilization !== null);
  const excluded = cards.filter((c) => c.utilization === null);
  const balance = sumCents(included.map((c) => Math.max(0, c.balance)));
  const limit = sumCents(included.map((c) => c.limit));
  return {
    ratio: included.length && limit > 0 ? balance / limit : null,
    balance, limit, included, excluded,
    complete: excluded.length === 0 && included.length > 0,
  };
}

function isPaid(status) {
  const s = String(status ?? "").toLowerCase();
  // Paid only when the status says so plainly. Any word that qualifies it
  // ("not yet paid", "paid minimum", "prior statement paid", "paid?") means
  // the bill is still open: showing a paid bill costs nothing, hiding an
  // unpaid one costs a late fee.
  return /\bpaid\b/.test(s) && !/\b(not|yet|un|unpaid|minimum|min|prior|previous|last|partial|partly|part|verify|check|confirm|pending|scheduled|due|to be|if|when)\b|\?|un-?paid/.test(s);
}

// Deadlines keep the issuer's due date and the personal target date apart.
function deadlines(model, today) {
  const list = model.deadlines.map((d) => {
    const payBy = d.payBy ?? (d.due ? addDays(d.due, -DEFAULT_BUFFER_DAYS) : null);
    const paid = isPaid(d.status);
    const daysToDue = d.due ? daysBetween(today, d.due) : null;
    const daysToPayBy = payBy ? daysBetween(today, payBy) : null;
    let state = "upcoming";
    if (paid) state = "paid";
    else if (!d.due) state = "undated";
    else if (daysToDue < 0) state = "overdue";
    else if (daysToPayBy < 0) state = "past-target";
    else if (daysToPayBy <= DUE_SOON_DAYS) state = "due-soon";
    // The sheet says the earlier statement is settled and the next amount is
    // not out yet: nothing is owed on these dates, so they never escalate.
    if (!paid && d.statement === null && /\b(prior|previous|last)\b.*\bpaid\b/i.test(String(d.status ?? "")) && state !== "undated") state = "upcoming";
    return {
      ...d, payBy, paid, daysToDue, daysToPayBy, state,
      bufferSource: d.payBy ? "sheet" : d.due ? "default" : null,
      amountDue: d.statement,
    };
  });
  const rank = (d) => (d.state === "paid" ? 2 : d.payBy ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || String(a.payBy).localeCompare(String(b.payBy)));
}

const openDeadlines = (list) => list.filter((d) => d.state !== "paid");

function isCardPayment(transfer) {
  return /card|repay/i.test(transfer.type) || /card payment|repayment/i.test(transfer.description);
}

function isRemittance(transfer) {
  return /international|remit/i.test(transfer.type) || /crobo/i.test(transfer.description);
}

// Latest dated row in the card's activity tab, when it has one. Activity
// history is separate from the live balance: one can exist without the other.
const ledgerRows = (model, account) => (model.hasLedger ? model.transactions.filter((r) => r.account && (r.account === account.name || (account.id && squash(r.accountId) === squash(account.id)))) : /zolve/i.test(account.name) || /zolve/i.test(account.institution) ? model.zolve : []);

function activityThrough(model, account) {
  const dates = ledgerRows(model, account).map((r) => r.date).filter(Boolean).sort();
  return dates.length ? { date: dates[dates.length - 1], count: dates.length } : null;
}

function lastPayment(model, account) {
  const found = [];
  for (const row of ledgerRows(model, account)) if (row.type === "payment" && row.kind !== "reversal" && row.date) found.push({ date: row.date, amount: row.amount === null ? null : Math.abs(row.amount), source: "Transactions" });
  for (const row of model.transfers) {
    if (row.date && isCardPayment(row) && (sameAccount(row.description, account) || squash(row.description).includes(squash(firstWord(account.institution))))) {
      found.push({ date: row.date, amount: row.amount === null ? null : Math.abs(row.amount), source: "Transfers" });
    }
  }
  found.sort((a, b) => b.date.localeCompare(a.date));
  return found[0] ?? null;
}

// Optional per-card facts can live in Settings, e.g. "Statement closing - Apple Card".
function cardSetting(model, account, pattern) {
  for (const [key, value] of Object.entries(model.settings)) {
    if (pattern.test(key) && squash(key).includes(squash(account.name)) && value) return value;
  }
  return "";
}

function cards(model, today) {
  const allDeadlines = deadlines(model, today);
  return model.accounts.filter((a) => a.type === "credit").map((account) => {
    const mine = allDeadlines.filter((d) => sameAccount(d.account, account));
    const deadline = mine.find((d) => d.state !== "paid") ?? mine[mine.length - 1] ?? null;
    const missing = [];
    if (account.balance === null) missing.push("current balance");
    if (account.limit === null) missing.push("credit limit");
    if (!deadline || !deadline.due) missing.push("payment due date");
    if (deadline && deadline.statement === null) missing.push("statement balance");
    if (deadline && deadline.minimum === null) missing.push("minimum payment");
    const closing = parseDate(cardSetting(model, account, /clos/i));
    if (!closing) missing.push("statement closing date");
    const apr = cardSetting(model, account, /apr|interest/i);
    return {
      ...account,
      available: account.balance !== null && account.limit !== null ? account.limit - account.balance : null,
      utilization: utilization(account.balance, account.limit),
      deadline, closing, apr,
      lastPayment: lastPayment(model, account),
      activityThrough: activityThrough(model, account),
      missing,
    };
  });
}

// ---- Spending -------------------------------------------------------------

const isHousing = (category) => /\brent\b|housing|mortgage/i.test(category);

// Housing for one sheet: the usual words, plus any categories the Settings
// row "Housing categories" lists.
const housingTests = new WeakMap();
function housingTest(model) {
  if (!housingTests.has(model)) {
    const own = setting(model, "Housing categories").split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    housingTests.set(model, (category) => isHousing(category) || own.includes(String(category).trim().toLowerCase()));
  }
  return housingTests.get(model);
}

// A Settings value for the country in view. India reads only keys that start
// with "India", so a note written about US data never appears there.
function regionSetting(model, ...keys) {
  return model.currency === "INR" ? setting(model, ...keys.map((k) => `India ${k.charAt(0).toLowerCase()}${k.slice(1)}`), ...keys.map((k) => `India ${k}`)) : setting(model, ...keys);
}

// How an account's figures reach the sheet. A statement that arrives by
// email is still a statement: only a live feed counts as connected.
function sourceKind(source) {
  const s = String(source ?? "").toLowerCase();
  if (/gmail|e-?mail|inbox/.test(s)) return "Email statement";
  if (/statement|upload|pdf|csv|import|export|report|certificate/.test(s)) return "Uploaded statement";
  if (/manual|pasted|entered|typed|screenshot|by hand/.test(s)) return "Manual entry";
  if (/connect|live|sync|plaid|api|linked|feed/.test(s)) return "Live connection";
  return s ? "Manual entry" : "Not recorded";
}

function months(model) {
  return [...new Set(model.spending.map((r) => r.month))].sort().reverse();
}

function monthSpending(model, month) {
  const rows = model.spending.filter((r) => r.month === month);
  const map = new Map();
  for (const row of rows) {
    const entry = map.get(row.category) ?? { category: row.category, amount: 0, sources: new Set(), housing: housingTest(model)(row.category) };
    entry.amount += row.amount;
    if (row.source) entry.sources.add(row.source);
    map.set(row.category, entry);
  }
  const categories = [...map.values()].map((c) => ({ ...c, sources: [...c.sources] })).sort((a, b) => b.amount - a.amount);
  const total = sumCents(categories.map((c) => c.amount));
  const housing = sumCents(categories.filter((c) => c.housing).map((c) => c.amount));
  return { month, rows, categories, total, housing, excludingHousing: total - housing, hasData: rows.length > 0, sources: monthSources(rows) };
}

// Institutions a month's rows come from, by the first word of the Source
// column ("Red Card refund" and "Red Card" are one source).
function monthSources(rows) {
  const names = new Map();
  for (const row of rows) {
    const word = (row.source ?? "").trim().split(/\s+/)[0];
    if (word) names.set(word.toLowerCase(), word);
  }
  return [...names.values()].sort();
}

// A month recorded from a single institution, while the sheet has months with
// several, is treated as incomplete: it holds one card's history, not all
// spending. Returns that institution's name, or null.
function limitedCoverage(model, month) {
  // A month the sheet declares complete is taken at its word, and so is a
  // month whose figures come from the transaction ledger.
  if (completeMonths(model)?.has(month) || model.spendingBasis?.get(month)?.basis === "ledger") return null;
  const own = monthSpending(model, month).sources;
  if (own.length !== 1) return null;
  const widest = Math.max(...months(model).map((m) => monthSpending(model, m).sources.length));
  return widest > 1 ? own[0] : null;
}

// Months the sheet declares as fully recorded, from the Settings row
// "Complete spending months" (for India, "India complete spending months"):
// months as YYYY-MM, separated by commas, with "2026-06 to 2026-11" for a
// range. Null when the row is absent, so nothing is assumed either way.
function completeMonths(model) {
  const raw = regionSetting(model, "Complete spending months", "Complete months");
  if (!raw.trim()) return null;
  const out = new Set();
  for (const part of raw.split(/[,;]/)) {
    const found = part.match(/\d{4}-\d{2}/g) ?? [];
    if (found.length === 2 && /to|through|\.\.|–|—|-\s*\d{4}/i.test(part.replace(found[0], ""))) {
      for (let m = found[0]; m <= found[1]; m = nextMonth(m)) out.add(m);
    } else found.forEach((m) => out.add(m));
  }
  return out;
}
const nextMonth = (m) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };

// A month is partial while it is still in progress on the snapshot date.
function isPartialMonth(month, today) {
  return month >= today.slice(0, 7);
}

// Only complete months are compared. A month in progress gets no delta.
function monthComparison(model, month, today, { noHousing = false } = {}) {
  const amount = (s) => (noHousing ? s.excludingHousing : s.total);
  const previous = previousMonth(month);
  const prior = monthSpending(model, previous);
  const current = monthSpending(model, month);
  const partial = isPartialMonth(month, today);
  if (!prior.hasData) return { available: false, reason: "No earlier month is recorded to compare with.", previous, partial };
  // What the earlier month's total covers, so it is never called a full
  // month when it holds one card's history.
  const priorLimited = limitedCoverage(model, previous);
  if (partial) return { available: false, reason: "This month is still in progress, so it is not compared yet.", previous, partial, priorTotal: amount(prior), priorLimited };
  // Where the sheet says which months are complete, only those are compared.
  const complete = completeMonths(model);
  const open = complete ? [month, previous].filter((m) => !complete.has(m)) : [];
  if (open.length) return { available: false, reason: `${open.map(formatMonth).join(" and ")} ${open.length > 1 ? "are" : "is"} not recorded in full, so the two months are not compared.`, previous, partial };
  // One-institution months are not comparable with months that cover more.
  const limited = [month, previous].filter((m) => limitedCoverage(model, m));
  if (limited.length && current.sources.join() !== prior.sources.join()) {
    const m = limited[0];
    return { available: false, reason: `${formatMonth(m)} has ${limitedCoverage(model, m)} spending only, so the two months are not compared.`, previous, partial };
  }
  return { available: true, previous, partial, priorTotal: amount(prior), delta: amount(current) - amount(prior) };
}

function categoryAmount(model, month, pattern) {
  return sumCents(model.spending.filter((r) => r.month === month && pattern.test(r.category)).map((r) => r.amount));
}

// ---- Freshness ------------------------------------------------------------

function freshness(model, today) {
  // Each country has its own date; India never borrows the US one.
  const raw = regionSetting(model, "Data refreshed", "Snapshot", "Snapshot date", "Last updated");
  const snapshots = model.accounts.map((a) => a.snapshot).filter(Boolean).sort();
  const newest = snapshots[snapshots.length - 1] ?? null;
  const snapshot = parseDate(raw) ?? newest;
  // The sheet's date can move while no connected balance does: a refresh
  // that stamped the sheet but updated nothing. Then the age is counted from
  // the newest connected balance, which is what the figures really show.
  const live = model.accounts.filter((a) => a.snapshot && /connect|live|sync|linked|feed/i.test(a.source ?? "")).map((a) => a.snapshot).sort().pop() ?? null;
  const balancesBehind = Boolean(snapshot && live && daysBetween(live, snapshot) >= 2);
  const since = balancesBehind ? live : snapshot;
  const age = since ? daysBetween(since, today) : null;
  // The refresh runs daily: a day old is current, two days means a run was missed.
  const level = age === null ? "unknown" : age <= 1 ? "fresh" : age <= 7 ? "aging" : "stale";
  const lagging = model.accounts.filter((a) => a.type !== "other" && (!a.snapshot || (newest && daysBetween(a.snapshot, newest) >= 3)));
  return { snapshot, age, level, balancesBehind, balancesAsOf: live, label: raw, lagging, source: regionSetting(model, "Source", "Data source") };
}

// ---- Spending over a period -------------------------------------------------

// The months a period covers, oldest first. Calendar months counted back from
// today's month; only months that have rows are returned.
function periodMonths(model, today, period, from = null, to = null) {
  const all = months(model).slice().reverse();
  if (!all.length) return [];
  const current = today.slice(0, 7);
  if (period === "custom") {
    const lo = from && to && from > to ? to : from, hi = from && to && from > to ? from : to;
    return all.filter((m) => (!lo || m >= lo) && (!hi || m <= hi));
  }
  if (period === "year") return all.filter((m) => m.startsWith(current.slice(0, 4)));
  const count = period === "3" ? 3 : period === "6" ? 6 : 1;
  if (count === 1) return [all.includes(current) ? current : all[all.length - 1]];
  // Completed months only: the month in progress is not one of them.
  const wanted = [previousMonth(current)];
  while (wanted.length < count) wanted.push(previousMonth(wanted[wanted.length - 1]));
  return all.filter((m) => wanted.includes(m));
}

// Totals, monthly figures and category totals for a list of months. Each
// month says whether it is still in progress or holds one institution only,
// so an incomplete month is never read as a complete one.
function periodSpending(model, list, today) {
  const per = [...list].sort().map((month) => {
    const s = monthSpending(model, month);
    return { month, total: s.total, housing: s.housing, other: s.excludingHousing, categories: s.categories, hasData: s.hasData, limited: limitedCoverage(model, month), partial: isPartialMonth(month, today) };
  }).filter((m) => m.hasData);
  const cats = new Map();
  per.forEach((m, i) => m.categories.forEach((c) => {
    const entry = cats.get(c.category) ?? { category: c.category, amount: 0, housing: c.housing, byMonth: per.map(() => 0) };
    entry.amount += c.amount;
    entry.byMonth[i] += c.amount;
    cats.set(c.category, entry);
  }));
  const total = sumCents(per.map((m) => m.total)), housing = sumCents(per.map((m) => m.housing));
  return { months: per, categories: [...cats.values()].sort((a, b) => b.amount - a.amount), total, housing, other: total - housing };
}

return { DEFAULT_BUFFER_DAYS, DUE_SOON_DAYS, sameAccount, totals, utilization, payToReach, utilizationAfter, aggregateUtilization, deadlines, openDeadlines, isCardPayment, isRemittance, cards, isHousing, housingTest, regionSetting, sourceKind, months, monthSpending, limitedCoverage, completeMonths, isPartialMonth, monthComparison, categoryAmount, freshness, periodMonths, periodSpending };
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
  // outflowCents: money that left the account, or a card purchase, is positive;
  // money that arrived, or a card refund, is negative. What the money was for
  // is a separate matter and is not decided here.
  // Optional: merchant, type, reference, and `evidence` (the provider's own
  // amount, description and identifier, and the rule that turned them into this).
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
    // Every figure here is US dollars to the cent. A record that names its
    // currency must name that one; nothing is converted or assumed.
    const currency = read.value?.payload?.currency;
    if (currency !== undefined && currency !== "USD") { out.push(`Record ${i + 1} is not in US dollars.`); return; }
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
function manifest({ runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped = 0, pending = {}, removedBySource = [] }, records) {
  const declared = {};
  for (const r of records) declared[r.kind] = (declared[r.kind] ?? 0) + 1;
  return { runId, provider, source, startedAt, finishedAt, accountsExpected, accountsReturned, pages, pendingSkipped, pending, removedBySource, declared, complete: true };
}

// Rows as they sit in the two staging tabs, back to a run and its records.
const RUN_COLUMNS = ["run_id", "provider", "source", "started_at", "finished_at", "accounts_expected", "accounts_returned", "pages", "pending_skipped", "pending_by_account", "removed_by_source", "declared", "complete"];
const RECORD_COLUMNS = ["run_id", "kind", "account_id", "source_id", "as_of", "payload"];
const json = (v, fallback) => { try { return JSON.parse(String(v)); } catch { return fallback; } };
function runFromRow(row) {
  const get = (name) => row[RUN_COLUMNS.indexOf(name)];
  return { runId: String(get("run_id") ?? ""), provider: String(get("provider") ?? ""), source: String(get("source") ?? ""), startedAt: String(get("started_at") ?? ""), finishedAt: String(get("finished_at") ?? ""), accountsExpected: json(get("accounts_expected"), null), accountsReturned: json(get("accounts_returned"), null), pages: json(get("pages"), null), pendingSkipped: Number(get("pending_skipped") ?? 0) || 0, pending: json(get("pending_by_account"), {}), removedBySource: json(get("removed_by_source"), []), declared: json(get("declared"), null), complete: String(get("complete") ?? "").trim().toLowerCase() === "true" };
}
const runToRow = (run) => [run.runId, run.provider, run.source ?? "", run.startedAt ?? "", run.finishedAt, JSON.stringify(run.accountsExpected), JSON.stringify(run.accountsReturned), JSON.stringify(run.pages), String(run.pendingSkipped ?? 0), JSON.stringify(run.pending ?? {}), JSON.stringify(run.removedBySource ?? []), JSON.stringify(run.declared), "true"];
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
// What it will not do: remove a record, change a record without a recorded
// and approved correction, write an account that is not on the list, or
// read a source's silence as "nothing happened".
//
// Amounts are whole cents. Money out of an account, or a card purchase, is
// positive; money in, or a card refund, is negative. Whether a record is
// spending is a separate field (Included, Excluded, Review) and never
// follows from the sign.

const { checkStore, regressions } = __m.datastore;
const { checkRun, readRecord, toCentsExact } = __m.staging;

const ENGINE_VERSION = 3;
const T = "transactions", A = "accounts", ID = "Transaction ID";

const DEFAULTS = {
  accounts: {},        // "<provider>:<account id>" -> { name, reconcile? } or { protected: true }
  rules: [],           // [{ pattern, account?, set: { Category, Type, "Spending status" } }], first match wins
  decisions: {},       // see DECISIONS below
  matchDays: 3,        // how far apart two providers may date the same transaction
  staleDays: 4,
  corrections: "hold", // or "apply": take a source's amendment without asking
  ownerColumns: ["Category", "Subcategory", "Type", "Merchant", "Spending status", "Original category", "Category confidence", "Transfer reference", "Review note"],
};
// DECISIONS, all made by the owner in the private list:
//   "<provider>:<source id>"            -> "new" | an existing Transaction ID   (a held possible duplicate)
//   "reconcile:<provider>:<account id>" -> "accept"                             (a blocked account)
//   "correct:<Transaction ID>:<n>"      -> "apply" | "ignore"                   (a source's correction)
//   "resume:<run id>"                   -> "resume"                             (after a delivery that stopped the engine)

const emptyState = () => ({ engine: ENGINE_VERSION, revision: 0, digest: "", classMark: "", aliases: {}, consumed: [], rejected: [], balances: {}, held: [], corrections: [], positions: {}, liabilities: {}, stop: null, chain: "" });

const copy = (v) => JSON.parse(JSON.stringify(v));
// Keys in a fixed order, so the same data always gives the same text.
const canonical = (v) => JSON.stringify(v, (_, x) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const dayNumber = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
const apart = (a, b) => Math.abs(dayNumber(a) - dayNumber(b));
const dateOf = (record) => String(record.Date ?? "");
// A record's signed cents. Older rows may hold a purchase or refund as its size, with the type giving the direction.
function signedOf(record) {
  const cents = toCentsExact(record["Amount USD"]);
  if (cents === null) return null;
  const type = String(record.Type ?? "").trim().toLowerCase();
  return type === "refund" ? -Math.abs(cents) : type === "purchase" ? Math.abs(cents) : cents;
}

// Words that say where money went. Generic banking words say nothing.
const STOP = new Set(["purchase", "payment", "debit", "credit", "card", "online", "store", "recurring", "autopay", "transfer", "checkcard", "withdrawal", "deposit", "transaction", "pending", "authorized", "from", "with", "your", "bill", "http", "https"]);
const words = (text) => new Set(String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !STOP.has(w)));
// Evidence that two records are one event, beyond account, amount and date.
// One word in common is not enough: two shops can share a word. It takes
// the same reference, or two words in common, or one description's words
// being wholly contained in the other's.
function sameEvent(w, record) {
  const ref = String(record["Transfer reference"] ?? "").trim();
  if (w.reference && ref && w.reference === ref) return true;
  const mine = words(`${w.description} ${w.merchant ?? ""}`), theirs = words(`${record.Description ?? ""} ${record.Merchant ?? ""}`);
  if (!mine.size || !theirs.size) return false;
  let common = 0;
  for (const word of mine) if (theirs.has(word)) common += 1;
  return common >= 2 || (common >= 1 && common === Math.min(mine.size, theirs.size));
}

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
// Everything that was read, hand-kept columns and every other table included.
// Used inside one run: anything that changes between the read and the write stops the write.
const wholeMark = (doc, hash) => hash(canonical(doc.tables));
// The hand-kept columns alone. A change between runs is the owner's right, and is reported.
function classMarkOf(doc, config, hash) {
  const keep = config.ownerColumns ?? DEFAULTS.ownerColumns;
  return hash(canonical((doc.tables[T] ?? []).map((r) => [String(r[ID]), ...keep.map((k) => r[k] ?? "")]).sort((a, b) => (a[0] < b[0] ? -1 : 1))));
}

// The owner accepts the verified data as it stands (after a hand edit, or
// the first time the engine is attached). Nothing is written but the mark.
const adopt = (doc, state, config, hash) => ({ ...emptyState(), ...(state ?? {}), digest: digestOf(doc, config, hash), classMark: classMarkOf(doc, { ...DEFAULTS, ...config }, hash) });

function classify(record, rules) {
  const rule = rules.find((r) => (!r.account || r.account === record.Account) && new RegExp(r.pattern, "i").test(record.Description));
  return rule ? { ...record, ...rule.set } : { ...record, "Spending status": "Review" };
}

const emptyChanges = () => ({ added: [], aliased: [], held: [], balances: [], corrected: [], notices: [] });

// plan({ doc, state, deliveries, config, today, now, hash })
//   deliveries: [{ run, records }] as staged. hash: text -> hex.
// Returns { status, outcome, reasons, changed, proposal, nextState, changes, checks, before, after, deliveredAt }.
//
// Order of work, for each delivery and within it each account on its own:
//   1. who is this record: known, replaced, already delivered by another provider, held, or new
//   2. what the source now says about records it sent before
//   3. does the balance equal the last one moved by what this provider newly delivered
//   4. only then are the account's changes taken; if 3 fails, none of them are
function plan({ doc, state, deliveries = [], config = {}, today, now, hash }) {
  const cfg = { ...DEFAULTS, ...config };
  const st = { ...emptyState(), ...copy(state ?? {}) };
  const fail = (reason, extra = {}, nextState = st) => ({ status: "FAILED", outcome: "failed", reasons: [reason], changed: false, proposal: null, nextState, changes: emptyChanges(), checks: { refused: [], accepted: [], ...extra }, before: "", after: "", deliveredAt: "" });

  const unreadable = checkStore(doc);
  if (unreadable.length) return fail(`The verified data cannot be read: ${unreadable[0]}`);
  const before = digestOf(doc, cfg, hash);
  if (st.digest && st.digest !== before) return fail("The verified data was changed by something other than the engine since the last committed run.", { outside: true });
  if (st.stop && cfg.decisions[`resume:${st.stop.runId}`] !== "resume") return fail(`The engine is stopped: ${st.stop.reason} Nothing is written until the owner has looked and resumed it.`, { stopped: true });

  const next = copy(doc);
  if (!next.tables[T]) next.tables[T] = [];
  const rows = next.tables[T];
  const byId = new Map(rows.map((r) => [String(r[ID]), r]));
  if (byId.size !== rows.length) return fail("The verified data already holds a repeated Transaction ID.");
  const startAliases = st.aliases;
  const aliases = { ...st.aliases };
  const changes = emptyChanges();
  const checks = { refused: [], missing: [], stale: [], reconcile: [], blocked: [], duplicates: 0, pendingSkipped: 0 };
  const balances = { ...st.balances }, positions = { ...st.positions }, liabilities = { ...st.liabilities };
  const corrections = copy(st.corrections);
  const consumed = new Set(st.consumed), rejected = new Set(st.rejected);
  const accepted = [];
  const allowed = new Map(); // Transaction ID -> fields an approved correction changed
  const nameOf = (provider, accountId) => cfg.accounts[`${provider}:${accountId}`]?.name;
  const item = (run, r) => ({ provider: run.provider, accountId: r.accountId, sourceId: r.sourceId, date: r.payload.date, outflowCents: r.payload.outflowCents, description: r.payload.description, merchant: r.payload.merchant ?? "", reference: r.payload.reference ?? "", replaces: r.payload.replaces ?? "", runId: run.runId });

  // ---- Deliveries are looked at first, before anything is taken from any of them.
  const todo = deliveries.filter((d) => d?.run && !consumed.has(d.run.runId)).sort((a, b) => (String(a.run.finishedAt) < String(b.run.finishedAt) ? -1 : 1));
  const good = [];
  for (const { run, records } of todo) {
    const problems = checkRun(run, records);
    if (problems.length) { checks.refused.push({ runId: run.runId, problems: problems.slice(0, 5) }); rejected.add(run.runId); consumed.add(run.runId); continue; }
    const read = records.map((r) => readRecord(r).value);
    // A record for an account that is not on the list, or is protected,
    // is not one delivery's problem: nothing is written at all, from any
    // delivery, and the engine stays stopped until the owner resumes it.
    const breach = read.find((r) => !cfg.accounts[`${run.provider}:${r.accountId}`] || cfg.accounts[`${run.provider}:${r.accountId}`].protected);
    if (breach) {
      const reason = cfg.accounts[`${run.provider}:${breach.accountId}`] ? "A delivery held a record for a protected account." : "A delivery held a record for an account that is not on the list.";
      const stopped = { ...st, stop: { runId: run.runId, reason, at: now }, consumed: [...new Set([...st.consumed, run.runId])], rejected: [...new Set([...st.rejected, run.runId])] };
      return { ...fail(`${reason} Nothing was written from any delivery.`, { stopped: true, refused: [{ runId: run.runId, problems: [reason] }] }, stopped), before };
    }
    good.push({ run, read });
  }

  // ---- Helpers that read shared state and write only into a draft.
  const claimedBy = (provider, extra = {}) => new Set(Object.entries({ ...aliases, ...extra }).filter(([k]) => k.startsWith(`${provider}:`)).map(([, v]) => v));
  const newDraft = () => ({ adds: [], aliases: {}, aliased: [], held: [], heldInfo: [], patches: new Map(), applied: [], notices: [] });

  // A source's change to a record it already delivered: numbered, kept with
  // the old and new values, applied only on the owner's word. The entry is
  // kept whatever happens to the account; the change itself goes in the draft.
  function correct(draft, id, kind, to, source) {
    const record = byId.get(id);
    if (!record) return 0;
    const current = { ...record, ...(draft.patches.get(id) ?? {}) };
    const from = Object.fromEntries(Object.keys(to).map((k) => [k, current[k] ?? ""]));
    if (canonical(from) === canonical(to)) return 0;
    let entry = corrections.find((c) => c.id === id && canonical(c.to) === canonical(to) && c.state !== "superseded");
    if (entry && entry.state === "held" && canonical(entry.from) !== canonical(from)) { entry.state = "superseded"; entry = null; } // the record was changed by hand since it was seen
    if (!entry) { entry = { id, version: corrections.filter((c) => c.id === id).length + 1, kind, from, to, source, seenAt: now, state: "held" }; corrections.push(entry); }
    if (entry.state !== "held") return 0;
    const decided = cfg.decisions[`correct:${id}:${entry.version}`];
    if (decided === "ignore") { entry.state = "ignored"; return 0; }
    if (decided !== "apply" && cfg.corrections !== "apply") return 0;
    const delta = "Amount USD" in to ? toCentsExact(to["Amount USD"]) - (signedOf(current) ?? 0) : 0;
    draft.patches.set(id, { ...(draft.patches.get(id) ?? {}), ...to });
    draft.applied.push({ entry, months: [...new Set([dateOf(current).slice(0, 7), String(to.Date ?? dateOf(current)).slice(0, 7)])] });
    return delta;
  }

  // Who is each record. `list` are records this provider has not been seen to deliver before.
  function identify(draft, list) {
    const unknown = [];
    for (const w of list) {
      const key = `${w.provider}:${w.sourceId}`;
      if (aliases[key] || draft.aliases[key]) continue;
      const join = (id, how) => { draft.aliases[key] = id; draft.aliased.push({ source: key, id, how }); };
      const decided = cfg.decisions[key];
      if (decided === "new") { place(draft, w); continue; }
      if (decided && byId.has(decided)) { join(decided, "decided"); continue; }
      if (w.replaces && aliases[`${w.provider}:${w.replaces}`]) { join(aliases[`${w.provider}:${w.replaces}`], "posted"); continue; }
      const name = nameOf(w.provider, w.accountId), same = byId.get(w.sourceId);
      if (same && same.Account === name && !claimedBy(w.provider, draft.aliases).has(w.sourceId)) { join(w.sourceId, "same identifier"); continue; }
      unknown.push({ ...w, name });
    }
    // Another provider may already have delivered this event, before this
    // run or earlier in it. Account, amount and date only make that
    // possible. It is joined when the evidence agrees and there is one
    // candidate; possible but not shown, it is held; nothing in reach, new.
    const groups = new Map();
    for (const w of unknown) { const k = `${w.name}|${w.outflowCents}`; groups.set(k, [...(groups.get(k) ?? []), w]); }
    for (const group of groups.values()) {
      const { provider, name, outflowCents } = group[0];
      const taken = claimedBy(provider, draft.aliases);
      const pool = rows.filter((r) => r.Account === name && signedOf(r) === outflowCents && !taken.has(String(r[ID])));
      const reach = (w) => pool.filter((r) => apart(dateOf(r), w.date) <= cfg.matchDays);
      const shown = (w) => reach(w).filter((r) => sameEvent(w, r));
      const used = new Set();
      const there = [...new Set(group.flatMap(reach))];
      const twins = group.length > 1 && there.length === group.length && group.every((w) => w.date === group[0].date && shown(w).length === there.length) && there.every((r) => dateOf(r) === group[0].date);
      group.forEach((w, n) => {
        const key = `${w.provider}:${w.sourceId}`;
        if (twins) { draft.aliases[key] = String(there[n][ID]); draft.aliased.push({ source: key, id: String(there[n][ID]), how: "matched" }); return; }
        const could = shown(w).filter((r) => !used.has(r));
        if (could.length === 1 && group.filter((x) => shown(x).includes(could[0])).length === 1) { used.add(could[0]); draft.aliases[key] = String(could[0][ID]); draft.aliased.push({ source: key, id: String(could[0][ID]), how: "matched" }); return; }
        if (!reach(w).length) { place(draft, w); return; }
        draft.held.push(w);
        draft.heldInfo.push({ source: key, account: name, date: w.date, candidates: reach(w).map((r) => String(r[ID])) });
      });
    }
  }
  function place(draft, w) {
    const key = `${w.provider}:${w.sourceId}`, name = nameOf(w.provider, w.accountId);
    const inUse = (id) => byId.has(id) || draft.adds.some((r) => r[ID] === id);
    const id = inUse(w.sourceId) ? key : w.sourceId;
    if (!name || inUse(id)) { draft.held.push(w); draft.notices.push("A new record could not be placed. It was held."); return; }
    draft.adds.push(classify({ Date: w.date, Description: w.description, "Amount USD": w.outflowCents / 100, Account: name, Source: w.provider, "Account ID": w.accountId, [ID]: id, Currency: "USD" }, cfg.rules));
    draft.aliases[key] = id;
  }
  // The draft becomes part of the proposal. Called only for an account that passed.
  function take(draft) {
    for (const record of draft.adds) { rows.push(record); byId.set(String(record[ID]), record); changes.added.push(String(record[ID])); }
    Object.assign(aliases, draft.aliases);
    changes.aliased.push(...draft.aliased); changes.held.push(...draft.heldInfo); changes.notices.push(...draft.notices);
    held.push(...draft.held);
    for (const [id, to] of draft.patches) { Object.assign(byId.get(id), to); allowed.set(id, new Set([...(allowed.get(id) ?? []), ...Object.keys(to)])); }
    for (const { entry, months } of draft.applied) { entry.state = "applied"; entry.appliedAt = now; changes.corrected.push({ id: entry.id, version: entry.version, kind: entry.kind, months }); }
  }

  const held = [];
  const stillBlocked = [];
  const verifiedRuns = [];
  // Corrections waiting from earlier runs, by the account of their record.
  // Each goes through its account's comparison, or is taken on its own if
  // the account is not in any delivery this time.
  const waitingCorrections = new Map();
  for (const c of corrections) if (c.state === "held" && byId.get(c.id)) { const a = byId.get(c.id).Account; waitingCorrections.set(a, [...(waitingCorrections.get(a) ?? []), c]); }
  const recheck = (draft, name) => { let delta = 0; for (const c of waitingCorrections.get(name) ?? []) delta += correct(draft, c.id, c.kind, c.to, c.source); waitingCorrections.delete(name); return delta; };

  // Records held earlier: possible duplicates wait for a decision; an
  // account's blocked records wait for its next delivery.
  const deferred = new Map();
  const earlier = [];
  for (const h of st.held) {
    if (h.reason === "reconciliation") deferred.set(`${h.provider}:${h.accountId}`, [...(deferred.get(`${h.provider}:${h.accountId}`) ?? []), h]);
    else earlier.push(h);
  }
  if (earlier.length) { const draft = newDraft(); identify(draft, earlier); take(draft); }

  for (const { run, read } of good) {
    accepted.push(run.runId); consumed.add(run.runId);
    let passed = 0;
    checks.pendingSkipped += run.pendingSkipped ?? 0;
    for (const id of run.accountsExpected) if (!run.accountsReturned.includes(id)) checks.missing.push(nameOf(run.provider, id) ?? "an account");
    const finishedDay = String(run.finishedAt).slice(0, 10);
    // Withdrawn records belong to the account of the record they name.
    const withdrawn = new Map();
    for (const sourceId of run.removedBySource ?? []) {
      const id = aliases[`${run.provider}:${sourceId}`], record = id && byId.get(id);
      if (record) withdrawn.set(record.Account, [...(withdrawn.get(record.Account) ?? []), { id, source: `${run.provider}:${sourceId}` }]);
    }
    const accountIds = [...new Set(read.map((r) => r.accountId))];
    for (const [name] of withdrawn) if (!accountIds.some((a) => nameOf(run.provider, a) === name)) accountIds.push(Object.keys(cfg.accounts).find((k) => k.startsWith(`${run.provider}:`) && cfg.accounts[k].name === name)?.slice(run.provider.length + 1) ?? `?${name}`);

    for (const accountId of accountIds) {
      const key = `${run.provider}:${accountId}`, name = nameOf(run.provider, accountId) ?? accountId.slice(1);
      const mine = read.filter((r) => r.accountId === accountId);
      const draft = newDraft();
      // What this provider is delivering for the first time: its movement since its last balance.
      const delivered = [...(deferred.get(key) ?? []), ...mine.filter((r) => r.kind === "transaction").map((r) => item(run, r))];
      deferred.delete(key);
      const fresh = delivered.filter((w) => !startAliases[`${w.provider}:${w.sourceId}`]);
      // 1. identity, 2. corrections
      identify(draft, fresh);
      let moved = recheck(draft, name);
      for (const w of delivered) {
        const known = startAliases[`${w.provider}:${w.sourceId}`], record = known && byId.get(known);
        if (record && (dateOf(record) !== w.date || signedOf(record) !== w.outflowCents)) moved += correct(draft, known, "amended", { Date: w.date, "Amount USD": w.outflowCents / 100 }, `${w.provider}:${w.sourceId}`);
      }
      for (const w of withdrawn.get(name) ?? []) correct(draft, w.id, "removed", { "Spending status": "Excluded", "Review note": `Withdrawn by ${run.provider}` }, w.source);
      // A record this provider sent before under the same identifier, or a
      // posted record replacing its own pending one, is not a new movement.
      // One that another provider happened to deliver first still is: it
      // moved this provider's balance since this provider's last one.
      const own = new Set(draft.aliased.filter((a) => a.how === "same identifier" || a.how === "posted").map((a) => a.source));
      for (const w of fresh) if (!own.has(`${w.provider}:${w.sourceId}`)) moved += w.outflowCents;

      // 3. the balance
      const b = mine.filter((r) => r.kind === "balance").sort((x, y) => (x.asOf < y.asOf ? 1 : -1))[0];
      let verdict = { account: name, status: "no balance" };
      if (b) {
        const prior = balances[`${name}|${run.provider}`], pend = run.pending?.[accountId]?.outflowCents ?? 0;
        if (cfg.accounts[key].reconcile === false) verdict = { account: name, status: "not applicable" };
        else if (!prior) verdict = { account: name, status: "unverified", why: "first balance from this provider" };
        else if (b.asOf !== finishedDay) verdict = { account: name, status: "unverified", why: "the balance and the transactions are for different dates" };
        else {
          const debt = b.payload.role === "debt";
          const difference = b.payload.balanceCents - (debt ? prior.cents + moved : prior.cents - moved);
          if (difference === 0) verdict = { account: name, status: "verified" };
          else if (pend !== 0 && difference === (debt ? pend : -pend)) verdict = { account: name, status: "explained", why: "pending transactions account for the difference", differenceCents: difference };
          else if (cfg.decisions[`reconcile:${key}`] === "accept") verdict = { account: name, status: "accepted by the owner", differenceCents: difference };
          else verdict = { account: name, status: "failed", differenceCents: difference };
        }
      }
      checks.reconcile.push(verdict);

      // 4. all of the account's changes, or none
      if (verdict.status === "failed") {
        checks.blocked.push(name);
        for (const w of fresh) stillBlocked.push({ ...w, reason: "reconciliation" });
        continue;
      }
      take(draft); passed += 1;
      const things = mine.filter((r) => r.kind === "holding");
      if (things.length) positions[`${name}|${run.provider}`] = { asOf: things[0].asOf, holdings: things.map((r) => r.payload) };
      const owed = mine.filter((r) => r.kind === "liability").sort((x, y) => (x.asOf < y.asOf ? 1 : -1))[0];
      if (owed) liabilities[name] = { asOf: owed.asOf, provider: run.provider, ...owed.payload };
      if (!b) continue;
      balances[`${name}|${run.provider}`] = { cents: b.payload.balanceCents, asOf: b.asOf };
      const row = (next.tables[A] ?? []).find((a) => a.Account === name);
      if (!row) { changes.notices.push(`A balance arrived for "${name}", which has no row in Accounts. Nothing was written for it.`); continue; }
      if (String(row.Snapshot ?? "") > b.asOf) continue; // never step back to an older date
      const value = b.payload.balanceCents / 100;
      if (row["Balance USD"] === value && row.Snapshot === b.asOf) continue;
      row["Balance USD"] = value; row.Snapshot = b.asOf;
      if (!changes.balances.includes(name)) changes.balances.push(name);
    }
    // A delivery in which every account was held back verified nothing.
    if (passed > 0 || accountIds.length === 0) verifiedRuns.push(String(run.finishedAt));
  }
  // An account blocked earlier and not delivered again stays blocked, unless the owner accepted it.
  for (const [key, list] of deferred) {
    if (cfg.decisions[`reconcile:${key}`] !== "accept") { stillBlocked.push(...list); checks.blocked.push(nameOf(list[0].provider, list[0].accountId)); continue; }
    const draft = newDraft(); identify(draft, list); recheck(draft, nameOf(list[0].provider, list[0].accountId)); take(draft);
  }
  // Approved corrections for accounts no delivery touched this time.
  for (const name of [...waitingCorrections.keys()]) { const draft = newDraft(); recheck(draft, name); take(draft); }

  // Freshness, for every account on the list.
  for (const name of new Set(Object.values(cfg.accounts).filter((a) => a.name).map((a) => a.name))) {
    const snapshot = String((next.tables[A] ?? []).find((a) => a.Account === name)?.Snapshot ?? "");
    if (!snapshot || (today && dayNumber(today) - dayNumber(snapshot) > cfg.staleDays)) checks.stale.push(name);
  }

  const changed = changes.added.length > 0 || changes.balances.length > 0 || changes.corrected.length > 0;
  if (changed) { next.revision = doc.revision + 1; next.updatedAt = now; next.source = `MoneySpace refresh engine ${ENGINE_VERSION}`; }

  // The proposal is checked as a stranger's file would be. A record whose
  // date an approved correction moved is left out of the history count on
  // both sides: it was not lost, it was moved, and the correction says so.
  const moved = new Set(changes.corrected.map((c) => c.id));
  const without = (d) => ({ ...d, tables: { ...d.tables, [T]: (d.tables[T] ?? []).filter((r) => !moved.has(String(r[ID]))) } });
  const wrong = [...checkStore(next), ...regressions(without(doc), without(next), today), ...guard(doc, next, new Set(changes.balances), allowed)];
  checks.duplicates = rows.length - new Set(rows.map((r) => String(r[ID]))).size;
  if (checks.duplicates) wrong.push("Two records share a Transaction ID.");
  if (wrong.length) return { ...fail(`The proposal did not pass its checks: ${wrong[0]}`, { ...checks, wrong }), before };

  const after = digestOf(next, cfg, hash);
  const classMark = classMarkOf(next, cfg, hash);
  const strip = ({ name: _, ...h }) => h;
  const nextState = { ...st, revision: next.revision, digest: after, classMark, aliases, consumed: [...consumed], rejected: [...rejected], balances, positions, liabilities, held: [...held.map(strip), ...stillBlocked.map(strip)], corrections, stop: null };
  const correctionsWaiting = corrections.filter((c) => c.state === "held").length;
  const unverified = checks.reconcile.filter((r) => r.status === "unverified").length;
  const reasons = [];
  if (checks.refused.length) reasons.push(`${checks.refused.length} delivery refused.`);
  if (checks.blocked.length) reasons.push(`${new Set(checks.blocked).size} accounts held back: the balance does not match the transactions delivered.`);
  if (held.length) reasons.push(`${held.length} records held for a decision.`);
  if (correctionsWaiting) reasons.push(`${correctionsWaiting} corrections from a source are waiting for a decision. The records are as they were.`);
  if (checks.missing.length) reasons.push(`${checks.missing.length} accounts not covered.`);
  if (checks.stale.length) reasons.push(`${checks.stale.length} accounts out of date.`);
  if (unverified) reasons.push(`${unverified} balances could not be checked against transactions.`);
  const status = checks.refused.length && !accepted.length ? "FAILED" : reasons.length ? "PARTIAL" : "SUCCESS";
  // What kind of run this was. Looking and finding nothing is not a refresh.
  const outcome = status === "FAILED" ? "failed" : !accepted.length ? (changed ? "decisions applied" : "no delivery") : changed ? "refreshed" : "delivery with nothing new";
  const deliveredAt = good.map((g) => String(g.run.finishedAt)).sort().pop() ?? "";
  const handEdits = Boolean(st.classMark) && st.classMark !== classMarkOf(doc, cfg, hash);
  return { status, outcome, reasons, changed, proposal: changed ? next : null, nextState, changes, checks: { ...checks, held: held.length, deferred: stillBlocked.length, correctionsWaiting, accepted, handEdits }, before, after, deliveredAt, verifiedAt: verifiedRuns.sort().pop() ?? "" };
}

// What must be true of any proposal, whatever led to it.
function guard(doc, next, balanceChanged, allowed) {
  const out = [];
  for (const key of new Set([...Object.keys(doc.tables), ...Object.keys(next.tables)])) {
    if (key === T || key === A) continue;
    if (canonical(doc.tables[key] ?? null) !== canonical(next.tables[key] ?? null)) out.push(`Table "${key}" is not the engine's to change.`);
  }
  const after = new Map((next.tables[T] ?? []).map((r) => [String(r[ID]), r]));
  for (const r of doc.tables[T] ?? []) {
    const now = after.get(String(r[ID]));
    if (!now) { out.push("An existing transaction was removed."); break; }
    const may = allowed.get(String(r[ID])) ?? new Set();
    const rest = (x) => Object.fromEntries(Object.entries(x).filter(([k]) => !may.has(k)));
    if (canonical(rest(now)) !== canonical(rest(r))) { out.push("An existing transaction was changed without a recorded correction."); break; }
  }
  const was = doc.tables[A] ?? [], now = next.tables[A] ?? [];
  if (was.length !== now.length) out.push("An account was added or removed.");
  else was.forEach((r, i) => {
    const { "Balance USD": b1, Snapshot: s1, ...rest1 } = r, { "Balance USD": b2, Snapshot: s2, ...rest2 } = now[i];
    if (canonical(rest1) !== canonical(rest2)) out.push("An account's details were changed.");
    else if ((b1 !== b2 || s1 !== s2) && !balanceChanged.has(r.Account)) out.push("A balance changed for an account outside this run.");
  });
  return out;
}

return { ENGINE_VERSION, DEFAULTS, emptyState, canonical, signedOf, owned, digestOf, wholeMark, classMarkOf, adopt, plan };
})();

// ---- refresh-engine/derive.mjs
__m.derive = (function () {
// The figures that follow from the verified records, computed by the same
// code the app shows them with. Nothing here is a second set of rules: the
// spending test, the pairing of transfers, the two-day payment target and
// the totals are the app's own functions.
//
// Used to say what the numbers are after a run, and to show where a
// hand-kept summary disagrees with the records. It writes nothing.

const { toByKey } = __m.datastore;
const { decode } = __m.schema;
const { deadlines, totals, DEFAULT_BUFFER_DAYS } = __m.calc;
const { addDays } = __m.dates;
const { isSpending, moneyMoved, section, signed } = __m.ledger;

// config.countedIn: { "<account name>": "<account whose balance already includes it>" },
// for brokerage cash that is also listed as an account of its own.
// state.positions and state.liabilities: what providers last delivered.
function derive(doc, today, config = {}, state = {}) {
  const model = decode(toByKey(doc).byKey);
  const rows = model.transactions.filter((r) => r.date && r.amount !== null);

  // Spending by month and category, from the records alone, in cents.
  // Income, transfers, repayments and investment funding are not in it,
  // whatever their sign: the status decides, not the direction.
  const months = {};
  const sections = {};
  for (const r of rows) {
    const month = r.date.slice(0, 7), where = section(r);
    sections[month] = sections[month] ?? { spending: 0, review: 0, repayments: 0, income: 0, transfers: 0, ignored: 0 };
    sections[month][where] += 1;
    if (!isSpending(r)) continue;
    const m = (months[month] = months[month] ?? { netCents: 0, records: 0, categories: {} });
    m.netCents += signed(r); m.records += 1;
    m.categories[r.category || "Uncategorized"] = (m.categories[r.category || "Uncategorized"] ?? 0) + signed(r);
  }

  // Where the summary tab and the records give different figures for a
  // month and category the records cover. Reported, never settled here.
  const summary = new Map();
  for (const r of model.summary ?? []) if (r.month && r.amount !== null) summary.set(`${r.month}|${r.category}`, (summary.get(`${r.month}|${r.category}`) ?? 0) + r.amount);
  const disagreements = [];
  for (const [month, m] of Object.entries(months)) for (const [category, cents] of Object.entries(m.categories)) {
    const listed = summary.get(`${month}|${category}`);
    if (listed !== undefined && listed !== cents) disagreements.push({ month, category, recordsCents: cents, summaryCents: listed });
  }

  // Movements between the owner's own accounts, each counted once.
  const byName = new Map(model.accounts.map((a) => [a.name, a]));
  const accountOf = (r) => byName.get(r.account) ?? null;
  const moved = {};
  for (const month of Object.keys(sections)) {
    const out = {};
    for (const [label, kinds] of [["repayments", ["repayment", "reversal"]], ["transfers", ["transfer", "investment"]]]) {
      const group = rows.filter((r) => kinds.includes(r.kind) && !isSpending(r) && r.status !== "review");
      const m = moneyMoved(group, month, accountOf);
      out[label] = { pairs: m.pairs, matchedCents: m.matched, unpairedOut: m.outOnly.count, unpairedIn: m.inOnly.count, settled: m.settled };
    }
    moved[month] = out;
  }

  // Payments: the issuer's due date and the target two days before it.
  const due = deadlines(model, today).map((d) => ({ account: d.account, due: d.due, payBy: d.payBy, state: d.state, target: d.bufferSource }));

  // Totals. Each listed account counts once; an account listed twice would
  // count twice, so repeats are named.
  const t = totals(model);
  const seen = new Map();
  for (const a of model.accounts) seen.set(a.name, (seen.get(a.name) ?? 0) + 1);
  // An account whose money is already inside another listed account's
  // balance is taken out of the total, by name, so it counts once.
  const inside = Object.keys(config.countedIn ?? {}).filter((name) => byName.has(name) && byName.has(config.countedIn[name]));
  const doubled = inside.reduce((sum, name) => { const a = byName.get(name); return sum + (a.balance === null ? 0 : a.type === "credit" || a.type === "loan" || a.type === "liability" ? -a.balance : a.balance); }, 0);

  // Holdings as last delivered, per account and provider: value, and how much of it is cash.
  const investments = {};
  for (const [key, p] of Object.entries(state.positions ?? {})) {
    const cash = p.holdings.filter((h) => h.cash === true);
    investments[key] = { asOf: p.asOf, positions: p.holdings.length - cash.length, valueCents: p.holdings.reduce((t, h) => t + h.valueCents, 0), cashCents: cash.reduce((t, h) => t + h.valueCents, 0) };
  }
  // Statements as last delivered: the issuer's date and the target two days before it.
  const owed = {};
  for (const [name, l] of Object.entries(state.liabilities ?? {})) owed[name] = { asOf: l.asOf, dueDate: l.dueDate ?? null, payBy: l.dueDate ? addDays(l.dueDate, -DEFAULT_BUFFER_DAYS) : null, minimumCents: l.minimumCents ?? null, statementCents: l.statementCents ?? null };

  return {
    months, sections, disagreements, moved, deadlines: due, bufferDays: DEFAULT_BUFFER_DAYS,
    totals: { cashCents: t.cash, investmentsCents: t.investments, debtCents: t.debt, loansCents: t.loans, netWorthCents: t.netWorth - doubled, countedOnce: inside, partial: t.partial, balancesMissing: t.missing.length },
    investments, statements: owed,
    repeatedAccounts: [...seen].filter(([, n]) => n > 1).map(([name]) => name),
  };
}

return { derive };
})();

// ---- refresh-engine/commit.mjs
__m.commit = (function () {
// One refresh run from start to finish, against a store.
//
// The store is whatever holds the data: the spreadsheet in Apps Script, a
// stand-in in the tests. It has two operations:
//
//   read()        -> { doc, state, deliveries, health, audit?, problem? }
//   apply(change) -> writes { doc?, state, health, audit, summary } together, or nothing
//
// In the spreadsheet `apply` is one Sheets API batchUpdate, which Google
// applies as a whole or not at all. That closes the half-written case. It
// does not stop another writer: a change that lands between this run's
// last read and its write is not blocked, only found by the read-back or
// by the next run's check of the mark it left.

const { canonical, emptyState, plan, wholeMark, ENGINE_VERSION } = __m.engine;
const { derive } = __m.derive;

const count = (v) => (Array.isArray(v) ? v.length : 0);

// The record a person or the app reads to know whether the data can be
// trusted. Three different times, never merged: when the engine last
// looked, when a provider last delivered, and when a delivery was last
// taken and verified. Looking and finding nothing moves only the first.
function healthOf(p, { now, committed, readBack, previous, note }) {
  const outside = p.checks?.outside === true, stopped = p.checks?.stopped === true;
  const failed = p.status === "FAILED" || readBack === "failed";
  return {
    state: outside ? "changed outside the engine" : stopped ? "stopped" : failed ? "failed" : p.status === "SUCCESS" ? "current" : "partial",
    status: failed ? "FAILED" : p.status,
    outcome: failed ? "failed" : p.outcome,
    checkedAt: now,
    lastDeliveryAt: count(p.checks?.accepted) > 0 && p.deliveredAt ? p.deliveredAt : previous?.lastDeliveryAt ?? "",
    lastVerifiedAt: !failed && p.verifiedAt ? p.verifiedAt : previous?.lastVerifiedAt ?? "",
    lastCommitAt: committed ? now : previous?.lastCommitAt ?? "",
    revision: failed ? previous?.revision ?? p.nextState.revision : p.nextState.revision,
    runsAccepted: count(p.checks?.accepted), runsRefused: count(p.checks?.refused),
    accountsNotCovered: count(p.checks?.missing), accountsOutOfDate: count(p.checks?.stale),
    duplicateIds: p.checks?.duplicates ?? 0,
    accountsHeldBack: new Set(p.checks?.blocked ?? []).size,
    balancesVerified: (p.checks?.reconcile ?? []).filter((r) => r.status === "verified" || r.status === "explained").length,
    balancesUnverified: (p.checks?.reconcile ?? []).filter((r) => r.status === "unverified").length,
    reconciliationDifferenceCents: Math.max(0, ...(p.checks?.reconcile ?? []).filter((r) => r.status === "failed").map((r) => Math.abs(r.differenceCents))),
    correctionsApplied: count(p.changes?.corrected), correctionsWaiting: p.checks?.correctionsWaiting ?? 0,
    recordsAdded: count(p.changes?.added), recordsMatched: count(p.changes?.aliased), recordsHeld: p.checks?.held ?? 0,
    classificationsEditedByHand: p.checks?.handEdits === true,
    protectedRecords: stopped ? "failed" : "passed",
    writeVerification: readBack, committed,
    reasons: [...(note ? [note] : []), ...p.reasons].slice(0, 8),
    engine: ENGINE_VERSION,
  };
}

// One line per committed run. Each line carries the mark of the one before, so a removed or edited line shows.
function auditOf(p, state, now, hash) {
  const line = { at: now, runs: p.checks.accepted, status: p.status, revisionBefore: state.revision, revisionAfter: p.nextState.revision, before: p.before, after: p.after, added: p.changes.added.length, matched: p.changes.aliased.length, held: p.checks.held, balances: p.changes.balances.length, corrected: p.changes.corrected.map((c) => `${c.id}#${c.version}`), engine: ENGINE_VERSION, previous: state.chain ?? "" };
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
  const previous = first.health;
  // The engine's own records must be whole before it does anything. A state
  // that cannot be read is not an empty state: starting again from nothing
  // would forget every identifier it has matched.
  const broken = first.problem || trail(first, hash);
  if (broken) {
    const p = { status: "FAILED", outcome: "failed", reasons: [broken], changes: {}, checks: {}, nextState: { revision: previous?.revision ?? 0 }, deliveredAt: "" };
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    if (!dryRun) try { store.apply({ health }); } catch { /* the watchdog reports a health record that stops moving */ }
    return { status: "FAILED", committed: false, health, plan: p };
  }
  const p = plan({ doc: first.doc, state: first.state, deliveries: first.deliveries, config, today, now, hash });
  const report = (health, extra = {}) => ({ status: health.status, committed: false, health, plan: p, ...extra });

  if (dryRun) return report(healthOf(p, { now, committed: false, readBack: "not executed", previous, note: "Dry run: nothing was written." }));

  const stateChanged = canonical(p.nextState) !== canonical({ ...emptyState(), ...(first.state ?? {}) });
  if (!p.changed && !stateChanged) {
    // Nothing to write and nothing learned: only the health record moves.
    const health = healthOf(p, { now, committed: false, readBack: "not executed", previous });
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  // Look again just before writing: everything that was read, hand-kept
  // columns and every other table included, must be as it was. Not a lock:
  // see the note at the top.
  const second = store.read();
  const kept = (note) => ({ ...healthOf(p, { now, committed: false, readBack: "not executed", previous, note }), state: "failed", status: "FAILED", outcome: "failed", lastDeliveryAt: previous?.lastDeliveryAt ?? "", lastVerifiedAt: previous?.lastVerifiedAt ?? "", revision: previous?.revision ?? first.state?.revision ?? 0 });
  if (second.problem || wholeMark(second.doc, hash) !== wholeMark(first.doc, hash) || canonical(second.state ?? null) !== canonical(first.state ?? null)) {
    const health = kept("The data changed while the run was working. Nothing was written.");
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }

  const audit = auditOf(p, { revision: first.state?.revision ?? 0, chain: first.state?.chain ?? "" }, now, hash);
  const state = { ...p.nextState, chain: audit.mark };
  const expected = healthOf(p, { now, committed: p.changed, readBack: "passed", previous });
  // The figures that follow from the records, written with them or not at all.
  const summary = summaryOf(p.proposal ?? first.doc, state, today, config, now);
  // Figures that cannot be worked out mean the records are not committed either.
  if (summary.error) {
    const health = kept(`The figures could not be calculated (${summary.error}). Nothing was written.`);
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  let threw = false;
  try { store.apply({ doc: p.proposal ?? undefined, state, health: expected, audit, summary }); } catch { threw = true; }

  // Read back. The write either landed whole, or not at all, or was altered by someone else.
  const third = store.read();
  const landed = !third.problem && third.state?.chain === audit.mark;
  // Everything the batch wrote is compared, not only the records: the
  // health record, the figures, and the audit line.
  const same = (got, sent) => got === undefined || canonical(JSON.parse(JSON.stringify(got))) === canonical(JSON.parse(JSON.stringify(sent)));
  const exact = landed && wholeMark(third.doc, hash) === wholeMark(p.proposal ?? first.doc, hash) && canonical(third.state) === canonical(state)
    && same(third.health, expected) && same(third.summary, summary) && same(Array.isArray(third.audit) ? third.audit[third.audit.length - 1] : undefined, audit);
  if (exact) return { status: expected.status, committed: p.changed, health: expected, plan: p, recovered: threw, summary };
  if (!landed) {
    // Nothing was written. The deliveries are still waiting; the next run takes them.
    const health = kept("The write did not complete. Nothing was changed; the next run will try again.");
    try { store.apply({ health }); } catch { /* as above */ }
    return report(health);
  }
  const health = healthOf(p, { now, committed: true, readBack: "failed", previous, note: "What was read back is not what was written. Another writer may have changed it." });
  try { store.apply({ health }); } catch { /* as above */ }
  return { status: "FAILED", committed: true, health, plan: p };
}

// The audit lines must be an unbroken chain that ends at the mark the state holds.
function trail(read, hash) {
  if (!Array.isArray(read.audit)) return "";
  const chain = verifyChain(read.audit, hash);
  if (!chain.ok) return `The audit trail was altered at line ${chain.at + 1}. Nothing is written until it is looked at.`;
  const last = read.audit.length ? read.audit[read.audit.length - 1].mark : "";
  if ((read.state?.chain ?? "") !== last) return "The engine's state and its audit trail do not end at the same run. Nothing is written until it is looked at.";
  return "";
}

function summaryOf(doc, state, today, config, now) {
  try { return { at: now, revision: state.revision, ...derive(doc, today, config, state) }; } catch (e) { return { at: now, revision: state.revision, error: String(e?.message ?? e).slice(0, 200) }; }
}

// The watchdog. It runs on its own timer and needs no delivery to arrive.
// Returns the state to show and whether to tell the owner (only when it changes).
function watchdog(health, { now, overdueHours = 36, lastNotified = "" }) {
  const age = (t) => (t ? (Date.parse(now) - Date.parse(t)) / 3600000 : Infinity);
  let state = "current", message = "The finance data is current.";
  if (!health || !health.lastVerifiedAt) { state = "never verified"; message = "No refresh has been verified yet."; }
  else if (age(health.lastVerifiedAt) > overdueHours) { state = "overdue"; message = `No verified refresh for ${Math.floor(age(health.lastVerifiedAt))} hours. The last verified data is still in place.`; }
  else if (health.state === "stopped") { state = "stopped"; message = "A delivery held a record for an account the engine must not write. The engine has stopped until this is looked at."; }
  else if (health.state === "changed outside the engine") { state = health.state; message = "The verified data was changed by something other than the engine. The engine has stopped until this is looked at."; }
  else if (health.status === "FAILED") { state = "failed"; message = "The last refresh failed. The last verified data is still in place."; }
  else if (health.accountsOutOfDate > 0) { state = "stale"; message = `${health.accountsOutOfDate} accounts are out of date.`; }
  else if (health.status === "PARTIAL") { state = "partial"; message = "The last refresh was partial."; }
  return { state, message, notify: state !== lastNotified && state !== "current" || (state === "current" && lastNotified !== "" && lastNotified !== "current") };
}

return { healthOf, auditOf, verifyChain, run, summaryOf, watchdog };
})();

// ---- refresh-engine/adapters/plaid.mjs
__m.plaid = (function () {
// Plaid's answers, turned into the staging form. Shapes follow Plaid's
// documented /accounts/get and /transactions/sync responses. Only invented
// and sandbox data has been through this file.

const { manifest, stage, toCentsExact } = __m.staging;

const DEBT = new Set(["credit", "loan"]);

// accounts: /accounts/get `accounts`. sync: { added, modified, removed, pages, reachedEnd }.
// Returns { run, records, problems }. A value that cannot be read exactly is a problem, not a guess.
function fromPlaid({ runId, itemId, accounts, sync, startedAt, finishedAt, expected }) {
  const problems = [];
  const records = [];
  const asOfDay = String(finishedAt).slice(0, 10);
  for (const a of accounts ?? []) {
    const value = a.balances?.current;
    if (value === null || value === undefined) continue; // unknown stays unknown
    const balanceCents = toCentsExact(value);
    if (balanceCents === null) { problems.push(`Balance of account ${String(a.account_id).slice(0, 8)} is not an amount to the cent.`); continue; }
    if (a.balances?.iso_currency_code !== "USD") { problems.push(`Balance of account ${String(a.account_id).slice(0, 8)} is not in US dollars and was left out.`); continue; }
    records.push(stage(runId, "balance", a.account_id, `balance:${a.account_id}:${asOfDay}`, asOfDay, { balanceCents, role: DEBT.has(a.type) ? "debt" : "asset", currency: a.balances?.iso_currency_code ?? "" }));
  }
  let pendingSkipped = 0;
  const pending = {};
  // Plaid sends a changed transaction under `modified` with the same identifier.
  for (const t of [...(sync?.added ?? []), ...(sync?.modified ?? [])]) {
    const outflowCents = toCentsExact(t.amount); // Plaid: positive when money moves out of the account
    if (outflowCents === null) { problems.push(`Amount of transaction ${String(t.transaction_id).slice(0, 8)} is not an amount to the cent.`); continue; }
    if (t.iso_currency_code !== "USD") { problems.push(`Transaction ${String(t.transaction_id).slice(0, 8)} is not in US dollars and was left out.`); continue; }
    if (t.pending === true) {
      // Not staged as a record, but its size is kept: it can explain a balance.
      pendingSkipped += 1;
      const at = pending[t.account_id] ?? (pending[t.account_id] = { count: 0, outflowCents: 0 });
      at.count += 1; at.outflowCents += outflowCents;
      continue;
    }
    records.push(stage(runId, "transaction", t.account_id, t.transaction_id, t.date, {
      date: t.date, outflowCents, description: String(t.name ?? "").slice(0, 400), merchant: String(t.merchant_name ?? "").slice(0, 200),
      reference: String(t.payment_meta?.reference_number ?? "").slice(0, 80), currency: t.iso_currency_code ?? "", replaces: t.pending_transaction_id ?? "",
      evidence: { id: String(t.transaction_id), amount: String(t.amount), name: String(t.name ?? "").slice(0, 400), rule: "plaid: a positive amount is money out of the account" },
    }));
  }
  const run = manifest({
    runId, provider: "plaid", source: `plaid item ${String(itemId ?? "").slice(0, 8)}`, startedAt, finishedAt,
    accountsExpected: expected ?? (accounts ?? []).map((a) => a.account_id), accountsReturned: (accounts ?? []).map((a) => a.account_id),
    pages: [{ request: "transactions/sync", pages: sync?.pages ?? 0, reachedEnd: sync?.reachedEnd === true }],
    pendingSkipped, pending, removedBySource: (sync?.removed ?? []).map((r) => r.transaction_id),
  }, records);
  return { run, records, problems };
}

// A trial plan gives ten connections and never gives one back, so a second
// link to an institution already linked is refused before any token is exchanged.
// linked: [{ institutionId, accounts: [{ name, mask }] }]. candidate: Link's onSuccess metadata.
function linkGuard(linked, candidate, { limit = 10 } = {}) {
  const id = candidate?.institution?.institution_id;
  if (!id) return { ok: false, why: "The link result does not name its institution." };
  const same = (linked ?? []).find((l) => l.institutionId === id);
  if (same) {
    const shared = (candidate.accounts ?? []).filter((a) => same.accounts.some((b) => b.name === a.name && b.mask === a.mask)).length;
    return { ok: false, why: shared ? `This institution is already linked, with ${shared} of the same accounts.` : "This institution is already linked. Add accounts to the existing link instead of making a second one." };
  }
  if ((linked ?? []).length >= limit) return { ok: false, why: "Every connection on the plan is in use." };
  return { ok: true, remaining: limit - linked.length - 1 };
}

return { fromPlaid, linkGuard };
})();

// ---- refresh-engine/collector.mjs
__m.collector = (function () {
// Collection from a provider's SANDBOX, as one careful step:
//
//   ask the provider -> check the whole answer -> stage it in one write ->
//   read the staging back -> only then move the cursor.
//
// It is written to run inside Google Apps Script (no awaits, no network of
// its own): everything it touches is handed in, so the tests can stand in
// for Google and for the provider.
//
//   http(url, body)  -> { status, text }     one POST, redirects not followed
//   props            -> { get, set, del }    private settings (Script Properties)
//   staged(runId)    -> rows | null          the delivery as it sits in the staging tabs:
//                                            every run row with that name, then its record rows
//   stage(run, records)                      one write: all of it or none
//   sleep(ms), now() -> ISO time, clock() -> milliseconds, hash(text)
//
// Sandbox only. The address is fixed here and the setting "collect.env"
// must say "sandbox"; there is no other environment to fall back to.
// Nothing here logs. What it returns is states and counts, never a key, a
// token or anything a provider sent.

const { fromPlaid } = __m.plaid;
const { checkRun, runToRow, recordToRow, RUN_COLUMNS } = __m.staging;

// Every address collection may call. Anything else is refused before a
// request is made. The manifest's urlFetchWhitelist holds the same list, so
// Google refuses it too.
const ORIGIN = "https://sandbox.plaid.com";
const PATHS = ["/sandbox/public_token/create", "/item/public_token/exchange", "/transactions/sync", "/accounts/get"];
const WHITELIST = PATHS.map((p) => ORIGIN + p);
// Requests that ask a provider to fetch on demand can be billed. They are
// not in the list above, and are named here so a test can say so.
const NEVER = ["/transactions/refresh", "/investments/refresh", "/accounts/balance/get", "/sandbox/item/fire_webhook"];

function allowed(url) {
  // https, the exact host, an exact path; no port, user, query or fragment.
  const m = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9_\/-]*)$/.exec(String(url));
  return m !== null && `https://${m[1]}` === ORIGIN && PATHS.includes(m[2]);
}

const KEYS = {
  env: "collect.env", disabled: "collect.disabled", budget: "collect.budget", fresh: "collect.freshness",
  clientId: "plaid.sandbox.client_id", secret: "plaid.sandbox.secret", token: "plaid.sandbox.access_token", item: "plaid.sandbox.item_id",
  cursor: "plaid.sandbox.cursor", pending: "plaid.sandbox.pending",
};
const LIMITS = { requestsPerDay: 120, runMs: 240000, pages: 50, retries: 3, restarts: 3, firstWaitMs: 2000 };
const MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";

// A delivery as the text of its rows: the run row first, then every record
// row in order. This is what is written, what is read back, and what the
// mark is taken over, so "staged whole" means every cell, not a count.
const rowsOf = (run, records) => [runToRow(run), ...records.map(recordToRow)].map((r) => r.map((c) => String(c == null ? "" : c)));
const TIMES = [RUN_COLUMNS.indexOf("started_at"), RUN_COLUMNS.indexOf("finished_at")];
// The same answer fetched twice differs only in when it was fetched.
const timeless = (rows) => rows.map((r, i) => (i === 0 ? r.filter((_, c) => !TIMES.includes(c)) : r));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

class Stop extends Error { constructor(status, why) { super(why); this.status = status; } }
const json = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
const list = (v) => Array.isArray(v);

// The part shared by setup and collection: settings, the budget, one request.
function open(d, limits) {
  const P = d.props, started = d.clock(), day = d.now().slice(0, 10);
  // Asked again before every request and before staging, so a stop takes
  // effect inside a run that has already started.
  const halt = () => { if (P.get(KEYS.disabled) === "true") throw new Stop("DISABLED", "Collection is switched off."); };
  halt();
  if (P.get(KEYS.env) !== "sandbox") throw new Stop("REFUSED", "Collection runs against the Sandbox only, and this script is not set to it.");
  const clientId = P.get(KEYS.clientId), secret = P.get(KEYS.secret);
  if (!clientId || !secret) throw new Stop("NOT SET UP", "The Sandbox key is not in the script's private settings.");
  const kept = json(P.get(KEYS.budget), null);
  const budget = kept && kept.day === day ? kept : { day, requests: 0 };
  const post = (path, body) => {
    const url = ORIGIN + path;
    if (!allowed(url)) throw new Stop("REFUSED", "Not an approved address.");
    for (let tries = 0; ; tries += 1) {
      if (budget.requests >= limits.requestsPerDay) throw new Stop("BUDGET", "Today's limit on requests is used up.");
      if (d.clock() - started > limits.runMs) throw new Stop("BUDGET", "The run reached its time limit.");
      halt();
      // The request is counted, and the count stored, before it is made: a
      // run that is cut off cannot have made a request that was not counted.
      budget.requests += 1; P.set(KEYS.budget, JSON.stringify(budget));
      const res = d.http(url, { client_id: clientId, secret, ...body });
      if (res.status >= 300 && res.status < 400) throw new Stop("FAILED", "The provider answered with a redirect, which is not followed.");
      const data = json(res.text, null);
      if (res.status === 200 && data !== null && typeof data === "object") return data;
      // The provider's error code only: a full error body can echo what was sent.
      const named = typeof data?.error_code === "string" && /^[A-Z0-9_]{1,60}$/.test(data.error_code) ? data.error_code : String(res.status);
      if (named === MUTATION) throw new Stop(MUTATION, "");
      const again = res.status === 429 || res.status >= 500 || named === "RATE_LIMIT_EXCEEDED" || named === "INTERNAL_SERVER_ERROR";
      if (!again || tries >= limits.retries) throw new Stop("FAILED", `The provider refused ${path}: ${named}.`);
      d.sleep(limits.firstWaitMs * 2 ** tries);
    }
  };
  return { P, post, halt };
}

// The record of how collection is going, apart from the engine's own
// health: when it last tried, when it last worked, and when each account
// was last in an answer.
function note(d, status, accounts) {
  const at = d.now(), was = json(d.props.get(KEYS.fresh), null) ?? { accounts: {} };
  const next = { attemptAt: at, status, successAt: accounts ? at : was.successAt ?? "", accounts: { ...was.accounts } };
  for (const id of accounts ?? []) next.accounts[id] = at;
  d.props.set(KEYS.fresh, JSON.stringify(next));
}

// One Sandbox connection, made once and used again every time after.
function setupSandbox(d, { limits = LIMITS, institution = "ins_109508" } = {}) {
  let o;
  try {
    o = open(d, limits);
    if (o.P.get(KEYS.token)) return { status: "ALREADY SET UP" };
    const made = o.post("/sandbox/public_token/create", { institution_id: institution, initial_products: ["transactions"] });
    if (typeof made.public_token !== "string") throw new Stop("FAILED", "The provider's answer is incomplete.");
    const got = o.post("/item/public_token/exchange", { public_token: made.public_token });
    if (typeof got.access_token !== "string" || typeof got.item_id !== "string") throw new Stop("FAILED", "The provider's answer is incomplete.");
    o.P.set(KEYS.item, got.item_id); o.P.set(KEYS.cursor, JSON.stringify({ at: "" })); o.P.set(KEYS.token, got.access_token);
    return { status: "READY" };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return { status: e.status, why: e.message };
  }
}

// collectPlaid(d) -> { status, ... counts }
function collectPlaid(d, { limits = LIMITS } = {}) {
  let o;
  try {
    o = open(d, limits);
    const P = o.P, token = P.get(KEYS.token), itemId = P.get(KEYS.item);
    if (!token || !itemId) throw new Stop("NOT SET UP", "No Sandbox connection has been made yet.");

    // A run that staged its delivery and then could not store the cursor
    // left a note. If the delivery is there, whole, the cursor moves now. If
    // it is not there, the note is dropped and the same ground is covered again.
    const from = json(P.get(KEYS.cursor), null);
    if (!from || typeof from.at !== "string") throw new Stop("FAILED", "The stored cursor cannot be read. Collection waits until it has been looked at.");
    const noteText = P.get(KEYS.pending);
    if (noteText) {
      // A note that cannot be read, or that is not about the stored cursor, is
      // not guessed at: collection stops until a person has looked.
      const left = json(noteText, null);
      if (!left || typeof left.runId !== "string" || typeof left.from !== "string" || typeof left.next !== "string" || typeof left.mark !== "string" || left.from !== from.at) throw new Stop("FAILED", "The note left by an interrupted run cannot be read. Collection waits until it has been looked at.");
      const there = d.staged(left.runId);
      if (there && d.hash(JSON.stringify(there)) !== left.mark) throw new Stop("FAILED", "A delivery is in the staging tabs but is not what was written. Collection waits until it has been looked at.");
      if (there) { P.set(KEYS.cursor, JSON.stringify({ at: left.next })); from.at = left.next; }
      P.del(KEYS.pending);
    }

    // Every page, or nothing. If the provider says its data moved while
    // being paged, everything read so far is dropped and paging starts
    // again from the stored cursor.
    let sync, next;
    for (let restarts = 0; ; restarts += 1) {
      sync = { added: [], modified: [], removed: [], pages: 0, reachedEnd: false }; next = from.at;
      try {
        while (!sync.reachedEnd) {
          if (sync.pages >= limits.pages) throw new Stop("FAILED", "The provider kept sending pages past the limit.");
          const page = o.post("/transactions/sync", { access_token: token, cursor: next, count: 500 });
          if (!list(page.added) || !list(page.modified) || !list(page.removed) || typeof page.next_cursor !== "string" || typeof page.has_more !== "boolean") throw new Stop("FAILED", "The provider's answer is incomplete.");
          if (page.has_more && page.next_cursor === next) throw new Stop("FAILED", "The provider's paging did not move.");
          sync.pages += 1;
          sync.added.push(...page.added); sync.modified.push(...page.modified); sync.removed.push(...page.removed);
          next = page.next_cursor; sync.reachedEnd = !page.has_more;
        }
        break;
      } catch (e) {
        if (!(e instanceof Stop) || e.status !== MUTATION) throw e;
        if (restarts >= limits.restarts) throw new Stop("FAILED", "The provider's data kept moving while it was being paged.");
      }
    }
    const got = o.post("/accounts/get", { access_token: token });
    if (!list(got.accounts) || !got.accounts.length) throw new Stop("FAILED", "The provider's answer is incomplete.");

    // The delivery is named after what it holds, so the same answer staged
    // twice is one delivery, and a different answer is a different one.
    const startedAt = d.now(), shape = (runId) => fromPlaid({ runId, itemId, accounts: got.accounts, sync, startedAt, finishedAt: startedAt });
    const draft = shape("-");
    const runId = `plaid-${d.hash(JSON.stringify([itemId, from.at, next, draft.records.map((r) => [r.kind, r.accountId, r.sourceId, r.asOf, r.payload]), draft.run.removedBySource])).slice(0, 24)}`;
    const out = shape(runId);
    // A record the adapter had to leave out would be lost for good once the
    // cursor moved past it. So nothing is staged and the cursor stays.
    if (out.problems.length) throw new Stop("HELD", `The answer holds ${out.problems.length} record(s) that cannot be staged as they are. Nothing was staged and the cursor did not move.`);
    if (checkRun(out.run, out.records).length) throw new Stop("FAILED", "The delivery did not pass its own checks. Nothing was staged.");

    const counts = { records: out.records.length, pages: sync.pages, removed: sync.removed.length, pendingSkipped: out.run.pendingSkipped, accounts: got.accounts.length };
    const rows = rowsOf(out.run, out.records), before = d.staged(runId);
    // The same answer already staged: it must be the same in every cell but the two times.
    if (before && !same(timeless(before), timeless(rows))) throw new Stop("FAILED", "A delivery is in the staging tabs but is not what was written. Collection waits until it has been looked at.");
    if (!before) {
      o.halt();
      P.set(KEYS.pending, JSON.stringify({ runId, from: from.at, next, mark: d.hash(JSON.stringify(rows)) }));
      d.stage(out.run, out.records);
      // Read back and compared cell for cell with what was sent.
      if (!same(d.staged(runId), rows)) throw new Stop("FAILED", "The staged delivery was not read back as it was written. The cursor did not move.");
    }
    P.set(KEYS.cursor, JSON.stringify({ at: next }));
    P.del(KEYS.pending);
    note(d, before ? "NOTHING NEW" : "STAGED", got.accounts.map((a) => String(a.account_id)));
    return { status: before ? "NOTHING NEW" : "STAGED", runId, ...counts };
  } catch (e) {
    if (!(e instanceof Stop)) { try { note(d, "FAILED"); } catch { /* the first fault is the one to report */ } throw e; }
    if (e.status !== "DISABLED") note(d, e.status);
    return { status: e.status, why: e.message };
  }
}

// How collection is going, for a person or the watchdog: times and counts.
function freshness(d, { staleHours = 13 } = {}) {
  const f = json(d.props.get(KEYS.fresh), null), now = Date.parse(d.now());
  const old = (at) => !at || now - Date.parse(at) > staleHours * 3600000;
  const accounts = Object.values(f?.accounts ?? {});
  return { disabled: d.props.get(KEYS.disabled) === "true", lastAttemptAt: f?.attemptAt ?? "", lastSuccessAt: f?.successAt ?? "", lastStatus: f?.status ?? "", stale: old(f?.successAt), accounts: accounts.length, accountsStale: accounts.filter(old).length };
}

// What the watchdog says about collection, or null when there is nothing
// to say. Only once collection has been set up; times and states, no data.
function watchdogNote(d, { staleHours = 13 } = {}) {
  if (d.props.get(KEYS.env) !== "sandbox" || !d.props.get(KEYS.token)) return null;
  const f = freshness(d, { staleHours });
  if (f.disabled) return { state: "collection stopped", message: "Collection is switched off. The last verified data is still in place." };
  if (f.stale) return { state: "collection overdue", message: `Nothing has been collected for more than ${staleHours} hours. The last try ended as: ${f.lastStatus || "never tried"}.` };
  if (f.lastStatus !== "STAGED" && f.lastStatus !== "NOTHING NEW" && f.lastStatus !== "BUSY") return { state: `collection ${f.lastStatus.toLowerCase()}`, message: `The last collection ended as: ${f.lastStatus}. Nothing was lost; the cursor did not move.` };
  if (f.accountsStale > 0) return { state: "collection partial", message: `${f.accountsStale} of ${f.accounts} accounts were not in a recent answer.` };
  return null;
}

return { ORIGIN, PATHS, WHITELIST, NEVER, allowed, KEYS, LIMITS, rowsOf, setupSandbox, collectPlaid, freshness, watchdogNote };
})();

// ---- refresh-engine/apps-script/main.js
/**
 * The part that only runs in Google Apps Script: reading the spreadsheet,
 * writing it in one request, the lock, the timers and the email.
 *
 * The engine works in ONE spreadsheet, which it made itself, and reaches it
 * only through the Sheets API by an identifier kept in Script Properties.
 * That is what lets it run with three narrow permissions (appsscript.json):
 * files made by or opened with this script, its own timers, sending email.
 * It cannot see any other spreadsheet, the one it is attached to included
 * (tried on Google on 13 Dec 2026: the API answers "Requested entity was
 * not found" for a spreadsheet made by hand).
 *
 * If the identifier is missing, or the file cannot be opened, it stops.
 * It never looks for, or makes, another file in its place.
 *
 * It does not ask who the user is: the watchdog's address is "notify" in
 * the private config. Holds no secret and no account data: the private
 * lists are read from the "Engine Config" tab of its spreadsheet.
 */

var ENGINE_TABS = { state: "Engine State", config: "Engine Config", health: "Refresh Health", audit: "Refresh Runs", summary: "Engine Summary", runs: "Staging Runs", records: "Staging Records" };
var CHUNK = 40000, STATE_ROWS = 60, HEALTH_ROWS = 30, SUMMARY_ROWS = 30;

function hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, "0"); }).join("");
}
function json_(text, fallback) { try { return text ? JSON.parse(text) : fallback; } catch (e) { return fallback; } }

// ---- The engine's spreadsheet, through the Sheets API only.
var BOOK_KEY = "spreadsheetId", META_KEY = "spreadsheetTabs";
// Google allows 60 reads and 60 writes a minute (found on the first real
// run, 13 Dec 2026). A request refused for that reason was not carried out,
// so waiting and asking again is safe. Any other failure is passed on.
// After a wait, `again` (if given) runs before the request is repeated: a
// write uses it to make sure the file is still as it was read.
var QUOTA_WAITS = 0;
function quota_(work, again) {
  for (var tries = 0; ; tries += 1) {
    try { return work(); }
    catch (e) {
      if (tries >= 6 || String(e.message).indexOf("Quota exceeded") < 0) throw e;
      Utilities.sleep(15000); QUOTA_WAITS += 1;
      if (again) again();
    }
  }
}
function write_(requests, id, again) { return quota_(function () { return Sheets.Spreadsheets.batchUpdate({ requests: requests }, id); }, again); }
// The spreadsheet's days are counted in this zone. Times from providers are
// kept as they came (ISO, with their own offset) in the staging tabs.
var ZONE = "America/Chicago";
function open_(id) {
  var props = PropertiesService.getScriptProperties();
  var gone = function (e) { return new Error("The engine's spreadsheet cannot be opened (" + e.message + "). Nothing else is used in its place."); };
  // The list of tabs is kept between runs, so a run costs one read less.
  // It is thrown away whenever a tab is missing or was just added.
  var kept = json_(props.getProperty(META_KEY) || "", null), meta = kept && kept.id === id ? kept : null;
  var learn = function () {
    var got;
    try { got = quota_(function () { return Sheets.Spreadsheets.get(id, { fields: "spreadsheetId,properties.timeZone,sheets.properties(sheetId,title)" }); }); } catch (e) { throw gone(e); }
    meta = { id: id, zone: (got.properties && got.properties.timeZone) || "Etc/UTC", tabs: (got.sheets || []).map(function (s) { return [s.properties.title, s.properties.sheetId]; }) };
    props.setProperty(META_KEY, JSON.stringify(meta));
  };
  if (!meta) learn();
  var cache = null;
  var idOf = function (name) { for (var i = 0; i < meta.tabs.length; i += 1) if (meta.tabs[i][0] === name) return meta.tabs[i][1]; return null; };
  // Every tab in one request. Rows come back cut short at their last filled cell: they are squared off here.
  var load = function () {
    var got, titles = meta.tabs.map(function (t) { return t[0]; });
    try { got = quota_(function () { return Sheets.Spreadsheets.Values.batchGet(id, { ranges: titles.map(function (t) { return "'" + t.replace(/'/g, "''") + "'"; }), valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING" }); }); }
    catch (e) { props.deleteProperty(META_KEY); throw gone(e); }
    cache = {};
    (got.valueRanges || []).forEach(function (r, i) {
      var rows = r.values || [], width = rows.reduce(function (w, x) { return Math.max(w, x.length); }, 0);
      cache[titles[i]] = rows.map(function (x) { var out = x.slice(); while (out.length < width) out.push(""); return out; });
    });
  };
  return {
    getId: function () { return id; },
    getSpreadsheetTimeZone: function () { return meta.zone; },
    titles: function () { return meta.tabs.map(function (t) { return t[0]; }); },
    reload: function () { cache = null; },
    // Everything in the file as one text, to tell whether it changed.
    whole: function () { if (!cache) load(); return JSON.stringify(cache); },
    relearn: function () { learn(); cache = null; },
    getSheetByName: function (name) {
      if (idOf(name) === null) return null;
      return { getSheetId: function () { return idOf(name); }, getValues: function () { if (!cache) load(); return cache[name] || []; } };
    },
  };
}
// The spreadsheet named in Script Properties, or a stop. Never another one.
function book_() {
  var id = PropertiesService.getScriptProperties().getProperty(BOOK_KEY);
  if (!id) throw new Error("The engine has no spreadsheet yet. Run the setup first.");
  return open_(id);
}
// Makes the engine's spreadsheet once. The identifier is stored before
// anything is written into the file, so a setup that stops half-way finds
// the same file again instead of making a second one. If the stored file
// cannot be opened this throws: it does not make a replacement.
function ensureBook_(title) {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty(BOOK_KEY);
  if (id) { // setup always looks at the file itself
    var book = open_(id); book.relearn();
    if (book.getSpreadsheetTimeZone() !== ZONE) { write_([{ updateSpreadsheetProperties: { properties: { timeZone: ZONE }, fields: "timeZone" } }], id); book.relearn(); }
    return book;
  }
  var made = Sheets.Spreadsheets.create({ properties: { title: title, timeZone: ZONE } }, { fields: "spreadsheetId" });
  props.setProperty(BOOK_KEY, made.spreadsheetId);
  props.deleteProperty(META_KEY);
  return open_(made.spreadsheetId);
}
function sheet_(ss, name) { var s = ss.getSheetByName(name); if (!s) throw new Error('The tab "' + name + '" is missing.'); return s; }
function values_(ss, name) { var s = ss.getSheetByName(name); return s ? s.getValues() : []; }
function chunks_(ss, name) { return values_(ss, name).map(function (r) { return String(r[0] == null ? "" : r[0]); }).join(""); }

function store_(ss) {
  var seen = null, used = false;
  return {
    read: function () {
      // Every read after the first is a fresh look at the file. The first uses
      // what this run read a moment ago for its config, if it did.
      if (used) ss.reload();
      used = true;
      var byKey = {};
      __m.schema.TABS.forEach(function (tab) { var rows = values_(ss, tab.name); if (rows.length) byKey[tab.key] = rows; });
      // The engine's own records. Text that is there but cannot be read is a
      // fault to stop on, never a reason to start again from nothing.
      var problem = "", stateText = chunks_(ss, ENGINE_TABS.state), state = json_(stateText, null);
      if (stateText && state === null) problem = "The engine's state cannot be read. Nothing is written until it is restored.";
      var audit = [];
      values_(ss, ENGINE_TABS.audit).forEach(function (r) {
        if (String(r[0]) === "") return;
        var line = json_(String(r[2]), null);
        if (line === null) problem = problem || "A line of the audit trail cannot be read. Nothing is written until it is looked at."; else audit.push(line);
      });
      if (!stateText && audit.length) problem = problem || "The audit trail has runs but the engine's state is empty. Nothing is written until it is restored.";
      var health = json_(chunks_(ss, ENGINE_TABS.health), null);
      var doc = __m.datastore.fromSheet(byKey, { revision: (state && state.revision) || 1, updatedAt: (health && health.lastCommitAt) || "2000-01-01T00:00:00Z", source: "spreadsheet" });
      __m.schema.TABS.forEach(function (tab) { if (!tab.optional && !doc.tables[tab.key]) doc.tables[tab.key] = []; });
      var runs = values_(ss, ENGINE_TABS.runs).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.runFromRow(r.map(String)); });
      var records = values_(ss, ENGINE_TABS.records).slice(1).filter(function (r) { return String(r[0]) !== ""; }).map(function (r) { return __m.staging.recordFromRow(r.map(String)); });
      var deliveries = runs.map(function (run) { return { run: run, records: records.filter(function (r) { return r.runId === run.runId; }) }; });
      seen = { byKey: byKey, doc: doc, whole: ss.whole() };
      var summary = json_(chunks_(ss, ENGINE_TABS.summary), null);
      return { doc: doc, state: state, deliveries: deliveries, health: health, audit: audit, summary: summary, problem: problem };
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
        // An approved correction: only the cells it names, in the row of its record.
        var idAt = header.indexOf("Transaction ID"), tid = sheet_(ss, T.name).getSheetId();
        change.doc.tables.transactions.forEach(function (r) {
          var old = seen.doc.tables.transactions.find(function (o) { return String(o["Transaction ID"]) === String(r["Transaction ID"]); });
          if (!old) return;
          var fields = Object.keys(r).filter(function (k) { return r[k] !== old[k]; });
          if (!fields.length) return;
          var row = seen.byKey.transactions.findIndex(function (cells, i) { return i > 0 && String(cells[idAt]) === String(r["Transaction ID"]); });
          fields.forEach(function (k) {
            var col = header.indexOf(k);
            if (row < 1 || col < 0) throw new Error('A correction needs the column "' + k + '" and the row of its record.');
            requests.push({ updateCells: { start: { sheetId: tid, rowIndex: row, columnIndex: col }, rows: [{ values: [cell(r[k])] }], fields: "userEnteredValue" } });
          });
        });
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
      if (change.summary) column(ENGINE_TABS.summary, JSON.stringify(change.summary), SUMMARY_ROWS);
      if (change.health) column(ENGINE_TABS.health, JSON.stringify(change.health, null, 1), HEALTH_ROWS);
      if (change.audit) requests.push({ appendCells: { sheetId: sheet_(ss, ENGINE_TABS.audit).getSheetId(), rows: [{ values: [cell(change.audit.at), cell(change.audit.status), cell(JSON.stringify(change.audit))] }], fields: "userEnteredValue" } });
      // The write is built on what was last read. If Google's limit makes it
      // wait, the file is read again first, and the write is given up if anything moved.
      var was_ = seen && seen.whole;
      if (requests.length) write_(requests, ss.getId(), function () {
        ss.reload();
        if (was_ && ss.whole() !== was_) throw new Error("The spreadsheet changed while waiting for Google's limit. Nothing was written.");
      });
      ss.reload();
    },
  };
}

// The private lists name the one spreadsheet they were written for, and it
// must be the one in Script Properties. Lists copied from another file stop the run.
function config_(ss) {
  var config = json_(chunks_(ss, ENGINE_TABS.config), {});
  if (!config.spreadsheet || config.spreadsheet !== ss.getId()) throw new Error("The engine is not set up for this spreadsheet.");
  return config;
}

function run_(dryRun) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: "BUSY" };
  try {
    var ss = book_(), now = new Date();
    var config = config_(ss);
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
  var ss = book_(), store = store_(ss), a = store.read();
  store.apply({ state: __m.engine.adopt(a.doc, a.state, config_(ss), hex_) });
}
// Timer of its own: says so when no verified refresh arrived. States and counts only.
function watchdogRun() {
  var ss = book_(), props = PropertiesService.getScriptProperties();
  var config = config_(ss);
  var out = __m.commit.watchdog(json_(chunks_(ss, ENGINE_TABS.health), null), { now: new Date().toISOString(), overdueHours: config.overdueHours || 36, lastNotified: props.getProperty("lastNotified") || "" });
  // When the engine has nothing worse to report, collection is looked at
  // too: stopped, overdue or failing. Its own record, kept apart from the engine's.
  if (out.state === "current" || out.state === "partial") {
    var c = __m.collector.watchdogNote({ props: { get: function (k) { return props.getProperty(k); } }, now: function () { return new Date().toISOString(); } });
    if (c) { var told = props.getProperty("lastNotified") || ""; out = { state: c.state, message: c.message, notify: c.state !== told }; }
  }
  // Without an address the state is still returned, and it is not marked as told.
  props.setProperty("watchdogCheckedAt", new Date().toISOString());
  if (out.notify && config.notify) { MailApp.sendEmail(String(config.notify), "MoneySpace refresh: " + out.state, out.message); props.setProperty("lastNotified", out.state); }
  return out.state;
}
// Only the triggers this engine installed, known by the function they call.
// Any other trigger in the project is left alone.
var OWN_TRIGGERS = ["refreshRun", "watchdogRun"];
function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (OWN_TRIGGERS.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
}
function installTriggers() {
  removeTriggers();
  ScriptApp.newTrigger("refreshRun").timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger("watchdogRun").timeBased().everyHours(1).create();
}

// ---- refresh-engine/apps-script/collect.js
/**
 * Collection from a provider's Sandbox, on Google's own timer.
 *
 * This is the only place the script reaches the internet. It can call the
 * addresses in __m.collector.WHITELIST and no others: the list is checked
 * here, and Google checks the same list from the manifest
 * (urlFetchWhitelist). Redirects are not followed.
 *
 * The Sandbox key is typed by the owner into Project Settings > Script
 * Properties, never into a file or a chat:
 *   collect.env                 sandbox
 *   plaid.sandbox.client_id     (the client id)
 *   plaid.sandbox.secret        (the Sandbox secret)
 *
 * Invented money only: it stages into the synthetic test spreadsheet and
 * refuses any other. Nothing here writes to the log.
 */
var COLLECT_MARK = "synthetic-test", COLLECT_TRIGGER = "collectRun", COLLECT_HOURS = 6;

function collectHttp_(url, body) {
  if (!__m.collector.allowed(url)) throw new Error("Not an approved address.");
  var res = UrlFetchApp.fetch(url, { method: "post", contentType: "application/json", payload: JSON.stringify(body), followRedirects: false, muteHttpExceptions: true, validateHttpsCertificates: true });
  return { status: res.getResponseCode(), text: res.getContentText() };
}
function collectDeps_() {
  var props = PropertiesService.getScriptProperties(), ss = null;
  // Sandbox answers go into the synthetic spreadsheet, or nowhere.
  var book = function () { if (!ss) { var b = book_(); if (config_(b).mark !== COLLECT_MARK) throw new Error("Sandbox collection stages into the synthetic test spreadsheet only."); ss = b; } return ss; };
  var cell = function (v) { return { userEnteredValue: { stringValue: String(v == null ? "" : v) } }; };
  var append = function (b, name, rows) { return { appendCells: { sheetId: sheet_(b, name).getSheetId(), rows: rows.map(function (r) { return { values: r.map(cell) }; }), fields: "userEnteredValue" } }; };
  return {
    http: collectHttp_,
    props: { get: function (k) { return props.getProperty(k); }, set: function (k, v) { props.setProperty(k, v); }, del: function (k) { props.deleteProperty(k); } },
    sleep: function (ms) { Utilities.sleep(ms); }, now: function () { return new Date().toISOString(); }, clock: function () { return Date.now(); }, hash: hex_,
    // The delivery as it sits in the file, read fresh each time: every run
    // row with that name, then its record rows, as text. Null when there is none.
    staged: function (runId) {
      var b = book(); b.reload();
      var text = function (r, width) { var out = []; for (var i = 0; i < width; i += 1) out.push(String(r[i] == null ? "" : r[i])); return out; };
      var runs = values_(b, ENGINE_TABS.runs).filter(function (r) { return String(r[0]) === runId; });
      if (!runs.length) return null;
      var records = values_(b, ENGINE_TABS.records).filter(function (r) { return String(r[0]) === runId; });
      return runs.map(function (r) { return text(r, __m.staging.RUN_COLUMNS.length); }).concat(records.map(function (r) { return text(r, __m.staging.RECORD_COLUMNS.length); }));
    },
    // The run and its records in one request: Google applies all of it or none.
    stage: function (run, records) {
      var b = book(), requests = [append(b, ENGINE_TABS.runs, [__m.staging.runToRow(run)])];
      if (records.length) requests.push(append(b, ENGINE_TABS.records, records.map(__m.staging.recordToRow)));
      write_(requests, b.getId());
    },
  };
}
// One at a time, and never while a refresh is writing: the same lock as the engine.
function collectLocked_(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: "BUSY" };
  try { return work(collectDeps_()); } finally { lock.releaseLock(); }
}
// Timer: asks the Sandbox for what is new and stages it. Returns a state, never data.
function collectRun() { return collectLocked_(function (d) { return __m.collector.collectPlaid(d); }).status; }
// By hand, once: makes the one Sandbox connection. Run again: nothing is made.
function collectSetupSandbox() { return collectLocked_(function (d) { return __m.collector.setupSandbox(d); }).status; }
// How collection is going: times and counts.
function collectionHealth() { return JSON.stringify(__m.collector.freshness(collectDeps_())); }

function removeCollection() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === COLLECT_TRIGGER) ScriptApp.deleteTrigger(t); });
}
function installCollection() {
  removeCollection();
  ScriptApp.newTrigger(COLLECT_TRIGGER).timeBased().everyHours(COLLECT_HOURS).create();
}
// The emergency stop. Collection stops at once and stays stopped; the
// spreadsheet, the staged deliveries, the cursor and the key are left as they are.
function collectionStop() {
  PropertiesService.getScriptProperties().setProperty(__m.collector.KEYS.disabled, "true");
  removeCollection();
  return "stopped";
}
// Only by hand, after a stop.
function collectionResume() {
  PropertiesService.getScriptProperties().deleteProperty(__m.collector.KEYS.disabled);
  installCollection();
  return "resumed";
}
