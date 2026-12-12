// How a category or subcategory name is shown. Presentation only: the name
// in the source record is never changed, filters still match on it, and an
// exported file carries it as written.

const SHOWN = new Map([
  ["clothing accessories", "Clothing & Accessories"],
  ["clothing and accessories", "Clothing & Accessories"],
  ["digital other services", "Digital Services"],
  ["other bank fees", "Bank Fees"],
  ["bank fees", "Bank Fees"],
  ["superstores", "General Merchandise"],
  ["delivery", "Food Delivery"],
  ["food delivery", "Food Delivery"],
]);
const SMALL = new Set(["and", "of", "the", "for", "to", "in", "on", "or"]);
const flat = (name) => String(name ?? "").toLowerCase().replace(/[_/]+/g, " ").replace(/\s+/g, " ").trim();

export function displayLabel(name) {
  const raw = String(name ?? "").trim();
  if (!raw) return "";
  const known = SHOWN.get(flat(raw));
  if (known) return known;
  // A name written all in lower case, or with underscores, is a source
  // code, not a label: give it capitals. Anything else is shown as written.
  if (raw !== raw.toLowerCase() && !raw.includes("_")) return raw;
  return flat(raw).split(" ").map((w, i) => (i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}
