# Vault expansion: threat model, options and proposal

Status: proposal for review. Nothing in this document is built. No credential field exists in the application today, and none will be added until the decisions in the last section are made by the owner.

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

## 5. Recommendation

1. **Build tier A fully in the existing Vault.** Institutions, several accounts, cards and login profiles under each, country and owner, templates by record type (US fields and India fields shown according to type), custom fields, search over names only, favourites, reveal and copy per field, login-site shortcuts. This is the bulk of the requested experience and adds no new class of risk. A record added by hand never touches balances, net worth, spending or utilisation: the Vault and the finance data stay separate files with separate code paths.
2. **Tier B (passwords, IPIN, transaction password, security code): option 5 first, option 3 if the owner wants them inside MoneySpace.** If built, it is a separately unlocked, device-local section with its own passphrase, a shorter timer, no clipboard copy by default, an encrypted backup file, and the bank-terms warning shown at the point of entry. It is not synced to Drive.
3. **Tier C (ATM PIN, MPIN, UPI PIN, security answers, recovery codes): do not store in MoneySpace.** These authorise money movement or account takeover on their own, and a browser application served from a public repository is the wrong place for them whatever the cipher. If the owner decides otherwise, they go only into the device-local section of item 2, never to Drive.
4. **Before any real tier B/C value is entered:** protect `main` on GitHub, and have the expanded design and code reviewed independently, as already required for the existing Vault.

No claim of PCI compliance, certification or guaranteed protection is made or will be.

## 6. Engineering rules for the expansion (all tiers)

- Existing records are kept: the record format gains a version number, and old records are read as they are and upgraded only when edited. A test proves a Vault written by the current release opens in the new one, and that a backup made before the upgrade restores.
- Secret values are stored exactly as typed: no trimming, no truncation, no number parsing, leading zeros and spaces kept. A value over the limit is refused with a message, never cut.
- Search covers institution, nickname, record type, owner and country. It never reads a secret field.
- Nothing decrypted goes to `localStorage`, `sessionStorage`, a service-worker cache, a URL, a log, or an error report. Drafts live in memory and are dropped on lock; secret-bearing elements are removed from the page on lock.
- No third-party script, remote image, font or request on the Vault page.
- Export is the encrypted backup only. No plain CSV, JSON or spreadsheet export.
- The Vault's own passphrase can never be saved as a stored login.
- Tests use invented credentials only: migration, encryption round trip, wrong passphrase, tampered ciphertext, lock on every trigger, secret absent from the page after lock, clipboard behaviour, backup and restore, two devices editing, and phone widths.

## 7. Decisions needed from the owner

These reverse or extend rules the owner set earlier for the Vault, so they are not assumed from a pasted brief:

1. Earlier rule: "Do not store PINs, OTPs, bank passwords or recovery codes." Keep it (recommendation: keep it for tier C, and use a password manager for tier B), or lift it, and for which tiers?
2. Earlier rule: "Avoid storing CVVs alongside card numbers." Keep, or allow a security code in the device-local section only?
3. If tier B is wanted inside MoneySpace: device-local only (recommended), or synced through Drive?
4. Earlier rule: India is outside the active scope. Indian institutions in the Vault are records only and would not change that for the finance pages. Confirm Indian records are wanted in the Vault now.
5. Feature development was frozen after the last release. Confirm the Vault expansion is an approved exception.
6. Protect the `main` branch on GitHub (the owner's setting to change): yes or no.
