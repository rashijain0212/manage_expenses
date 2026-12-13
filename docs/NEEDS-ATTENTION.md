# MoneySpace: Needs attention

One section on Home that lists what needs a look. Every alert is a fixed rule over the records and reward rules already in the sheet. No model, no outside service, no new permission. Nothing in the sheet is changed, removed or hidden. Code: `src/alerts.mjs`. Tests: `tests/alerts.test.mjs` (invented records only).

## Phase 1: what is raised

Recency is counted from today's date, never from the newest record. When the individual transactions end more than 14 days before today, the section says where they end and that later charges are not checked yet.

| Alert | Raised when | Not raised when |
| --- | --- | --- |
| Possible subscription price increase, or decrease | There is evidence the charge is recurring: the sheet files the store under subscriptions or memberships and one exact amount was charged once a month two months running; or nothing files it so, and one exact amount was charged once a month three months running. Then the next month has exactly one charge from that store on that account at an amount it was not charging before, between half and double the old one, different by at least 2% and 25 cents, within 100 days of today. No yearly figure | Two equal purchases at an ordinary store. The amount moves every month (usage). A difference under 2% or 25 cents (tax, rounding). A skipped month. Two different new charges that month. The old price still being charged. The charge moved to another card |
| Subscription price increased, or went down | The above, and the new amount has been charged a second month running. Where the sheet files the charge as a subscription: shows the difference over a year. Where it is a pattern only: titled "Recurring charge increased", shows the difference per charge, no yearly figure | |
| Billing period may have changed | As a possible change, but the new charge is six times the old one or more, or a sixth or less. No yearly figure | |
| New recurring charge | The existing recurring-charge rule (`recurring` in `src/analytics.mjs`) finds a monthly charge the sheet files as a subscription, first charged within 100 days of today, on an account whose records start at least 31 days earlier. Shows a year's cost | The account's records begin with the charge. The charge is the new price of an older one |
| Possible new recurring charge | The same, where the charge is a pattern only (not filed as a subscription) or not monthly. No yearly figure | |
| Possible duplicate charge | Two or more purchases with the same account, day, amount and wording, $5.00 or more, within 90 days of today. From $1.00 to $4.99: three or more. Rows with the same transaction ID were already merged by the decoder | Another card, another day, a refund and its purchase, two small identical charges, anything under $1.00 |
| Reward rules need checking (one per card) | A current rule has no source, no check date, a check date over 90 days old, a review date that has passed (this comes first, however recent the check), a status that is not verified, a cap with no remaining amount recorded, eligibility not established, or a membership with nothing recorded. Or a rule ended in the last 100 days and the card has no later period of the same benefit | Activation: the existing reminder covers it. Household members' cards: see below |
| Fees, offers and reward dates | The existing rules (`benefitActions` in `src/benefits.mjs`): a maintenance fee that is not being avoided, an open offer with a requirement or a deadline, a rate that ends or starts within the reminder window, a rate that needs activation. The separate "Don't miss your benefits" panel is gone: these are listed here once | |

The same benefit, for an ended rule: the same wording once a period label is set aside ("Q4", a year, a month, "promotional"), the same cap group, or both rules being part of a rotating quarterly series, where the category changes by design. A different benefit that starts later does not count.

A refund from the same store on or after the new price is named in the price alert. A possible duplicate whose records carry different times says so.

Household members' cards stay on the card guide, under the existing household authorization. They raise nothing on Home, and no household transaction or balance is read here. Household reward reminders on Home would be a separate, separately approved option.

With figures hidden, no amount, rate or sheet text that may hold a figure appears in a title, a detail or a supporting record (tested).

## Order

Price increase, fee or deadline that costs money, possible duplicate, new recurring charge, billing period, reward rules past review, other reminders, other reward rules, price decrease. Four are shown; the rest are under "more".

## What the user can do

Each alert opens to the records or rules it rests on. Three actions:

- Mark reviewed: kept in the section under "Reviewed", no longer among the open ones.
- Resolved, Dismiss: no longer listed. "Show again" brings both back.

An alert's fingerprint is made from what it rests on: the account and the records' own transaction IDs (or day and amount where there is none). For a price: the old-price charges shown, the first charge at the new price, the charge that confirmed it, any refund since, whether it is possible or confirmed, and whether the sheet files it as a subscription. For a duplicate: every identical record. For a recurring charge: its first three charges. For reward rules: each rule and what is wrong with it. So an alert that was dismissed comes back when the evidence changes: a third identical record, a possible price change that repeats, a refund after the change, another rule on the card. Further months at a price already confirmed are not new evidence and do not bring it back.

## What is stored

In the browser's local storage, under `moneyspace.alerts.<fingerprint of the data source>`: for each alert acted on, a 14-character fingerprint, a status and a day. No store, amount, account or rule, and not the source's ID. Status is kept apart for the sample, each spreadsheet, each Drive account, and each country's figures. Entries older than 400 days are dropped when read.

It is not synchronised. An alert dismissed on one device is still open on another. Carrying it across devices would go through the private manual-data design, later.

## Limits

- A store that bills several things in one month is skipped for price changes unless exactly one new amount appears.
- A price change needs individual transactions. A month known only as totals cannot show one.
- Unused benefits are covered as far as the Account Offers tab records progress and deadlines.
- Annual card fees: see the next section.

## Annual fee dates: a schema requirement, not built

The app cannot warn about an upcoming annual fee because the sheet does not record when a card's fee is charged. It never works a date out from anything else. To support it, the reward data would need, per card, in `Card Benefits` or a small tab of its own:

| Column | Values | Meaning |
| --- | --- | --- |
| `Annual fee USD` | money, blank | The fee. Blank: not recorded. `0`: no fee |
| `Annual fee date` | date, blank | The next day it is charged, from the issuer or a statement. Blank: not recorded, and no reminder is shown |
| `Annual fee source`, `Annual fee checked` | URL, date | Where and when it was confirmed |

This is a proposal for the rewards research that maintains the sheet. Nothing reads these columns yet, and the production spreadsheet is not changed by this branch.

## Phase 2 (not built)

Personal merchant baselines from complete months, and a look-back for rewards using the rules in force on the transaction date, confirmed eligibility, known caps and supported channels. No guaranteed figure where activation, cap use or card availability is unknown.
