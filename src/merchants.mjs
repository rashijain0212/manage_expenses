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
export const SERVICES = [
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
export function serviceOf(key) {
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
export function merchantServices(name) {
  const clean = String(name ?? "").trim();
  if (!clean) return [];
  const hit = CATALOG.find(([pattern]) => pattern.test(clean));
  if (!hit) return [];
  const list = [...hit[1]];
  const said = /\b(mobile|wireless|cell(ular)?|phone)\b/i.test(clean) ? "phone" : /\b(internet|cable|broadband|fiber|wifi|tv)\b/i.test(clean) ? "internet" : "";
  return said && list.includes(said) ? [said, ...list.filter((k) => k !== said)] : list;
}

// The kind of purchase a recorded category describes, when its words say so.
export function serviceFromCategory(category) {
  const text = String(category ?? "");
  if (!text.trim()) return null;
  const direct = [["internet", /internet|cable|broadband/i], ["phone", /\bphone|wireless|cellular|mobile (service|plan)/i], ["utilities", /utilit|electric|\bwater\b|natural gas|energy bill/i], ["delivery", /food delivery|delivery/i], ["restaurants", /restaurant|dining|cafe|coffee/i], ["groceries", /grocer|supermarket/i], ["wholesale", /wholesale|warehouse club/i], ["department", /department/i], ["gas", /\bgas\b|fuel/i], ["hotels", /hotel|lodging/i], ["travel", /travel|flight|airline|transit|rideshare/i], ["streaming", /stream/i], ["software", /software|subscription|\bai\b/i], ["entertainment", /entertain|movie/i], ["shopping", /shopping|retail|general merchandise/i]];
  return direct.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

// What kind of purchase past records say a store is, when they agree: at
// least two purchases, and three in four of the classified ones saying the
// same thing. Anything less is not relied on.
export function serviceFromHistory(rows) {
  const counts = new Map();
  let known = 0;
  for (const r of rows) { const key = serviceFromCategory(`${r.subcategory ?? ""} ${r.category ?? ""}`); if (key) { counts.set(key, (counts.get(key) ?? 0) + 1); known += 1; } }
  if (known < 2) return null;
  const [key, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return n / known >= 0.75 ? key : null;
}

// One spelling per card network; anything else is kept as written.
export const networkName = (value) => { const v = String(value ?? "").trim().toLowerCase(); return /visa/.test(v) ? "visa" : /master ?card|^mc$/.test(v) ? "mastercard" : /amex|american express/.test(v) ? "amex" : /discover/.test(v) ? "discover" : v; };
