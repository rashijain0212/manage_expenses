// The test copy differs from the app only by the listed changes, and it
// never names the real Drive files.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { BANNER, CHANGES, COPIED, build } from "../tools/staging.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

test("the test copy changes only the listed lines, and only its own Drive names appear", async () => {
  const out = build(mkdtempSync(join(tmpdir(), "ms-staging-")));
  const changed = new Set([...CHANGES.map(([f]) => f), "styles.css"]);
  for (const name of COPIED) for (const path of statSync(join(ROOT, name)).isDirectory() ? walk(join(ROOT, name)) : [join(ROOT, name)]) {
    const rel = relative(ROOT, path), a = readFileSync(path), b = readFileSync(join(out, rel));
    if (!changed.has(rel)) assert.ok(a.equals(b), `${rel} must be identical`);
  }
  for (const [file, from, to] of CHANGES) { const text = readFileSync(join(out, file), "utf8"); assert.ok(!text.includes(from) || to.includes(from), `${file}: old text gone`); assert.ok(text.includes(to), `${file}: new text present`); }
  const drive = await import(join(out, "src/drive.mjs")), store = await import(join(out, "src/vaultstore.mjs")), data = await import(join(out, "src/datastore.mjs")), manual = await import(join(out, "src/drivedata.mjs"));
  assert.deepEqual([drive.FOLDER_NAME, store.VAULT_FILE, data.FINANCE_FILE, manual.MANUAL_FILE], ["MoneySpace-Staging", "vault.staging.enc.json", "finance.staging.json", "manual.staging.json"]);
  const real = await Promise.all([import("../src/drive.mjs"), import("../src/vaultstore.mjs"), import("../src/datastore.mjs"), import("../src/drivedata.mjs")]);
  assert.deepEqual([real[0].FOLDER_NAME, real[1].VAULT_FILE, real[2].FINANCE_FILE, real[3].MANUAL_FILE], ["MoneySpace", "vault.enc.json", "finance.json", "manual.json"]);
  // No file the copy runs builds a Drive query for a real file name from a constant.
  for (const path of walk(join(out, "src"))) assert.ok(!/= "(vault\.enc|finance|manual)\.json"/.test(readFileSync(path, "utf8")), relative(out, path));
  const sw = readFileSync(join(out, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "moneyspace-staging-v\d+"/);
  assert.ok(sw.includes('k.startsWith("moneyspace-staging-") && k !== CACHE'));
  assert.ok(readFileSync(join(out, "index.html"), "utf8").includes(BANNER));
});
