// Builds a test copy of MoneySpace for trying a release on real devices
// before it is deployed. The copy is the same code with a short, fixed list
// of changes, so that it can never open, replace or delete the real files:
//
//   - it keeps its Drive files in another folder under other names, and the
//     app checks a file's name and folder with Drive before every use, so
//     the real vault.enc.json is refused even if its ID were handed over;
//   - every browser storage key has another name, so the copy never sees
//     the file, sheet or preferences the real app remembers, and the
//     reverse;
//   - it never looks for or reads a spreadsheet and accepts no link: signed
//     in, it shows the invented sample figures;
//   - its offline cache has its own name and it clears only its own caches;
//   - every page says it is a test copy.
//
// Usage: node tools/staging.mjs <output folder>
// Use invented records only in the test copy.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const COPIED = ["index.html", "app.mjs", "styles.css", "sw.js", "manifest.webmanifest", "icons", "src"];
export const BANNER = "Test copy. Invented records only. This is not your real Vault.";

export const SYNTHETIC_SHEET = "staging-synthetic-sheet-0000";

// [file, exact text, what replaces it, how many times the text must occur (default 1)]
export const CHANGES = [
  // Drive: another folder and other file names.
  ["src/drive.mjs", 'export const FOLDER_NAME = "MoneySpace";', 'export const FOLDER_NAME = "MoneySpace-Staging";'],
  ["src/vaultstore.mjs", 'export const VAULT_FILE = "vault.enc.json";', 'export const VAULT_FILE = "vault.staging.enc.json";'],
  ["src/datastore.mjs", 'export const FINANCE_FILE = "finance.json";', 'export const FINANCE_FILE = "finance.staging.json";'],
  ["src/drivedata.mjs", 'export const MANUAL_FILE = "manual.json",', 'export const MANUAL_FILE = "manual.staging.json",'],
  ["src/drivetest.mjs", 'export const TEST_FOLDER = "MoneySpace-Test", TEST_FILE = "finance.test.json";', 'export const TEST_FOLDER = "MoneySpace-Staging-Test", TEST_FILE = "finance.staging.test.json";'],
  // Browser storage: every key this app keeps gets another name, so the two
  // copies at one address never read each other's remembered file, sheet or preferences.
  ["app.mjs", '"moneyspace.', '"moneyspace-staging.', 7],
  ["src/vaultapp.mjs", '"moneyspace.', '"moneyspace-staging.', 2],
  ["src/auth.mjs", '"moneyspace.', '"moneyspace-staging.', 1],
  // The spreadsheet: never looked for, never read, and no link is accepted.
  // Signed in, the copy shows the invented sample figures.
  ["src/sheets.mjs", 'import { REGIONS, TABS } from "./schema.mjs";', 'import { REGIONS, TABS } from "./schema.mjs";\nimport { sampleValues } from "./sample.mjs";'],
  ["src/sheets.mjs", "https://sheets.googleapis.com/", "https://sheets.invalid/"],
  ["index.html", "connect-src https://sheets.googleapis.com https://www.googleapis.com", "connect-src https://www.googleapis.com"],
  ["src/sheets.mjs", "export async function readSheet(token, sheetId, fetchImpl = fetch, timeout = REQUEST_TIMEOUT) {", `export async function readSheet() { const byKey = sampleValues(new Date().toISOString().slice(0, 10)); return { byKey, fingerprint: JSON.stringify(byKey) }; }\nasync function notUsedInTheTestCopy(token, sheetId, fetchImpl = fetch, timeout = REQUEST_TIMEOUT) {`],
  ["src/sheets.mjs", "export async function discoverSheets(token, fetchImpl = fetch) {", `export async function discoverSheets() { return [{ id: "${SYNTHETIC_SHEET}", name: "Invented sample", modified: "", ownedByMe: true }]; }\nasync function notUsedEither(token, fetchImpl = fetch) {`],
  ["src/sheets.mjs", "export function parseSheetId(input) {", `export function parseSheetId(input) { return input === "${SYNTHETIC_SHEET}" ? input : null; }\nfunction notUsedParse(input) {`],
  // Offline cache: its own name, and it removes only its own old caches.
  ["sw.js", 'const CACHE = "moneyspace-shell-v', 'const CACHE = "moneyspace-staging-v'],
  ["sw.js", 'k.startsWith("moneyspace-shell-") && k !== CACHE', 'k.startsWith("moneyspace-staging-") && k !== CACHE'],
  // What the copy calls itself.
  ["index.html", "<title>MoneySpace</title>", "<title>MoneySpace TEST</title>"],
  ["index.html", "<body>", `<body>\n<div class="staging-banner" role="note">${BANNER}</div>`],
  ["app.mjs", 'document.title = "MoneySpace";', 'document.title = "MoneySpace TEST";', 2],
  ["app.mjs", "} · MoneySpace`;", "} · MoneySpace TEST`;"],
  ["app.mjs", 'name: "MoneySpace", short_name: "MoneySpace",', 'name: "MoneySpace TEST", short_name: "MS TEST",'],
  ["manifest.webmanifest", '"name": "MoneySpace",', '"name": "MoneySpace TEST",'],
  ["manifest.webmanifest", '"short_name": "MoneySpace",', '"short_name": "MS TEST",'],
];
const STYLE = "\n/* Test copy only */\n.staging-banner { position: sticky; top: 0; z-index: 1000; padding: 6px 12px; background: #7a1f1f; color: #fff; font: 600 13px/1.3 system-ui, sans-serif; text-align: center; }\n";

export function build(out) {
  const target = resolve(out);
  if (target === ROOT || ROOT.startsWith(`${target}/`)) throw new Error("Choose an output folder outside the project's own files.");
  for (const name of COPIED) { rmSync(join(target, name), { recursive: true, force: true }); }
  mkdirSync(target, { recursive: true });
  for (const name of COPIED) cpSync(join(ROOT, name), join(target, name), { recursive: true });
  for (const [file, from, to, times = 1] of CHANGES) {
    const path = join(target, file), parts = readFileSync(path, "utf8").split(from);
    if (parts.length !== times + 1) throw new Error(`${file}: expected “${from}” ${times} time(s), found ${parts.length - 1}. The test copy was not built.`);
    writeFileSync(path, parts.join(to));
  }
  writeFileSync(join(target, "styles.css"), readFileSync(join(target, "styles.css"), "utf8") + STYLE);
  writeFileSync(join(target, "README.md"), "# MoneySpace test copy\n\nA copy of the MoneySpace app for trying a release before it is deployed. It keeps its own files in its own Drive folder and never opens the real ones. Use invented records only.\n\nBuilt by `tools/staging.mjs`; do not edit by hand.\n");
  if (!existsSync(join(target, ".nojekyll"))) writeFileSync(join(target, ".nojekyll"), "");
  return target;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error("Usage: node tools/staging.mjs <output folder>"); process.exit(1); }
  console.log(`Built the test copy in ${build(process.argv[2])}`);
}
