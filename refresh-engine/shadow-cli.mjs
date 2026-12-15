// Stage 1 of shadow testing, on the owner's Mac. Reads one or two .xlsx
// downloads and writes a report. It never opens the internet and never
// writes to a spreadsheet: it has no code that could.
//
//   node refresh-engine/shadow-cli.mjs --baseline ~/Downloads/existing.xlsx --out ~/MoneySpace-Shadow
//   node refresh-engine/shadow-cli.mjs --baseline existing.xlsx --candidate engine.xlsx --out ~/MoneySpace-Shadow
//
//   --decisions FILE   reasons the owner has recorded, by difference identifier:
//                      { "<id>": { "class": "...", "reason": "...", "disposition": "..." } }
//                      and, for an item to look at: { "<id>": { "reviewed": true, "note": "..." } }
//   --coverage FILE    the last day each copy is known to reach, per account:
//                      { "baseline": { "<account>": "YYYY-MM-DD" }, "candidate": { ... } }
//   --previous FILE    the report of the comparison before this one
//   --config FILE      the engine's private lists, if "countedIn" is to apply
//   --today YYYY-MM-DD the day to count from (default: today)
//
// The report holds real figures. It is written only to a folder outside any
// git repository, readable by the owner alone. The screen shows counts only.
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { readXlsx } from "./xlsx.mjs";
import { compare, outline } from "./shadow.mjs";

const home = (p) => resolve(String(p).replace(/^~(?=\/|$)/, homedir()));
// A folder is refused if it, or any folder above it, is a git repository.
export function insideRepository(path) {
  let at = existsSync(path) ? realpathSync(path) : resolve(path);
  for (;;) { if (existsSync(join(at, ".git"))) return true; const up = dirname(at); if (up === at) return false; at = up; }
}
export function run({ baseline, candidate, out, decisions, coverage, previous, config, today = new Date().toISOString().slice(0, 10) }) {
  if (!baseline || !out) throw new Error("Give --baseline FILE and --out FOLDER.");
  const folder = home(out);
  if (insideRepository(folder)) throw new Error("The report holds real figures and is not written inside a git repository. Choose a folder outside it.");
  for (const file of [baseline, candidate].filter(Boolean)) if (insideRepository(dirname(home(file)))) throw new Error("Keep the downloaded spreadsheet outside the repository folder.");
  const json = (file) => (file ? JSON.parse(readFileSync(home(file), "utf8")) : undefined);
  const report = compare({
    baseline: readXlsx(readFileSync(home(baseline))), candidate: candidate ? readXlsx(readFileSync(home(candidate))) : null,
    today, config: json(config) ?? {}, decisions: json(decisions) ?? {}, coverage: json(coverage) ?? {}, previous: json(previous) ?? null, hash: (text) => createHash("sha256").update(text).digest("hex"),
  });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `shadow-report-${today}.json`);
  writeFileSync(file, JSON.stringify(report, null, 1), { mode: 0o600 }); chmodSync(file, 0o600);
  return { file, outline: outline(report) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = {}; for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  try { const done = run(args); console.log(JSON.stringify(done.outline, null, 1)); console.log(`Full report (real figures, keep it private): ${done.file}`); }
  catch (e) { console.error(String(e.message)); process.exit(1); }
}
