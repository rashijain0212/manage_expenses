# MoneySpace: Google Drive as the data store

Status on 2026-12-11, branch `feature/drive-storage` (built on `feature/secure-vault`). Not merged, not deployed. The live app still reads the spreadsheet and the daily refresh is untouched. Every test uses invented data.

## Status at a glance

| Item | State | Kind of test |
| --- | --- | --- |
| Drive client (`src/drive.mjs`): find, create, read, replace a file | Implemented | Unit, and a browser run against a faked Drive |
| Vault stored as one encrypted file in Drive | Implemented | 24 unit tests, 56 browser checks against a faked Google |
| Finance file format, validation, sheet-to-file conversion (`src/datastore.mjs`) | Implemented | 9 unit tests |
| Existing app behaviour | Unchanged | 148 unit tests, 39 browser checks |
| App reading finance data from Drive | Not started | none |
| Manual records file written by the app | Not started | none |
| Anything against the real Google Drive | Blocked: Drive API is off in the Cloud project | none |
| ChatGPT replacing a file the app created | Not tested | none |
| ChatGPT writing unattended on a schedule | Not shown; an earlier scheduled test was blocked before its first write | none |
| iPhone Safari and installed app | Not tested | none |
| Independent security review of the Vault | Not done | none |

## Does the architecture meet the requirements?

Yes for cost, privacy and simplicity, with two open risks that only real tests can close.

- **Cost.** The Drive API is free and needs no billing account. No server, no new account, no new service.
- **Privacy.** Files are private to the owner's Google account. The app never adds a sharing permission (tested). Nothing financial passes through GitHub.
- **Fewer holders of the data.** Google and ChatGPT, as today. The Firebase relay would have added GitHub.
- **Risk 1: shared access to one file.** See the next section.
- **Risk 2: unattended ChatGPT writes.** Interactive writes are shown. Scheduled writes are not. If they never work, the daily refresh needs someone to press a button, whatever the storage is.

## Permissions: what the app can and cannot see

The app asks Google for `drive.file` only. With it the app sees files it created itself and nothing else in the Drive.

Consequences:

- A file that ChatGPT creates is invisible to the app.
- A file that the app creates is visible to ChatGPT, because ChatGPT's Drive connection covers the whole Drive.
- So the app creates every file once, and ChatGPT only ever replaces the content of an existing file, keeping its ID. ChatGPT has shown it can replace content and keep the ID. It has not yet done so on a file the app created. That is the first real test to run.
- The file picker is not needed under this rule. It stays as the fallback if the test fails.
- The hidden application-data folder is not used: ChatGPT cannot reach it.

The sign-in permission is unchanged (read the spreadsheet, until it is retired). Drive access is asked for separately, when a button needs it, and is kept in memory only.

## Files

In a `MoneySpace` folder that the app creates:

| File | Written by | Read by | Content |
| --- | --- | --- | --- |
| `finance.json` | The refresh (ChatGPT) only | App | Accounts, transactions, spending, deadlines, transfers, benefits, offers, settings, India tables |
| `manual.json` (planned) | The app only | App, refresh | Records the owner enters by hand |
| `vault.enc.json` | The app only | App | Ciphertext only |

Three files, not thirteen. Reasons:

- Each refresh then replaces exactly one file in one atomic request. With one file per table, a refresh that stops half-way would leave accounts from today beside transactions from yesterday, and Drive has no transaction to prevent it.
- The current data is small: an estimated 0.3 to 0.5 MB as JSON. 20,000 transactions are under 4 MB and are parsed and decoded in under a second on this Mac (tested).
- Backups need no extra files. Drive keeps earlier revisions of a file for 30 days or 100 revisions. The owner can restore one in Drive under Manage versions. The app does not rely on this for the Vault: the encrypted backup download remains.

### `finance.json`

```json
{
  "format": "moneyspace-finance",
  "schema": 1,
  "revision": 42,
  "updatedAt": "2026-12-11T14:00:00Z",
  "source": "MoneySpace Daily Refresh",
  "coverage": { "note": "which accounts and dates this refresh covered" },
  "tables": {
    "accounts": [{ "Account": "Everyday Checking", "Type": "Bank", "Balance USD": 1200.5 }],
    "transactions": [{ "Transaction ID": "t-881", "Date": "2026-12-10", "Amount USD": 12.5, "Merchant": "Corner Grocer", "Spending status": "Included" }],
    "spending": [], "deadlines": [], "transfers": [], "settings": []
  }
}
```

The values above are invented.

- Table names are the app's own: `accounts`, `spending`, `deadlines`, `transfers`, `settings` (required), and `transactions`, `benefits`, `offers`, `zolve`, `inAccounts`, `inSpending`, `inDeadlines`, `inTransfers`, `inHoldings`, `inTransactions`, `inCashFlow` (optional).
- A record is an object keyed by the spreadsheet's column names. The app converts each table back to the form its existing reader takes, so every calculation and every rule is the same code as today. Converting a sheet to this file and reading it back gives identical results (tested on two data sets).
- Amounts stay in the units the columns already use (dollars or rupees, in separate columns and tables). The app converts to whole cents when it reads, as it does now. A missing amount is left out, never written as zero.
- A reward rate is the number a person reads: 5 for 5%.
- `revision` goes up by one on every write. `updatedAt` is the time of the write.

## Integrity, with what Drive really offers

Drive replaces one file's content atomically. It has no transactions across files, no row locking, and Drive API v3 has no conditional write: a "check the revision, then write" sequence can still lose an update. The design therefore does not depend on any of these.

| Risk | Measure | State |
| --- | --- | --- |
| Two writers overwrite each other | One writer per file | By design |
| Refresh overwrites manual records | Manual records live in a file the refresh never writes | Planned with `manual.json` |
| Refresh touches the Vault | The refresh prompt forbids it; the content is ciphertext, and a changed file fails to open rather than opening wrong | Tested (altered, cut-off and foreign content) |
| Half-written or malformed file | Parsed and validated before use; refused with the reason | Tested |
| Refresh drops history | The app compares each new copy with the last good one: fewer transactions in a finished month, a lower revision or an emptied table is flagged | Check implemented and tested; not yet wired to the screen |
| Duplicate transactions | Stable `Transaction ID`; the refresh merges by ID before writing | Refresh side, proposed |
| Same refresh run twice | The file is replaced whole, so running twice gives the same file | By design |
| File deleted or moved to Trash | Clear message; nothing is created in its place | Tested for the Vault |
| Two files with the same name | Reported; neither is chosen | Tested for the Vault |
| Wrong Google account | The app sees no file and says so; nothing is created without the owner pressing Create | Tested for the Vault |
| Drive access expired | Asked for again on the next button press; the typed edit is kept | Tested |
| Offline | A save fails with a message and can be repeated | Tested |

Staged validation for the refresh: build the new document, validate it, compare record counts with the current file, write, read back, compare. If any step fails, leave the current file as it is and report.

## The Vault on Drive

The encryption is the code from `feature/secure-vault`, unchanged: AES-256-GCM, a key derived from the passphrase with PBKDF2-HMAC-SHA-256 at 600,000 rounds, a fresh nonce for every save, the whole vault as one padded ciphertext. Only the storage changed, from a spreadsheet to one file.

- The passphrase is typed into MoneySpace and never stored or sent. Losing it loses the vault: there is no reset.
- Unlocking now needs Drive access, so Google may show its consent window on Unlock.
- A second device finds the vault by name among the app's own files (Find my vault), or by pressing Create, which refuses to replace a vault that exists.
- CVVs, card PINs and bank passwords are not stored, and there are no fields for them. A stored CVV turns a leaked vault into usable cards, and card rules forbid merchants from storing it for the same reason. Read the CVV from the card or the issuer's app when needed.

## One-time set-up needed from the owner

These need the owner's Google sign-in and cannot be done from here.

1. Google Cloud console, the existing MoneySpace project, APIs and Services, Library: enable **Google Drive API**.
2. Same project, Google Auth Platform, Data Access: add the scope `https://www.googleapis.com/auth/drive.file`. It is a non-sensitive scope and needs no Google review.

No billing account is needed for either.

## Migration (not started)

Planned to run in the browser, so the data goes from Google to Google and through nothing else: the app reads the spreadsheet with the read-only access it has today, converts it with `fromSheet`, shows a count per table beside the sheet's counts, and creates `finance.json` only when the owner confirms. The spreadsheet is not changed and stays as the backup.

## Prompt for ChatGPT: unattended write test

```text
MoneySpace Drive test, synthetic data only. Do not read or change any real financial file, any spreadsheet, or any file named vault.enc.json.

Part 1, now, interactive:
1. In my Google Drive create a folder "MoneySpace-Test" and in it a file "finance.test.json" with this exact content:
{"format":"moneyspace-finance","schema":1,"revision":1,"updatedAt":"<current UTC time, ISO 8601>","source":"test","tables":{"accounts":[{"Account":"Test Checking","Type":"Bank","Balance USD":100}],"spending":[],"deadlines":[],"transfers":[],"settings":[],"transactions":[{"Transaction ID":"t-1","Date":"2026-12-01","Amount USD":5,"Merchant":"Test Shop","Spending status":"Included"}]}}
2. Report the file ID and confirm it is shared with nobody.

Part 2, scheduled, unattended: schedule a one-time task 15 minutes from now that does the following with nobody present:
1. Read finance.test.json by its file ID. If it is not valid JSON with "format":"moneyspace-finance", stop and report.
2. Add one transaction {"Transaction ID":"t-2","Date":"2026-12-02","Amount USD":7,"Merchant":"Test Cafe","Spending status":"Included"}. If t-2 is already there, do not add it again.
3. Set "revision" to the old value plus 1 and "updatedAt" to the current time.
4. Replace the content of the same file. Do not create a new file.
5. Read the file again. Confirm: same file ID, revision is 2, exactly two transactions, sharing unchanged.

Afterwards report, for each step, whether it ran unattended, the file ID before and after, the revision before and after, and any error word for word. If the scheduled run was blocked, say at which step and with what message. Do not report success for a step that did not run.

Part 3, later, only after Claude says the app has created its own test file: repeat Part 2 on the file ID Claude gives you, to show you can replace a file that the MoneySpace app created.
```
