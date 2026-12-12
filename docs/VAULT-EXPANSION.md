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
