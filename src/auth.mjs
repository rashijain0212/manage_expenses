// Google authorization for a browser-only app. The access token lives in
// memory only: it is never written to localStorage, cookies or the URL bar.
// The popup flow (Google Identity Services) is used everywhere. A full-page
// redirect exists only as a fallback the user can choose in an installed app
// if the Google window cannot report back. The redirect needs the app URL
// registered as an authorized redirect URI; the popup does not.

// OAuth client IDs are public identifiers, not secrets.
export const CLIENT_ID = "828978842767-490tv5kfam9qgmodvlan8f27gmog6vdn.apps.googleusercontent.com";
export const SCOPE_SHEETS = "https://www.googleapis.com/auth/spreadsheets.readonly";
export const SCOPE_DRIVE_LOOKUP = "https://www.googleapis.com/auth/drive.metadata.readonly";

// Asked for only when the vault is opened or saved. It reaches the files
// this app created in Drive and nothing else in the account.
export const SCOPE_VAULT = "https://www.googleapis.com/auth/drive.file";

const STATE_KEY = "moneyspace.oauth.state";

export class AuthError extends Error {
  constructor(code, message) { super(message); this.name = "AuthError"; this.code = code; }
}

const MESSAGES = {
  gis_missing: "Google sign-in did not load. Check your connection and reload.",
  popup_blocked: "The sign-in window was blocked. Allow pop-ups for this site and try again.",
  popup_closed: "The sign-in window was closed before it finished.",
  access_denied: "Google sign-in was cancelled or this account is not allowed.",
  missing_scope: "MoneySpace needs permission to read Google Sheets. Sign in again and keep that box ticked.",
  state_mismatch: "The sign-in response could not be verified. Please try again.",
  missing_vault_scope: "The vault needs permission to see and edit the files MoneySpace creates in Drive. Try again and allow it.",
  failed: "Google sign-in failed.",
};

export const authError = (code) => new AuthError(code, MESSAGES[code] ?? MESSAGES.failed);

export function isStandalone(win = globalThis) {
  return !!(win.matchMedia?.("(display-mode: standalone)").matches || win.navigator?.standalone);
}

// Turns a token response into a session, enforcing that Sheets access was granted.
export function toSession(response, now = Date.now()) {
  if (!response || response.error || !response.access_token) {
    throw authError(response?.error === "access_denied" ? "access_denied" : "failed");
  }
  const granted = String(response.scope ?? "").split(/\s+/);
  if (!granted.includes(SCOPE_SHEETS)) throw authError("missing_scope");
  const seconds = Number(response.expires_in) || 3600;
  return {
    token: response.access_token,
    expiresAt: now + Math.max(60, seconds - 60) * 1000,
    canLookup: granted.includes(SCOPE_DRIVE_LOOKUP),
  };
}

export const isExpired = (session, now = Date.now()) => !session || now >= session.expiresAt;

export function signInWithPopup({ lookup = false, prompt = "select_account" } = {}) {
  return new Promise((resolve, reject) => {
    const gis = globalThis.google?.accounts?.oauth2;
    if (!gis) return reject(authError("gis_missing"));
    const client = gis.initTokenClient({
      client_id: CLIENT_ID,
      scope: lookup ? `${SCOPE_SHEETS} ${SCOPE_DRIVE_LOOKUP}` : SCOPE_SHEETS,
      callback: (response) => { try { resolve(toSession(response)); } catch (error) { reject(error); } },
      error_callback: (error) => reject(authError(error?.type === "popup_failed_to_open" ? "popup_blocked" : error?.type === "popup_closed" ? "popup_closed" : "failed")),
    });
    client.requestAccessToken({ prompt });
  });
}

// A short-lived token for the app's own Drive files, kept in memory only.
// It carries the one permission above and none of those granted at sign-in.
// `choose` makes Google show its account list, so Drive can be a different
// account from the one that reads the spreadsheet.
export function requestVaultWrite(now = Date.now(), { choose = false, hint = "" } = {}) {
  return new Promise((resolve, reject) => {
    const gis = globalThis.google?.accounts?.oauth2;
    if (!gis) return reject(authError("gis_missing"));
    const client = gis.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE_VAULT,
      include_granted_scopes: false,
      callback: (response) => {
        if (!response || response.error || !response.access_token) return reject(authError(response?.error === "access_denied" ? "access_denied" : "failed"));
        if (!String(response.scope ?? "").split(/\s+/).includes(SCOPE_VAULT)) return reject(authError("missing_vault_scope"));
        resolve({ token: response.access_token, expiresAt: now + Math.max(60, (Number(response.expires_in) || 3600) - 60) * 1000 });
      },
      error_callback: (error) => reject(authError(error?.type === "popup_failed_to_open" ? "popup_blocked" : error?.type === "popup_closed" ? "popup_closed" : "failed")),
    });
    client.requestAccessToken({ prompt: choose ? "select_account" : "", ...(hint ? { login_hint: hint } : {}) });
  });
}

// Sign-in when the finance data is kept in Drive: the same narrow Drive
// permission, and no access to Google Sheets at all.
export async function signInWithDrive({ choose = true, hint = "" } = {}) {
  return { ...(await requestVaultWrite(Date.now(), { choose, hint })), drive: true, canLookup: false };
}

function randomState() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function redirectUri(loc = location) {
  return loc.origin + loc.pathname.replace(/index\.html$/, "");
}

export function signInWithRedirect({ lookup = false } = {}) {
  const state = randomState();
  sessionStorage.setItem(STATE_KEY, state);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("response_type", "token");
  url.searchParams.set("scope", lookup ? `${SCOPE_SHEETS} ${SCOPE_DRIVE_LOOKUP}` : SCOPE_SHEETS);
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("include_granted_scopes", "false");
  location.assign(url.toString());
}

// Reads a redirect response out of a URL fragment. Returns null when the
// fragment is not an OAuth response. `expectedState` must match exactly.
export function parseRedirect(hash, expectedState, now = Date.now()) {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  if (!params.has("access_token") && !params.has("error")) return null;
  if (!expectedState || params.get("state") !== expectedState) throw authError("state_mismatch");
  return toSession({
    access_token: params.get("access_token"), error: params.get("error"),
    scope: params.get("scope"), expires_in: params.get("expires_in"),
  }, now);
}

// Called once at startup. Strips the token from the address bar immediately.
export function consumeRedirect() {
  const hash = location.hash;
  if (!/access_token=|error=/.test(hash)) return null;
  history.replaceState(null, "", location.pathname + location.search);
  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  return parseRedirect(hash, expected);
}

export function revoke(token) {
  try { globalThis.google?.accounts?.oauth2?.revoke?.(token, () => {}); } catch { /* best effort */ }
}
