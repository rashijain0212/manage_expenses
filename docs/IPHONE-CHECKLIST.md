# MoneySpace: iPhone checklist

For the owner, on the real phone. About ten minutes. Tick each line or note what happened.

## When this can be done

Google sign-in only works from addresses registered for the app: the live site and `localhost` on the Mac. A phone cannot open the Mac's `localhost`, so the phone can only test a build that is on the live site. The order is therefore: approve the deployment, deploy, run this checklist on the phone, and only then move any data. Until the move, the deployed build reads the spreadsheet exactly as today, so nothing is at risk while testing.

Before deployment the phone layout is checked on the Mac at phone widths (320 to 430 pixels), which catches layout faults but not Safari's own behaviour.

## A. Safari

1. Open the MoneySpace address in Safari. The sign-in page shows.
2. Tap Continue with Google and sign in. Home shows your figures.
3. Home, Spending, Accounts, Cards and Settings each open. Nothing is cut off at the right edge and nothing needs sideways scrolling.
4. The tab bar at the bottom stays clear of the home indicator.
5. Settings, Data and freshness shows: Data source, when it was last read, and the bank data snapshot.
6. Tap the eye button. Amounts are hidden everywhere. Tap again: they return.
7. Switch to another app and back. The screen was covered while away.
8. Turn the phone sideways and back. The page still fits.

## B. Installed app

9. In Safari tap Share, then Add to Home Screen. Open MoneySpace from the Home Screen.
10. It opens without Safari's address bar. Sign in: Google's window opens and returns to the app.
11. Close the app fully and open it again. It asks you to sign in again: nothing was kept.
12. Turn on Airplane Mode and open the app. The app's frame opens and says there is no connection. No figures from earlier are shown.

## C. Drive storage test (invented data)

13. Settings, Drive storage test, Check Drive. Choose the account the refresh uses. The panel shows that account, revision, and Private to you.
14. Do not tap Write a test change while a scheduled test is waiting.

## D. Vault (use made-up details)

15. Open the Vault from Accounts or Settings. Create it, or unlock it if it exists, choosing the same Google account.
16. Add made-up details to one account. They show as dots.
17. Reveal shows one value; it hides again after 30 seconds.
18. Copy, then paste into Notes: the value arrives. Delete the note.
19. Leave the Vault page and return: it is locked.
20. Leave the app for over 2 minutes and return: it is locked.
21. Unlock on the Mac with the same passphrase: the same details are there.
22. The iPhone must not offer to save the vault passphrase. If it does, tap Not Now and report it.

## E. After the move, on the phone

23. Settings, Where your data is kept: Storage says Google Drive, with the Google account named.
24. Data and freshness shows Data source: Google Drive files, and Last refresh written with a time and who wrote it.
25. The figures on Home match the Mac.

## Report

For anything that failed: the line number, what you saw, and a screenshot with amounts hidden.
