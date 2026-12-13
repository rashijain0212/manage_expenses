// Joins the engine and the app's own check modules into one Apps Script
// file. Apps Script has no import or export, so each module becomes a
// function that returns what it exported. The source of every rule stays
// the module the app and the tests use: nothing is copied by hand.
//
//   node refresh-engine/build.mjs        writes refresh-engine/dist/Code.gs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "..");
// In dependency order.
export const MODULES = ["src/money.mjs", "src/dates.mjs", "src/merchants.mjs", "src/ledger.mjs", "src/schema.mjs", "src/datastore.mjs", "src/calc.mjs", "refresh-engine/staging.mjs", "refresh-engine/engine.mjs", "refresh-engine/derive.mjs", "refresh-engine/commit.mjs", "refresh-engine/adapters/plaid.mjs", "refresh-engine/collector.mjs"];
const nameOf = (path) => path.replace(/^.*\//, "").replace(/\.mjs$/, "");

function wrap(path) {
  const names = [];
  let body = readFileSync(join(root, path), "utf8");
  body = body.replace(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?[ \t]*$/gm, (_, list, from) => `const { ${list.split(",").map((n) => n.trim().replace(/\s+as\s+/, ": ")).filter(Boolean).join(", ")} } = __m.${nameOf(from)};`);
  body = body.replace(/^export\s+(async\s+function\*?|function\*?|class|const|let)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
  if (/^\s*(import|export)\b/m.test(body)) throw new Error(`${path}: an import or export form the build does not handle.`);
  return `// ---- ${path}\n__m.${nameOf(path)} = (function () {\n${body}\nreturn { ${names.join(", ")} };\n})();\n`;
}

export function build() {
  const head = "// MoneySpace refresh engine for Google Apps Script.\n// Built by refresh-engine/build.mjs. Do not edit: change the modules and build again.\n\nconst __m = {};\n";
  return plain(head + MODULES.map(wrap).join("\n") + "\n// ---- refresh-engine/apps-script/main.js\n" + readFileSync(join(here, "apps-script/main.js"), "utf8") + "\n// ---- refresh-engine/apps-script/collect.js" + readFileSync(join(here, "apps-script/collect.js"), "utf8"));
}

// Found on the first save in Google's editor (13 Dec 2026): its parser
// refuses a number written with separators, such as 86_400_000, with
// "Unexpected token ILLEGAL". The app's modules keep them; the built file
// has them written out.
const plain = (code) => code.replace(/\b\d[\d_]*_\d[\d_]*\b/g, (n) => n.replaceAll("_", ""));

// The test file that goes beside it in a synthetic spreadsheet only.
export const buildTest = () => readFileSync(join(here, "apps-script/integration.js"), "utf8");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(join(here, "dist/Code.gs"), build());
  writeFileSync(join(here, "dist/IntegrationTest.gs"), buildTest());
  writeFileSync(join(here, "dist/appsscript.json"), readFileSync(join(here, "apps-script/appsscript.json"), "utf8"));
  console.log("wrote refresh-engine/dist/Code.gs and IntegrationTest.gs");
}
