// Helpers for tests that run against the Firebase emulators. Run with:
//   npx firebase-tools emulators:exec --only auth,firestore --project demo-moneyspace "node --test --test-concurrency=1 tests-firebase/rules.test.mjs tests-firebase/relay.test.mjs"
// "demo-" projects exist only in the emulator. Every value is invented.

import { toFields } from "../relay/firestore.mjs";

export const PROJECT = "demo-moneyspace";
export const FIRESTORE = `http://${process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080"}`;
export const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099"}`;
const DOCS = `${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
// An unsigned token the emulator accepts in place of a real sign-in.
export function token(uid, provider = "google.com", { verified = true, email = `${uid}@example.test` } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, iat: now, exp: now + 3600, auth_time: now, sub: uid, user_id: uid, email, email_verified: verified, firebase: { sign_in_provider: provider, identities: {} } })}.`;
}
// "owner" is the emulator's administrator: it bypasses the rules, as the Firebase console does.
export const ADMIN = "owner";

async function call(method, url, who, body) {
  const response = await fetch(url, { method, headers: { ...(who ? { Authorization: `Bearer ${who}` } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json().catch(() => null) };
}
export const get = (path, who) => call("GET", `${DOCS}/${path}`, who);
export const list = (path, who) => call("GET", `${DOCS}/${path}`, who);
export const put = (path, data, who) => call("PATCH", `${DOCS}/${path}`, who, { fields: toFields(data) });
export const del = (path, who) => call("DELETE", `${DOCS}/${path}`, who);
// A query across every collection with this name, wherever it sits.
export const groupQuery = (collectionId, who) => call("POST", `${DOCS}:runQuery`, who, { structuredQuery: { from: [{ collectionId, allDescendants: true }] } });
export const clear = () => fetch(`${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
