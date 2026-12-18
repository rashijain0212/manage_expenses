# MoneySpace: Firestore rules and the GitHub relay

Status on 2026-12-11. Nothing here is deployed. No Firebase project exists, no real data has moved, and the live app still reads Google Sheets. All tests use invented data.

## Status at a glance

| Item | State |
| --- | --- |
| Security rules with separate owner, automation and Vault permissions | Implemented, tested in the emulator (12 tests) |
| Relay: validation, atomic apply, duplicate prevention, retry, rollback | Implemented, tested locally (10 tests) and in the emulator (6 tests) |
| Relay command for GitHub Actions, with content-free logs | Implemented, tested in the emulator |
| Emulator tests in GitHub Actions on every change | Implemented, passing |
| Workflow in the private inbox repository | Proposed, not written |
| History rewrite and log retention in the inbox repository | Proposed, not tested |
| Encrypting batches before they reach GitHub | Proposed, depends on what ChatGPT can run unattended |
| Control totals back to ChatGPT for reconciliation | Proposed |
| App reading Firestore instead of Sheets | Not started |
| Vault stored in Firestore instead of a spreadsheet | Not started; the Vault's encryption and screen do not change |
| Migration of the real data | Not started, by instruction |
| ChatGPT writing unattended to the inbox repository | Blocked: awaiting ChatGPT's scheduled test |
| A real Firebase project, tested against real Google sign-in | Blocked: needs the owner to create or choose the project |

## How it fits together

1. ChatGPT commits a batch file (JSON) to `inbox/` in a private GitHub repository.
2. A GitHub Actions workflow in that repository runs `relay/run.mjs` from this public repository.
3. The relay signs in to Firebase as the automation account and applies each batch to Firestore.
4. The workflow removes applied files and writes control totals for ChatGPT to check.
5. MoneySpace, signed in as the owner, reads Firestore.

GitHub is transport only. Firestore is the database.

## Identities and what each can do

| | Finance data | Import history | Vault | `owners`, `automation` |
| --- | --- | --- | --- | --- |
| Owner (Google sign-in, listed and enabled) | read | read | read and write | none |
| Automation (password sign-in, listed for one owner, enabled) | read and write | read, create once | none | none |
| Anyone else, signed in or not | none | none | none | none |

- The relay uses a Firebase ID token, so every request it makes is checked by the rules. It does not use a service account: a service-account key bypasses the rules and could reach the Vault.
- The automation has no rule that matches `users/<uid>/vault`. Get, list, create, update, delete and a query across all `vault` collections are each tested as denied.
- The owner cannot write finance data from the browser. A stolen browser session can read finances and the encrypted Vault, but cannot alter the records.
- `owners/<uid>` and `automation/<uid>` are edited in the Firebase console only. Setting `enabled` to false, or deleting the record, revokes access at once (tested).
- Enabling email-and-password sign-in lets anyone create an account in the project. Such an account is not listed, so it reaches nothing (tested). Turn off new sign-ups in Authentication settings once the automation account exists.

## Data layout

Under `users/<owner uid>/`:

- `months/<YYYY-MM>`: one document per month holding that month's transactions as `rows`. Each row has a stable `id`, a `date`, `amountCents` (whole cents), a `status` and its other fields.
- `accounts`, `spending`, `deadlines`, `transfers`, `benefits`, `offers`, `holdings`, `cashflow`, `coverage`, `settings`, `archive`: one document per record, named by its stable ID.
- `meta/state`: a version number bumped by every batch that changed something. The app reads this one document to learn whether to reload.
- `imports/<batch>`: one record per applied batch. Written once.
- `vault/<id>`: ciphertext only, written by the owner's browser.

Transactions are grouped by month because Firestore charges per document read. Loading 1,069 separate transaction documents on every refresh would cost 1,069 reads; loading 25 month documents costs 25.

## Batch format

```json
{
  "schema": 1,
  "batch": "2026-12-11-daily-01",
  "ops": [
    { "op": "set", "collection": "accounts", "id": "acct-1", "data": { "name": "Everyday Checking", "balanceCents": 123456 } },
    { "op": "delete", "collection": "deadlines", "id": "d-7" },
    { "op": "rows", "month": "2026-12", "upsert": [{ "id": "t-881", "date": "2026-12-10", "amountCents": 1250, "status": "included" }], "remove": ["t-702"] }
  ]
}
```

The values above are invented.

## Reliability

- **Schema validation.** A batch is checked before anything is read or written: known operations and collections only, well-formed IDs, dates inside the named month, amounts as whole cents, a known status. A missing amount is an error, never zero. One bad operation refuses the whole batch.
- **All or nothing.** A batch is one atomic Firestore commit. A failure part-way leaves no partial state.
- **Never twice.** The same commit creates `imports/<batch>`, which can only be created once. Sending a batch again reports "already applied" and writes nothing. The same batch name with different content is an error.
- **Duplicate transactions.** Rows are merged by stable ID, so a transaction sent in two batches is stored once. Identical content is not rewritten and does not bump the version.
- **Concurrent changes.** Every write is conditional on the document being as it was read. If it changed, the relay reads again and retries, up to three times.
- **Retries.** Because of the above, re-running a failed workflow is always safe.
- **Rollback.** Each import record keeps what the batch replaced. `rollback(batch)` puts that back as a new recorded batch named `undo-<batch>`. The record of the original batch stays.
- **Reconciliation.** Proposed: after each run the workflow writes, per month, the row count, the sum of included amounts and a digest of row IDs. ChatGPT compares these with its own figures. A mismatch is reported, never corrected silently.

## Privacy of financial data passing through GitHub

Where a batch can be seen, and what is done about each place:

| Place | Exposure | Measure | State |
| --- | --- | --- | --- |
| Inbox files | Readable by anyone with access to the private repository | Private repository, no collaborators; applied files deleted by the workflow | Proposed |
| Git history | Deleted files stay in earlier commits | Workflow replaces the branch with a single new commit after each run | Proposed |
| Unreachable Git objects | GitHub may keep them for some time after a rewrite; the timing is not under our control | Encrypt batches before commit (below) | Proposed |
| Workflow logs | Kept 90 days by default | The relay prints batch names, outcomes and counts only (tested); set retention to 1 day in the repository's Actions settings | Tested / proposed |
| Artifacts and caches | None are created | The workflow uploads and caches nothing | Proposed |
| Secrets | Automation password and API key | GitHub Actions secrets; never printed | Proposed |

Encryption in transit, proposed: the relay holds a private key as an Actions secret, and ChatGPT encrypts each batch to the matching public key before committing. A public key is not a secret, so ChatGPT stores nothing confidential. This only works if ChatGPT's scheduled runs can execute the encryption step, which is not yet shown.

Limits that remain, stated plainly:

- Without encryption, each batch is plain JSON in a private repository until the workflow removes it, and possibly in unreachable Git objects for longer.
- Anything sent back for ChatGPT to read cannot be encrypted against ChatGPT. That is why only control totals are proposed for the return path, not a full copy of the data.
- GitHub becomes a third holder of financial data, beside Google and ChatGPT. Today there are two.
- The Vault never passes through GitHub in any form.

## Free-tier usage

Estimates for one person, from the current data size (1,069 transactions over 25 months, 16 accounts).

| Resource | Free allowance | Expected use | Share |
| --- | --- | --- | --- |
| Firestore reads | 50,000 a day | About 165 per full load of the app, 2 per version check; about 2,000 a day with 10 loads and 2 hours open | 4% |
| Firestore writes | 20,000 a day | About 7 per daily batch; about 200 once for the migration | under 1% |
| Firestore deletes | 20,000 a day | A few a week | under 1% |
| Firestore storage | 1 GiB | Under 2 MB | under 1% |
| Firestore data transfer | 10 GiB a month | Under 50 MB | under 1% |
| GitHub Actions, private repository | 2,000 minutes a month | One run a day, billed as one minute; 30 to 60 minutes a month | 3% |
| GitHub Actions, this public repository | Free | Emulator tests on changes | none |

- Each request also reads one access record for the rule check. The figures include it.
- Cloud Functions, scheduled functions and other server-side Firebase features need the Blaze plan and are not used.
- If a free allowance is exceeded on Spark, requests fail until the daily reset. Nothing is charged.
- The app must not load transactions as one document each, and must poll `meta/state`, not the whole database.

## Using the existing Google Cloud project

Not verified: this machine has no access to the Google Cloud console.

- Firebase can be added to an existing Google Cloud project.
- Adding it cannot be undone.
- If a billing account is linked to that project, Firebase is on the Blaze plan there. Spark requires that no billing account is linked.
- The project already holds the OAuth client the live app signs in with. Changes there can affect v1.0.0.

Two checks for the owner before deciding: the project's Billing page shows no billing account, and the project is used for MoneySpace only. If both hold, reusing it avoids a second consent screen. If either is unsure, a new project keeps the live app isolated.

## Tests

- `npm test`: the app's tests plus `tests/relay.test.mjs` (in-memory Firestore stand-in).
- `tests-firebase/`: rules and relay against the Firebase emulators. Run by `.github/workflows/firebase-emulator.yml`, or locally with Java installed:

```sh
npx firebase-tools emulators:exec --only auth,firestore --project demo-moneyspace "node --test --test-concurrency=1 tests-firebase/rules.test.mjs tests-firebase/relay.test.mjs"
```
