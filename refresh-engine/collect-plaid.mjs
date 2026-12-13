// Collector for Plaid's Sandbox: invented banks, invented money.
//
// It talks to sandbox.plaid.com and nothing else. It cannot reach a real
// account: the address is fixed here, and a key for any other environment
// is refused by Plaid at that address.
//
// The Sandbox key is kept in the Mac's keychain, typed there by the owner
// and never shown on screen:
//
//   security add-generic-password -s moneyspace-plaid-sandbox -a client_id -w
//   security add-generic-password -s moneyspace-plaid-sandbox -a secret -w
//   node refresh-engine/collect-plaid.mjs
//
// (Each `security` command asks for the value and hides it. The environment
// variables PLAID_CLIENT_ID and PLAID_SECRET are used instead when set.)
//
// The key is sent only to Plaid and never printed or written. The output
// is counts, never records.
import { fromPlaid } from "./adapters/plaid.mjs";
import { checkRun } from "./staging.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

export const HOST = "https://sandbox.plaid.com";
export const MAX_PAGES = 200;

export async function collect({ clientId, secret, fetchImpl = fetch, institution = "ins_109508", now = () => new Date().toISOString(), runId }) {
  if (!clientId || !secret) throw new Error("No Sandbox key found. Store it in the keychain (see the top of this file) or set PLAID_CLIENT_ID and PLAID_SECRET.");
  const post = async (path, body) => {
    const res = await fetchImpl(`${HOST}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: clientId, secret, ...body }) });
    const data = await res.json().catch(() => ({}));
    // Plaid's error code only: a full error body can echo what was sent.
    if (!res.ok) throw new Error(`Plaid ${path} failed: ${String(data.error_code ?? res.status)}`);
    return data;
  };
  const startedAt = now();
  const { public_token } = await post("/sandbox/public_token/create", { institution_id: institution, initial_products: ["transactions"] });
  const { access_token, item_id } = await post("/item/public_token/exchange", { public_token });
  const sync = { added: [], modified: [], removed: [], pages: 0, reachedEnd: false };
  let cursor = "";
  while (sync.pages < MAX_PAGES) {
    const page = await post("/transactions/sync", { access_token, cursor, count: 100 });
    sync.pages += 1;
    sync.added.push(...(page.added ?? [])); sync.modified.push(...(page.modified ?? [])); sync.removed.push(...(page.removed ?? []));
    cursor = page.next_cursor ?? "";
    if (page.has_more !== true) { sync.reachedEnd = true; break; }
  }
  const { accounts } = await post("/accounts/get", { access_token });
  const out = fromPlaid({ runId: runId ?? `plaid-${startedAt}`, itemId: item_id, accounts, sync, startedAt, finishedAt: now() });
  return { ...out, cursor, checks: checkRun(out.run, out.records) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const keychain = (account) => { try { return execFileSync("security", ["find-generic-password", "-s", "moneyspace-plaid-sandbox", "-a", account, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
  const started = Date.now();
  const out = await collect({ clientId: process.env.PLAID_CLIENT_ID || keychain("client_id"), secret: process.env.PLAID_SECRET || keychain("secret") });
  console.log(`seconds: ${((Date.now() - started) / 1000).toFixed(1)}`);
  console.log(JSON.stringify({ declared: out.run.declared, pages: out.run.pages, pendingSkipped: out.run.pendingSkipped, accounts: out.run.accountsReturned.length, problems: out.problems.length, checks: out.checks }, null, 1));
}
