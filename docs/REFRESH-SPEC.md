# MoneySpace: how the refresh writes `finance.json`

For the automation that keeps the finance data current (today: ChatGPT's scheduled "MoneySpace Daily Refresh", which writes the spreadsheet). This is the contract for writing the Drive file in its place. Not in use yet: the spreadsheet refresh stays as it is until the switch is approved.

## Rules

1. Write `finance.json` only. Never open, change or delete `manual.json` or `vault.enc.json`.
2. Never create a second `finance.json`. Replace the content of the existing file ID.
3. The file is replaced whole, so the new content must contain everything: every table, every earlier record. A source that returned nothing for an account is "no new data", not "no data".
4. A balance that is not known is left out of its record. It is never written as 0.
5. Transactions are identified by `Transaction ID`. A transaction already in the file keeps its ID and is not added again. Two different transactions never share an ID.
6. Transactions in months that are over are not removed. The app refuses a file in which a finished month has fewer transactions than before.
7. `revision` goes up by exactly one. `updatedAt` is the time of the write, in UTC. `source` names the automation. `coverage` says which accounts and dates this run covered and which it could not reach.
8. Nothing is shared. The file and the staging file stay private to the owner.
9. If any check fails, change nothing and report. A partial update is never written.

## File

`format`, `schema`, `revision`, `updatedAt`, `source`, `coverage`, `tables`, and `columns` (optional: each table's header row as the sheet has it; carry it over unchanged). The tables and their fields are the spreadsheet's tabs and column headings, unchanged, with each row as an object keyed by the column heading:

| Table key | Spreadsheet tab | Required |
| --- | --- | --- |
| `accounts` | Accounts | yes |
| `spending` | Spending | yes |
| `deadlines` | Deadlines | yes |
| `transfers` | Transfers | yes |
| `settings` | Settings | yes |
| `transactions` | US Transactions | no |
| `benefits` | Card Benefits | no |
| `offers` | Account Offers | no |
| `zolve` | Zolve Activity | no |
| `inAccounts`, `inSpending`, `inDeadlines`, `inTransfers`, `inHoldings`, `inTransactions`, `inCashFlow` | the India tabs | no |

- Numbers are JSON numbers, in the unit of their column (dollars in a USD column, rupees in an INR column). Dates are `YYYY-MM-DD` text.
- An empty cell is left out of the record.
- A reward rate is the number as read: 5 for 5%.
- Limits the app enforces: at most 50,000 records in all, 80 fields in a record, 200 different fields in a table, field names up to 80 characters, text values up to 4,000 characters, file under 20 MB. Values are text, numbers, true, false or null: no nested objects or lists.

The file the app creates when the data is moved is the reference: keep its shape.

## One run

1. Download `finance.json` by its file ID. Record its revision N, its checksum, and the number of records in each table. If it is not valid, stop and report.
2. Collect what the connected accounts return. Note which accounts and dates were covered.
3. Build the new document from the downloaded one: update what changed, add what is new, keep the rest.
4. Check before writing:
   - valid JSON in the shape above;
   - revision is N+1;
   - no table has fewer records than before, unless the run can name the reason for each removal;
   - no finished month has fewer transactions than before;
   - no `Transaction ID` appears twice;
   - every account that was in the file is still in it.
5. Upload the new content as `finance.staging.json` in the MoneySpace folder. Only one such file may exist. Confirm it is private.
6. Download `finance.json` again. If its checksum differs from step 1, stop, remove the staging file and report.
7. Replace the content of `finance.json` from the staging file. Same file ID.
8. Download `finance.json` and confirm revision N+1 and the record counts expected.
9. Remove the staging file: permanently if possible, otherwise to the Trash.
10. Report: revision before and after, records added per table, accounts covered and not covered, anything skipped, whether the staging file is gone.

Running twice with the same source data must leave the same file apart from `revision` and `updatedAt`.

## What the app does with the result

- It notices the change within about a minute while open.
- A file that fails validation, lost history, or went back a revision is refused. The data already on screen stays and a warning says why.
- Records the owner added by hand are in `manual.json`. They show beside the refresh's records until the refresh delivers a record with the same `Transaction ID`.

## Switching from the spreadsheet: checklist

Nothing below has been done. Each step needs the one before it.

| Step | Who | State |
| --- | --- | --- |
| Unattended scheduled write shown on the synthetic test file | ChatGPT | Pending: second run scheduled |
| App reads back the scheduled write | Owner, one button | Pending |
| Owner approves deployment of the build (the spreadsheet stays the source) | Owner | Not given |
| Branch reviewed and merged, production deployed | Claude, after approval | Not started |
| iPhone checklist run on the deployed build (`docs/IPHONE-CHECKLIST.md`) | Owner | Not started |
| Owner approves the move | Owner | Not given |
| Move run in production: preview, then create the files | Owner presses, Claude verifies counts | Not started |
| Refresh writes `finance.json` and the spreadsheet, at least three days running, each run successful | ChatGPT | Not started |
| Each of those days: Settings, Compare the spreadsheet with the Drive files, says "The same data in both" | Owner presses, Claude and ChatGPT review | Not started |
| Any difference is explained before going on. An unexplained one stops the switch | All | Standing rule |
| Devices switched to Drive | Owner | Not started |
| Spreadsheet refresh stopped; spreadsheet kept as a private backup | Owner decides | Not started |

Rollback at any point: each device has "Go back to the spreadsheet on this device". The spreadsheet is never written by the app and stays current while the refresh still writes it.

## The comparison

In spreadsheet mode, Settings has "Compare the spreadsheet with the Drive files". It reads `finance.json` and the spreadsheet through the app's own reader and compares every record: accounts and balances, transactions, spending, payment deadlines, transfers, card benefits, account offers and investments, plus four totals. It shows counts and names, never amounts, and writes nothing. Hand-entered records in `manual.json` are left out, since the spreadsheet does not have them.

The two are written at slightly different moments by the same run. Compare after the run has finished both.
