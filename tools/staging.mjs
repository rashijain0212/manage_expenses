// Builds a test copy of MoneySpace for trying a release on real devices
// before it is deployed. The copy is the same code with a short, fixed list
// of changes, so that it can never open, replace or delete the real files:
//
//   - it keeps its Drive files in another folder under other names, so the
//     real vault.enc.json, finance.json and manual.json are never looked up;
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

// [file, exact text that must occur once, what replaces it]
export const CHANGES = [
  ["src/drive.mjs", 'export const FOLDER_NAME = "MoneySpace";', 'export const FOLDER_NAME = "MoneySpace-Staging";'],
  ["src/vaultstore.mjs", 'export const VAULT_FILE = "vault.enc.json";', 'export const VAULT_FILE = "vault.staging.enc.json";'],
  ["src/datastore.mjs", 'export const FINANCE_FILE = "finance.json";', 'export const FINANCE_FILE = "finance.staging.json";'],
  ["src/drivedata.mjs", 'export const MANUAL_FILE = "manual.json",', 'export const MANUAL_FILE = "manual.staging.json",'],
  ["sw.js", 'const CACHE = "moneyspace-shell-v', 'const CACHE = "moneyspace-staging-v'],
  ["sw.js", "keys.filter((k) => k !== CACHE)", 'keys.filter((k) => k.startsWith("moneyspace-staging-") && k !== CACHE)'],
  ["index.html", "<title>MoneySpace</title>", "<title>MoneySpace TEST</title>"],
  ["index.html", "<body>", `<body>\n<div class="staging-banner" role="note">${BANNER}</div>`],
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
  for (const [file, from, to] of CHANGES) {
    const path = join(target, file), text = readFileSync(path, "utf8");
    if (text.split(from).length !== 2) throw new Error(`${file}: expected exactly one “${from}”. The test copy was not built.`);
    writeFileSync(path, text.replace(from, to));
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
