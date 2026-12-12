// Builds the offline credential vault as one HTML file with its script and
// styles inside it. Run: node credential-vault/build.mjs
// The output is deterministic, so anyone can rebuild it and compare.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const here = new URL("./", import.meta.url);
const read = (name) => readFileSync(new URL(name, here), "utf8");
const hash = (text) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

export function build() {
  const core = read("core.mjs"), app = read("app.mjs"), css = read("app.css");
  const names = [...core.matchAll(/^export (?:async )?(?:function|const|class) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  // Every export in the core declares one name on its own line.
  if ((core.match(/^export /gm) ?? []).length !== names.length) throw new Error("An export in core.mjs is not in the one-name-per-line form.");
  const importLine = 'import * as cv from "./core.mjs";';
  if (!app.includes(importLine)) throw new Error("app.mjs must import the core in exactly one line.");
  if (/^\s*import\s/m.test(core) || (app.match(/^\s*import\s/gm) ?? []).length !== 1) throw new Error("Only the one import of the core is allowed.");
  const script = `"use strict";\nconst cv = (() => {\n${core.replace(/^export /gm, "")}\nreturn { ${names.join(", ")} };\n})();\n(() => {\n${app.replace(importLine, "")}\n})();\n`;
  if (script.includes("</script") || css.includes("</style")) throw new Error("A closing tag inside the script or styles would break the page.");
  const policy = `default-src 'none'; script-src ${hash(script)}; style-src ${hash(css)}; connect-src 'none'; img-src 'none'; font-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'`;
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>MoneySpace credential vault</title>\n<style>${css}</style>\n</head>\n<body>\n<main id="app"></main>\n<noscript>This page needs JavaScript. It runs only on this computer.</noscript>\n<script>${script}</script>\n</body>\n</html>\n`;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  writeFileSync(new URL("MoneySpace-Credential-Vault.html", here), build());
  console.log("Built credential-vault/MoneySpace-Credential-Vault.html");
}
