// The sign-in screen.

import { esc, icon } from "../html.mjs";

// ---- Sign-in ----------------------------------------------------------------

const GOOGLE_MARK = '<svg class="g-mark" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>';

export function signIn({ busy, error, candidates, needLink, standalone, drive = false }) {
  const chooser = candidates?.length ? `<div class="chooser"><p>More than one MoneySpace spreadsheet was found. Choose the one to use on this device.</p>
      <ul>${candidates.map((c) => `<li><button type="button" class="btn wide" data-action="choose-sheet" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="meta">${c.ownedByMe ? "Owned by this account" : "Shared with this account"} · edited ${esc(c.modified)}</span></button></li>`).join("")}</ul></div>` : "";
  const link = needLink ? `<form class="link-form" data-submit="sheet-link"><label class="field block"><span>Paste your private MoneySpace link or sheet link once</span><input id="sheet-link" type="url" autocomplete="off" required></label><button class="btn" type="submit">Use this sheet</button><p class="hint">It is remembered on this device only. Google permissions still decide who can read it.</p></form>` : "";
  return `<section class="signin">
    <div class="signin-box">
      <img src="./icons/icon.svg" width="56" height="56" alt="">
      <h1>MoneySpace</h1>
      <p class="signin-lede">${drive ? "Sign in with the Google account that holds your MoneySpace files in Drive." : "Sign in with the Google account that can open your finance sheet."}</p>
      ${error ? `<div class="alert bad" role="alert"><strong>${esc(error.title)}</strong><p>${esc(error.text)}</p></div>` : ""}
      ${chooser}${link}
      ${chooser ? "" : `<button type="button" class="btn primary wide" data-action="signin"${busy ? " disabled" : ""}>${GOOGLE_MARK}<span>${busy ? "Waiting for Google" : "Continue with Google"}</span></button>`}
      <button type="button" class="btn quiet wide" data-action="sample">View with sample data</button>
      ${standalone && !drive ? '<button type="button" class="btn quiet wide" data-action="signin-redirect">Google window not working? Use full-page sign-in</button>' : ""}
      ${drive ? '<button type="button" class="btn quiet wide" data-action="source-sheet">Use the spreadsheet instead</button>' : ""}
      <p class="hint">${drive ? "Access only to the files MoneySpace itself created in Google Drive. No bank passwords are involved." : "Read-only access to Google Sheets. No bank passwords are involved."}</p>
    </div>
  </section>`;
}
