# MoneySpace: making the refresh reliable

Feasibility assessment and plan. Written 2026-12-13. Nothing here is built, deployed or tested unless a line says so. The Vault freeze is not affected.

Goal: the finance data stays correct and current at no added monthly cost, and a failed or missing refresh is detected by a machine, not by reading an AI's daily message.

## 1. Short answer

1. A deterministic JavaScript engine in Google Apps Script, attached to the private spreadsheet, is feasible and free. It can validate, reconcile, write, read back and keep a health record. It cannot make a write to several tabs atomic, and it cannot stop another writer (section 6).
2. The engine does not need to know where the data came from. Every source delivers to one staging format. So the engine can be built and tested with invented data before the source question is settled.
3. The source question is open. Two candidates, neither proven end to end:
   - ChatGPT writes raw snapshots to staging tabs. Reads are proven by ChatGPT's own test; a complete unattended staged delivery is not.
   - A collector calls a bank-data API directly (Plaid first, SnapTrade for brokerages, Teller as a fallback). The free plans exist; whether each of the owner's institutions works on them is untested.
4. Recommended order: staging contract and engine first (source-neutral, synthetic data), in shadow mode beside the current refresh; test the direct API in its sandbox in parallel; link one real institution only after the duplicate-link guard exists.

## 2. What was checked, and how

| Claim | Status | Source |
| --- | --- | --- |
| The repository has checks for the Drive `finance.json` path (`src/datastore.mjs`: `checkStore`, `regressions`) | Read in the code | this repository |
| Nothing in the repository checks the spreadsheet write the refresh does today | Read in the code | this repository |
| ChatGPT's finance connector returns accounts and balances; its spreadsheet connector returns the spreadsheet's metadata | Reported by ChatGPT, not seen by Claude | ChatGPT, 2026-12-13 |
| ChatGPT can retrieve transactions with complete pagination in a scheduled run | Not tested | |
| ChatGPT's scheduled run can write a complete snapshot to staging tabs | Not tested | |
| Apps Script limits in section 7 | Read on Google's pages, 2026-12-13 | developers.google.com/apps-script |
| Apps Script has no `import`/`export` | Read on Google's page | V8 runtime guide |
| Edits made by a script or through the API do not fire spreadsheet triggers | Read on Google's page | triggers guides |
| Plaid, Teller, SnapTrade free plan terms in section 4 | Read on each company's pages, 2026-12-13; gaps listed | their sites |
| Any of the owner's institutions works through Plaid, Teller or SnapTrade | Not tested | |
| Apps Script can present a client certificate to an outside API | Not verified; believed not possible | |

Claude cannot use ChatGPT's connectors or its scheduled tasks. Every line about them is ChatGPT's to test.

## 3. Design

```
source A: ChatGPT finance connector ─┐
source B: collector calling a bank API ─┼─► staging tabs (raw, append-only)
                                         │
                                         ▼
                        engine (Apps Script, deterministic JavaScript)
                        validate ► reconcile ► propose ► check ► commit ► read back
                                         │
                      ┌──────────────────┼──────────────────┐
                      ▼                  ▼                  ▼
               verified tabs      Refresh Health      Refresh Runs (log)
               (what the app      (one record)        
                reads today)
                                         ▲
                        watchdog (separate time trigger): overdue, stale, stuck
```

Rules that follow from the owner's standing rules:

- The AI retrieves and explains. It does not compute a balance, a monthly total, a net refund or a pass/fail.
- A run that fails any check changes nothing in the verified tabs.
- No balance is written as 0 when it is unknown. No source silence is read as "no spending".
- Manual corrections, finished months, and accounts outside scope are protected by lists, not by judgment.
- No payment, no order, no change to sharing. Read-only connections only.
- Real records, account identifiers, the lists of protected accounts and every secret stay out of this repository.

### 3.1 Staging contract (the same for every source)

Two tabs, plain-text cells, append-only. The engine never edits them except to mark a run as consumed.

`Staging Runs`, one row per delivery:

| Field | Meaning |
| --- | --- |
| `run_id` | Unique per delivery. Time plus a random part. |
| `source` | Which source and which version of its instructions or code. |
| `started_at`, `finished_at` | UTC. |
| `accounts_expected`, `accounts_returned` | Coverage. A missing account is listed by its stable identifier. |
| `records_declared` | Count per kind: balances, transactions, holdings, liabilities, report. |
| `pages` | For each paged request: pages fetched and whether the last page was reached. |
| `complete` | Written last. A run without it is not read. |

`Staging Records`, one row per record:

| Field | Meaning |
| --- | --- |
| `run_id` | Links to the run. |
| `kind` | balance, transaction, holding, liability, report. |
| `source_id` | The source's own stable identifier for the record. |
| `account_id` | The source's stable identifier for the account. |
| `as_of` | The date the source says the value is for. Never the time of the run. |
| `payload` | The record as one line of JSON text, unchanged from the source. |

Why JSON text in one cell: a spreadsheet cell changes what it is given (leading zeros, long numbers, dates). Text does not move.

The engine accepts a run only if `complete` is present, the rows counted equal `records_declared`, every paged request reached its last page, and every payload parses.

### 3.2 Engine stages

1. Take the script lock. If another run holds it, stop.
2. If the journal says a commit was interrupted, recover first (section 8).
3. Find accepted runs not yet consumed. None: record "nothing to do" and stop.
4. Read the verified tabs and compute their digest. Compare with the digest stored at the last commit. A difference outside the columns reserved for manual corrections means another writer changed verified data: stop and flag it.
5. Normalise staged records to the app's existing record shapes.
6. Merge: a `source_id` already known updates nothing but fields the source owns; an unknown one is added; nothing is removed.
7. Reconcile: for each account with a balance and transactions, compare the movement in the balance with the transactions between the two dates. Any difference not explained by a pending or dated-outside item is reported as an amount, per account.
8. Protected-record checks (section 5.2).
9. Build the proposal: the exact new content of each tab that changes.
10. Check the proposal with the same functions the app uses (`checkStore`, `regressions`) plus the new ones.
11. Shadow mode: write the proposal and a difference report to `Proposed` tabs and stop. Commit mode: write the journal, write the tabs, read every written range back and compare cell by cell, store the new digest, close the journal.
12. Write `Refresh Health` and one row in `Refresh Runs`.

Running the engine twice on the same staged run produces the same proposal and, in commit mode, no second change.

### 3.3 One rule set

Apps Script has no modules, so the engine cannot import `src/datastore.mjs`. A small build script joins the shared modules and the engine into one Apps Script file, the way the offline credential tool is built. A test fails if the built file is not what the build produces from the current sources. The checks are written once, tested once in Node, and run unchanged in both places.

`src/datastore.mjs` imports the tab list from `src/schema.mjs`, which pulls in the app's parsing modules. The tab list will be moved to a module with no imports so the engine carries only what it needs. Behaviour in the app does not change; the existing tests cover it.

### 3.4 Health record and watchdog

`Refresh Health` holds one record, written by code only: state (current, overdue, failed, writing, changed outside the engine), time of the last committed run, time of the last delivery, coverage, pages complete, duplicate identifiers, reconciliation difference per account, protected-record result, read-back result, the run's identifier.

The watchdog is a second time trigger that does not depend on any delivery arriving. It marks the record overdue when no committed run exists inside the agreed window, stale when an account's `as_of` is older than its limit, and stuck when the state has been "writing" for longer than a run can take. It sends the owner one email per change of state, with states and counts and no amounts. Google also emails the owner when a trigger fails on its own; that is a second, independent signal.

Showing the record in the app is a change to the app. It is listed in the plan and needs its own approval.

## 4. Where the data comes from

### 4.1 ChatGPT delivers to staging

- For: no new account, no new secret, already has every connected institution and the credit report.
- Against: one gateway. If the scheduled task does not run, nothing arrives (the watchdog reports it but cannot fix it). Whether an unattended run can page through every transaction and write several thousand cells faithfully is not shown.
- To prove: three unattended deliveries of a synthetic snapshot to a synthetic spreadsheet, each accepted by the staging checks; then the same with real data in shadow mode.

### 4.2 A collector calls a bank-data API

What the companies' own pages say (read 2026-12-13):

| | Plaid Trial | Teller development | SnapTrade Personal |
| --- | --- | --- | --- |
| Price | Free with real data | Free with real data | $0 a month, no card |
| Limit | 10 Items. Removing one does not give the slot back | 100 enrollments, counted over all time, not active ones | 20 brokerage connections |
| Who | New teams in the US or Canada, created on or after 15 April 2026. "Hobby project" is named as a use | Not stated | "Free for personal use" |
| Data | Balance, Transactions, Investments, Liabilities, Statements, others | Accounts, balances, transactions | Brokerage data. The page also offers trading |
| Extra | Registration steps are deferred until an upgrade. Paid billing starts on upgrade | Every request needs a client certificate | The pricing page shows a different free tier with 5 connections |

Not stated on the pages read, so not assumed: a time limit on the Plaid Trial; a cap on calls; whether a duplicate link uses an Item; which of the owner's institutions each service reaches on its free plan; how fresh SnapTrade Personal data is; whether a SnapTrade connection can be made read-only. The Plaid help article about the Trial plan could not be opened.

Consequences for the design:

- **A secret with standing access to bank data.** The API secret and one access token per institution let their holder read balances and transactions at any time. This is a new risk the ChatGPT path does not have. They are kept in the script's private property store or the Mac's keychain, never in a cell, this repository, a handover, a chat or a log. Losing the spreadsheet's privacy must not expose them: the property store is separate from the cells.
- **Linking needs a page and the secret.** The one-time link for each institution runs on the owner's Mac from a local page and a local script. Nothing is hosted.
- **Ten Items, never returned.** A duplicate or failed link costs a slot for good. Before any real link: a list of linked institutions checked before each link, and the whole flow rehearsed in the sandbox.
- **Where the collector runs.** Apps Script, if the API accepts plain HTTPS with a secret (Plaid, SnapTrade): the Mac can be off. Teller needs a client certificate, which Apps Script is believed not to support: Teller would run on the Mac only.
- **Free terms can change.** The plan must work with any source removed. ChatGPT's path stays as the fallback and as an independent cross-check.
- **No trading.** A brokerage connection is used only if it can be made read-only, and no code that can place, change or cancel an order is written.
- **New accounts.** Creating a developer account and accepting its terms is the owner's decision and the owner's action. No bank is linked and no key is created until coverage, terms and the duplicate guard are checked.

### 4.3 Recommendation

Do not choose yet. Build what both need. In parallel, the owner may create the Plaid and SnapTrade accounts (no links, no keys shared), and the collector is written against Plaid's sandbox, which uses invented banks. The first real link is one low-risk institution, after the guard exists, with the engine in shadow mode.

## 5. Tests

### 5.1 Regression tests (Node, synthetic records, in this repository)

| Case | Expected |
| --- | --- |
| Same transaction delivered twice | One record |
| Same run processed twice | No change the second time |
| Source returns no transactions | No change; not read as zero spending |
| Source returns part of the history | Existing history kept; coverage says partial |
| Balance missing | Last verified balance kept with its own date; never 0 |
| Refund received | Net spending reduced once |
| Card repayment | Not an expense |
| Transfer between own accounts | Not spending, not income |
| Manual classification exists | Kept |
| Record for an account outside scope | Whole run refused |
| Finished month would lose a record | Run refused |
| Two different records share an identifier | Run refused |
| Paged request did not reach its last page | Run not accepted |
| Run without its `complete` marker | Not read |
| Declared count differs from rows found | Run not accepted |
| Verified tabs changed since the last commit | Run stops; state "changed outside the engine" |
| Write interrupted after the first tab | Next run restores or finishes; never half-applied |
| No delivery inside the window | Watchdog sets overdue |
| Credit report unchanged | Existing dated report kept |
| Pending transaction later posts with a new identifier | One record, per the source's stated rule; tested per source |
| Payload has a long number, a leading zero, a date-like text | Stored and read back unchanged |

The owner's real corrections (the history fixes ChatGPT listed) become private test cases run on the owner's Mac against a private file. Their shapes, with invented names and amounts, go in the repository.

### 5.2 Private lists

Kept in a configuration tab or the script's property store, not in code: tabs and columns the engine may write; account identifiers in scope; accounts never written (the India tabs, the spouse's accounts); columns reserved for manual corrections; the overdue window and staleness limit per account.

### 5.3 Apps Script tests

The engine's logic is tested in Node against a stand-in for the spreadsheet. The parts only Google can show (triggers firing, the lock, limits, read-back on a real spreadsheet, the email) are tested on a separate synthetic spreadsheet with invented records. Each result is labelled unit, stand-in, real Apps Script, or real data.

## 6. Threat model

| Threat | Effect | Answer | What remains |
| --- | --- | --- | --- |
| AI writes a wrong figure | Wrong balance or total shown | AI writes staging only; the engine computes | The AI's connector can still technically write any tab. See next row |
| Another writer changes verified tabs (the AI, an old automation, a slip of the hand) | Verified data altered without checks | Digest compared at every run; state shown; run stops | Detected at the next run, not prevented. The owner's account cannot be locked out of its own spreadsheet |
| Partial or cut-off delivery | Missing records read as "none" | `complete` marker, declared counts, last-page evidence | A source that declares wrong counts consistently |
| Source repeats or renumbers records | Duplicates | Stable `source_id`; per-source rule for pending-to-posted | A source that changes identifiers without notice shows as a reconciliation difference |
| Two engine runs at once | Double write | Script lock | None known |
| Edit lands between the engine's read and write | Lost edit | Digest rechecked immediately before writing; small window | Not atomic. A write inside that window is possible and is caught at the next run |
| Write stops halfway | Tabs disagree | Journal, copies taken before writing, recovery first on the next run | The app could read during the write: it must treat state "writing" as "wait" |
| Engine bug | Wrong data passes | Tests, shadow mode for seven days, copies kept for rollback | Bugs the tests do not imagine |
| Bank API secret or token leaks | Standing read access to accounts | Private property store or keychain; never in cells, repository, logs; rotate and unlink procedure written before the first link | Anyone who can open the script editor as the owner can read the store |
| Spreadsheet shared by mistake | All finance data exposed | The engine never changes sharing; watchdog can report the sharing state if the needed permission is acceptable | A share made by the owner's account is not blocked |
| Script given broad permissions | A compromised script reaches other files | Script limited to its own spreadsheet where possible; the collector adds only outside requests to the API's address | The permission set must be reviewed on the consent screen before accepting |
| Private data in the public repository | Exposure | Synthetic fixtures; private lists outside code; staged-diff privacy check before each commit | Human error |
| Email alert leaks figures | Exposure in mail | States and counts only | None known |
| Free plan ends or changes | Source lost, or a charge | No card on file where avoidable; engine works with any source removed | The owner may have to drop a source |
| Trading through a brokerage connection | Unwanted order | Read-only connection or none; no order code | Depends on the service offering read-only access: unverified |

## 7. Limits (free Google account)

| Limit | Value | Planned use (estimates, to be measured on the synthetic spreadsheet) |
| --- | --- | --- |
| One execution | 6 minutes | Target under 1 minute for a run with a day's data. A full-history rebuild is split across runs |
| All triggers together | 90 minutes a day | A check every 15 minutes is 96 runs; idle runs must stay near seconds. Budget: under 20 minutes a day |
| Triggers | 20 per user per script | 3: engine, watchdog, collector |
| Email | 100 recipients a day | A few, on change of state |
| Property store | 9 KB a value, 500 KB in all | Digests, journal pointer, lists, secrets. Not record data |
| Outside requests | 20,000 a day | A collector: tens |
| Spreadsheet size | 20 million cells | Staging is trimmed after a run is committed and its copy period ends |

When a limit is hit the script throws and stops. The watchdog and Google's failure email report it. Triggers do not fire on edits made by scripts or through the API, so the engine checks on a timer; a time trigger's minute is chosen by Google within its hour.

## 8. Recovery

- **Before every commit:** the tabs about to change are copied to hidden dated tabs, and the journal records the run, the tabs, and the digests before and after.
- **Interrupted commit:** the next run sees an open journal. If the tabs match the "after" digests it closes the journal. Otherwise it restores the copies, verifies the "before" digest, and marks the run failed. It never continues a half-written commit by guessing.
- **Bad commit found later:** restore the dated copies for that run; the spreadsheet's own version history is the second line. Copies are kept for an agreed number of days.
- **Engine misbehaves:** remove its triggers. The verified tabs stay as they are and the app keeps reading them. The current refresh is unchanged until the switch is approved.
- **Secret exposed:** rotate the API secret, remove the linked institutions at the provider, delete the stored tokens. Written as a checklist before the first real link.
- **Staging corrupted:** staging is input only. Clear it; the next delivery fills it.

## 9. Acceptance criteria

Each is shown, with the kind of test stated, before the engine may write verified tabs:

1. Every case in 5.1 passes in Node on synthetic records.
2. The built Apps Script file equals the build from the current sources; the shared checks give the same results in Node and in Apps Script on the same inputs.
3. On the synthetic spreadsheet: lock, timer, read-back, interrupted-write recovery, watchdog overdue and email, each performed.
4. Measured run times fit section 7 with a margin of at least four times.
5. The source in use delivers three unattended complete runs in a row.
6. Seven days in shadow mode on real data: each day the proposal equals what the current refresh wrote, or every difference is explained and agreed.
7. The private lists exist and a record outside them is refused in a real run.
8. No real record, identifier or secret in the repository; the privacy check is clean.
9. The owner approves the switch. Until then the engine writes `Proposed` tabs only.

For a direct API source, also: the duplicate-link guard shown in the sandbox; the secret-handling and rotation checklist written; one institution linked and compared with ChatGPT's figures for a week before a second is linked.

## 10. Plan

| Step | Who | Needs |
| --- | --- | --- |
| 1. Agree this document and the staging contract | Owner, ChatGPT | |
| 2. Engine core and the 5.1 tests in Node, synthetic data; shared-check build | Claude | Step 1 |
| 3. Synthetic spreadsheet with the script attached; real Apps Script tests | Owner creates and authorises; Claude supplies the file and the test list | Step 2 |
| 4a. ChatGPT delivers synthetic snapshots unattended, three times | ChatGPT | Step 1 |
| 4b. Collector against Plaid's sandbox; duplicate-link guard | Claude | Owner's decision to open the account |
| 5. Private lists written | Owner with ChatGPT | Step 1 |
| 6. Shadow mode on the real spreadsheet, seven days | Owner installs; all review | Steps 3, 4a or 4b, 5 |
| 7. Health record shown in the app | Claude, after approval | Step 6 |
| 8. Switch: engine commits, old refresh stops writing verified tabs | Owner approves | Section 9 complete |

Steps 2 and 4b write code in this repository on a branch; nothing is deployed and the live app does not change. Steps 3 and 6 add tabs and a script to a spreadsheet and are the owner's to do or approve.

## 11. Build record, 2026-12-13 (reliability exception)

Approved by the owner: build the engine and test it with synthetic data and sandbox APIs. Not approved, and not done: linking a real account, any change to the live spreadsheet, any deployment, any migration. The Vault freeze is unchanged.

### 11.1 What exists now

| File | What it is |
| --- | --- |
| `refresh-engine/staging.mjs` | The staging contract of 3.1 as code: run manifest, record form, the checks that refuse a cut-off, miscounted or half-paged delivery, exact reading of amounts to the cent |
| `refresh-engine/adapters/plaid.mjs` | Plaid's documented answers to the staging form; the duplicate-link guard |
| `refresh-engine/engine.mjs` | `plan`: deliveries in, checked proposal out. Never writes |
| `refresh-engine/commit.mjs` | `run`: plan, second look, one write, read-back, audit line, health record; `watchdog` |
| `refresh-engine/apps-script/main.js` | The Google-only part: read tabs, one `batchUpdate`, lock, timers, email |
| `refresh-engine/build.mjs`, `dist/Code.gs` | One Apps Script file built from the modules above and the app's own `src/datastore.mjs` and `src/schema.mjs`, unchanged. One rule set |
| `refresh-engine/collect-plaid.mjs` | Collector fixed to Plaid's Sandbox address |
| `tests/refresh-engine.test.mjs`, `tests/refresh-engine-build.test.mjs` | 28 tests, invented records |

No app file changed. The engine is not attached to any spreadsheet.

### 11.2 How the engine decides (as built)

- **The engine adds; it does not rewrite.** A transaction that exists is never changed or removed. A source that now shows a different date or amount, or withdraws a record, is counted and reported. Balances change only for accounts in the delivery, never to an older date, and an unknown balance leaves the row alone.
- **Account list.** Every record's account must be on the private list. One record for an unlisted or protected account refuses the whole delivery.
- **Other tables.** Any difference in a table other than transactions and account balances fails the proposal.
- **The mark.** After each commit the engine stores a SHA-256 mark over what it answers for: every transaction without the hand-corrected columns, and each balance with its date. If the mark does not match at the next run, something else wrote verified figures: the engine stops and says so. A hand correction in the reserved columns does not trip it.
- **Across providers, pending, reconciliation, corrections.** Rewritten in the second phase: see section 12.
- **Status.** FAILED: nothing accepted, or the proposal failed a check; verified data untouched. PARTIAL: something written or checked, with a named gap (held records, an account not covered or out of date, a reconciliation difference, a refused delivery beside an accepted one). SUCCESS: none of those.
- **Audit.** Each commit appends one line: runs, revisions, marks before and after, counts, and the mark of the line before it. An edited or removed line breaks the chain.

### 11.3 Atomic writes: what was found

Google's reference for `spreadsheets.batchUpdate` says a request with any invalid part fails whole and nothing is applied, and its limits page says all Sheets requests are applied atomically. It also says the result may be altered with respect to collaborators' changes. `spreadsheets.values.batchUpdate` makes no such statement and is not used.

So the commit is one `batchUpdate` holding the new transaction rows, the balance cells, the engine state, the health record and the audit line. Section 8's journal and restore step are not needed for an interrupted write: there is no half-written state to restore. What remains, and is not closed by this: a writer who changes the data between the engine's second look and its write. The engine finds that by the read-back or at the next run. It is still read-then-write, not a lock.

Two outcomes of a failed request are both handled: the write never landed (nothing changed; the delivery waits; the next run takes it), and the write landed but the answer was lost (recognised by the audit mark in the stored state; not repeated).

### 11.4 Verified results

| What | Kind of test | Result |
| --- | --- | --- |
| Engine, staging, run, watchdog, Plaid adapter, link guard | Unit, Node, invented records | 21 pass, 0 fail |
| Built file equals the build; same exports inside it; a full run, a refused request, a hand edit, the watchdog email | Stand-in for Google's services in Node | 6 pass, 0 fail |
| Sandbox collector: pages to the end, Sandbox address only, key never in output or errors | Fake Plaid in Node | 1 pass, 0 fail |
| Whole repository suite | Unit | 298 pass, 0 fail |
| Anything on Google Apps Script or a real spreadsheet | | Not run |
| Collector against Plaid's real Sandbox | | Not run: needs Sandbox keys |
| Any real financial record | | None used |

Section 5.1 against the tests: every row has a test except "credit report unchanged" (reports are staged and counted but not yet written anywhere), "manual classification exists" as a separate case (covered by "existing records are never altered"), and timed concurrent edits on a real spreadsheet.

### 11.5 Direct data sources: what the providers' pages say

- **Plaid.** `/transactions/sync` returns added, modified, removed, a cursor and `has_more`; amounts are positive when money leaves the account. `/institutions/get_by_id` reports an institution's products and whether it uses OAuth without creating an Item, so compatibility can be checked before a slot is used; whether that call works with Sandbox keys for real institutions is not stated. Plaid's own guidance: compare institution, account name and mask from the link result and do not exchange the token for a duplicate. The guard in `adapters/plaid.mjs` is stricter: a second link to an institution already linked is refused outright. Live balances come from `/accounts/balance/get`, a per-request product on paid plans; the collector uses `/accounts/get`, which may be cached. Whether Trial calls are ever charged: not stated.
- **SnapTrade.** The connection request takes `connectionType`; the default is `read`, "data access only". Requests are signed with HMAC-SHA256 using the consumer key. Transactions are cached, updated once a day and delayed by one day. Limits of the Personal key beyond 20 connections: not stated. No adapter is written yet: no response shapes have been seen.
- **Teller.** Client certificate on every request. Google's `UrlFetchApp` reference lists no client-certificate option, so Teller would run on the Mac. Kept as a fallback; nothing built.
- **Card available only through the phone maker's finance framework.** The provider's page for it could not be opened (404). Believed to need a native phone app with the maker's entitlement, which this project does not have. Unverified. Until shown otherwise that account stays with ChatGPT's connector.
- **Ongoing personal use.** Plaid names "hobby project" for the Trial; SnapTrade says "free for personal use". Neither page states an end date or a refresh limit for the free plan. Both can change their terms.

### 11.6 Unresolved

1. `@OnlyCurrentDoc` together with the advanced Sheets service: Google's pages do not say whether the narrow permission is kept. To be read on the consent screen of a synthetic spreadsheet before anything is accepted.
2. Run times and trigger budget on Google: unmeasured.
3. How a new transaction's amount and type are written (signed amount with status "Review" unless a private rule sets the type) is a proposal. The sheet's conventions are ChatGPT's to confirm.
4. Monthly spending totals, deadlines and transfers are still computed outside the engine. The engine refuses to touch those tables; moving their arithmetic into code is not started.
5. Holdings, liabilities and credit reports are staged and counted, not yet applied.
6. A provider that renumbers its own records produces a duplicate the identifier check cannot see. It shows as a reconciliation difference only.
7. Trimming consumed staging rows and the engine-state tab's size limit (60 cells of 40,000 characters).
8. ChatGPT's unattended delivery to staging tabs: untested, ChatGPT's.

### 11.7 Decisions for the owner

1. Plaid and SnapTrade developer accounts: the owner's to create. Then put the Plaid Sandbox keys in the Mac's keychain or the shell environment, not in chat, so the collector can be run against the real Sandbox.
2. A synthetic spreadsheet for the Apps Script tests: who creates it and accepts the script's permission screen.
3. Default for a cross-provider match with equal dates: joined automatically (as built) or held like the rest.
4. Whether a reconciliation difference should refuse a delivery or only be reported.

## 12. Second phase, 2026-12-13 (engine version 2)

Approved by the owner: the next reliability phase. Not approved and not done: a real bank link, a paid plan, any change to the production spreadsheet or the Vault, any deployment. This section replaces 11.2 where they differ.

### 12.1 Decisions taken, as built

**Amounts.** Whole cents everywhere. Money out of an account, or a card purchase, is positive. Money in, or a card refund, is negative. Whether a record is spending is its status (Included, Excluded, Review) and never follows from the sign. A new record gets Review unless a private rule names its category, type and status. The provider's own amount, description, identifier and the rule that converted them travel with the staged record as `evidence`; staging rows are therefore kept, not trimmed, until an archive step exists.

**Reconciliation, account by account.** For each account in a delivery the engine compares the new balance with the last verified one from the same provider plus everything newly delivered.

| Outcome | When | Effect |
| --- | --- | --- |
| verified | The balance equals the last one moved by the delivered transactions, to the cent | Written |
| explained | The difference equals the pending transactions the provider reported for the account, to the cent | Written; the explanation is recorded |
| unverified | First balance from this provider, or the balance is for a different day than the delivery | Written; marked; the run is PARTIAL |
| not applicable | The account is listed as one whose value moves with the market | Written; no comparison is claimed |
| failed | Any other difference, of any size | Nothing of that account is written. Its transactions wait with it. Other accounts go ahead |
| accepted by the owner | A failed account the owner released by name in the private list | Written; recorded as accepted |

There is no tolerance. A held-back account is tried again with every later delivery, with the waiting transactions included, so a late transaction that completes the sum releases it. Nothing waiting is dropped.

The whole delivery is refused, as before, for: a record of an unlisted or protected account, a cut-off or miscounted delivery, a paged request that did not reach its end, a repeated identifier. The whole commit is stopped for: verified figures changed by another writer, or a proposal that fails a check.

**Across providers.** Account, date and amount only make a match possible. A join also needs evidence: the same reference, or a merchant word in common (words of four letters or more, not numbers, not generic banking words). A record is joined when exactly one existing record within three days carries that evidence and no other incoming record could claim it. Identical events on one day, equal in number, all agreeing, are joined as a set. Possible but not shown, or more than one candidate: held, with the candidates named, until the owner decides. Nothing within reach: new. A partial refund has a different amount and is always its own record.

**Corrections from a source.** An amended date or amount, or a withdrawn record, becomes a numbered correction holding the old and new values, the source and the time seen. The record is unchanged until the owner approves that correction by number (or the private list says to take them without asking). Approved: the record's date and amount change, hand-kept columns stay, the earlier values remain in the correction, the months touched are named, and the audit line lists it. Withdrawn and approved: the record stays, marked Excluded with a note; it is never deleted. Declined: recorded as declined and not raised again. A second different amendment is version 2. A reversal that the source sends as its own transaction is simply a new record with the opposite sign.

**Calculations.** `refresh-engine/derive.mjs` computes, from the verified records and with the app's own functions (`src/ledger.mjs`, `src/calc.mjs`, `src/schema.mjs`): net spending by month and category; how many records fall in spending, review, repayments, income and transfers; repayments and transfers paired across accounts and counted once; each payment's due date and target two calendar days earlier; cash, investments, debt and net worth, with accounts listed twice named. It also lists every month and category where the hand-kept Spending tab differs from the records. It writes nothing: replacing the Spending tab with these figures is a migration step (12.5).

On the canonical table: purchase +100 and refund -25 give 75 net; a deposit of -2,000, a card repayment (-500 on the card, +500 from the bank, paired as one movement) and +200 to investments add nothing to spending; an unresolved 3.50 is counted under review.

### 12.2 Results

Mocked and local only. No integration result exists yet.

| What | Kind | Result |
| --- | --- | --- |
| Engine, staging, run, watchdog, Plaid adapter, corrections, reconciliation, matching, calculations | Unit, Node, invented records | 25 pass, 0 fail |
| Built Apps Script file; full run; refused request; hand edit; watchdog email; spreadsheet latch; the integration script itself | Stand-in for Google's services in Node | 7 pass, 0 fail |
| Sandbox collector | Fake Plaid in Node | 1 pass, 0 fail |
| Whole repository suite | Unit | 303 pass, 0 fail |
| Google Apps Script, real spreadsheet, real triggers, real `batchUpdate` | Integration | Not run. Needs the synthetic spreadsheet |
| Plaid's real Sandbox | Integration | Not run. Needs Sandbox keys in the keychain |
| SnapTrade | | Nothing built or run |

### 12.3 Integration tests: how they will be run

**Google Apps Script, on a synthetic spreadsheet only.**

1. The owner creates a new, empty, private Google spreadsheet. Not a copy of the real one.
2. Extensions, Apps Script. Two files: the contents of `refresh-engine/dist/Code.gs` and of `refresh-engine/dist/IntegrationTest.gs`. Services: add "Google Sheets API".
3. Run `setupSyntheticSpreadsheet`. Google shows the permission screen: read it before accepting and note exactly what it asks for (open question 1 below). The function refuses any spreadsheet that is not empty.
4. Run `integrationTest`. It writes each step, pass or fail, and its time in milliseconds to the "Test Results" tab: accept the data; commit and read back one delivery; repeat with no change; a batch with one bad request applies nothing (the atomic claim, tested on Google itself); a hand edit stops the engine; a missed refresh is reported and the email arrives; 300 records in one delivery; an idle run.
5. Run `installTriggers`, leave it a day, and read "Refresh Runs" and the Apps Script executions page for run counts and times.
6. By hand: edit a cell in "US Transactions" while a 300-record run is in progress, and record what the engine reports.

The script holds the identifier of the spreadsheet it was set up for and does nothing in any other.

**Plaid Sandbox.** The owner stores the two Sandbox values in the keychain; each command asks for the value and hides it:

```
security add-generic-password -s moneyspace-plaid-sandbox -a client_id -w
security add-generic-password -s moneyspace-plaid-sandbox -a secret -w
node refresh-engine/collect-plaid.mjs
```

The collector prints counts, pages and seconds, never records or keys. Plaid's documentation describes further Sandbox tools to use next: a custom test user configured with its own transactions (up to about 250, ten accounts), including ones dated in the future that start out pending; `/sandbox/transactions/create` to add up to ten posted transactions to an Item; a test user whose transactions change on `/transactions/refresh`.

**SnapTrade.** Its documentation describes a simulated brokerage named Sandbox, available on personal keys, read-only, with fixed scenarios (default, cash only, no transactions, no accounts, errors). Positions, balances and transactions have their own endpoints; amounts, units, price and fee are decimal text. Whether a transaction's identifier is stable is not stated. An adapter will be written against Sandbox responses once the owner has a personal key stored the same way.

### 12.4 Blockers and open questions

1. **Permission scope.** Whether `@OnlyCurrentDoc` holds when the advanced Sheets service is used. Read on the consent screen in step 3.
2. **Language features.** Google's pages do not list which newer JavaScript features Apps Script accepts. The built file uses optional chaining, `??`, `Object.hasOwn`, `padStart` and `Object.fromEntries`. If the editor rejects one, the build will rewrite it; the modules do not change.
3. **Run times and trigger budget**: unmeasured until step 4 and 5.
4. **Corrections across a month end.** The app's own history check refuses a file in which a finished month has fewer records than before. A correction that moves a record's date out of a finished month would trip it and fail the whole proposal. Not yet handled; no test.
5. **An approved amendment and the balance.** Its effect is counted when its account is next compared. If the provider's earlier balance already included it, the comparison fails and the owner must release the account. Conservative, and noisy.
6. **A provider that renumbers its own records** still produces a duplicate that only the balance comparison can catch.
7. **Holdings, liabilities and credit reports** are staged and counted, not applied. Investment transactions keep their native fields in `payload` but nothing reads them yet.
8. **Net worth and investment cash.** The total counts each listed account once and names an account listed twice. It cannot tell that a brokerage's cash is also listed as a bank account under another name: that is a rule for the private list, not yet written.
9. **Transfers in the Transfers tab, deadlines in the Deadlines tab** are still written by hand or by ChatGPT. The engine computes from them and from the records; it does not maintain them.
10. **ChatGPT's unattended delivery to staging**: untested.
11. **Today's existing refresh**: separate, ChatGPT's, not addressed by any of this.

### 12.5 Acceptance criteria (replaces section 9)

Before the engine may write the real spreadsheet, each shown and labelled by kind of test:

1. All deterministic tests pass. (Local: 303.)
2. Replaying a snapshot adds nothing. (Local: shown. On Google: step 4.)
3. An incomplete or invalid snapshot changes nothing. (Local: shown.)
4. A second provider cannot double-count or lose a record without the owner seeing it. (Local: shown on invented cases. Real descriptors: not seen.)
5. A missed refresh is reported without any AI. (Local: shown. On Google with a real timer and email: step 4 and 5.)
6. Every commit has a chained audit line. (Local: shown.)
7. Hand corrections and history stay intact. (Local: shown.)
8. One bad request in a batch applies nothing, on Google. (Step 4.)
9. Measured times fit Google's limits with a margin of four.
10. The permission the script asks for is read and accepted by the owner.
11. One provider delivers three unattended complete runs to the synthetic spreadsheet.
12. Seven days in shadow mode beside the current refresh on the real spreadsheet, every difference explained.
13. Independent review of the engine and of secret handling before any real link.
14. The owner approves each of: first real link, shadow mode, the switch.

### 12.6 Migration strategy

Each step needs the owner's approval and the one before it. None is approved.

1. **Synthetic.** Everything in 12.3 on the synthetic spreadsheet and the sandboxes.
2. **Private lists.** The owner and ChatGPT write the account list, protected accounts, classification rules and limits. They live in the spreadsheet's "Engine Config" tab, never in this repository.
3. **Shadow mode on the real spreadsheet.** The script is attached with dry runs only: it reads, plans and reports what it would do; it writes no verified tab. The current refresh keeps working unchanged. Before attaching: an encrypted backup and a copy of the spreadsheet.
4. **First provider overlap.** One provider delivers beside ChatGPT. Every record it brings is joined to an existing one or held; none is added without being seen. The held list is worked through with the owner. This is where real descriptors test the matching rule.
5. **Adopt.** The owner accepts the data as it stands; the engine stores its mark.
6. **Commit mode for transactions and balances**, one provider at a time, accounts added to the list one by one. ChatGPT stops writing those two tabs only.
7. **Derived tabs.** Spending compared for a month (12.1, disagreements), then computed by the engine; later deadlines and transfers.
8. **Rollback at any step.** Remove the triggers; the verified tabs stay as they are; the audit lines name every row the engine added and every correction it applied; the spreadsheet's version history is the second line.

## 13. Review of `4de9e44` and the fixes (engine version 3)

ChatGPT read commit `4de9e44` and listed eight defects. Each was checked against the code. All eight were real; one requirement is met in a different way than asked, with the reason given. This section replaces sections 11 and 12 where they differ. Nothing was deployed; invented records only.

### 13.1 Findings

| Finding | Was it true | What changed |
| --- | --- | --- |
| The Apps Script writer did not write approved corrections | Yes. It appended rows and wrote balances only | The writer now updates only the cells an approved correction names, in the row of its record, in the same `batchUpdate` as the new rows, balances, state, health, audit line and summary. Tested through the built file on the stand-in |
| Corrections were applied before the account was reconciled | Yes | Each account of each delivery is worked out in a draft of its own: new records, joins, corrections, balance. The draft is taken only if the account passes. If it fails, none of it is: the correction stays waiting, its record is untouched, the new records wait with the account |
| Reconciliation ran before records were identified | Yes | Order is now: who is each record (known, replaced, same identifier, another provider's, held, new); then what the source changed; then the balance; then take or discard |
| Two providers delivering the same new purchase in one refresh made two records | Yes. Only records present before the run were compared | A later delivery in the same run is compared with records an earlier one just added |
| A protected-account record refused one delivery while others were committed | Yes | Deliveries are all checked first. One record for a protected or unlisted account means nothing is written from any delivery, and the engine stays stopped, run after run, until the owner resumes it by naming that delivery. The other deliveries wait untouched |
| Hand-kept classifications were outside the concurrency check | Yes, inside a run | Inside a run, everything that was read is compared again just before writing: every table, every column. Any difference stops the write. Between runs a hand correction is still the owner's right: it is kept, and the health record says classifications were edited by hand |
| Derived figures were computed and not committed | Yes | The figures are written in the same batch as the records, to the engine's own "Engine Summary" tab. See 13.3 for what they do not replace |
| Holdings and liabilities were staged and not applied | Yes | The latest holdings per account and provider, and the latest statement per account, are kept in the engine's state and appear in the summary: value, cash part, due date, target date two days earlier, minimum, statement amount |

Also fixed from the same review:

- **A shared word is weak evidence.** A join now needs the same reference, or two words in common, or one description's words wholly inside the other's. One shared word holds the record.
- **Corrupt state.** Engine state that is present but unreadable, or empty while the audit trail shows runs, stops the run with nothing written. It is never treated as a first run, which would forget every identifier already matched.
- **Audit trail.** Before every run the chain is checked line by line, and its last line must be the one the state names. An edited or removed line stops the run.
- **Kinds of run.** The health record names the outcome: `refreshed`, `delivery with nothing new`, `no delivery`, `decisions applied`, `failed`. It keeps three times apart: when the engine last looked, when a provider last delivered, when a delivery was last accepted and verified. An idle run moves only the first, and the watchdog measures from the last.
- **A correction across a month end** (open item 4 of 12.4). A record whose date an approved correction moved is left out of the lost-history count on both sides, and both months' figures follow from the records.
- **One account, several providers.** The last balance is kept per account and provider, so two providers of one account are each compared with their own previous balance.
- **Hand edits and waiting corrections.** A waiting correction whose record was edited by hand since is replaced by a new version against the current values; the old approval does not carry over.

### 13.2 One point met differently

The review asked that an event already recorded not be counted as a new outflow when reconciling. As built: a record this provider itself sent before (same identifier, or a posted record replacing its own pending one) is not counted. A record that another provider happened to deliver first **is** counted.

Reason: the comparison is between this provider's new balance and this provider's previous balance. A purchase made since then moved that balance whether or not a second provider reported it first. Leaving it out would make a correct balance fail. There is a test for exactly this case. What cannot be told from the data is a provider sending old history late, after its first balance: that shows as a failed comparison and holds the account until the owner releases it.

### 13.3 What the summary does not replace

The Spending, Deadlines and Transfers tabs are kept by hand or by ChatGPT today. The engine does not write them, and its checks refuse any proposal that changes them. No ownership rule has been agreed, so none is assumed. The summary tab holds the engine's figures beside them, including every month and category where the Spending tab and the records disagree. Handing a tab over to the engine is a migration step for the owner to approve, tab by tab.

Brokerage cash listed twice: the private list can name an account whose money is already inside another account's balance (`countedIn`). It is then left out of net worth and named. The engine cannot discover this by itself.

### 13.4 Results

All local. No integration test has been run.

| What | Kind | Result |
| --- | --- | --- |
| Engine, run, watchdog, adapters, corrections, reconciliation, matching, calculations, review findings | Unit, Node, invented records | 36 pass, 0 fail |
| Built Apps Script file on a stand-in for Google's services, including the 18-step integration script, correction cells, unreadable and tampered engine records, the spreadsheet latch | Stand-in in Node | 8 pass, 0 fail |
| Plaid Sandbox collector | Fake Plaid in Node | 1 pass, 0 fail |
| Whole repository suite | Unit | 315 pass, 0 fail |
| Google Apps Script on a real spreadsheet | Integration | Not run |
| Plaid Sandbox | Integration | Not run |
| SnapTrade Sandbox | Integration | Not run. The adapter is written from the published field names and has never seen a real response |

### 13.5 The integration script now covers

Run on the synthetic spreadsheet as in 12.3 (the setup now also makes the "Engine Summary" tab). Eighteen steps, each recorded with pass or fail and its time: accept the data; first delivery committed and read back; an idle run that is not called a refresh; a delivery verified to the cent; one account held back while another is written; the held-back account released whole when the missing record arrives; two providers delivering one purchase in one refresh; an amendment that changes nothing until approved and then only its cells; a batch with one bad request applying nothing; a hand edit to a verified figure stopping the engine; a hand-corrected category kept and noticed; a stale balance refused; a write whose answer is lost recognised and not repeated; a protected-account record stopping every delivery until resumed; the summary written; a missed refresh reported by email; 300 records in one delivery; an idle run. Scheduled triggers and an edit made by hand during a long run remain manual steps 5 and 6 of 12.3.

### 13.6 Providers

- **Plaid.** Ten Items over the life of the Trial, not returned on removal. `linkGuard` refuses a second link to an institution already linked and refuses any link once ten are recorded. It is a function with tests; the page that would run Link does not exist yet and will not be written before the Sandbox run.
- **SnapTrade.** `refresh-engine/adapters/snaptrade.mjs` reshapes balances, positions and transactions. Money in is negative here, so SnapTrade's sign is flipped; the original amount, type, units and price are kept. Position value is units times price in decimal arithmetic to the nearest cent. A transaction without a stable identifier is left out and reported. Connections are to be requested as `read` only; no code that could request trading exists.
- No real institution has been linked. No paid plan.

### 13.7 Still open

1. Everything in 12.4 items 1 to 3 (permission scope, language features, run times): answered only by the first run on Google.
2. A provider that sends old history after its first balance holds its account (13.2).
3. A provider that renumbers its own records.
4. Ownership of the Spending, Deadlines and Transfers tabs (13.3).
5. The app does not read the summary or the health record yet.
6. Archiving of consumed staging rows; size of the engine-state tab.
7. ChatGPT's unattended delivery to staging tabs.

## 14. Review of `fb25c6d`: five targeted fixes

ChatGPT read `fb25c6d` and listed five remaining defects. All five were real. No rewrite; each is a small change with a test. Local results only.

| Issue | What changed |
| --- | --- |
| A foreign-currency amount could be recorded as dollars | Three layers. The SnapTrade adapter stages a balance, cash line, position or transaction only when its currency is stated as USD; anything else, or no currency at all, is left out and reported. The Plaid adapter does the same. Staging refuses a whole delivery if any record names a currency other than USD. Nothing is converted |
| A delivery with every account held back still moved the last verified time | The last verified time now moves only when at least one account of a delivery passed. The last delivery time still moves, so the two differ visibly |
| A calculation failure produced an error summary and the commit went ahead | If the figures cannot be worked out, nothing is written: the run is FAILED and the deliveries wait |
| Read-back compared only records and engine state | Read-back also compares the health record, the summary and the audit line as stored. Any difference is reported as a failed write verification |
| `installTriggers` removed every trigger in the project | It removes only triggers that call `refreshRun` or `watchdogRun` |

Added to the integration file: `scheduledTestStart()` stages one delivery and installs the triggers; `scheduledTestCheck()`, run twenty minutes or more later, records whether a trigger took the delivery with nobody running it, then removes the engine's triggers. This is the test of scheduled execution.

The summary stays in the engine's own tab. It does not replace the hand-kept tabs until its figures have been compared with production in a read-only shadow run, which has not been designed yet.

Results: engine and stand-in tests 49 pass, 0 fail; whole suite 319 pass, 0 fail. Google, Plaid Sandbox and SnapTrade Sandbox: still not run.

## 15. Google permissions: what was tried on Google, and option B

This section holds real results from Google, kept apart from the local tests.

### 15.1 Real results so far (13 Dec 2026, synthetic test project only)

| Step | Result |
| --- | --- |
| First save of the built file in Google's editor | Refused: `Syntax error: ParseError: Unexpected token ILLEGAL line: 342 file: Code.gs`. Numbers written with separators. Fixed in the build; then saved |
| Scopes Google detects with no manifest | Six, including all Drive files. An explicit manifest is required |
| Option A: script attached to a hand-made spreadsheet, four scopes (`spreadsheets.currentonly`, `drive.file`, `script.scriptapp`, `script.send_mail`) | Consent screen listed exactly those four. Granted. First run failed: `GoogleJsonResponseException: API call to sheets.spreadsheets.batchUpdate failed with error: Requested entity was not found.` Nothing was written |

Conclusion: under `drive.file` the Sheets API does not see a spreadsheet made by hand, even the one the script is attached to. `spreadsheets.currentonly` covers Google's built-in spreadsheet service only, not the API that gives the atomic write.

### 15.2 Option B, as built (not yet run on Google)

- The script makes its own spreadsheet with `spreadsheets.create` and keeps its identifier in Script Properties. The identifier is stored before anything is written into the file.
- Every read is one `values.batchGet` of all tabs; every write is the same single `batchUpdate` as before. The built-in spreadsheet service is not used at all.
- Three scopes: `drive.file`, `script.scriptapp`, `script.send_mail`.
- Setup can be run again safely: a finished file answers "already set up"; a file made but not filled is filled; nothing is made twice.
- If the identifier is missing the engine stops. If the stored file cannot be opened the engine stops. It never looks for, or makes, another file in its place.
- The spreadsheet the script project is attached to is only a host. The script has no permission to read or write it.

Known limits:

1. If Google makes the file and the script stops before the identifier is stored (one statement later), that empty file is orphaned and a rerun makes another. The script cannot list Drive to find it.
2. Whether the made file is private is checked by looking at its sharing setting, not by the script: checking it in code would need another service.
3. A date typed by hand into a cell is read as text in the spreadsheet's own format. The engine writes dates as text, so its own rows are unaffected. This matters for any later migration of hand-kept data.
4. Production: the existing spreadsheet was made by hand, so the engine cannot open it under these scopes. Moving production needs a script-made copy or a file-picker step. Not decided.

Local results with option B: stand-in tests 13 pass; whole suite 323 pass, 0 fail. The stand-in now behaves like the API (rows cut at their last filled cell, "not found" for any other file).

### 15.3 Option B on Google: first real runs (13 Dec 2026)

Real results, script project with three scopes, commit `d1d0230`:

| Step | Result |
| --- | --- |
| Scopes on the project's Overview page | Exactly three: `drive.file`, `script.scriptapp`, `script.send_mail` |
| New consent screen | None shown. The three are a subset of the four granted for option A |
| `setupSyntheticSpreadsheet` | Completed in 3 s. The script made its own spreadsheet and wrote 13 tabs in one request |
| `integrationTest`, first run | Steps 1 to 6 passed (0.7 s to 2.5 s each). Step 7 onward failed with `Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'` |

The failure was the test's own doing: it re-read the file before every check, and Google allows 60 reads a minute. It was not an engine failure, and the engine stopped rather than guessing. Changes made because of it:

- A request refused for the rate limit is waited out (15 s, up to six times) and asked again. A refused request was not carried out, so asking again cannot write twice. Any other failure is passed on unchanged.
- The list of tabs is kept in Script Properties between runs. An ordinary refresh now costs three reads and one write; an idle run costs one read.
- The test reads the file again only after something was done to it.
- `resetSyntheticSpreadsheet` puts the marked test file back to its first state in one request, so the tests can be rerun in the same file. It refuses any file the setup did not mark and leaves alone any tab the setup did not make.

### 15.4 Option B on Google: full results (13 Dec 2026, commit `29f9115`)

All real, on Google, with three scopes, in the spreadsheet the script made. Synthetic records only.

| # | Step | Result | Time |
| --- | --- | --- | --- |
| 1 | Accept the data as it stands | Pass | 0.6 s |
| 2 | First delivery: committed, read back, balance marked unverified | Pass | 1.4 s |
| 3 | Same run again changes nothing, not called a refresh | Pass | 0.7 s |
| 4 | A delivery that adds up to the cent is verified | Pass | 1.4 s |
| 5 | An account that does not add up is held back alone | Pass | 1.5 s |
| 6 | The missing transaction arrives; held-back account released whole | Pass | 1.6 s |
| 7 | Two providers deliver the same purchase: one record | Pass | 1.8 s |
| 8 | An amendment changes nothing until approved, then only its cells | Pass | 3.3 s |
| 9 | A batch with one bad request applies nothing (atomic write) | Pass | 0.2 s |
| 10 | A hand edit to a verified figure stops the engine | Pass | 1.5 s |
| 11 | A hand-corrected category is kept and noticed | Pass | 1.3 s |
| 12 | A stale balance never replaces a newer one | Pass | 1.4 s |
| 13 | A write whose answer is lost is recognised, not repeated | Pass | 1.8 s |
| 14 | A record for a protected account stops every delivery until resumed | Pass | 3.9 s |
| 15 | The figures that follow are written with the records | Pass | under 0.1 s |
| 16 | A refresh that never came is reported (no address set, so no email sent) | Pass | 0.7 s |
| 17 | 300 records in one delivery | Pass | 2.5 s |
| 18 | An idle run | Pass | 0.5 s |
| | Whole run | 18 of 18 | 27.3 s |
| | Reset of the test file | Completed | 1.7 s |
| | Scheduled run: Google's timer ran `refreshRun` with nobody present (11:47:49, "Time-Driven", 84 s after the timers were installed) and took the staged delivery | Pass | 4.9 s |
| | Timers afterwards | 2 were installed; 0 remain after the check | |
| | Sharing of the script-made file (looked at in the Share dialog) | Owner only; general access "Restricted" | |

Not tested on Google: a real email from the watchdog (no address is set in the test config), the retry after a rate-limit refusal (the second run did not hit the limit), more than one scheduled firing, the hourly watchdog timer firing. The hand-made host spreadsheet and the production spreadsheet were not touched; the script holds no permission that reaches either.

### 15.5 Follow-up tests on Google (13 Dec 2026, commit `24e7502`)

All real, on Google, three scopes, synthetic records only.

| Test | Result | Time | Detail |
| --- | --- | --- | --- |
| One real watchdog email for a refresh that never came; a second check does not repeat it | Pass | | Google's own count of emails sent went down by exactly 1. The message was not opened by Claude |
| A refresh that runs into the read limit waits and completes once | Pass | 62 s | Google refused after 78 reads; 4 waits of 15 s; status SUCCESS; the record landed once |
| A write that runs into the write limit waits, reads the file again, and writes once | Pass | 48 s | Google refused after 56 writes; 3 waits; status SUCCESS; the record landed once |
| Setup run again on the existing file (moves its timezone to America/Chicago) | Completed | 2 s | The timezone was not looked at in the file's settings by eye |
| Timers alone for 78 minutes: a feeder staged a delivery every 15 minutes, the refresh timer took them, the hourly watchdog ran | Pass | 78 min | 6 deliveries staged, each taken exactly once, in 5 committed runs (so one run took two deliveries); the watchdog timer ran. Nobody touched the script between start (12:48) and check (14:06). The check removed all three timers; the Triggers page then showed 0 triggers |

What changed in the code for these:
- A write that had to wait for the limit reads the whole file again before it is repeated. If anything moved, the write is given up ("The spreadsheet changed while waiting for Google's limit. Nothing was written.") and the run reports a failure; the delivery stays staged for the next run. The "file moved during the wait" branch is tested on the stand-in only: it cannot be forced on Google from one script.
- The engine's spreadsheet is made in America/Chicago, and the setup moves an existing file there. The manifest template is America/Chicago too. Days ("today", snapshot dates) are counted in that zone. Times from providers are kept as they came, as ISO text with their own offset, in the staging tabs.
- The watchdog leaves the time it last ran in Script Properties (`watchdogCheckedAt`).

Local: suite 326 pass, 0 fail.

## 16. Collection without the Mac: options, for a decision

Status: a proposal. Nothing in this section is built. It needs the owner's approval because every option that removes the Mac adds a permission or a place where a secret is kept.

What is true today: processing runs on Google with nobody present (section 15.4). Collection does not. The Plaid collector is a Node script on the Mac that reads its key from the Mac's keychain, so collection stops when the Mac sleeps.

| Option | Mac needed | Cost | New permission | Where the secrets live | Main weakness |
| --- | --- | --- | --- | --- | --- |
| A. The Apps Script project collects for itself, on its own timer | No | Free | One more OAuth scope: `script.external_request` (lets the script call web addresses) | Script Properties of the private script project | The scope allows calls to any address; the secrets are readable by anyone who can edit the script (today: the owner only) |
| B. A scheduled GitHub Actions job | No | Free on a public repository | A Google credential held by GitHub that can write to the engine's spreadsheet | GitHub Actions secrets | The repository is public, so its job logs are public; schedules are delayed and are switched off after 60 days without commits; needs a long-lived Google credential outside Google |
| C. Keep the Mac collector, run by `launchd` | Yes (awake) | Free | None on Google; the Mac needs a way to write staging rows | Mac keychain | Not automatic when the Mac is closed |
| D. Another hosted service (Cloudflare Workers and similar) | No | Free tier | A new account | That service | A new account and a new party holding the keys. Not approved |

Recommendation: A, with C kept as the fallback.

Why A:
- Everything stays in the one Google account that already holds the data. No new account, no new party.
- Free, and already shown to run unattended.
- The engine is unchanged: the collector only writes rows to the two staging tabs, exactly as the test feeder does.

What A requires, stated before it is built:
1. Scope `script.external_request`. Google's consent screen words it as connecting to an external service. The manifest can also carry `urlFetchWhitelist`, a list of address prefixes the script may call; with it the script can reach only the providers named (Plaid's Sandbox host, SnapTrade's API host). This must be checked on Google before it is relied on.
2. Secrets in Script Properties: Plaid client id and secret, one access token per Item, one cursor per Item; SnapTrade client id, consumer key, user id and user secret. Script Properties are private to the script project and are not in the spreadsheet, the repository or any log. They are not encrypted with a key of the owner's; anyone given edit access to the script could read them, so the script must stay unshared.
3. Cursor rule: the next cursor is written to Script Properties only after the delivery's rows are in the staging tabs (one atomic request). If staging fails, the old cursor stays and the same pages are fetched again; the engine already ignores records it has seen.
4. Plaid Sandbox Items can be made without a browser (`/sandbox/public_token/create`). A real institution later needs Plaid Link, which is a web page the owner opens once per institution; that step is not part of this proposal.
5. SnapTrade requests are signed with HMAC-SHA256, which Apps Script provides (`Utilities.computeHmacSha256Signature`). No extra library.
6. Apps Script limits that apply: 6 minutes per run, 20,000 web calls a day on a free account, 90 minutes of timer run time a day. A 15-minute refresh that takes 5 seconds uses about 8 minutes a day.

Not decided by this section: real institutions, Plaid's production approval, and where the production spreadsheet lives.

## 17. Shadow testing against the existing data: plan

Status: Stage 1 is built and tested on invented data (section 19). It has not been run on the real spreadsheet. Stage 2 is designed (section 19.4) and not started.

Aim: show that the engine's figures agree with the hand-kept tabs before anything is migrated.

The limit that shapes the plan: the production spreadsheet was made by hand, so the engine cannot open it under `drive.file` (section 15.1). The plan does not ask for a wider permission.

Stage 1, on the Mac, no Google permission at all:
1. The owner downloads the production spreadsheet as an `.xlsx` file (File, Download). The file stays on the Mac, outside the repository folder.
2. A local script reads the file and runs the engine's own calculation (`derive`, `summaryOf`) on the transactions and accounts as they stand. It writes nothing back.
3. It compares, tab by tab: monthly spending by category, account balances, upcoming deadlines, transfers. It prints only differences: the place, the two figures, and the rows that explain the gap.
4. The output stays on the Mac. No figure goes to the repository, the handover, or chat unless the owner pastes it.
5. Pass: every difference is explained as a hand-entry slip, a deliberate hand adjustment, or an engine defect. Engine defects are fixed and the comparison is run again.

Stage 2, on Google, still read-only for production:
1. The engine makes a second spreadsheet of its own ("shadow"). The owner copies the production tabs into it by hand (copy and paste of values). Production is only read.
2. Collection and the engine run on the shadow file on their timers for at least two statement cycles.
3. Each week the Stage 1 comparison is run between a fresh download of production and the shadow file.
4. Pass: two cycles in which every balance verifies to the cent and every difference from the hand-kept tabs is explained.

Only after Stage 2 passes is migration put to the owner as a separate decision. This plan does not cover it.

Coordination: the comparison rules (which hand-kept figure corresponds to which engine figure) are to be agreed with ChatGPT before Stage 1 is built, because ChatGPT maintains the hand-kept tabs.

## 18. Sandbox collection on Google (option A): built, tested on the stand-in

Status: approved by the owner for the Sandbox only (13 Dec 2026). Code and mocked tests are done. Nothing in this section has run on Google or against Plaid yet; section 18.6 says what is still to be shown there.

### 18.1 What was added

| File | What it is |
| --- | --- |
| `refresh-engine/collector.mjs` | The collection step itself. No network or Google code of its own: everything is handed in, so the tests can stand in for both |
| `refresh-engine/apps-script/collect.js` | The part that runs on Google: the one place the script reaches the internet, the staging write, the lock, the timer, the stop switch |
| `refresh-engine/apps-script/appsscript.json` | A fourth permission, `script.external_request`, and `urlFetchWhitelist` |
| `tests/refresh-engine-collect.test.mjs`, `tests/fakeplaid.mjs` | Mocked tests |

The engine's core (staging, engine, commit, derive) is unchanged.

### 18.2 Permissions and where secrets live

Permissions, now four: `drive.file`, `script.scriptapp`, `script.send_mail`, `script.external_request`. Google will show a consent screen once for the fourth.

The Sandbox key is typed by the owner into the script project's own settings (Project Settings, Script Properties), never into a file, a spreadsheet or a chat:

| Property | Holds |
| --- | --- |
| `collect.env` | the word `sandbox` |
| `plaid.sandbox.client_id` | the client id |
| `plaid.sandbox.secret` | the Sandbox secret |

The script itself stores, in the same private place: the Sandbox connection's token and item id, the cursor, a note for recovery, the day's request count, and the freshness record. Script Properties are readable by anyone who can edit the script project, so the project stays owner-only. They are not a vault: this is accepted for Sandbox values, which reach invented data only. Real access tokens are not to be stored there without a separate decision.

### 18.3 Controls

| Control | How it is done |
| --- | --- |
| Addresses | Four, exact: `sandbox.plaid.com` with `/sandbox/public_token/create`, `/item/public_token/exchange`, `/transactions/sync`, `/accounts/get`. The script checks its own list before every request; the manifest gives Google the same list |
| HTTPS, redirects | `https` only; no port, user, query or fragment; redirects are not followed and a redirect answer is a failure |
| Paid or on-demand requests | Not in the list. `/transactions/refresh`, `/investments/refresh`, `/accounts/balance/get` are named in a test as refused |
| Sandbox only | The address is fixed in code. `collect.env` must say `sandbox`. The spreadsheet must be the synthetic test one. There is no production setting and nothing to fall back to |
| Way in from outside | None: no web app, no `doGet`/`doPost`, no API executable |
| Logs | Collection writes nothing to the log. Errors carry the provider's error code only, never its message |
| Emergency stop | `collectionStop()` sets a flag and removes the collection timer. Spreadsheet, staged deliveries, cursor and key are left as they are. `collectionResume()` is by hand only |
| Budgets | 120 requests a day, 240 seconds a run, 50 pages a run, 3 retries with waits of 2, 4, 8 seconds, 3 restarts of paging |
| Timer | Every six hours (`installCollection()`), apart from the engine's own 15-minute timer, which only reads the staging tabs |

### 18.4 Order of one collection

1. Take the script lock (the same lock the engine takes, so collection and a refresh never overlap). If it is held: `BUSY`.
2. Check the stop flag, the Sandbox setting, the key, the day's budget. The stop flag is asked again before every request and before staging, so a stop takes effect inside a run. Each request is counted, and the count stored, before it is made.
3. If the last run left a note: the note carries a hash of the rows that run wrote. Look for the delivery in the staging tabs. There, and its rows hash to the same value: move the cursor to where that run ended. Absent: drop the note. There but different (altered, cut, or its run row repeated): stop. A note that cannot be read, or that is not about the stored cursor, also stops collection; it is not cleared or guessed at.
4. Page `/transactions/sync` from the stored cursor to the end. If Plaid reports that its data moved during paging, drop everything read and start again from the stored cursor.
5. `/accounts/get`.
6. Shape the answer with the Plaid adapter. A record the adapter cannot stage (for example, not in US dollars) holds the whole answer back: nothing is staged and the cursor stays, because a record the cursor has passed is never offered again.
7. Name the delivery after what it holds (a hash of the cursor before, the cursor after and every record). The same answer staged twice is one delivery.
8. Write the note (delivery name, cursor before, cursor after).
9. Stage the run and its records in one request, which Google applies whole or not at all.
10. Read the staging tabs again and compare the delivery cell for cell with what was sent: the run row and every record row, as text. A count is not enough.
11. Only now store the new cursor, then drop the note.
12. Record freshness: time of this try, time of the last success, and for each account the last time it was in an answer. This is kept apart from the engine's health record. The hourly watchdog reads it: when the engine itself has nothing worse to report, it emails once for "collection stopped", "collection overdue" (no success in 13 hours), a failed last try, or accounts missing from recent answers.

A delivery the engine refuses is not lost: nothing removes rows from the staging tabs, so it stays there whole to be looked at (tested on the stand-in).

### 18.5 Mocked test results

Local suite: 369 pass, 0 fail (was 326 before collection). Of these, the collector: 16 tests on the core and 3 through the built Apps Script file on the stand-in. All mocked.

Covered: the address list (lookalike hosts, ports, queries, paid paths); one connection reused; cursor not moved before staging; a failed staging write; staged but cursor not stored; a delivery present but not whole; paging mutation and restart; cut-short, malformed and redirect answers; endless paging; a record that cannot be staged; busy provider and backoff; a refusal not retried; the secret never in an error; daily and time budgets; stop flag; non-Sandbox setting; freshness; and, on the stand-in, Sandbox answer to staging to the engine's commit and read-back with nobody in between.

One thing the end-to-end test shows that is the engine's existing rule, not a defect: the first balance from a new source has no earlier balance to be checked against, so that run reports `PARTIAL` ("1 balances could not be checked against transactions"). The second delivery is checked and reports `SUCCESS`.

### 18.6 The allowlist on Google: real results (13 Dec 2026, Code.gs from `9891df6`)

Run in the synthetic test project only. No key, no credential sent: the approved request had an empty body.

Consent. The owner asked for the fourth permission to be granted on their behalf. Google's screen asked for one new permission, "Connect to an external service", beside the three already held, and nothing else. The project page lists four: `drive.file`, `script.scriptapp`, `script.send_mail`, `script.external_request`.

| Test | Result | What Google answered |
| --- | --- | --- |
| Before consent, by hand and by timer | FAIL, as it should | Every fetch refused: "You do not have permission to call UrlFetchApp.fetch. Required permissions: .../auth/script.external_request". Saving a manifest with a new scope grants nothing; the script ran on its old three |
| After consent, by hand (`allowlistTest`) | PASS | The script's own list refused `https://example.com/`, the paid refresh path and an `http` address before any request. Asked directly, Google refused `https://example.com/` and `https://sandbox.plaid.com/transactions/refresh`: "failed because the URL has not been whitelisted in the script manifest". The approved `accounts/get` address answered 400 (no key) |
| After consent, from a timer (`allowlistTestStart`, one minute) | PASS | The same three results, unattended. The timer removed itself: the Triggers page shows 0 |

So both layers hold on Google, by hand and unattended: the script's list, and the manifest allowlist enforced by Google, which also covers a path on an approved host that is not listed.

Found on the way: the editor shows its consent prompt once. Run again without granting, it runs on the old permissions and each fetch fails. The consent page was reached from the script's own authorization address (`ScriptApp.getAuthorizationInfo`), through a temporary function that was removed afterwards; the test file was put back to the repository's build and checked by hash.

### 18.6.1 Still to be shown on Google and against Plaid

| What | Needs |
| --- | --- |
| Real Sandbox answers: paging, balances, pending, modified, removed | The Sandbox key in Script Properties |
| The Sandbox accounts on the engine's list | The engine stops on an account that is not on its list. The Sandbox item's accounts have to be added to the synthetic spreadsheet's Accounts tab and config before the first real collection. Not built yet: the real account list is needed first |
| Unattended collection to commit on Google's timers | Both of the above |
| SnapTrade | Its key, and a first run on the Mac to confirm the response shapes. Its addresses are not in the allowlist yet |

### 18.7 Before any real institution: open security requirements

Not approved, listed so they are decided on purpose:
1. Where a real access token lives. Script Properties are plain text to anyone with edit access to the script project and to Google. Options to weigh: keep real tokens on the Mac only (collection by launchd), or accept Script Properties with the project owner-only and two-step sign-in on the Google account.
2. A separate script project and spreadsheet for production, so Sandbox and production share no settings.
3. Plaid production access is a paid or limited plan: what it costs and which products are billed per call.
4. A rule for rotating the key and for removing a connection.

## 19. Shadow comparison tool (Stage 1): built, run on a private export, nine items open

Status: approved by the owner (13 Dec 2026) as a local, read-only comparison from an .xlsx download. Built, tested on invented data, and run twice on one private export of the real spreadsheet (19.5). Not accepted yet: nine items are waiting for a review.

### 19.1 What it is

| File | What it is |
| --- | --- |
| `refresh-engine/xlsx.mjs` | Reads an .xlsx file with Node's built-ins only. No package, no network |
| `refresh-engine/shadow.mjs` | The comparison |
| `refresh-engine/shadow-cli.mjs` | The command |

It has no code that writes to a spreadsheet or opens the internet. No financial rule is written in it: both copies are read by the app's own decoder and turned into figures by the engine's own `derive`; what counts as spending is the app's own test.

```bash
node refresh-engine/shadow-cli.mjs --baseline ~/Downloads/existing.xlsx --out ~/MoneySpace-Shadow
```

```bash
node refresh-engine/shadow-cli.mjs --baseline ~/Downloads/existing.xlsx --candidate ~/Downloads/engine.xlsx --decisions ~/MoneySpace-Shadow/decisions.json --out ~/MoneySpace-Shadow
```

With one file it sets the hand-kept Spending tab against the records of the same file and looks for repeats inside it. With two it compares them.

Privacy: the report holds real figures. The command refuses to write it inside a git repository, refuses a spreadsheet kept inside one, and writes the file readable by the owner only. The screen shows counts and area names, never a figure, an account or a merchant.

### 19.2 What is compared

| Area | How |
| --- | --- |
| Accounts | By name: missing, extra, listed twice; type, institution, identifier, credit limit; balance, with the snapshot time of each side |
| Transactions | By identifier: missing, extra, and field by field (date, amount, account, category, type, status, kind). Records with no identifier are matched by account, day, amount and wording, count for count |
| Repeats | An identifier used twice. The same account, day, amount and wording more often in the candidate than in the baseline |
| Spending | By month and by category, from the records, in whole cents |
| How records are counted | Per month: spending, review, repayments, income, transfers, left out. This is where a repayment counted as spending, or income counted as a refund, shows |
| Money between own accounts | Pairs, matched cents, unpaired out and in, for repayments and for transfers and investment funding |
| Hand-kept summary | The Spending tab against the records of the same copy, both ways: different figures, a category only the summary lists, and a category (or whole month) only the records have. "Not listed" is reported as empty, never as zero. Neither side is assumed right. The report and the screen also give the coverage month by month, in counts: which side has the month, and how many categories are equal, different, or on one side only |
| Statements | Statement balance, minimum payment, due date, the pay-by date in the tab |
| Payment reminder | The engine's date, and that it is the due date less two calendar days |
| Totals | Cash, investments, debt, loans, net worth |
| Currency | A record that names a currency other than US dollars is reported. Nothing is converted |
| Protected tabs | India, household, rewards, reference tabs and any tab the app does not read: compared only as a mark of their contents. Their contents are not copied into the report. Any change stops acceptance |

A total is tied to the records behind it: the tool adds up what each record difference does to a month or category and says whether that equals the difference in the total, to the cent. A total that follows exactly is as explained as its records, and no more. This is what catches a missing record and a repeated one that cancel: the totals agree and the records do not.

### 19.3 Classes and acceptance

Every difference has an identifier, the records behind it, and one class: timing or freshness; provider coverage; pending versus posted; deliberate manual adjustment; existing database error; engine defect; unresolved.

Dates alone prove nothing. A later snapshot time or a later transaction date does not settle a difference. The tool classes a record that one copy lacks as "timing or freshness" only on coverage evidence given from outside (`--coverage`: the last day each copy is known to reach, per account, from collection or a statement). Such a record is then waiting: it is carried to the next comparison (`--previous`), where it is confirmed if present, counted as waiting again if the evidence still says it cannot be there, and unresolved if the copy now reaches past its date and still lacks it. Everything else is unresolved until the owner records a class, a reason and a disposition for it in the decisions file. An entry missing any of the three is ignored and counted.

A total is settled with its records only when they explain it to the cent. How records were counted, money moved, and totals that cannot be tied exactly each need a reason of their own.

Items to look at are not differences between the copies but still have to be seen: every decoder warning, every case of the same account, day, amount and wording more than once, a summary month the records do not cover, an empty summary tab when one copy is checked on its own, filled cells the file format cannot hold, accounts with no balance. Each needs `{ "reviewed": true, "note": "..." }` in the decisions file.

Accepted means all of: no unresolved difference; no engine defect (those are fixed and the comparison run again); no transaction identifier used twice; no protected tab changed or missing; nothing to look at left unreviewed. Settled means accepted and nothing still waiting for a later comparison. A difference can be recorded as an error in the existing data: the engine is never changed to reproduce it.

Also compared since the review of `c032a46`: every column of an account's row (owner and source included; a column holding a number or a password-manager link is reported as changed without its contents); a transaction's source, account identifier, description, subcategory and reference; the Spending tab entry by entry between copies, and categories only the summary has; the Transfers tab row by row; and, from the engine's own file, holdings one by one, holdings against the account balance of the same day, brokerage cash against its own listed account and counted once, and a provider's statement balance, minimum and due date against the Deadlines tab.

Limits, said plainly: the existing spreadsheet has no US holdings tab, so holdings are checked against balances and, between two engine files, one by one; there is nothing hand-kept to compare a single holding with. Pending transactions are never staged by the engine, so "pending versus posted" is a class the owner assigns, not one the tool can prove.

Tests: 15 on invented data, and 13 on the file reader. They include the cancelling pair, a one-cent difference followed through to its month, a repayment counted as spending, a refund with the wrong sign, a changed India tab, a repeated identifier, and the command writing outside the repository.

### 19.4 Stage 2: design only, not started

No real provider connection is made for this stage until the owner approves it.

1. A second script project and a spreadsheet it makes itself ("shadow"), separate from the Sandbox one. Production stays hand-made and is only ever downloaded.
2. Once, the owner pastes the production tabs' values into the shadow file. The engine adopts them.
3. Collection and the engine run on the shadow file on their timers for two statement cycles.
4. Each week the owner downloads both files at the same time and runs the comparison with both. The decisions file carries forward; a difference whose figures change gets a new identifier and has to be looked at again.
5. Acceptance at each weekly run is the rule in 19.3. Two full cycles accepted, with every balance verified by the engine, is the condition for putting migration to the owner as a separate decision.

The existing daily refresh and the rewards automation are not changed by any of this.

### 19.5 Results on the private export (13 Dec 2026), counts only

The same file was read both times. It was downloaded by hand; nothing was written to the spreadsheet, and the reports stay on the owner's Mac.

| | First run | Second run, after the fixes |
| --- | --- | --- |
| Accounts, transactions, deadlines | 16, 1,069, 5 | the same |
| Differences | 0 (categories only the records have were not checked) | 0 (checked both ways) |
| Transaction identifiers used twice | 0 | 0 |
| Decoder warnings | 2 | 0 |
| Possible repeats | 9 groups | the same 9 groups, same records, none reviewed |
| Accepted | no | no, for the 9 groups alone |

Coverage of the summary: 25 months, December 2024 to December 2026, no month missing inside that span. All 25 are in both the summary and the records. 170 month-and-category figures are equal to the cent, 0 differ, 0 are only in the summary, 0 only in the records, and 2 are on one side at zero, which is no difference in money. The months hold all 1,069 records, 568 of them counted as spending. The tab's 204 rows are 171 month-and-category figures: 30 of them are given in more than one row and are added up (33 rows more), and no row lacks a month or an amount. Of the 171, 170 are equal and one is a listed zero; the other zero is in the records alone. Eight rows carry the category "Uncategorized", written so in the sheet; none is blank.

What this does and does not show: the summary and the records of one copy agree with each other. It does not show that the records are complete or right, because both are in the same spreadsheet. That needs a second source: provider data or statements.

Conversion to the finance file, checked on the same export: 18 tabs, 202 columns with their headings and order unchanged, 22 of them blank in every row, 26,186 cells with none changed, and no cell left out. The file reads back as exactly what the sheet gives.

The nine groups: five are purchases (two with four records each) and four are pairs recorded as transfers. The same account, day, amount and wording is not proof of a repeat. A purchase can be made twice, and two transfers of one amount can be two real movements. For a transfer, the evidence is whether the other account shows one matching entry or two. Nothing was deleted, merged, left out or marked as reviewed.

The app that is live today ignores the `columns` list: it reads a new file as it reads an old one, and still skips a tab whose required column is blank in every row. The fix reaches it only with a deployment.
