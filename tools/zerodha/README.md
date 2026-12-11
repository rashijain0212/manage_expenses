# Zerodha sync (local, read-only)

Reads a Zerodha portfolio on this Mac for MoneySpace's India Investments tab.
It is for tracking only. It cannot place, change or cancel an order: the only
Zerodha calls in the tool are sign-in and reads (`readonly.mjs`), and a test
fails if any order call is ever added.

## Where things are kept

| What | Where |
| --- | --- |
| API key, API secret, daily session | macOS Keychain, items named `moneyspace.zerodha.*` |
| Portfolio file and last sync time | `~/Library/Application Support/MoneySpace/zerodha/` |
| This repository, Google Sheets, the web app | none of the above |

## Use

```bash
npm install --ignore-scripts
```

```bash
node sync.mjs setup
```

`setup` asks for the API key, then Keychain itself asks for the API secret
with hidden input. Neither is printed.

```bash
node sync.mjs
```

Opens Zerodha's sign-in page, waits for the redirect to
`http://127.0.0.1:8765/zerodha/callback`, reads holdings, mutual funds and
available funds, and rewrites `india-investments.csv`. Port 8765 must be free.

Other commands: `status` (last successful sync), `reconnect` (sign in again),
`forget` (remove everything stored), and `--show` to print totals.

Zerodha ends every session early each morning, so the first sync of a day
opens the sign-in page again. Each read is reported separately; if an account
cannot be read, nothing is saved and the previous file stays as it was.

The file is rebuilt whole on each sync and the same security reported twice
is merged, so holdings and balances are never duplicated.
