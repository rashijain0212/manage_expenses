# QA report

Date: 2026-12-11. All checks used invented data. No real balances, sheet IDs or screenshots of real data are in this repository.

## Automated tests

`npm test`: 42 tests, 42 passed.

| Area | Covered |
| --- | --- |
| Money | Float drift, text amounts, negatives, unknown versus zero |
| Net worth | Cash plus investments minus known debt, partial flag, zero balance, missing balance |
| Credit | Per-card and combined utilization, missing limit or balance, reduction to 30/20/10%, what-if payment |
| Deadlines | Two-day buffer, sheet target date wins, month and year boundaries, overdue never assumed paid, dates never roll forward, unknown amount never zero |
| Spending | Category totals, refunds netted, housing split, transfers and card payments excluded, one repayment not counted twice, partial month not compared |
| Data quality | Stale and lagging snapshots, unreadable cells, missing columns, optional tab, reordered columns |
| Planner and insights | Priority order, unconfirmed statement wording, no score promises, each insight has what, why and action |
| Import | CSV, free text, quoted commas, bad lines, duplicate flagging without removal, refund and payment typing |
| Session | Token expiry, missing permission, cancelled sign-in, redirect state check, every HTTP failure class, request headers |
| Refresh | No overlapping requests, late response after sign-out discarded, unchanged data not redrawn, backoff and reset |
| Safety | Sheet text cannot inject markup, privacy mode leaves no amount or percentage in any view |

## Browser checks

Run in headless Chrome and in the app's browser pane against the local server.

| Check | Result |
| --- | --- |
| Five pages at 375, 390, 430, 768, 1024, 1280 and 1440 px (35 renders) | No console errors, no horizontal overflow |
| Navigation, page titles, focus moves to content | Pass |
| Target chips, what-if payment field, over-balance message | Pass |
| Hide amounts across pages, charts, insights and the calculator | Pass |
| Merchant search, empty search result, month switch | Pass |
| Import review, error line, duplicate left unticked | Pass |
| Simulated sign-in with a stubbed Google client and a fake sheet | Pass: loads, asks for the Sheets scope only when the sheet is known |
| Unchanged refresh does not redraw | Pass |
| Network failure and bad sheet layout keep the last data with a notice | Pass |
| Expired access shows Reconnect, and reconnecting clears it | Pass after a fix made during this QA |
| 403 on the sheet clears all data and returns to sign-in | Pass |
| Sign-out revokes the token and leaves no amounts on screen | Pass |
| Browser storage holds only the sheet ID and preferences, never a token | Pass |
| Private link fragment is removed from the address bar | Pass |

## Production and update checks

| Check | Result |
| --- | --- |
| Live site in Chrome: service worker active, 21 public files cached, nothing from Google cached | Pass |
| Manifest start URL and scope resolve under the GitHub Pages path, all icons return 200 | Pass |
| New release behind an installed service worker (simulated locally) | Pass: new code on first open, old cache deleted |
| Offline open after install | Pass: app shell opens, no financial data available offline |

## Bugs found and fixed during QA

1. Insight and payment-plan text showed amounts while Hide amounts was on.
2. Reconnect after an expired token reused the dead token.
3. Google's sign-in script was blocked from adding one inline style by the Content Security Policy, logging an error on every load (present in the old version too).
4. The old Deadlines range stopped at column F, so the "Pay/check by" column was never read.
5. The old lookup failed outright when two spreadsheets matched. The app now lists them.

## Repository audit

Git history and the working tree were searched for sheet IDs, email addresses, client secrets, API keys, refresh tokens and dollar figures. Only the public OAuth client ID and a GitHub no-reply address were found.

## Not run

- Live Google sign-in with the real account.
- Reading the real spreadsheet, and automatic refresh after a real sheet edit.
- The installed app on an iPhone or in the Mac Dock, including redirect sign-in.
- Drive lookup against the real account.
- Screen-reader testing with VoiceOver. Markup uses headings, lists, labels, live regions and text status labels, but it was not listened to.
- The service worker, which registers only on HTTPS and so did not run locally.
