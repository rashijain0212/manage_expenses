#!/usr/bin/env node
// MoneySpace: local Zerodha sync. Read-only portfolio tracking.
//
//   node sync.mjs setup      store the API key and API secret in macOS Keychain
//   node sync.mjs            sign in if needed, read the portfolio, save it
//   node sync.mjs status     when the last successful sync was
//   node sync.mjs reconnect  discard today's session and sign in again
//   node sync.mjs forget     remove everything this tool stored
//
// Nothing here can place, change or cancel an order (see readonly.mjs).
// Secrets live in Keychain only. They are never printed, logged or written to
// the project folder, Google Sheets or the web app.
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ITEMS, promptAndStore, read, remove, write } from "./keychain.mjs";
import { connect } from "./readonly.mjs";
import { buildRows, summary, toCsv } from "./rows.mjs";

const PORT = 8765, CALLBACK = "/zerodha/callback";
const DATA_DIR = join(homedir(), "Library", "Application Support", "MoneySpace", "zerodha");
const CSV_FILE = join(DATA_DIR, "india-investments.csv"), STATE_FILE = join(DATA_DIR, "last-sync.json");
const say = (text = "") => process.stdout.write(`${text}\n`);
// Errors are reported by kind and message only; whole error objects can carry
// request details and are never printed.
const reason = (error) => `${error?.error_type ?? error?.name ?? "Error"}: ${String(error?.message ?? "no details").slice(0, 200)}`;
const expired = (error) => error?.error_type === "TokenException";

async function setup() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const key = (await rl.question("Zerodha API key (shown on your Kite developer app page): ")).trim();
  rl.close();
  if (!/^[a-z0-9]{8,40}$/i.test(key)) throw new Error("That does not look like an API key.");
  await write(ITEMS.key, key);
  say("\nNow the API secret. Click “Show API secret” on the same page.");
  say("Keychain asks for it below. Typing is hidden; it asks twice.\n");
  await promptAndStore(ITEMS.secret);
  await remove(ITEMS.session);
  say("\nStored in macOS Keychain. Next: node sync.mjs");
}

// Opens Zerodha's sign-in page and waits for it to send the browser back to
// this computer. Listens on 127.0.0.1 only, for one request, for five minutes.
function signIn(kite) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
      if (url.pathname !== CALLBACK) { res.writeHead(404).end(); return; }
      const token = url.searchParams.get("request_token") ?? "";
      const ok = url.searchParams.get("status") === "success" && /^[A-Za-z0-9]{8,64}$/.test(token);
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      res.end(`<!doctype html><meta charset="utf-8"><title>MoneySpace</title><body style="font:16px system-ui;margin:15vh auto;max-width:28rem;text-align:center"><h1>${ok ? "Zerodha connected" : "Sign-in was not completed"}</h1><p>${ok ? "You can close this tab and return to the terminal." : "Return to the terminal and run the command again."}</p>`);
      clearTimeout(timer);
      server.close();
      ok ? resolve(token) : reject(new Error("Zerodha did not confirm the sign-in."));
    });
    const timer = setTimeout(() => { server.close(); reject(new Error("No sign-in within five minutes.")); }, 5 * 60 * 1000);
    server.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(error.code === "EADDRINUSE" ? `Port ${PORT} is in use. Stop the local MoneySpace preview (or whatever uses the port) and run this again.` : "Could not listen for the sign-in."));
    });
    server.listen(PORT, "127.0.0.1", () => {
      say("Opening Zerodha sign-in in your browser. Sign in there; this window waits.");
      execFile("/usr/bin/open", [kite.loginURL()], () => {});
    });
  });
}

async function session(kite, secret, { fresh = false } = {}) {
  if (!fresh) {
    const saved = await read(ITEMS.session);
    if (saved) { try { const s = JSON.parse(saved); kite.useSession(s.accessToken); return s; } catch { /* stored value unreadable: sign in again */ } }
  }
  const requestToken = await signIn(kite);
  const s = await kite.startSession(requestToken, secret);
  await write(ITEMS.session, JSON.stringify({ accessToken: s.accessToken }));
  kite.useSession(s.accessToken);
  return s;
}

// Each read is tried on its own, so one refusal (a dormant account may refuse
// some) does not hide what the others returned.
async function attempt(label, call, notes) {
  try { return await call(); } catch (error) { if (expired(error)) throw error; notes.push(`${label}: not available (${reason(error)})`); return null; }
}

async function sync({ fresh = false, show = false } = {}) {
  const [key, secret] = await Promise.all([read(ITEMS.key), read(ITEMS.secret)]);
  if (!key || !secret) throw new Error("Not set up yet. Run: node sync.mjs setup");
  const kite = connect(key);
  await session(kite, secret, { fresh });

  const notes = [];
  let data;
  const readAll = async () => ({
    profile: await attempt("Profile", kite.profile, notes),
    holdings: await attempt("Stock holdings", kite.holdings, notes),
    funds: await attempt("Mutual fund holdings", kite.fundHoldings, notes),
    margins: await attempt("Available funds", kite.margins, notes),
  });
  try { data = await readAll(); } catch (error) {
    if (!expired(error)) throw error;
    say("The Zerodha session has expired (they end every morning). Reconnecting.");
    await remove(ITEMS.session);
    await session(kite, secret, { fresh: true });
    notes.length = 0;
    data = await readAll();
  }

  const syncedAt = new Date().toISOString();
  const readable = data.holdings !== null || data.funds !== null || data.margins !== null;
  if (!readable) {
    say("Signed in, but Zerodha returned no portfolio data:");
    for (const n of notes) say(`  ${n}`);
    say("Nothing was saved. The previous file, if any, is unchanged.");
    process.exitCode = 2;
    return;
  }
  // The file is rebuilt whole on every sync, so nothing can pile up twice.
  const rows = buildRows({ holdings: data.holdings ?? [], funds: data.funds ?? [], margins: data.margins, syncedAt });
  const totals = summary(rows);
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CSV_FILE, toCsv(rows), { mode: 0o600 });
  await writeFile(STATE_FILE, JSON.stringify({ syncedAt, holdings: totals.holdings, notes }, null, 2), { mode: 0o600 });

  say(`Synced ${new Date(syncedAt).toLocaleString()}: ${totals.holdings} holding${totals.holdings === 1 ? "" : "s"}${totals.cash === null ? "" : ", available funds read"}.`);
  for (const n of notes) say(`  Note: ${n}`);
  if (show) say(`  Invested ₹${totals.invested.toLocaleString("en-IN")} · value ₹${totals.value.toLocaleString("en-IN")} · profit/loss ₹${totals.gain.toLocaleString("en-IN")}${totals.cash === null ? "" : ` · funds ₹${Number(totals.cash).toLocaleString("en-IN")}`}`);
  say(`Saved for the India Investments tab: ${CSV_FILE}`);
}

async function status() {
  const [key, secret, saved] = await Promise.all([read(ITEMS.key), read(ITEMS.secret), read(ITEMS.session)]);
  say(`API key and secret in Keychain: ${key && secret ? "yes" : "no (run: node sync.mjs setup)"}`);
  say(`Session stored: ${saved ? "yes (Zerodha ends it every morning; a sync reconnects when needed)" : "no"}`);
  try { const s = JSON.parse(await readFile(STATE_FILE, "utf8")); say(`Last successful sync: ${new Date(s.syncedAt).toLocaleString()} · ${s.holdings} holdings`); for (const n of s.notes ?? []) say(`  Note: ${n}`); }
  catch { say("Last successful sync: never"); }
}

async function forget() {
  await Promise.all(Object.values(ITEMS).map(remove));
  await rm(DATA_DIR, { recursive: true, force: true });
  say("Removed the API key, API secret, session and saved portfolio file from this Mac.");
}

const [command = "sync", ...flags] = process.argv.slice(2);
const run = { setup, status, forget, sync: () => sync({ show: flags.includes("--show") }), reconnect: async () => { await remove(ITEMS.session); await sync({ fresh: true, show: flags.includes("--show") }); } }[command];
if (!run) { say("Commands: setup, sync (default), status, reconnect, forget. Add --show to print totals."); process.exit(1); }
run().catch((error) => { say(`Stopped. ${reason(error)}`); process.exit(1); });
