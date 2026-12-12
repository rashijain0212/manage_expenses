# MoneySpace

A personal finance dashboard for one person. It reads a private Google Sheet and shows where things stand, what to pay, when to pay it, and how the credit cards look. It runs entirely in the browser on GitHub Pages. There is no backend, no paid service and no bank login.

Four screens: Home, Spending, Accounts, Credit & Bills. Settings sits behind the gear icon.

Spending is shown for this month by default, or for the last 3 or last 6 completed months. The month in progress is left out of those two ranges. Full history, single years and custom dates are under Filters on the Spending page. Balances, payment dates and refund follow-ups do not depend on the range chosen.

## How data flows

1. Bank and card data reaches the private Google Sheet through a separate process (ChatGPT Finances, plus rows typed in by hand).
2. MoneySpace reads the sheet with read-only Google access and re-reads it about once a minute while the tab is visible.

These are two different steps. The Refresh button re-reads the sheet. It does not contact any bank. The header shows both the date of the bank snapshot and the time the sheet was last read.

## Privacy

- The Google access token and all financial rows are held in page memory only. They are not written to localStorage, cookies, the URL or the service worker cache.
- Only three things are stored on a device: the sheet's ID, the hide-amounts preference, and whether the install tip was dismissed.
- The sheet ID is a locator, not a permission. Google decides who can open the sheet.
- The service worker caches the public app files only. It ignores every request to Google.
- This repository is public. It must never contain balances, transactions, the sheet ID, the private entry link, tokens or statements. Tests use invented fixtures.

## Sign-in

Open the app, choose Continue with Google, pick the account that can open the sheet.

The app finds the sheet in this order:

1. A private link of the form `<app url>#sheet=<sheet id>`. Opening it once stores the ID on that device. Keep this link out of the repository.
2. The ID stored on the device from an earlier visit.
3. A Drive lookup for spreadsheets with "MoneySpace" or "money space" in the name. This asks for the extra `drive.metadata.readonly` permission and needs the Drive API enabled in the Cloud project. If more than one sheet matches, the app lists them and asks which to use. It never picks one silently.
4. A field to paste the link once.

When a sheet ID is already known the app asks only for `spreadsheets.readonly`.

### Google Cloud setup

- OAuth client type: Web application. No client secret is used.
- Authorized JavaScript origin: `https://rashijain0212.github.io`
- Authorized redirect URI: not needed for the normal sign-in, which uses Google's popup token flow on every device. The installed app offers a full-page sign-in as a fallback if the Google window cannot report back. Only that fallback needs `https://rashijain0212.github.io/manage_expenses/` added as a redirect URI, so add it only if a device test shows the popup failing.
- APIs: Google Sheets API. Google Drive API only if automatic lookup is wanted.
- Consent screen: External, Testing, with the owner's Google account as a test user. Google shows an "unverified app" notice in this mode. That is expected for a personal app and avoids Google's verification process.

## Installing

- iPhone: open the app in Safari, tap Share, then Add to Home Screen. If the device already knows the sheet, the installed app is given the same sheet automatically.
- Mac: Safari, File, Add to Dock. Or Chrome's install button in the address bar.

Each device signs in to Google on its own. An installed web app cannot send scheduled reminders without a push server, so use calendar reminders for payment target dates.

## Sheet layout

Columns are matched by header name, so extra columns and a different column order are fine. A blank cell means unknown and is never treated as zero.

| Tab | Columns |
| --- | --- |
| Accounts | Account, Institution, Type, Balance USD, Credit limit USD, Snapshot, Source |
| Spending | Month, Category, Net USD, Source |
| Deadlines | Account, Due date, Statement USD, Minimum USD, Status, Notes, Pay/check by |
| Transfers | Date, Description, Amount USD, Type |
| Settings | Key, Value |
| Zolve Activity (optional) | Date, Time, Merchant, Amount USD, Category, Type, Source, Coverage |

Type is Bank, Investment or Credit. Card balances are positive amounts owed. Month is `YYYY-MM`. Dates are ISO text or sheet dates.

Optional Settings keys the app understands: `Data refreshed`, `Source`, `Coverage`, `Credit score` (shown only when it is a three-digit number), `Credit score source`, `Credit score model`, `Credit score date`, `Statement closing - <card name>`, `APR - <card name>`.

More detail on rules and calculations is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Test results are in [docs/QA-REPORT.md](docs/QA-REPORT.md).

## Development

No build step and no dependencies. Node 20 or later is needed only for tests.

```bash
npm start        # serves http://127.0.0.1:8765
npm test         # unit tests, synthetic data only
```

Open `http://127.0.0.1:8765/?sample=1` for invented sample data.

```bash
node tools/shots.mjs "http://127.0.0.1:8765/?sample=1" /tmp/moneyspace-shots
```

This drives headless Chrome across every page at seven widths, saves screenshots outside the repository, and fails on console errors or horizontal overflow. Use it with sample data only.

Two optional tabs add card and account benefits: `Card Benefits` (Card, Benefit / category, Rate, Unit, Start, End / duration, Cap, Conditions / notes, Status, Source URL, Checked) and `Account Offers` (Account, Offer / benefit, Reward, Requirement, Deadline / renewal, Progress, Status, Notes, Source, Recorded). No reward rate or offer is written in the code; a sheet without these tabs still loads.

When a file under `src/` is added or renamed, update the list in `sw.js`. For every release, bump the cache name in `sw.js` and the `?v=` number in `index.html`. The service worker always asks the server first, so a new release appears on the next open and the cache is only an offline fallback.

## Drive storage (in development, not released)

Branch `feature/drive-storage` lets MoneySpace keep its data as private files in the owner's Google Drive in place of the spreadsheet: `finance.json` (written by the refresh), `manual.json` (written by the app) and `vault.enc.json` (an encrypted vault, written by the app). The app asks Google for `drive.file` only, which reaches the files it created and nothing else in the Drive. The spreadsheet stays the default until the switch is approved.

- `docs/DRIVE-STORAGE.md`: design, what is tested and how, security review.
- `docs/REFRESH-SPEC.md`: the contract for the automation that writes `finance.json`, and the switch checklist.
- `docs/IPHONE-CHECKLIST.md`: what to check on the phone, and when that is possible.

## Releases

- `v1.0.0` is the first stable release, in personal use.
- `rollback-pre-v1.0.0` marks the production commit before it.
- `main` is what GitHub Pages serves. Changes are made on a review branch and `main` is fast-forwarded only after approval.

To roll back, point `main` at the last good tag, bump the cache name in `sw.js` and the `?v=` number in `index.html` in a new commit so installed copies update, and push. No data is affected: the app only reads the sheet.

Checked for `v1.0.0`: unit tests, scripted browser checks in headless Chrome from 320 to 1440 pixels wide, totals against the private sheet's own records, the served files against the tagged commit, and the service worker updating from the previous version. Not checked by script: a physical iPhone, the installed app on a phone, and screen readers.

## Design

The interface was audited and refined with the Unslop method by Damir Sokolovsky (github.com/heydamir/unslop, CC BY 4.0).
