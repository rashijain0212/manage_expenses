# MoneySpace

Standalone personal finance dashboard. No backend or database subscription is required for the initial version.

## Hosting
Enable GitHub Pages in Settings → Pages, Deploy from a branch, main / (root).
The expected site URL is https://rashijain0212.github.io/manage_expenses/ (not live until Pages is enabled).

## Google authorization
In Google Cloud Console, create a dedicated project, enable the Google Sheets API, configure the OAuth consent screen, and create a Web application OAuth client. Add https://rashijain0212.github.io as an authorized JavaScript origin (no path). For an external app in testing, add your Google account as a test user. No OAuth client secret belongs in the browser or repository.
Open the site, enter your web client ID and private spreadsheet URL, then authorize read-only Sheets access. Keep the spreadsheet private. The read-only Sheets scope applies to spreadsheets the consenting account can access; this app requests only the configured spreadsheet. Tokens and financial rows are kept in tab memory and cleared on sign-out. The client ID and sheet ID are stored locally as configuration. A new browser needs configuration again; expired authorization requires reconnection.

## Data contract
The five tabs have these headers in row 1:
- Accounts: Account | Institution | Type | Balance USD | Credit limit USD | Snapshot | Source
- Spending: Month | Category | Net USD | Source
- Deadlines: Account | Due date | Statement USD | Minimum USD | Status | Notes
- Transfers: Date | Description | Amount USD | Type
- Settings: Key | Value

Account Type is Bank, Investment or Credit. Credit balances are positive amounts owed. Blank balance or limit means unknown, never zero. Month is YYYY-MM text, dates are ISO date text. Spending values are net category totals, excluding transfers and credit-card repayments. Settings keys include Data refreshed, Coverage, Credit score, Source, Note.

## Refresh boundaries
The browser polls the configured private sheet every 60 seconds while visible and authorized. A manual refresh reads the sheet immediately. This is not a direct bank feed. ChatGPT Finances must update the spreadsheet separately; a scheduled workflow is not configured. No bank secrets, real financial records, or personal spreadsheet IDs are committed.

## Local development
Run python3 -m http.server 8080 from the repository root and visit http://localhost:8080. Add http://localhost:8080 as an authorized JavaScript origin if testing live OAuth locally. Sample mode uses invented data. Run node --check app.mjs for a JavaScript syntax check. Live OAuth and cross-device data access require a configured client and are not yet verified.
