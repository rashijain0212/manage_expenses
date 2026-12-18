// Minimal Firestore and Firebase Auth REST client for the relay. No
// dependencies. Requests carry a Firebase ID token, so every one of them
// is checked by the security rules; nothing here can bypass them.

export class RelayError extends Error {
  constructor(code, message, detail = "") { super(message); this.name = "RelayError"; this.code = code; this.detail = detail; }
}

// JavaScript values to Firestore's typed JSON and back.
export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "object") return { mapValue: { fields: toFields(v) } };
  throw new RelayError("value", `A ${typeof v} cannot be stored.`);
}
export const toFields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toValue(v)]));
export function fromValue(v) {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values ?? []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields ?? {});
  return null;
}
export const fromFields = (f) => Object.fromEntries(Object.entries(f ?? {}).map(([k, v]) => [k, fromValue(v)]));

const HOSTS = { firestore: "https://firestore.googleapis.com", auth: "https://identitytoolkit.googleapis.com" };

// Signs in the automation account and returns its ID token and UID.
export async function signIn({ apiKey, email, password, authHost = HOSTS.auth, fetchImpl = fetch }) {
  const base = authHost.includes("identitytoolkit.googleapis.com") ? authHost : `${authHost}/identitytoolkit.googleapis.com`;
  const response = await fetchImpl(`${base}/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  // The reason is reported; the credentials and the response body are not.
  if (!response.ok) throw new RelayError("auth", `Automation sign-in failed (${response.status}).`);
  const body = await response.json();
  return { token: body.idToken, uid: body.localId };
}

export function client({ project, token, host = HOSTS.firestore, fetchImpl = fetch }) {
  const root = `projects/${project}/databases/(default)/documents`;
  const call = async (method, path, body) => {
    let response;
    try { response = await fetchImpl(`${host}/v1/${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); }
    catch { throw new RelayError("network", "Firestore could not be reached."); }
    if (response.ok) return response.json();
    let status = "";
    try { status = (await response.json())?.error?.status ?? ""; } catch { /* no body */ }
    const code = response.status === 404 ? "not_found" : response.status === 403 ? "denied" : response.status === 409 || status === "ABORTED" || status === "FAILED_PRECONDITION" || status === "ALREADY_EXISTS" ? "conflict" : response.status === 429 || status === "RESOURCE_EXHAUSTED" ? "quota" : response.status >= 500 ? "server" : "rejected";
    throw new RelayError(code, `Firestore answered ${response.status} ${status}.`.trim(), status);
  };
  return {
    name: (path) => `${root}/${path}`,
    // Returns { data, updateTime } or null when the document does not exist.
    async get(path) {
      try { const doc = await call("GET", `${root}/${path}`); return { data: fromFields(doc.fields), updateTime: doc.updateTime }; }
      catch (error) { if (error.code === "not_found") return null; throw error; }
    },
    // All writes succeed together or none do.
    commit: (writes) => call("POST", `${root}:commit`, { writes }),
  };
}
