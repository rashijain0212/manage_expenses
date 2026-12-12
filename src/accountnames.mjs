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

// The listed account a record, a bill or a filter label belongs to. The
// stable account ID decides. An ID that no listed account has stays
// unresolved: it is never given to an account that carries a different ID
// merely because the product name is the same. Only an account listed with
// no ID of its own, and the only one of its name, can still be matched by
// name, since nothing about it contradicts the record. Without an ID, the
// IDs the transactions record under that label decide, when they agree. A
// name alone is used only when exactly one listed account has it; two
// accounts with the same product name are never told apart by guessing, and
// the answer is then null.
const finders = new WeakMap();
export function accountFinder(model) {
  if (!finders.has(model)) {
    const byId = new Map(), byName = new Map(), seen = new Map();
    for (const a of model?.accounts ?? []) {
      if (a.id) byId.set(squash(a.id), byId.has(squash(a.id)) ? null : a);
      const key = squash(a.name);
      if (key) byName.set(key, byName.has(key) ? null : a);
    }
    for (const r of model?.transactions ?? []) {
      if (!r.account || !r.accountId) continue;
      const key = squash(r.account);
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(squash(r.accountId));
    }
    finders.set(model, (label, id = "") => {
      const key = squash(label);
      if (id) { const named = byName.get(key); return byId.get(squash(id)) ?? (named && !named.id ? named : null); }
      const ids = seen.get(key);
      if (ids?.size > 1) return null;
      if (ids?.size === 1 && byId.get([...ids][0])) return byId.get([...ids][0]);
      return byName.get(key) ?? null;
    });
  }
  return finders.get(model);
}

// A label shown with its institution when the account is known for certain.
// Anything else is shown as written.
export function accountNamer(model) {
  const find = accountFinder(model);
  return (label, id = "") => { const a = find(label, id); return a ? accountTitle(a) : String(label ?? ""); };
}
