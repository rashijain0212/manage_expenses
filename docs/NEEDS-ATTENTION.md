# MoneySpace: Needs attention

One section on Home that lists what needs a look. Every alert is a fixed rule over the records and reward rules already in the sheet. No model, no outside service, no new permission. Nothing in the sheet is changed, removed or hidden. Code: `src/alerts.mjs`. Tests: `tests/alerts.test.mjs` (invented records only).

## Phase 1: what is raised

| Alert | Raised when | Not raised when |
| --- | --- | --- |
| Subscription price increased, or went down | A store charged one exact amount, once a month, two months running, on one account. The next month has exactly one charge from that store on that account at an amount it was not charging before, between half and double the old one, and different by at least 2% and 25 cents. Within 100 days of the newest record | The amount moves every month (usage). The difference is smaller than 2% or 25 cents (tax, rounding). A month was skipped. The store has two different new charges that month. The old price is still being charged. The charge moved to another card |
| Billing period may have changed | As above, but the new charge is six times the old one or more, or a sixth or less | |
| New recurring charge | The existing recurring-charge rule (`recurring` in `src/analytics.mjs`) finds a charge whose first record is within 100 days of the newest record, and the account's records start at least 31 days before it | The account's records begin with the charge. The charge is the new price of an older one |
| Possible duplicate charge | Two or more purchases with the same account, day, amount and wording, $5.00 or more, within 90 days of the newest record. Rows with the same transaction ID were already merged by the decoder | Another card, another day, a refund and its purchase, under $5.00 |
| Reward rules need checking (one per card) | A current rule has no source, no check date, a check date over 90 days old, a review date that has passed, a status that is not verified, a cap with no remaining amount recorded, eligibility not established, or a membership with nothing recorded. Or a rule ended in the last 100 days and the card has no later period | Activation: the existing reminder covers it. Household members' cards: they stay on the card guide only |
| Fees, offers and reward dates | The existing rules (`benefitActions` in `src/benefits.mjs`): a maintenance fee that is not being avoided, an open offer with a requirement or a deadline, a rate that ends or starts within the reminder window, a rate that needs activation. The separate "Don't miss your benefits" panel is gone: these are listed here once | |

A refund from the same store on or after the new price is named in the price alert. A possible duplicate whose records carry different times says so.

## Order

Price increase, fee or deadline that costs money, possible duplicate, new recurring charge, billing period, reward rules past review, other reminders, other reward rules, price decrease. Four are shown; the rest are under "more".

## What the user can do

Each alert opens to the records or rules it rests on. Three actions:

- Mark reviewed: kept in the section under "Reviewed", no longer among the open ones.
- Resolved, Dismiss: no longer listed. "Show again" brings both back.

An alert that changes (another charge at the new price, another rule on the card) has a new fingerprint and is raised again.

## What is stored

In the browser's local storage, under `moneyspace.alerts`: for each alert acted on, a 14-character fingerprint, a status and a day. No store, amount, account or rule. Entries older than 400 days are dropped when read. This is the first thing kept there besides display preferences and the sheet's ID; it is a decision for review.

## Limits

- A store that bills several things in one month is skipped for price changes unless exactly one new amount appears.
- A price change needs individual transactions. A month known only as totals cannot show one.
- Annual card fees: the sheet has no column for a card's annual fee date, so only the fees recorded in the Account Offers tab are covered.
- Unused benefits are covered as far as the Account Offers tab records progress and deadlines.

## Phase 2 (not built)

Personal merchant baselines from complete months, and a look-back for rewards using the rules in force on the transaction date, confirmed eligibility, known caps and supported channels. No guaranteed figure where activation, cap use or card availability is unknown.
