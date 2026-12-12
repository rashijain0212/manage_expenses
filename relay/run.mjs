// Command the GitHub Action runs: applies every batch file in a folder.
//
//   node relay/run.mjs <folder>
//
// Needs FIREBASE_PROJECT, FIREBASE_API_KEY, OWNER_UID, AUTOMATION_EMAIL and
// AUTOMATION_PASSWORD in the environment (GitHub Actions secrets).
// It prints batch names, outcomes and counts only: never an amount, a
// merchant, an account or any other content of a batch.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { client, signIn } from "./firestore.mjs";
import { apply } from "./relay.mjs";

const folder = process.argv[2];
const env = (name) => { const v = process.env[name]; if (!v) { console.error(`Missing ${name}.`); process.exit(2); } return v; };
const project = env("FIREBASE_PROJECT"), uid = env("OWNER_UID");
const hosts = process.env.FIRESTORE_EMULATOR_HOST ? { host: `http://${process.env.FIRESTORE_EMULATOR_HOST}`, authHost: `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}` } : {};
const session = await signIn({ apiKey: env("FIREBASE_API_KEY"), email: env("AUTOMATION_EMAIL"), password: env("AUTOMATION_PASSWORD"), authHost: hosts.authHost });
const db = client({ project, token: session.token, host: hosts.host });

let failed = 0;
// Oldest first, so batches are applied in the order they were written.
for (const file of readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
  let name = file;
  try {
    const batch = JSON.parse(readFileSync(join(folder, file), "utf8"));
    name = String(batch?.batch ?? file).slice(0, 80);
    const result = await apply(batch, { db, uid });
    console.log(`${file}: ${result.status}, ${result.changed} document${result.changed === 1 ? "" : "s"} changed`);
  } catch (error) {
    failed += 1;
    // The code says what kind of failure; the detail may quote content, so it is not printed.
    console.error(`${file}: FAILED (${error.code ?? "error"}) ${error.code === "invalid" ? "validation" : ""}`.trim());
  }
}
process.exit(failed ? 1 : 0);
