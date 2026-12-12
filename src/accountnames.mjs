// How an account is named on screen: the institution, then the product,
// with the specific kind of account underneath. Presentation only. The
// institution comes from the account's own Institution field, never from a
// guess at the product name; account IDs and source records are untouched.

const squash = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

// "Total Checking" at "Summit Bank" reads "Summit Bank Total Checking". A
// product that already carries its institution's name is left as it is.
export function accountTitle(account) {
  const name = String(account?.name ?? "").trim(), inst = String(account?.institution ?? "").trim();
  if (!inst || !name) return name || inst;
  const first = squash(inst.split(/\s+/)[0]);
  if (squash(name).includes(squash(inst)) || (first.length > 2 && squash(name).startsWith(first))) return name;
  return `${inst} ${name}`;
}

// The kind of account in plain words, from the recorded type and, within a
// type, the product's own name.
export function accountKind(account) {
  const text = `${account?.name ?? ""} ${account?.typeLabel ?? ""}`;
  switch (account?.type) {
    case "credit": return "Credit card";
    case "bank": return /sav/i.test(text) ? "Savings account" : /check|current/i.test(text) ? "Checking account" : /deposit|\bcd\b|certificate/i.test(text) ? "Deposit account" : "Bank account";
    case "investment": return /\bira\b|401|roth|retire|pension|provident/i.test(text) ? "Retirement account" : /broker|trading|demat|individual/i.test(text) ? "Brokerage account" : "Investment account";
    case "loan": return "Loan";
    case "liability": return "Other liability";
    default: return account?.typeLabel || "Account";
  }
}

// A label from a transaction, a bill or a filter, shown with its institution
// when it is exactly one of the listed accounts. Anything else is shown as
// written.
const namers = new WeakMap();
export function accountNamer(model) {
  if (!namers.has(model)) {
    const byName = new Map((model?.accounts ?? []).map((a) => [squash(a.name), accountTitle(a)]));
    namers.set(model, (label) => byName.get(squash(label)) ?? String(label ?? ""));
  }
  return namers.get(model);
}
