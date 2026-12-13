# Vault expansion: threat model, options and proposal

Status: the owner's decisions are recorded in section 5. The reference Vault (section 6) is being built on branch `feature/vault-expansion`. The credential vault (section 8) and the importer (section 9) are designed here and not built yet. Nothing here is deployed, and the credential vault is not to be deployed before an independent security review.

## 1. What the Vault is today

- One encrypted file in the owner's Google Drive, reached with the `drive.file` permission only.
- AES-256-GCM, key derived from a passphrase with PBKDF2-SHA-256 at 600,000 iterations, 14-character minimum. The passphrase is never stored; the key and the decrypted items live in memory only.
- Locks on inactivity, on sign-out, when the page is hidden for long enough, and on page unload. Revealed values re-mask; a copied value is cleared from the clipboard on a timer where the browser allows it.
- Holds: bank account number, routing number, card number, virtual card number, expiry, notes. It deliberately has no field for a security code, PIN, password or recovery code.
- Encrypted backup and verified restore exist.

## 2. What is being asked for

Three different kinds of information, with very different consequences if exposed:

| Tier | Examples | What an attacker can do with it alone |
| --- | --- | --- |
| A. Reference details | Account and card numbers, routing, IFSC, MICR, SWIFT, IBAN, branch, customer ID, registered email and phone, UPI ID, login URL, username, support contacts, notes | Little on its own. Useful for phishing and social engineering |
| B. Sign-in secrets | Net-banking password, IPIN, transaction password, telephone-banking credentials, card security code | Sign in or pay online, usually still needing a one-time code |
| C. Authorising secrets | ATM/card PIN, MPIN, UPI PIN, security answers, recovery codes | Move money, or take over an account and reset everything else. Recovery codes and security answers defeat the second factor |

One-time codes are out of scope: they expire, and reading authentication messages is not something this application will ever do.

## 3. Threat model

Who and what the design must hold against, and whether it does.

| # | Threat | Today's Vault | Effect of adding tiers B and C |
| --- | --- | --- | --- |
| 1 | Someone reads the Drive file (Google breach, shared link by mistake, another app with Drive access) | Holds. They get ciphertext; the passphrase strength is the only barrier, so offline guessing is possible against a weak one | Same barrier, far higher stakes. A synced file can be attacked offline for ever |
| 2 | **Changed application code.** The site is served from a public repository on GitHub Pages. Whoever can push to `main` (a stolen GitHub session or token, a compromised automation, a mistaken merge) can ship code that reads everything the moment the Vault is unlocked | **Does not hold, and cannot by encryption alone.** The strict content policy limits where data can be sent, but code running in the page sees every decrypted value | This is the decisive risk. With tier C in the Vault, one bad deploy exposes PINs and recovery codes for every bank at once |
| 3 | Stale or poisoned cached code (service worker) | Cache name is versioned; a new deploy replaces it | Unchanged, but a bad version would persist offline until replaced |
| 4 | Malicious browser extension, or malware on the device | Does not hold while unlocked. No web application can | Unchanged; more to lose |
| 5 | Someone picks up an unlocked phone or laptop | Auto-lock, re-masking, lock on background | A second, separate unlock for tier B/C limits this |
| 6 | Shoulder surfing, screenshots, screen recording, screen sharing | Values masked until revealed | Unchanged |
| 7 | Clipboard: other apps, clipboard history, universal clipboard between devices | Best-effort clearing, stated in the interface | Worse for passwords: clipboard managers and cross-device clipboard keep copies the application cannot clear |
| 8 | Forgotten passphrase | Data is unrecoverable by design | If the Vault becomes the only copy of a credential, forgetting the passphrase locks the owner out of the bank too |
| 9 | Two devices editing at once | Refused with a conflict message; nothing is merged silently | Unchanged |
| 10 | Assistants and automation (the daily refresh, the research automation, any coding assistant) | None of them is given the passphrase, and the refresh never touches the Vault file | Unchanged, but see threat 2: anything with write access to the repository is, in effect, inside the trust boundary of the Vault's code |

Two facts follow from threat 2 and should be stated plainly:

- Encryption at rest protects the stored file. It does not protect an unlocked Vault from the code that displays it.
- The repository now receives commits from more than one automated author. Each one that can reach `main` is a way to change the Vault's code. Protecting `main` (no direct pushes, a review before merge, two-factor sign-in on the GitHub account, no long-lived tokens) matters more for tier B/C than any change to the cipher.

Bank terms are a separate, non-technical risk: several banks state that customers must not record passwords or PINs electronically, and may refuse liability for a loss if they were. That applies to any storage, including this one.

## 4. Options for tiers B and C

| Option | How | Holds against 1 | Holds against 2 | Cost |
| --- | --- | --- | --- | --- |
| 1. Same Drive file, more fields | Add fields to the existing record | Passphrase only | No | Simplest. One passphrase opens everything. Not recommended |
| 2. Second section in Drive, second passphrase | Separate ciphertext, separate key, separate unlock and shorter timer | Second passphrase | No | Syncs between devices. Still offline-attackable, still exposed to changed code when opened |
| 3. Device-local section | Ciphertext kept only in this browser's own storage (IndexedDB), second passphrase, never sent to Drive | Yes: there is no cloud copy | No | No sync. Safari can clear a site's storage after weeks without use, and clearing website data deletes it. Needs an encrypted backup file the owner keeps. Each device is set up by hand |
| 4. Separate isolated Vault application | A second, tiny static site on its own origin with no sign-in, no network access at all after load, and a frozen, reviewed release that is rarely changed | Yes, if local-only | Much better: a small audited codebase that almost never deploys, and a content policy that forbids every network request | A second thing to maintain. Still a browser application without code signing |
| 5. Dedicated password manager for B and C | The phone's built-in password manager, or another established one, holds passwords and PINs. MoneySpace holds tier A and, per record, a note of where the secret is kept | Yes | Yes: MoneySpace's code never sees the secret | No building. One more place to look, but it autofills on the bank's real site and refuses to on a fake one, which MoneySpace cannot do |

## 5. Decisions made by the owner (2026-12-12)

1. US and Indian institutions are both in scope for the Vault. (The finance pages stay US-only.)
2. Records carry an owner, so the owner's and the household's records are told apart.
3. The complete reference-details Vault is built, encrypted, synced through Google Drive.
4. Passwords, IPINs, card security codes, card PINs, MPINs, security answers and recovery codes are supported in a **separately protected, device-local** credential vault. They are never sent to Google Sheets or Drive.
5. One-time codes are never stored.
6. The Vault expansion is an approved exception to the feature freeze.
7. `main` is to be protected on GitHub (steps in section 10).
8. The credential vault is not deployed until its security implementation has been independently reviewed.

These replace the earlier rules "Do not store PINs, OTPs, bank passwords or recovery codes" and "Avoid storing CVVs alongside card numbers" for the credential vault only. The Drive-synced Vault still refuses them.

## 6. The reference Vault (Drive-synced) as built

- A record has a kind (bank account, payment card, online banking sign-in reference, investment account, loan, insurance, other), an institution, a country (US or India), an owner, a name, a set of details from a fixed catalogue, and any number of added fields (text, number, date, web address, notes).
- The form shows the details that fit the kind and the country (US routing numbers, or IFSC, MICR and UPI ID), in sections that open one at a time. A detail already stored is always shown, whatever the form offers.
- Reading is lossless: every stored record and detail is kept, including ones this version does not know.
- Saving is strict: values are stored exactly as typed (leading zeros and spaces kept); a value that does not fit is refused by name, never shortened; a detail or added field whose name means a sign-in secret (password, PIN, CVV, one-time code, recovery code, security answer) is refused and pointed to the credential vault.
- Search covers institution, name, kind, owner and country. It never reads a stored value.
- Confidential values are dots until revealed, in the list and in the form. A sign-in website is only made into a link when it is a plain `https://` address.
- Version: a vault stays at format version 1 while every record fits what the previous release could read. The first record that does not moves it to version 2, which the previous release refuses to open or replace, so a rollback or a stale cached copy cannot silently drop details. A backup made before that still restores.
- A record added by hand is stored only in the Vault file. It is not read by any finance page.

## 7. Engineering rules for the expansion (all parts)

- Nothing decrypted goes to `localStorage`, `sessionStorage`, a service-worker cache, a URL, a log, or an error report. Drafts live in memory, are blanked on lock, and their fields are emptied in the page.
- No third-party script, remote image, font or request on any vault page.
- Export is the encrypted backup only. No plain CSV, JSON or spreadsheet export.
- Tests use invented values only.
- No claim of PCI compliance, certification or guaranteed protection is made.

## 8. The credential vault: evaluation and design (not built)

### Where it can live

| Option | Isolation from MoneySpace's regularly updated code | Works on iPhone | Verdict |
| --- | --- | --- | --- |
| A. A section of the MoneySpace page | None: same page, same code | Yes | Rejected |
| B. A separate page in the same repository | Weak: same repository and deploy, and MoneySpace's service worker controls it | Yes | Rejected |
| C. A separate small repository on the same GitHub Pages host | Its code changes only when that repository changes; automations that push to MoneySpace have no reason to hold access to it; outside MoneySpace's service worker. **But every project site of one GitHub user shares one browser origin**, so MoneySpace's code could still read the stored ciphertext (not the secrets), delete it, or imitate the unlock screen | Yes | Recommended now |
| D. The same application on its own origin (own domain, or a host under a second account) | Real origin isolation: MoneySpace's code cannot touch its storage at all | Yes | Best; needs a domain or another account, so it needs the owner's approval |
| E. One self-contained file kept on the device and opened from disk | Strongest against remote change: the file never updates itself | Desktop only. iOS does not run a local HTML file with scripts | Offered later as an offline copy for the Mac |

Limits that no option removes: a web application has no code signing; whoever can change the credential vault's own repository can change its code; malware or a hostile extension on the device sees an unlocked vault. Option C narrows who can change the code and how often it changes. It does not make it impossible.

### Design

- **Self-contained.** Its own page, script and stylesheet; no import from MoneySpace; no Google sign-in; no network request at all after its own files load. Content policy: `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`.
- **Storage.** Ciphertext only, in the browser's own database (IndexedDB) on that device. Never Drive, never Sheets, never `localStorage`. The page asks the browser to keep the storage (`navigator.storage.persist()`), and says plainly that clearing website data, or Safari's clean-up of sites not used for weeks, deletes it.
- **Encryption.** Its own passphrase, separate from the Vault's and from the Google account. AES-256-GCM; PBKDF2-SHA-256 at 1,000,000 rounds; 16-character minimum; the same padding, header binding and tamper checks as the Vault. The passphrase is never stored. A stored secret equal to the passphrase is refused.
- **Locking.** Locks after 2 minutes without use, at once when the page is hidden, on unload, and by button. A revealed value hides after 20 seconds. Copy is offered per value with a standing notice that the clipboard, clipboard history and cross-device clipboard keep copies the page cannot clear.
- **Records.** Linked to a reference record by institution and name (not by a shared file). Secret kinds: password, IPIN, transaction password, telephone-banking credential, card security code, card PIN, MPIN, UPI PIN, security question and answer pairs, recovery codes, and added secret fields. Values are stored exactly as typed. One-time codes have no field.
- **Warnings.** At the point of entry for each kind: the bank's terms may forbid recording it and may affect liability; a PIN or recovery code can authorise money movement or account takeover on its own.
- **Backup.** An encrypted file the owner saves and keeps outside the browser; restore opens it with its passphrase, shows what it holds by name and count, and replaces nothing without a confirmation. Because this vault is not synced, the backup is the only way back from a lost or reset device.
- **No search over secrets, no plain export, no analytics, no logging.**

### What is needed before it is built and used

- Owner: approve creating a second public repository for it (option C), or choose option D.
- Independent security review of the design and the code before any real secret is entered.

## 9. Import archive (first design; superseded by section 11 for the format and the place it runs)

The importer runs on the device: it decrypts in memory, shows a preview, and writes nothing until the owner confirms.

**Format MoneySpace will read** (so an archive can be prepared for it; only the format and invented test data are needed for development, never the real archive or its passphrase):

```json
{ "archive": "moneyspace-archive", "v": 1, "kdf": "PBKDF2-HMAC-SHA256", "iterations": 600000,
  "salt": "<base64, 16 bytes>", "cipher": "AES-256-GCM", "nonce": "<base64, 12 bytes>", "body": "<base64 ciphertext with tag>" }
```

The key is PBKDF2-SHA-256 over the passphrase (UTF-8, NFC) with the salt and iteration count given, 256 bits. The plaintext is UTF-8 JSON:

```json
{ "records": [ {
    "institution": "Meridian Bank", "country": "IN", "owner": "Me", "kind": "bank", "label": "Everyday savings",
    "reference": { "holder": "Sample User", "bankAccount": "000012345678", "ifsc": "MERI0000123" },
    "custom": [ { "label": "Locker number", "type": "text", "value": "B-012" } ],
    "secrets": [ { "kind": "password", "label": "Net banking password", "value": "invented-Value 1" } ]
} ] }
```

`kind` and the `reference` keys are those of the Vault's catalogue (`src/vaultrecords.mjs`). All values are strings. Anything in another shape (a password-protected zip, a document, a different cipher) cannot be opened in the browser without extra software and would have to be re-saved in this format.

**Workflow.**
1. Choose the file and type its passphrase. Decryption happens in memory; a wrong passphrase or an altered file is refused.
2. Preview: each record by institution, kind, name, owner and country, with the number of reference details and the number of secrets. Values stay hidden unless revealed one at a time.
3. Reference details and secrets are separated: reference details are offered to the Drive-synced Vault; secrets are offered only to the credential vault on this device. Without a credential vault, secrets are listed as not imported and nothing of them is kept.
4. Duplicates: a record matching a stored one (same institution, kind and account or card number, or same institution, kind and name) is marked. For each, the choice is skip, keep both, or replace, and replace shows what changes. Nothing is overwritten without that choice.
5. Every record is checked with the same rules as a hand-made one. A record that would be refused is shown with the reason and left out; unknown fields are listed, not dropped silently.
6. Save in one step (all chosen records or none), read back and compare with what was previewed, then report counts.

**Bulk text and card scanning.** Pasted text ("label: value" lines) is parsed on the device into the same preview. No text is sent to any service. The browser offers no built-in text recognition on iPhone, and bundling a recognition engine would add megabytes of third-party code to a vault page; instead the phone's own Live Text (camera or photo, then Copy) puts the card's text on the clipboard, and the paste importer takes it from there.

## 10. Protecting `main` on GitHub (owner's steps)

Only the repository owner can change these settings.

1. Repository → Settings → Rules → Rulesets → New branch ruleset. Name it `protect main`, Enforcement status Active, Target branches: Include default branch.
2. Tick: Restrict deletions; Block force pushes; Require a pull request before merging (required approvals 0, since there is one owner); Require linear history.
3. Leave the Bypass list empty, so the rule applies to the owner and to every app and token.
4. Save. From then on a release is a pull request into `main` that the owner merges; nothing can push to `main` directly. GitHub Pages keeps deploying from `main` as before.
5. Account: GitHub → Settings → Password and authentication: two-factor sign-in on, preferably with a passkey or security key.
6. GitHub → Settings → Applications: review Authorized OAuth Apps and Installed GitHub Apps. Remove what is not used. For each assistant or automation that needs this repository, limit it to this repository and, where the app allows, to pull requests rather than direct pushes.
7. GitHub → Settings → Developer settings → Personal access tokens: delete tokens that are not needed; prefer fine-grained tokens with an expiry.

## 11. Built so far: the offline credential vault and the importer (2026-12-12)

Folder `credential-vault/`. It imports nothing from MoneySpace and MoneySpace's offline cache does not include it.

- `core.mjs`: the logic, with no access to a page, a network or storage. `app.mjs` and `app.css`: the screens. `build.mjs` joins them into one file, `MoneySpace-Credential-Vault.html`, whose content policy allows only its own script and styles (by hash) and no connection of any kind. A test rebuilds the file and requires it to be identical, so anyone can check that the file matches the sources.
- The page is opened from disk on the Mac. Served from a website it refuses to open a vault.
- The vault is an encrypted file the owner saves and keeps (format `moneyspace-credential-vault`, AES-256-GCM, PBKDF2-SHA-256 at 1,000,000 rounds, 16-character minimum passphrase, header bound to the ciphertext, padded to 4096 bytes, read back and compared before it is handed over). Nothing is kept in browser storage.
- Locks after two minutes without use and when the window is hidden. Unsaved work is held encrypted in the page across a lock, so a lock never loses an edit. A revealed value hides after 20 seconds. A field holding the vault's own passphrase blocks saving.
- **Archive import.** Reads the archive format as verified (`moneyspace-private-archive` version 1: header values joined by `|` as additional authenticated data, four-byte length, JSON, zero padding; passphrase as typed, not normalised). The archive is opened only in this page.
  - Every field of every record is kept under its original name with its exact value. Anything found where the format does not expect it is kept and listed.
  - Each field gets a class. *Reference*: its name is on an explicit list and its value fits the Vault. *Secret*: its name means a sign-in secret; it can never be marked reference, in the form or in a stored file. *Not classified*: everything else, free-text notes included; it stays until the owner marks it.
  - Preview by record with counts and states (new, already here, differs). A record that differs is never replaced unless the owner chooses replace; the default keeps the stored one; "keep both" adds it under a new identifier. Importing the same archive again changes nothing.
  - Two separately encrypted outputs: the credential vault file (everything), and a reference file (format `moneyspace-reference-bundle`, its own passphrase, which may not equal the vault's) holding only reference fields in the Vault's record shape, with the archive's record identifiers.
- **Paste.** "name: value" lines are read in the page into a new record with the same classes. A line without a separator is set aside, not guessed.
- Tested with the synthetic archive only: 15 unit tests on the core, and 30 checks driving the built file from disk in headless Chrome (wrong passphrases, preview shows no value, exact values with spaces and leading zeros after save, reference file holds only reference values, lock and unlock, second import adds nothing, no browser storage used, no network request made and a deliberate one blocked).
- **Not built:** reading the reference file into the MoneySpace Vault; automatic lock was not exercised by a test (hidden-window and idle timers); not tried in Safari; not reviewed independently.

## 12. Cross-device synchronisation: review before implementation (nothing here is built)

The owner now requires that credentials, like reference details, reach both the Mac and the iPhone after one import, with a separate key and unlock, client-side encryption, conflict detection, genuine origin isolation, and no cost. This revises decision 4 of section 5 ("never sync these secrets to Drive"): ciphertext of the credential vault would be stored in Drive.

### What can and cannot be had

| Requirement | Can it be met at no cost, with no new account? |
| --- | --- |
| Separate vaults, keys and passphrases | Yes. Already separate formats and passphrases. |
| Encrypted before anything leaves the device | Yes. Same method as the reference Vault. |
| No plaintext in Drive, Sheets or GitHub | Yes. |
| Google sign-in alone reveals nothing | Yes: Drive holds ciphertext; the passphrase is never stored. The passphrase becomes the only barrier if the Google account is taken over, so it must be long. |
| Sync after each edit, conflict detection | Yes. The reference Vault already saves on edit and refuses to overwrite a newer copy; the same store logic applies. |
| Restore without duplicates | Yes. Record identifiers are kept; an unchanged record is skipped. |
| Genuine origin isolation | Yes, by one route: a **free GitHub organisation** owned by the same GitHub account. Its Pages site is served from its own host name, which browsers treat as a separate site from the personal one, so MoneySpace's code cannot read that page's memory or storage. No new account and no cost; the repository must be public (it holds code only). A custom domain costs money; another free host (Cloudflare Pages, Netlify) means a new account. |
| Independent review before real use | Process, not code. Still required. |

### Limits that remain whatever is built

1. **Code delivery.** A web page has no signature. Whoever can change the credential vault's repository, or GitHub itself, can serve code that copies secrets at the next unlock. Isolation narrows this to one small, rarely changed, protected repository that no automation can push to. It does not remove it. An established password manager does not have this weakness: its applications are signed and reviewed by the platform.
2. **Drive access is per application, not per page.** Both pages would sign in with the same Google application, so MoneySpace's code, if hostile, could download the credential ciphertext (useless without the passphrase), overwrite it or delete it. Mitigations: revision checks, Drive's kept revisions, and the encrypted backup file. Full separation needs a second Google Cloud project (free, same Google account), which the owner has so far ruled out.
3. **Offline guessing.** A copy of the ciphertext can be attacked for as long as the attacker likes. The browser's built-in key derivation (PBKDF2) is weaker against this than what password managers use (Argon2), and adding Argon2 means shipping third-party code in the vault page.
4. **One author, no audit.** This would be new security software written without a professional audit. The independent review asked for reduces that risk; it is not a certification.
5. **Card security codes and PINs.** A card number in one vault and its security code in the other, both in the same Drive, are protected only by the two passphrases.

### Options

**A. Use an established password manager for the secrets; MoneySpace keeps everything else.**
Passwords, IPINs, PINs, security codes, answers and recovery codes go into a password manager that already syncs between the Mac and the iPhone. Apple's Passwords needs no new account and no payment, is end-to-end encrypted, unlocks by Face ID or Touch ID, and fills sign-in forms. MoneySpace's Vault (Drive-synced) keeps institutions, account and card numbers, routing codes, usernames, customer IDs, added fields and organisation, and each record can note that its secrets are in the password manager.
- For: removes limits 1 to 4. Least to build, least to review.
- Against: two places instead of one. Passwords has no fields named "PIN" or "security code"; those go in a record's notes. The one-time import needs a plain file handed from the offline importer to the password manager on the Mac and then deleted, which the current rule ("never export credentials as plaintext") forbids unless the owner allows that single local step. Another manager with richer fields and encrypted import (for example Bitwarden) would need a new account.

**B. Build the synced credential vault on its own origin.**
The credential vault becomes a small installable page in a repository under a free GitHub organisation, storing one ciphertext file in Drive with its own passphrase, the reference Vault's conflict handling, and the importer already built. The offline file stays as the Mac's fallback and for opening backups.
- For: one inventory, one import, both devices, everything in the owner's design.
- Against: limits 1 to 5 stay and must be accepted in writing; it needs the organisation, an added authorised origin on the Google sign-in, branch protection on the new repository, and the independent review before any real secret.

**C. Split by risk.** Passwords and IPINs in option B; card security codes and PINs only in the offline Mac vault or a password manager until the review is done. This matches the owner's table ("subject to security review").

### Recommendation

For the secrets alone, option A is the safer choice, because limit 1 cannot be engineered away in a web page. If one inventory inside MoneySpace matters more than that, option B on an organisation's origin is the strongest design available at no cost, and option C is the cautious way to start it. Nothing in this section is built until the owner chooses.

### What the owner would need to do for option B

1. Create a free GitHub organisation from the existing account and an empty public repository in it. (Creating it is the owner's step.)
2. Protect that repository's `main` as in section 10, and give no automation or assistant push access to it.
3. In the Google Cloud console, add the new site's address to the existing sign-in client's authorised JavaScript origins.
4. Arrange the independent security review.

## 13. Decision and review round of 2026-12-12 (evening)

**Owner's decision.** Option C first, option B as the possible final design after the security review. A free GitHub organisation under the existing account hosts the credential vault on its own origin. Transaction-authorising PINs and recovery codes stay out of any cloud-synced vault until the review is complete. v34 ships on its own; v35 is the reference Vault and import; v36 is the cross-device credential vault.

### Review findings against commit `eaf32a7`, and what was done

| Finding | What was wrong | Fix | How it is tested |
| --- | --- | --- | --- |
| A step finishing after a lock could restore decrypted state | Unlock, import, save and reference steps wrote their result into the page whenever they finished | Every lock and every hidden-window event starts a new epoch. A step returns a function that applies its result; it is called only if the epoch is unchanged. Every change to an open vault goes through one function that refuses when no vault is open | Browser: window hidden during an import, an unlock and a save; each ends locked with nothing restored |
| Unlock while the window becomes hidden | The unlock result was still applied | Hidden cancels any step in flight, open vault or not | Browser: hidden during unlock; the vault stays closed and says so |
| Lock called twice or at once | Two overlapping locks could interleave | Lock empties the page's state first, then encrypts unsaved work from a private copy; a second call during that time only advances the epoch | Browser: Lock pressed and window hidden twice in the same instant; ends locked once, work kept once |
| Idle time after sleep | A timer alone does not fire on time after sleep | Idle is measured on the clock; checked every five seconds, on focus, on becoming visible and before any action | Browser: clock moved two minutes; locks with no timer, and the next click locks instead of acting |
| One-time codes could be imported | They were classed as secrets and kept | Names that mean a one-time code are left out on import, on paste, when typed as a field name and when a file is read; each one left out is named in the preview | Unit and browser |
| Runs on localhost | The page accepted local web addresses | It runs only when opened from disk; any web address is refused | Browser: served from a local web server, it refuses |
| Download claimed as saved | The page said the file was saved | Where the browser lets the page write the file, it is read back and compared. Otherwise the page says the file was handed to the browser, marks the vault "Not confirmed on disk", and asks for the saved file to compare | Browser: wrong file does not confirm; right file does |
| Hostile field names | A field called `constructor` or `__proto__` could be mistaken for a listed name | The lists have no prototype; fields are checked as own properties | Unit: 21 hostile or odd names; only plain spellings of listed names become reference |
| Interrupted import | (checked) | Import builds a new vault and never changes the one passed in | Unit: a failing import leaves the vault identical |
| MoneySpace could not read the reference file | Not built | Built: section below | Unit and browser |

### Reference-file import in MoneySpace (built)

`src/vaultimport.mjs`, with the form under "Backup and passphrase" in an open Vault.

1. Choose the file and type its passphrase. It is decrypted in memory. A credential vault file or an archive is refused by its label without being opened.
2. Preview by name: institution, record name, kind and a count of details. No value from the file is drawn.
3. Each record is one of: new; already stored and identical (skipped); stored with other details (keep stored by default, or keep both, or replace); looks like a stored record under another identifier, by institution and account or card number (skipped by default, or add anyway); cannot be stored (left out, with the reason).
4. Import saves the chosen records in one step, all or none, through the Vault's normal encrypted save, which syncs through Drive and refuses to overwrite a newer copy from another device.
5. The Vault is then read back: every imported record must equal what was previewed, and every other stored record must be as it was.
6. Locking, or any save elsewhere, drops an opened preview.

So the one-import path for reference details is: archive, opened once in the offline page on the Mac; reference file; MoneySpace on the Mac; Drive; iPhone after unlock.

### Release plan

| Release | Contents | State |
| --- | --- | --- |
| v34 | Card-network corrections, navigation | **Deployed 2026-12-12** on the owner's approval: `main` = `d9d77a6`, cache `moneyspace-shell-v34`. Every served file compared with `main`: identical |
| v35 | Reference Vault v2, page audit, reference-file import | Branch `feature/vault-expansion`. Automated tests pass. Real-device tests not done |
| v36 | Cross-device credential vault on its own origin | Not built. Needs the organisation, the Google decision below and the security review |

The offline credential vault is not a deployed thing: it is a file. It must not hold real credentials before the review either.

### Google Drive isolation: a separate Google Cloud project

Origin isolation separates the pages. It does not separate their Drive access. The `drive.file` permission is granted per Google Cloud project: every sign-in client in one project can reach every file that project's application created. A second client in the same project therefore changes nothing.

A **separate Google Cloud project** for the credential vault, with its own sign-in client limited to the new origin, means MoneySpace's token cannot list, read, overwrite or delete the credential vault's file, and the reverse. It is free: no billing account is needed for the Drive interface or for sign-in. It needs no new Google account. Costs: a second consent screen to keep in testing mode with the owner as its only test user, and one more project to look after. The owner earlier ruled out duplicate projects in another context, so this needs an explicit yes. Recommendation: use a separate project. The per-project behaviour should be confirmed with a synthetic file before it is relied on.

### Creating the organisation and protecting both repositories (owner's steps)

Only the owner can do these. Nothing here costs money.

**The organisation**
1. GitHub, signed in to the existing account: top-right `+` → New organization → **Free**.
2. Name: something that does not identify you (the name becomes the site's address). Contact email: yours. "This organization belongs to": **My personal account**. Skip adding members.
3. Organisation → Settings → Authentication security: require two-factor authentication.
4. Organisation → Settings → Member privileges: Base permissions **No permission**.
5. Organisation → Settings → Third-party Access → OAuth application policy: **Restricted**. Approve nothing.
6. Organisation → Settings → GitHub Apps: install none. In particular, do not install any assistant's GitHub app on this organisation.
7. Organisation → Settings → Actions → General: **Disable Actions** for the organisation.

**The repository**
8. New repository in the organisation, **Public**, with a README. A public repository is what the free plan serves; it holds code only.
9. Repository → Settings → Pages → Source: Deploy from a branch, `main`, `/ (root)`. The address will be `https://<organisation>.github.io/<repository>/`.
10. Repository → Settings → Rules → Rulesets → New branch ruleset: Active; target the default branch; Restrict deletions; Block force pushes; Require a pull request before merging; Require linear history; Bypass list empty.
11. Repository → Settings → Collaborators and teams: nobody but you.

**The MoneySpace repository**
12. The same ruleset as step 10 (section 10 has the detail). It is still unprotected.
13. Account → Settings → Applications: review which apps and tokens can write to it.

**Google (only if the separate project is approved)**
14. Google Cloud console → new project → enable the Google Drive API → OAuth consent screen: External, Testing, yourself as the only test user, scope `drive.file` only → Credentials → OAuth client ID, Web application, Authorised JavaScript origin `https://<organisation>.github.io`.
15. Send the client ID (it is not a secret) for the vault's configuration. Never send a client secret; none is used.

### Acceptance tests

Synthetic records only. "Automated" means run by a script in headless Chrome on this Mac; it is not a device test.

| Test | State |
| --- | --- |
| Wrong passphrase, altered file, wrong kind of file | Automated, pass (offline vault and MoneySpace import) |
| Corrupted backup | Automated, pass (existing Vault suite) |
| Repeated imports without duplicate records | Automated, pass (both sides) |
| Existing Vault records preserved by an import | Automated, pass (read back and compared) |
| Existing Vault migration (version 1 to 2) | Unit tests pass; not done with a real stored vault |
| Recovery from an encrypted backup | Automated, pass (existing Vault suite, mocked Drive) |
| Hidden window during every asynchronous step | Automated for the offline vault: import, unlock, save. Not yet for the reference export and the save confirmation |
| Concurrent edits and conflict detection (reference Vault) | Automated with a mocked Drive, pass. Not done on two real devices |
| Safari on Mac | Not done |
| Safari on iPhone | Not done |
| Installed iPhone app | Not done |
| Unlock on both devices | Not done |
| Import once on the Mac, read on the iPhone | Not done; needs v35 deployed or a test deployment |
| Edit on one device, verify on the other | Not done |
| Credential sync between devices | Nothing to test: not built |

## 14. Second review round (commit `a516a53`) and the owner's decisions of 2026-12-12 (night)

**Decisions.** v34 is approved and deployed. The reference Vault and the cross-device credential vault stay on separate release tracks. A separate free GitHub organisation and a separate free Google Cloud project are approved for the credential vault, on the existing accounts, with no billing. Isolation is not to be claimed until the demonstrations below pass with synthetic files. IFSC, MICR, SWIFT and routing numbers are all masked until revealed. Cache versions only ever go up. After this work the feature scope is frozen: maintenance, security fixes and the automated refresh.

### Findings and what was done

| Finding | What was done | Where it is tested |
| --- | --- | --- |
| Save confirmation hashed the ciphertext body only, shortened | The file mark is now the full SHA-256 of every byte of the file, header included | Unit: a changed header or one added byte gives another mark. Browser: the confirmed mark equals the SHA-256 of the saved file |
| A reference file could be handed over after a lock | The download happens only in the step's final stage, which runs only if no lock or hidden event came since the step began | Browser: window hidden during the export; no file is handed over |
| A pending save could write after a lock | The save asks whether it is still current before the save dialog, after it, and again before the first byte is written; the download path is in the final stage too | Browser: window hidden while the save dialog is open; nothing is written. Hidden during a plain save; no file is handed over |
| Import verification left out metadata | After an import MoneySpace compares each saved record whole (identifier, linked account, owner, favourite, kind, country, every detail, every added field and its identifier), checks that no identifier is stored twice, that the count is as expected, and that every other record is unchanged including its save time | Unit |
| Replacing a stored record | Keeps the stored favourite mark and, when the file names none, the stored linked account | Unit |
| Duplicate detection compared numbers literally | Account, card, virtual card, loan, policy and demat numbers are compared with spaces, hyphens and dots ignored. Leading zeros still count. Stored values are never rewritten | Unit |
| A generated identifier could collide | An identifier made for a copy kept alongside, or for an archive record with a repeated or missing identifier, is checked against the stored records and against every other incoming record | Unit, both orders |
| Hostile field names, both programs | Offline importer: covered in the first round. MoneySpace: the catalogue of known details has no prototype, so `constructor` and the like are plain unknown names (stored as typed, masked); a detail named `__proto__` is refused aloud, because it would otherwise vanish on assignment; secret-like names are refused as before | Unit |
| Interrupted operations not yet tested | Added: hidden during reference export, during the save dialog, during save confirmation | Browser |

One-time-code exclusion, the lock generation guard and the clock-based idle lock are unchanged from the first round.

### Results (synthetic data only; run by Claude, not independently repeated)

- Unit tests: 333 pass, 0 fail.
- Offline credential vault, from disk, headless Chrome: 49 ok, 0 fail.
- Reference import in MoneySpace sample mode, 390 px, headless Chrome: 17 ok, 0 fail.
- MoneySpace suites, headless Chrome: main 22, drive 60, data 49, flag 4, ux 50, guide 17; 0 fail.
- Not done: Safari on Mac, Safari on iPhone, the installed iPhone app, two real devices, the reference import against real Drive, a real stored Vault upgraded from the earlier release, an independent security review of the fixes.

### What must be shown before isolation is claimed (v36)

Each with synthetic files, after the organisation and the Google project exist:

1. From the MoneySpace origin, the credential vault's browser storage (IndexedDB, Cache Storage, localStorage, service worker) cannot be listed or read.
2. With MoneySpace's own Google token: a read, an overwrite and a delete of the credential vault's Drive file, by its file ID, each fail.
3. The same encrypted vault unlocks in Safari on the Mac and on the iPhone.
4. An edit on one device appears on the other and no record is lost.
5. Two edits made at once are detected; neither silently replaces the other.
6. The request that leaves the device carries ciphertext only (inspected in the browser's network view).

Until all six pass, the documents and the app say "separate address", not "isolated".

## 15. Validation phase (2026-12-13): scope frozen, test copy, rollback, conflict limits

The reference Vault's feature scope is frozen. From here: validation, security fixes and documentation only.

### One-time setup: where it stands

| Step | State |
| --- | --- |
| Protect the MoneySpace repository | **Done.** Ruleset "Protect main" is active on the default branch: no deletion, no force push, linear history, changes only by pull request, empty bypass list. A deploy is now a pull request that the owner merges |
| Free GitHub organisation | Form opened and the name typed. GitHub's own account-verification puzzle, the contact email and the terms box are the owner's to complete |
| Credential vault repository | Waits for the organisation |
| Separate Google Cloud project | **Created**, with no billing account, in the same Google account as the MoneySpace project. Google Drive API enabled. The sign-in consent screen and the client ID are not made yet: they need the owner's email, the owner's agreement to Google's data policy, and the organisation's address |

### Test copy for real devices

`tools/staging.mjs <folder>` builds a copy of the app that differs from the release by ten listed text changes and one banner style (`tests/staging.test.mjs` checks every other file is byte-identical):

- its Drive folder is `MoneySpace-Staging` and its files are `vault.staging.enc.json`, `finance.staging.json` and `manual.staging.json`. (As first built this was the only separation, which was not enough: see section 16 for the defect and the correction.)
- its offline cache is named `moneyspace-staging-…` and it removes only caches with that prefix;
- every page carries the line "Test copy. Invented records only. This is not your real Vault.", and the installed app is named "MoneySpace TEST".

The copy is pushed to the private repository `moneyspace-automation-test`. Served from that repository's Pages address it shares the sign-in origin with MoneySpace, so the existing Google client works with no change in the Google console. Two things follow from the shared origin and are accepted for a test copy: it is not isolated from MoneySpace in the browser (it is the same code, and holds only invented records), and the live release's service worker removes the copy's offline cache whenever the live release updates (the copy then loads from the network).

Pages needs that repository to be public. It holds only this app's already-public code. Making it public is the owner's decision.

The test copy signs in to the real Google account. Since the correction in section 16 it reads no spreadsheet and accepts no entry link.

### Device tests (the owner's hands; nothing here has been run on a device)

Automated Safari was not possible on this Mac (Safari's automation driver does not start; the iPhone simulator needs a full Xcode install). Every line below is therefore **not done**. Use invented records and the synthetic archive only.

| # | Test | Pass when |
| --- | --- | --- |
| 1 | Mac Safari: open the test copy, sign in, create the test Vault with a new passphrase | Drive shows `MoneySpace-Staging/vault.staging.enc.json`; `MoneySpace/vault.enc.json` has the same modified time as before |
| 2 | Mac: offline credential vault from disk, import the synthetic archive, make the reference file | Preview shows names only; file handed to the browser |
| 3 | Mac Safari: Vault → Backup and passphrase → import the reference file | "Imported and read back"; 3 records |
| 4 | Import the same file again | Nothing added |
| 5 | iPhone Safari: open the test copy, sign in, unlock with the same passphrase | The 3 records are there with the same values |
| 6 | iPhone: add to Home Screen, open the installed app, unlock | Same records |
| 7 | Edit a record on the iPhone, lock; on the Mac lock and unlock | The edit is there; no record lost |
| 8 | Both devices unlocked. Save an edit on the Mac. Without reloading, save a different edit on the iPhone | The iPhone is told the stored Vault changed and saves nothing; after lock and unlock the Mac's edit is there |
| 9 | Both devices: press Save within the same second | See "Conflict limits" below. Record what happens |
| 10 | During unlock, save and import: switch app or lock the phone | The Vault is locked on return; nothing half-saved |
| 11 | Wrong passphrase; a backup file with one character changed | Both refused; the stored Vault unchanged |
| 12 | Download an encrypted backup, remove a record, restore the backup | The record is back; no duplicates |
| 13 | Migration: on the live release's format. Create a Vault with the live app's code path (records with the six original details only), then open it in the test copy | It opens unchanged and stays at format version 1 until a new kind of record is saved |

Test 13 is covered by unit tests today (`tests/vault-records.test.mjs`); on a device it needs a version-1 file in the staging folder, which the test copy writes as long as only original details are saved.

### Conflict limits (not atomic)

Before each save the app reads the stored file's revision and refuses if it is not the one it opened. That is a read followed by a write, two separate requests. Google Drive offers no "write only if unchanged" for file content. Two devices that both read, then both write, inside the same moment will each pass the check; the later write replaces the earlier one, and the earlier device's change is lost without a message at that moment. The next unlock on that device shows the other device's copy.

What limits the damage: the window is the fraction of a second between the read and the write; each save holds the whole Vault, so a lost write loses one device's last change, never a mix of both; Drive keeps earlier revisions of the file for a time; and the encrypted backup restores a known state. This is conflict **detection for writes that are not simultaneous**. It is not atomic conflict protection and must not be described as such.

### Rollback (earlier releases cannot read the expanded format)

Facts, checked by running the live release's Vault code against a file written by the new code:

- A Vault stays at format version 1 until a record is saved that the earlier release could not hold (a kind, institution, country, owner, favourite, added field, or any detail beyond the six original ones). From then on the file is version 2.
- The earlier release, given a version 2 file, refuses to load, unlock, create or save ("What is stored is not a MoneySpace vault this version can read") and leaves the stored bytes untouched. It never replaces it with a new Vault.
- A backup downloaded from the new release after that point is version 2 and restores only in the new release.

Procedure:

1. **Before deploying v35**: in the live app, unlock the Vault and download the encrypted backup. Keep it. This is the version 1 state.
2. **Deploy** by pull request into `main`.
3. **If v35 must be withdrawn**: first, in v35, download a fresh encrypted backup (version 2), if the Vault still opens. Then revert with a new commit that carries a higher cache number, by pull request. No reset, no force push (the ruleset blocks both).
4. After the revert, finance pages work as before. The Vault works as before **only if the file is still version 1**. If it is version 2, the reverted app shows the "cannot read" message and changes nothing. Choose one:
   - wait for the corrected release, which opens the version 2 file as it is (preferred: nothing is lost); or
   - go back to the version 1 state: rename `vault.enc.json` in Drive, for example to `vault-v2-kept.enc.json` (do not delete it; the app finds the Vault by its name, so moving it to another folder is not enough), then in the reverted app restore the backup from step 1. Records added after step 1 are not in it; they remain in the version 2 file and its backup, readable again by the corrected release.
5. The finance files, the spreadsheet and the daily refresh are not part of any of this and are not touched by a rollback.

## 16. Test-copy isolation defect and its correction (2026-12-13)

**The defect (found by ChatGPT in `34e9327`, confirmed).** The first test copy changed only the Drive names. The app also keeps a few values in the browser's `localStorage`, among them the ID of the Vault's Drive file, and the test copy would have been served from the same address as the real app, where `localStorage` is shared. The test copy could therefore have read the real Vault's remembered file ID and attached to the real file, whatever the file was called. The same sharing applied to the remembered spreadsheet, the preferences and the sign-in state; and on sign-in the test copy would have looked for the real spreadsheet by name. The earlier statement in section 15 that the real files "are never searched for, opened or written by the copy" was wrong. The copy was never served and the repository holding it was private throughout, so nothing real was touched.

**What was changed**

| Gap | Correction | In |
| --- | --- | --- |
| Remembered Vault file ID trusted | Before every read and every write the app asks Drive what the file is. It must be named as this copy names its Vault, not be in the Trash, and sit in this copy's folder. Otherwise the app refuses with "wrong file", reads and writes nothing, and drops the remembered ID. This is in the real app as well, so each copy refuses the other's file | `src/vaultstore.mjs` (`checkVaultFile`), `src/vaultapp.mjs` |
| Shared storage keys | Every key the test copy keeps (`sheet`, `vault`, `vault.rev`, `source`, `masked`, `installHint`, `region`, `noHousing`, `autoSignOut`, sign-in state) starts with `moneyspace-staging.` instead of `moneyspace.`. The build fails if the number of keys it expects is not the number it finds, and a test fails if any real key name remains | `tools/staging.mjs` |
| Real spreadsheet reachable | The test copy never looks for a spreadsheet, reads none, and accepts no link or ID. Signed in, it shows the invented sample figures. Its page rule no longer allows the Sheets address, so the browser blocks such a request | `tools/staging.mjs` |
| Cache cleanup one way only | The real app's service worker now removes only caches named `moneyspace-shell-…`; the test copy's only `moneyspace-staging-…` | `sw.js`, `tools/staging.mjs` |
| Installed-app identity | Test copy: name "MoneySpace TEST", start address and scope its own folder. Page titles carry TEST | `tools/staging.mjs` |

**Limits that remain, stated plainly**

- The two copies still share one browser address. Separate key names prevent accidents; they are not a security boundary. Code in either copy could read the other's keys if written to. The keys hold identifiers and preferences, never tokens, passphrases or records.
- The live release (v34) still removes every cache but its own when it updates, so until v35 is deployed a production update clears the test copy's offline cache (the copy then loads from the network). The reverse no longer happens.
- The full-page sign-in fallback needs the page's address registered with Google. The test copy's address is not registered, so only the pop-up sign-in works there. Nothing was added in the Google console.
- The test copy signs in with the same Google client, so its token can reach the files the real app created. What stops it is the code above (names, the Drive check), tested below, not Google.

**Repository history audit of the test repository** (every ref, every commit, every blob; run on a mirror clone)

- 1 branch, 2 commits, no tags, no other refs, no unreachable objects.
- 50 blobs: 39 are byte-identical to files already in this public repository; 9 differ from them only by the test-copy edits (2 to 4 lines each); 2 are READMEs (one line, and a five-line description); 1 is an empty `.nojekyll`.
- Scan of every blob and commit message for access tokens, private keys, client secrets, spreadsheet links and IDs, email addresses, long digit runs and the project number: no hit.
- Commit author email: one address that is not a no-reply address; it is the same one already public in this repository's history.
- GitHub side: no issues, pull requests, releases, deployments, webhooks, deploy keys, Actions runs, artifacts, secrets or variables; no wiki, discussions or forks; one collaborator (the owner).
- Result: pass. The earlier commit in that history holds the defective first test copy: code only, nothing private.

**Isolation tests** (headless Chrome, both copies served from one address, one profile; invented values)

21 ok, 0 fail: the real app keeps a sheet, a Vault file ID and preferences; the test copy reads none of them, stores its own under its own names, and leaves the real ones byte-for-byte as they were; an entry link given to the test copy stores nothing; no spreadsheet link or ID is accepted; a request to Sheets is blocked by the page; each has its own installed-app name, start address and scope; both offline caches exist side by side and an update of either removes only its own old cache.

Unit (fake Drive): the test copy, handed the real Vault's file ID, is refused on load, create, read and write, asks Drive for metadata only, and the real file's bytes are unchanged; the reverse likewise; a file in the Trash, renamed, outside the folder, or a folder, is refused.

Not tested: any of this in Safari or on an iPhone; against real Google Drive; with the live v34 release as the other copy.

## 17. Test copy deployed (2026-12-13) and the acceptance checklist

**Deployment.** On the owner's approval the test repository was made public and Pages turned on (branch `main`, root). Before the change its history was audited again with the newest commit included: 3 commits, 58 blobs, no hit; its head is byte-identical to a fresh build from `79df2ab`. After the build, all 49 served files were compared with that build: identical. The test copy's cache is `moneyspace-staging-v38`. Production was not touched: `main` is `d9d77a6`, served cache `moneyspace-shell-v34`.

Address: the owner's GitHub Pages address followed by `/moneyspace-automation-test/`.

**The real Vault file before any test** (read in Google Drive's own page): one file named `vault.enc.json`, in the folder MoneySpace, 6 KB, last modified 12 December 2026 at 2:09 PM, private to the owner. No folder named MoneySpace-Staging existed. After the tests these must read the same, and Drive's version history for the file must show no new version. Its ciphertext was not downloaded or hashed; size, modified time and version history are the evidence.

**Not done by Claude:** signing in. Google's sign-in window opens only from the owner's own click, so the real-Drive run below is the owner's.

### Checklist (invented records, a new test passphrase, the synthetic archive only)

Mac, Safari:
1. Open the address. The red line "Test copy. Invented records only." must show. If it does not, stop.
2. Continue with Google. Sample figures appear (never your own).
3. Vault → Create a new vault → a new test passphrase (not your real one).
4. Add one record by hand: any invented bank name and number. Save.
5. In Google Drive: a folder **MoneySpace-Staging** now holds `vault.staging.enc.json`. In folder **MoneySpace**, `vault.enc.json` still shows 6 KB and 12 Dec, 2:09 PM.
6. Open `credential-vault/MoneySpace-Credential-Vault.html` from disk. Create a vault there, import the synthetic archive (`tests/fixtures-archive/synthetic-archive.json`, passphrase in ChatGPT's note), then Reference file → make the file with another test passphrase.
7. Back in the test copy: Vault → Backup and passphrase → Import a reference file → choose it, type its passphrase → Import. Expect "Imported and read back" and 4 records in all.
8. Import the same file again. Expect nothing added.
9. Lock.

iPhone, Safari:
10. Open the same address. Red line shows. Continue with Google.
11. Vault → Already have a vault? → find it → unlock with the test passphrase. Expect the same 4 records, same values.
12. Change one detail of one record. Save. Lock.
13. Share → Add to Home Screen. Open "MS TEST" from the Home Screen, sign in, unlock. Expect the 4 records with the change.

Both:
14. Mac: lock and unlock. Expect the iPhone's change.
15. Both unlocked. Save a change on the Mac. Without reloading, save a different change on the iPhone. Expect the iPhone to say the stored vault changed and to save nothing.
16. On the iPhone, start a save or an unlock and switch to another app at once. Come back: the Vault must be locked, nothing half-saved.
17. Wrong passphrase on either device: refused.
18. Mac: Download encrypted backup; delete one record; Restore a backup with that file. Expect the record back, no duplicates.
19. Open the real MoneySpace in the same browser. Your own figures, your own Vault, your own settings, all as before. In Drive, `vault.enc.json` still 6 KB, 12 Dec 2:09 PM (unless you yourself saved in the real Vault since).

Report each number as pass or fail. A fail at 1, 5 or 19 means stop and tell Claude before anything else.

