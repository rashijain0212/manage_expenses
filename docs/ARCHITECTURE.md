# Architecture

Plain HTML, CSS and JavaScript modules. A framework was considered and not adopted: the app has five views and no shared mutable UI state beyond one object, so a build step would add maintenance without adding correctness. The gain came from separating concerns and testing the logic.

## Modules

| File | Responsibility |
| --- | --- |
| `app.mjs` | State, routing, events, refresh scheduling, error wording |
| `src/auth.mjs` | Google sign-in: popup flow and redirect flow, scope checks, expiry |
| `src/sheets.mjs` | Sheets and Drive requests, error classification, sheet ID parsing |
| `src/schema.mjs` | Header-based decoding and validation of sheet values |
| `src/money.mjs` | Integer-cent parsing and formatting, masking |
| `src/dates.mjs` | Calendar-day parsing and arithmetic with no time zones |
| `src/calc.mjs` | Net worth, utilization, deadlines, spending, freshness |
| `src/planner.mjs` | "What should I pay next?" and insight rules |
| `src/importer.mjs` | Paste and CSV parsing, classification, duplicate flagging |
| `src/refresh.mjs` | One-at-a-time refresh, stale-response guard, backoff |
| `src/sample.mjs` | Invented data in the Sheets response shape |
| `src/ui/` | HTML helpers and the page renderers |
| `sw.js` | Caches public app files only |

Everything under `src/` except `ui/` and the browser parts of `auth.mjs` is pure and runs under `node --test`.

## Calculation rules

- Money is integer cents. `null` means unknown.
- Net worth is known bank cash plus known investments minus known card balances. If any listed balance is blank the figure is labelled partial and the missing accounts are named.
- Available cash is bank accounts only.
- Utilization is balance divided by limit for one card, only when both are known. The combined figure uses only cards with both values and names the cards left out.
- Reduction to reach a level is `balance - floor(limit x level)`, never below zero. Levels are reference points, not score thresholds.
- Deadlines keep the issuer due date and the personal target date as separate fields. The target is the sheet's `Pay/check by` value, or two calendar days before the due date. Sorting is by target date.
- A deadline counts as paid only when its Status says paid. A date that has passed is shown as past due and never rolls into the next month.
- An unknown statement amount is shown as "Check statement". The current balance is never used in its place.
- Spending comes from the Spending tab, which holds net category totals. Transfers and card repayments are separate tabs and are never added. Zolve Activity rows are shown as detail and not added to totals, because the Spending tab already includes them.
- A month still in progress is not compared with a full month. No trend is drawn without a real earlier value.
- Bank data older than seven days raises a warning. Accounts whose snapshot is three or more days behind the newest are listed.

## Refresh behaviour

- Reads on open, on the Refresh button, when the tab becomes visible again, when the network returns, and every 60 seconds while visible.
- Hidden tabs make no requests.
- Failures double the wait up to 15 minutes. Quota errors wait at least two minutes.
- Only one request runs at a time. A response that arrives after sign-out is dropped.
- If the sheet has not changed, the page is not redrawn. Only the "Sheet read" time updates.
- A failed refresh keeps the last data on screen with a notice. Expired Google access keeps it too and offers Reconnect. A 403 or 404 on the sheet clears all data and returns to sign-in.

## Errors the app tells apart

Sign-in cancelled or blocked, Sheets permission not granted, account cannot open the sheet, sheet not found, Google API disabled, access expired, no network, quota, Google server error, sheet layout wrong, unreadable cells (listed under Settings, Data checks), stale bank data, and bad import lines.

## Keeping the sheet current

MoneySpace cannot pull from banks. The sheet is updated by a separate assistant workflow that has access to the connected accounts. That workflow has not been verified as scheduled, so the app makes no claim about it and shows the snapshot date from the sheet instead.

A safe update routine for that workflow:

1. Update only the Accounts rows whose Source marks them as connected. Set Balance, Snapshot and nothing else. Leave rows marked manual untouched.
2. Replace Spending rows for the current month from connected accounts. Keep rows whose Source marks them as manual.
3. Never edit the Deadlines or Zolve Activity tabs. Those are confirmed by hand.
4. Append new Transfers rows. Do not rewrite old ones.
5. Set `Data refreshed` in Settings to the date of the bank snapshot.
6. Never delete a row or a tab.

## Import helper

It also reads Indian bank statements (day-first dates, separate withdrawal and deposit columns) and holdings exports such as a Zerodha Console CSV, which become rows for `India Investments`. PDFs are not read in the app.


Settings has a review-only importer. It parses pasted lines or CSV, normalizes merchant text, suggests a category from a short rule list, marks purchases, refunds, payments and transfers, and flags rows that match existing Zolve Activity rows. It never removes a row by itself. The app has read-only access, so the result is copied to the clipboard as tab-separated rows for pasting into the sheet. Adding a write scope was left out on purpose to keep access read-only.

## US and India

India is a second, separate set of figures in rupees. Optional tabs `India Accounts`, `India Spending`, `India Deadlines`, `India Transfers` use the same columns as their US twins with `INR` in place of `USD`; `India Investments` lists holdings (source, name, quantity, invested, current value, as of). The header switch between US and India appears only when one of these tabs exists. Dollars and rupees are never added together or converted. Account type `Loan` is counted as money owed.

Holdings are detail only. Totals come from the account rows; a source with holdings but no account row is counted once, as the sum of its recorded values.

## Account directory and the vault

MoneySpace shows the last four characters of an account number, whatever the sheet holds, and warns in Data checks if a longer number is found. Routing numbers and IFSC codes identify a bank branch, not a person, and are shown as written. Optional Accounts columns: `Account last 4`, `Routing number`, `IFSC`, `Virtual card`, `Vault item`.

Full account numbers, card numbers, CVVs, PINs and passwords are not stored by MoneySpace, the sheet or this repository. They belong in an established encrypted password manager (Apple Passwords, 1Password or similar). The `Vault item` column holds only the name of the entry there, so the app can say where to look. MoneySpace has no encryption code of its own and no access to the vault: nothing here can leak what it never holds.

## Known limits

- Live Google sign-in and a real sheet read need the owner's account and were not exercised by automated tests.
- The installed iPhone app has not been tested on a device. Sign-in uses the popup flow there too. If the Google window cannot report back inside the installed app, the full-page fallback needs the redirect URI added in Google Cloud.
- Passing the sheet ID to the installed Safari app relies on Safari reading a generated manifest. If it does not, the installed app falls back to Drive lookup or a one-time paste.
- The Drive lookup needs the Drive API enabled. Without it the private link or one-time paste is used.
- Spending is category totals. Merchant-level history exists only for Zolve Activity.
- Statement closing dates, APRs and last payments for cards other than Zolve appear only if they are added to the sheet.
- Google's sign-in script injects one inline style. The Content Security Policy allows it by hash. If Google changes the script, a harmless console warning returns until the hash is updated.
