// A stand-in for Plaid's Sandbox, for the collector's tests. Invented data only.
// script: answers for /transactions/sync, taken in order; each is a page
// ({ added, modified, removed, next_cursor, has_more }) or { status, body }.
export function fakePlaid({ script = [], accounts } = {}) {
  const calls = [];
  const held = accounts ?? [{ account_id: "chk", type: "depository", balances: { current: 874.01, iso_currency_code: "USD" } }];
  const page = (p) => ({ added: [], modified: [], removed: [], has_more: false, ...p });
  const answer = (url, body) => {
    const path = url.replace("https://sandbox.plaid.com", "");
    calls.push({ url, path, body });
    if (path === "/sandbox/public_token/create") return { status: 200, body: { public_token: "public-sandbox-x" } };
    if (path === "/item/public_token/exchange") return { status: 200, body: { access_token: "access-sandbox-x", item_id: "item-0001" } };
    if (path === "/accounts/get") return { status: 200, body: { accounts: held } };
    if (path === "/transactions/sync") {
      const next = script.length ? script.shift() : page({ next_cursor: body.cursor });
      return "status" in next ? next : { status: 200, body: page(next) };
    }
    return { status: 404, body: {} };
  };
  return { calls, script, answer, http: (url, body) => { const a = answer(url, body); return { status: a.status, text: typeof a.body === "string" ? a.body : JSON.stringify(a.body) }; }, syncs: () => calls.filter((c) => c.path === "/transactions/sync").map((c) => c.body.cursor) };
}
export const txn = (id, amount, extra = {}) => ({ transaction_id: id, account_id: "chk", amount, iso_currency_code: "USD", date: "2026-12-10", name: `SHOP ${id}`, pending: false, ...extra });
