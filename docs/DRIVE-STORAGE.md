# MoneySpace: Google Drive as the data store

Status on 2026-12-11, branch `feature/drive-storage` (built on `feature/secure-vault`). Not merged, not deployed. The live app still reads the spreadsheet and the daily refresh is untouched. Every test uses invented data.

## Status at a glance

| Item | State | Kind of test |
| --- | --- | --- |
| Drive client: find, create, read, replace a file | Implemented | Unit; browser against a faked Google; real Google through the test panel |
| App creates, reads and updates a private Drive file across sessions | Shown | Real Google, synthetic file, reported by the owner |
| ChatGPT reads and replaces the file the app created, same file ID | Shown | Real Google, interactive, reported by ChatGPT |
| App reads back ChatGPT's change | Not yet confirmed | The owner presses Read the test file again |
| Vault stored as one encrypted file in Drive | Implemented | 28 unit tests, 60 browser checks against a faked Google |
| Finance file format, validation, sheet conversion | Implemented | 9 unit tests |
| App reads finance data from Drive, with last-good handling | Implemented, behind a per-device switch | 10 unit tests, 49 browser checks against a faked Google |
| Move screen (preview, create, switch, switch back) | Implemented | Same 44 browser checks |
| `manual.json` and saving imported rows to it | Implemented | Same tests |
| Spreadsheet mode | Unchanged and still the default | 39 browser checks |
| ChatGPT running unattended on a schedule: start, sign-in, read, build, validate | Shown | Real Google, scheduled run, reported by ChatGPT |
| ChatGPT writing unattended on a schedule | Not shown: the first run stopped before the write, because the test forbade a staging file and the connector needs one | Second prompt below |
| The real data moved | Not done; needs the owner's approval | none |
| Comparison of the spreadsheet with the Drive files, for the parallel period | Implemented | Unit and browser, faked Google |
| iPhone Safari and installed app | Not tested. Needs the build on the live site: see `docs/IPHONE-CHECKLIST.md` | none |
| Independent security review of the Vault and Drive code | Done once, by a separate reviewer with no part in writing it; findings below | Review plus tests for each fix |

Unit tests: 168. All browser checks use a faked Google and invented data.

## Which Google account

Files made under `drive.file` live in the Drive of the account that gave consent. The refresh reaches them only if it is connected to that same account. The first real test failed with a 404 for exactly this reason: the app had been given Drive access with a different account from the one the refresh uses. The app now shows Google's account list whenever it first asks for Drive access, and names the Drive account in Settings.

The Drive account does not have to be the account that owns the spreadsheet or the Cloud project.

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
  },
  "columns": {
    "accounts": ["Account", "Type", "Balance USD", "Notes"]
  }
}
```

The values above are invented.

- Table names are the app's own: `accounts`, `spending`, `deadlines`, `transfers`, `settings` (required), and `transactions`, `benefits`, `offers`, `zolve`, `inAccounts`, `inSpending`, `inDeadlines`, `inTransfers`, `inHoldings`, `inTransactions`, `inCashFlow` (optional).
- A record is an object keyed by the spreadsheet's column names. The app converts each table back to the form its existing reader takes, so every calculation and every rule is the same code as today. Converting a sheet to this file and reading it back gives identical results (tested on two data sets).
- `columns` is optional: for a table, its header row exactly as the sheet has it. A record leaves out its blank cells, so a column that is blank in every row, or the header of a table with no rows, is kept here and nowhere else. A field the list does not name is added after the listed columns. A file without `columns` reads as it always did, and `schema` stays 1.
- A filled cell whose column has no heading, or repeats a heading further left, cannot be held by a record. The move preview names the tab, the column and how many cells, and refuses to create the file until the sheet is put right.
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

## Security review, 2026-12-11

A separate reviewer read the vault, Drive and finance-file code against four attackers: one who can change the files in Drive, one who supplies a malicious finance file, one with brief access to the device, and one who reads the browser's storage afterwards. No critical or high finding. The encryption, key handling, escaping of everything shown on screen, token handling and the service worker were found sound.

| Finding | Severity | State |
| --- | --- | --- |
| A damaged vault file blocked restoring a backup | Medium | Fixed, tested |
| A small crafted finance or manual file could exhaust memory | Medium | Fixed: limits on columns, names and file size; tested |
| The idle lock could be skipped by the first click after a late timer | Medium | Fixed: the time limit is checked on every action |
| A save that could not be confirmed was reported as "not saved" | Medium | Fixed: the vault locks and says the outcome is unknown; tested |
| A failed restore left the backup's contents open | Low | Fixed, tested |
| Restore did not ask before replacing a vault not yet read | Low | Fixed: the stored vault is read first, then the question is asked |
| The stored vault can be swapped for an older copy of itself | Low | Partly: this device warns when the version is older than it last saw. A new device cannot tell |
| Values could stay in a page kept for the Back button | Low | Fixed: the page is redrawn when it is hidden for good |
| Built-in names accepted as page or table names | Low | Fixed, tested |
| A copied value stayed on the clipboard after sign-out; extra Drive tokens not revoked | Low | Fixed |
| Passphrase fields invited the browser to save the passphrase | Low | Fixed: fields ask not to be saved, and are emptied on lock and when the tab is hidden. Browsers may still offer |
| Vault items follow an account ID that the finance file controls | Low | Partly: the account's name is saved inside the encrypted item and shown if it differs |
| The Drive test could write to a real file renamed into its place | Note | Fixed, tested |
| Stored settings could demand a very slow unlock; no frame protection | Note | Fixed: lower cap, size checked first, the app refuses to run inside a frame |

Limits that remain, inherent to the design:

- Anyone who obtains the ciphertext (Drive access, Drive's version history, a backup file) can guess passphrases offline. The strength is the passphrase. Changing the passphrase does not protect copies made under the old one.
- Someone who can write to the Drive can delete, damage or roll back the vault. The app detects this only in part. Recovery depends on an encrypted backup kept outside Drive.
- Two devices saving in the same moment can cross. Reading before and after each save narrows this and reports it; it does not remove it.
- A browser cannot wipe memory. Clipboard clearing is best effort.
- The app's code is served fresh on every load. A compromised deployment, or Google's sign-in script, could read the passphrase as it is typed.
- A backup downloaded while the vault is locked is whatever is stored, not checked to open.

## One-time set-up needed from the owner

These need the owner's Google sign-in and cannot be done from here.

1. Google Cloud console, the existing MoneySpace project, APIs and Services, Library: enable **Google Drive API**.
2. Same project, Google Auth Platform, Data Access: add the scope `https://www.googleapis.com/auth/drive.file`. It is a non-sensitive scope and needs no Google review.

No billing account is needed for either.

## Moving the data

Built, not yet run on real data. In Settings, under Where your data is kept:

1. **Preview the move** counts the rows in each sheet tab beside the records the file would hold, and checks that the file reads back as exactly the same data. Nothing leaves the browser.
2. **Create the files in Drive** asks Google which account to use, then creates `finance.json` and an empty `manual.json`, reads `finance.json` back and compares it. It stops if that account already has a `finance.json` from MoneySpace. The spreadsheet is only read.
3. **Use Drive on this device** switches this device to the Drive files. Sign-in then asks for `drive.file` only, with no access to Google Sheets.
4. **Go back to the spreadsheet on this device** undoes step 3. The spreadsheet stays as the backup.

The data goes from Google to Google through the browser and nothing else.

After the move, the refresh must write `finance.json`, not the spreadsheet, or the two drift apart. Order for the real switch: verify unattended writes, move, point the refresh at `finance.json`, compare one day's result with the spreadsheet, then switch devices.

## Reading from Drive

- Every minute the app asks Drive for the two files' checksums. It downloads a file only when its checksum changed.
- A new `finance.json` is validated, then compared with the copy already on screen. If a finished month has fewer transactions, the revision went down, or a required table was emptied, the new copy is refused, a warning says why, and the copy on screen stays. Reloading the app accepts the new file.
- A damaged, cut-off, missing or binned file is reported and the copy on screen stays.
- The last good copy is kept in memory only. Nothing financial is stored on the device.

## Records entered by hand

`manual.json` holds records the owner adds: today, rows from the import helper. Each has a stable ID. When the app reads, it adds them to the finance data unless the refresh has since delivered a record with the same ID. The refresh never writes this file, so it cannot remove or overwrite them.

```json
{ "format": "moneyspace-manual", "schema": 1, "revision": 2, "updatedAt": "2026-12-11T15:00:00Z",
  "records": [{ "id": "imp-1", "table": "transactions", "addedAt": "2026-12-11T15:00:00Z", "data": { "Date": "2026-12-09", "Amount USD": 21.5, "Merchant": "Hand Entered Bookshop" } }] }
```

## How the refresh writes: a private staging file

ChatGPT's Drive connector replaces a file's content from another file it can point to, not from text held in memory. So a write is two steps: upload the new content as a staging file, then replace the target's content from it. The first unattended test forbade staging files and therefore stopped, correctly, before writing. The interactive test that succeeded had used one.

What this means:

- The target is still replaced in one request. If the staging upload fails, the target is untouched.
- The staging file is private, in the same Drive account, and holds the same data as the target. It adds no new holder of the data.
- It must be removed after the write. In the Trash it stays for 30 days unless deleted for good. Drive also keeps earlier versions of the target for 30 days. Both are copies in the same private account.
- The app cannot see or clean up staging files: it sees only files it created. The refresh must clean up after itself, and report when it could not.
- One fixed name, `finance.staging.json`, in the MoneySpace folder, so a leftover is easy to find and is replaced by the next run, not multiplied.

## Prompt for ChatGPT: unattended write test with a staging file

Replace `<FILE_ID>` with the ID shown in Settings, Drive storage test.

```text
MoneySpace unattended Drive write test, second run. Synthetic data only.

Target: Google Drive file ID <FILE_ID> (finance.test.json, in the folder MoneySpace-Test).
You may create exactly one other file: a private staging file named finance.staging.json in the same MoneySpace-Test folder. Do not open, create, change or delete anything else. Never touch finance.json, manual.json, vault.enc.json or any spreadsheet.

Schedule a one-time task for 15 minutes from now. It must run with nobody present and no approval click. When it runs:

1. Download the target by ID. Record its "revision" (N), the number of items in tables.transactions (T) and a SHA-256 of the content. If it is not valid JSON, or "format" is not "moneyspace-finance", or "schema" is not 1, stop and report. Change nothing.
2. Build the new content in memory from the downloaded content:
   - Keep every existing field and every existing transaction exactly as it is.
   - If no transaction has "Transaction ID" equal to "auto-<N+1>", append {"Transaction ID":"auto-<N+1>","Date":"2026-12-03","Amount USD":9,"Merchant":"Scheduled Test Shop","Spending status":"Included"}.
   - Set "revision" to N+1, "updatedAt" to the current UTC time in ISO 8601, "source" to "ChatGPT scheduled".
3. Check the new content before writing: valid JSON, revision N+1, T+1 transactions, every earlier Transaction ID still present. If any check fails, stop and report. Change nothing.
4. Upload the new content as finance.staging.json in MoneySpace-Test. If a file of that name is already there, replace or remove it first so that there is only one. Confirm the staging file is shared with nobody and that its content matches what you built.
5. Download the target again. If its SHA-256 differs from step 1, something else changed it: remove the staging file, stop and report. Do not write.
6. Replace the content of the target file ID from the staging file. The target must keep its file ID. Do not create a second finance.test.json.
7. Download the target again and verify: same file ID, revision N+1, T+1 transactions, last one is auto-<N+1>, shared with nobody.
8. Remove the staging file: delete it permanently if you can, otherwise move it to the Trash. Say which happened.

Afterwards report, without my asking:
- Whether the task started by itself, and the actual start time.
- For each step 1 to 8: done or not done, and any error message word for word.
- N and T before; revision and transaction count after.
- Whether the staging file was deleted permanently or moved to the Trash, and whether any staging file remains.
- Whether anything asked for confirmation or approval during the run.
If the run was blocked, say at which step and why. Do not report a step as done unless it ran in the scheduled task itself. Do not repeat steps interactively to make up for a blocked scheduled run.
```
