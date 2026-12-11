// Zero-dependency browser check: drives headless Chrome over the DevTools
// protocol, visits each page at each width, saves screenshots and reports
// console errors and horizontal overflow.
//
//   node tools/shots.mjs <baseUrl> <outDir> [--click=<selector>] [--pages=home,spending] [--widths=375,1280]
//
// Use only with sample data. Screenshots are written to <outDir>, which
// should stay outside the repository.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [baseUrl, outDir, ...flags] = process.argv.slice(2);
if (!baseUrl || !outDir) { console.error("usage: node tools/shots.mjs <baseUrl> <outDir> [--click=sel] [--pages=a,b] [--widths=1,2]"); process.exit(2); }
const flag = (name, fallback) => (flags.find((f) => f.startsWith(`--${name}=`)) ?? `--${name}=${fallback}`).split("=").slice(1).join("=");
const pages = flag("pages", "home,spending,accounts,credit,settings").split(",").filter(Boolean);
const widths = flag("widths", "375,390,430,768,1024,1280,1440").split(",").map(Number);
const click = flag("click", "");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9300 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(outDir, { recursive: true });
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "ms-chrome-"))}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === "page");
      if (page) return new WebSocket(page.webSocketDebuggerUrl);
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

const ws = await connect();
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let nextId = 0;
const pending = new Map(), problems = [];
let current = "";
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg); pending.delete(msg.id); }
  if (msg.method === "Runtime.exceptionThrown") problems.push(`${current}: exception ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") problems.push(`${current}: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`);
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") problems.push(`${current}: console.error ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
});
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;

await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");

for (const width of widths) {
  const mobile = width < 860;
  await send("Emulation.setDeviceMetricsOverride", { width, height: mobile ? 844 : 900, deviceScaleFactor: 2, mobile });
  for (const page of pages) {
    current = `${page}@${width}`;
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: `${baseUrl}#/${page}` });
    await sleep(700);
    if (click) { await evaluate(`document.querySelector(${JSON.stringify(click)})?.click()`); await sleep(300); }
    const info = await evaluate(`JSON.stringify({ overflow: document.documentElement.scrollWidth - window.innerWidth, height: document.documentElement.scrollHeight, title: document.title })`);
    const { overflow, height } = JSON.parse(info);
    if (overflow > 0) problems.push(`${current}: horizontal overflow of ${overflow}px`);
    await send("Emulation.setDeviceMetricsOverride", { width, height: Math.min(height, 6000), deviceScaleFactor: 2, mobile });
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${page}-${width}.png`), Buffer.from(shot.data, "base64"));
    await send("Emulation.setDeviceMetricsOverride", { width, height: mobile ? 844 : 900, deviceScaleFactor: 2, mobile });
  }
}

ws.close(); chrome.kill();
console.log(`${pages.length * widths.length} screenshots in ${outDir}`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n` + [...new Set(problems)].join("\n") : "No console errors, no horizontal overflow.");
process.exit(problems.length ? 1 : 0);
