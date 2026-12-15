# Rewards data contract

MoneySpace reads card rewards, offers and merchant knowledge from the spreadsheet and works out the answer from them. The app holds no reward rate, promotion date or issuer category. A row added or changed in the sheet changes the recommendation at the next refresh, with no code change.

Every example below is invented. Real cards, offers and merchants belong in the private spreadsheet only.

## General rules

- Headers are matched without regard to case. Column order does not matter. Extra columns are ignored.
- Every column marked optional may be left out of the tab or left blank in a row. A blank means "not recorded", never "no" and never zero.
- Dates are `YYYY-MM-DD`.
- Lists inside one cell are separated by commas or semicolons.
- The app never writes to these tabs.
- Do not record that an offer is activated, enrolled or within its cap unless there is evidence for this account. Leave it blank or write `Unknown`: the app then shows the reward as conditional.

## Tab: `Card Benefits` (exists; new columns are optional)

One row per reward rule.

| Column | Required | Values | Meaning |
| --- | --- | --- | --- |
| `Card` | yes | text | Card name as in the Accounts tab |
| `Benefit / category` | yes | text | What the rule covers, in words |
| `Rate` | yes | number | `5` for 5%. Not negative. Cash back not above 100 |
| `Unit` | yes | `%`, `points`, `miles`, `x` | `x` with `Stacking = Multiplies` is a multiplier |
| `Start` | optional | date | Rule is not used before this day |
| `End / duration` | optional | date | Rule is not used after this day |
| `Cap` | optional | text | For example `$1,500 per quarter` |
| `Conditions / notes` | optional | text | Shown to the user |
| `Status` | optional | text | `Verified`, `Unverified`, `Cap reached`, … |
| `Source URL` | optional | URL | Where the rule was read |
| `Checked` | optional | date | Last day the rule was confirmed |
| `Rule ID` | optional | text | Stable ID of the row |
| `Applies to` | optional | `Everyday`, `Merchants`, `Purchase types` | When set, decides how the rule is matched |
| `Merchants` | optional | list | Merchant names the rule names. Compared whole, through the Merchant Directory's aliases |
| `Purchase types` | optional | list of categories (see below) | Categories the rule covers |
| `Excluded merchants` | optional | list | Merchant names or categories the rule leaves out |
| `Payment method` | optional | `Wallet`, `Card`, `Any` | `Wallet`: phone wallet only. `Card`: card number or physical card only |
| `Card network` | optional | `Visa`, `Mastercard`, `Amex`, `Discover` | The network the card runs on. See "Card network" below |
| `Activation` | optional | `Required`, `Activated`, `Not needed`, `Unknown` | `Required` and `Unknown` make the reward conditional |
| `Verified` | optional | `Yes`, `No` | Overrides what `Status` says |
| `Cap group` | optional | text | Rules of one card with the same value share one cap |
| `Cap type` | optional | `Spending`, `Extra cashback`, `Statement credit` | What the cap limits: the purchases that earn the rate, the extra cash back itself, or the statement credit paid out. A statement-credit allowance is never read as a spending cap or a cashback cap, and shares nothing with one, even under the same `Cap group`. `Cap remaining` is then the credit still to be paid |
| `Cap remaining` | optional | money | What is left of the cap. `0` ends the rule. Blank means not recorded |
| `Stacking` | optional, new | blank, `Adds`, `Multiplies` | Blank: the rule is a rate of its own and the best one applies. `Adds`: added on top of the card's rate for the same purchase. `Multiplies`: multiplies what the card earned (a cashback match) |
| `Reward timing` | optional, new | `Immediate`, `Deferred` | `Deferred`: paid later, and left out of "most back now". Text naming a year, an annual payout or a certificate is read as deferred |
| `Membership required` | optional, new | text | For example `Store Plus membership` |
| `Membership held` | optional, new | `Yes`, `No`, blank | `No`: rule is not used. Blank: conditional |
| `Channel` | optional, new | `Online`, `In store`, `Portal`, blank | Enforced: the rule is left out when the purchase is made another way. When the user has not said where, it is a condition |
| `Next review` | optional, new | date | After this day the rule is shown as due for review |

Validation:

- A row without `Card`, or with a rate that is not a number, is not used.
- A rule that ends before it starts is not used.
- An end date that cannot be read makes the rule conditional, not open-ended.
- Two rules of one card for the same purchase do not add up unless one says `Stacking = Adds`.
- A quarterly rule needs `Start` and `End`. Enter the next quarter as its own row before it begins: each row switches on and off by its dates.

Examples:

| Card | Benefit / category | Rate | Unit | Start | End / duration | Cap | Status | Applies to | Purchase types | Activation | Cap type | Cap remaining | Stacking | Reward timing | Checked | Next review |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Red Card | Utilities (Q4) | 5 | % | 2026-10-01 | 2026-12-31 | $1,500 per quarter | Verified | Purchase types | Utilities, Internet and cable, Phone bill | Unknown | Spending | | | Immediate | 2026-12-12 | 2026-12-28 |
| Red Card | Restaurants (Q1) | 5 | % | 2027-01-01 | 2027-03-31 | $1,500 per quarter | Verified | Purchase types | Restaurants | Required | Spending | | | Immediate | 2026-12-12 | 2027-01-02 |
| Red Card | Other purchases | 1 | % | | | | Verified | Everyday | | Not needed | | | | Immediate | 2026-12-12 | |
| Red Card | Cashback Match (first year) | 2 | x | 2026-06-01 | 2027-06-01 | | Unverified | | | | | | Multiplies | Deferred | 2026-12-12 | |
| Blue Card | Phone wallet bonus | 1 | % | 2026-11-01 | 2027-01-31 | | Verified | Everyday | | Not needed | | | Adds | Immediate | 2026-12-12 | |

## Tab: `Household Card Benefits` (optional)

Cards that belong to someone else in the household. They are compared for rewards only. The app never adds them to balances, liabilities, net worth, credit use, spending, deadlines or the credit page's card list, and it looks up no balance or limit for them: those stay unknown.

Same columns and rules as `Card Benefits`, plus:

| Column | Required | Values | Meaning |
| --- | --- | --- | --- |
| `Owner` | yes, in practice | text | Shown before the card name ("Partner’s Amber Card") and on the scope selector |
| `Connection` | optional | text | For reference, for example `Not connected` |
| `Reward timing` | optional | `Immediate`, `Deferred` | As in Card Benefits |
| `Eligibility state` | optional | `Eligible`/`Confirmed`/`Verified`/`Yes`; `Not eligible`/`No`; any other text | Any other text means not established: the reward is conditional. `Not eligible` removes the rule |

These optional columns work in both benefit tabs:

| Column | Values | Meaning |
| --- | --- | --- |
| `Reward currency` | `Cashback`, `Points`, `Statement credit`, `Restricted` | Only cash back is ranked as cash. Points, statement credits and restricted currencies are listed apart and never converted. Without the column the `Unit` decides: `%`, `% cash back` and `% Daily Cash` are cash; `points`, `miles`, `x` are points; a unit such as `Club Cash` or `statement credit` is restricted |
| `Active days` | list of days of the month (`1`) or weekday names (`Friday`) | The rule applies only on those days |
| `Payment method` | `Apple Pay`, `Samsung Pay`, `Google Pay`, `Wallet`, `Card`, `Any` | A named wallet applies only when that wallet is chosen. `Wallet` is any phone wallet |
| `Channel` | `Online`, `In store`, `Portal` | `Portal`: only when booked through the issuer's portal |

A card with the same name in both tabs is treated as two cards, and their caps are never shared.

Example:

| Card | Benefit / category | Rate | Unit | Status | Applies to | Purchase types | Payment method | Cap | Cap group | Cap remaining | Owner | Connection | Reward timing | Eligibility state | Reward currency | Active days |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Amber Card | Gas stations | 3 | % | Verified | Purchase types | Gas | | $6,000 per year | Gas year | | Partner | Not connected | Immediate | Needs confirmation | Cashback | |
| Amber Card | Supermarkets | 3 | % | Verified | Purchase types | Groceries | | $6,000 per year | Groceries year | | Partner | Not connected | Immediate | Needs confirmation | Cashback | |
| Slate Card | Wallet purchases | 3 | % | Verified | Everyday | | Samsung Pay | | | | Partner | Not connected | Immediate | Eligible | Cashback | |
| Slate Card | Double day | 2 | x Club Cash | Verified | Everyday | | | | | | Partner | Not connected | Immediate | Eligible | Restricted | 1 |

## Tab: `Merchant Directory` (new, optional)

One row per merchant. It tells the app what a merchant sells and how it can be paid. Without the tab the app falls back on a short built-in list of well-known merchants and on the user's own transaction history; a row here always wins.

| Column | Required | Values | Meaning |
| --- | --- | --- | --- |
| `Merchant` | yes | text | The name the user would type or pick |
| `Aliases` | optional | list | Statement spellings and other names |
| `Services` | optional | list of categories, usual one first | What the merchant sells. The first is assumed; the user can switch to another |
| `Subcategory` | optional | text | Finer detail, for reference |
| `Wallet accepted` | optional | `Yes`, `No`, wallet names (`Apple Pay, Google Pay`), blank | `No`: rates that need a phone wallet are left out. Named wallets: those are accepted, others are not known. Blank or any other text: not known, so a wallet rate is shown as conditional. A row here replaces anything the app assumed about the merchant |
| `Card networks` | optional | list of `Visa`, `Mastercard`, `Amex`, `Discover` | When set, only these networks can be used: a card on another network is left out of the first choice and the backup. A card whose network is not recorded is shown as conditional with "Check that this card is one". Blank: nothing is assumed |
| `Card fee %` | optional | number 0–100 | Surcharge for paying by card |
| `Non-card discount USD` | optional | money | Saved per bill by not paying with a card (autopay from a bank account) |
| `Discount requires` | optional | text | For example `Autopay from a checking account` |
| `Notes` | optional | text | |
| `Source` | optional | URL | |
| `Checked` | optional | date | |
| `Next review` | optional | date | |

Categories the app knows: `Groceries`, `Restaurants`, `Food delivery`, `Wholesale clubs`, `Department stores`, `Shopping`, `Gas`, `Travel`, `Hotels`, `Streaming`, `Entertainment`, `Internet and cable`, `Phone bill`, `Utilities`, `Subscriptions`. Any other text is accepted as a category of its own: a rule covers it when the rule's `Purchase types` or `Benefit / category` uses the same words.

A rule about `Utilities` is offered for `Internet and cable` and `Phone bill` purchases with the condition that the issuer decides. To make a rule cover only some of them, list exactly those in `Purchase types`, or name the others in `Excluded merchants`.

Validation:

- A negative or above-100 card fee, or a negative discount, is not used.
- A merchant listed twice: the first row is used.
- A store and its website listed as two rows (`Bulk Barn` and `Bulk Barn.com`) are two merchants: a rule naming one does not apply to the other, and the plain name is treated as the physical store.
- Units as read: `Cashback %` is a percentage; `<name> points / USD` (or `per USD`) is points per dollar; `Restricted <name> Cash %` is a restricted currency earned as a percentage; `x` with `Stacking = Multiplies` is a multiple; `Statement credit USD` or `$` is a fixed amount. A `/ USD` unit, a `%`, or a `Reward currency` of points or cash back is never a fixed amount.
- A multiplier applies only where it fits: the payment method it names, the purchase types or merchants it lists (none listed means all), cash back only, and not once its cap is used up.
- An added rate with its own `Cap remaining` earns only on the part of the purchase that fits.
- A fixed amount of money is not a rate. Give it `Unit` = `$` and `Reward currency` = `Statement credit`: `7` then means $7, is listed beside the card and is never ranked against a percentage.

Examples:

| Merchant | Aliases | Services | Wallet accepted | Card networks | Card fee % | Non-card discount USD | Discount requires | Checked |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Northwind Fiber | NWF*INTERNET, Northwind Broadband | Internet and cable, Phone bill | Yes | | | 5.00 | Autopay from a checking account | 2026-12-12 |
| Lakeside Power | LKSD PWR | Utilities | No | | 2.5 | | | 2026-12-12 |
| Bulk Barn Club | BBC WHSE | Wholesale clubs | | Visa | | | | 2026-12-12 |
| Harbor Pet Clinic | | Veterinary | | | | | | 2026-12-12 |

## Tab: `Account Offers` (exists; no new columns)

Columns: `Account`, `Offer / benefit`, `Reward`, `Requirement`, `Deadline / renewal`, `Progress`, `Status`, `Notes`, `Source`, `Recorded`.

How a welcome bonus is used in a recommendation:

- It is mentioned beside the card's rate and never added to it.
- It is mentioned only when the offer is open, its `Status` and `Notes` do not say unconfirmed, unverified, tentative, reported, assumed or pending, and `Requirement` describes spending.
- `Progress` is shown as written. Use `$120 of $500`.
- A row whose `Status` says used, completed, earned or received, or whose deadline has passed, is not used.

## What the app shows for one purchase

- A scope selector when household cards exist: Household (default), My cards, the other owner's cards. Every card is shown with its owner.
- A primary card and a backup on a different card. The backup is another card's confirmed rate, even when that card's headline offer is conditional; a conditional backup is offered only when no other card has a confirmed rate.
- `Stacking = Adds` is added only when it is active, fits how the purchase is paid, and is the same currency and timing as the rate it adds to. Otherwise it is named as a separate reward.
- For each card: reward, how it must be paid, conditions, when the reward is paid, and why it was picked.
- Best verified: the best rate that depends on nothing unconfirmed.
- Best conditional: a higher rate that needs activation, an unrecorded cap, an issuer's category decision, a membership or an unverified rule, with each condition listed.
- Most back now, and what is paid later (a match), on separate lines.
- Points, never converted to cash.
- After fees and discounts: the card fee and the non-card discount from the Merchant Directory, with the bill size above which a card comes out ahead.
- When the merchant's category is unknown, the app asks the user and names the promotions that could apply.


## Card network

Optional column `Card network`, with the same header in `Card Benefits` and `Household Card Benefits`. It may sit anywhere after the existing columns.

- Values: `Visa`, `Mastercard`, `Amex`, `Discover`. `American Express`, `Master Card`, `MC` and longer forms such as `Visa Signature` are read as the same four. Leave it blank when the network is not confirmed.
- One filled row per card is enough: the value applies to every rule of that card in that tab. Filling every row is fine. Rows of one card must not disagree; the first filled row is used.
- It matters only at a merchant whose Merchant Directory row lists `Card networks`.
- Order of trust: this column, then the network recorded on the user's own account, then the card's name. For a household card the name counts only when it spells a network out (`... Visa ...`); nothing else is inferred from a household card's name.
- A network written in `Notes` is not read.

Example (invented):

| Card | Benefit / category | Rate | Unit | Applies to | Payment method | Owner | Card network |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Slate Card | Wallet purchases | 3 | % | Everyday | Samsung Pay | Partner | Visa |
| Slate Card | Other purchases | 1 | % | Everyday | | Partner | |

## Wallet acceptance

- A wallet rate at a merchant with no `Wallet accepted` value is shown as conditional, with "Only if <merchant> takes <wallet>", however the purchase is paid.
- Wallets are separate. `Wallet accepted` = `Samsung Pay` settles Samsung Pay only; an Apple Pay rate there stays conditional and says the directory lists Samsung Pay, not Apple Pay. To rule a wallet out, the cell must be `No` (no phone wallets at all); a single wallet cannot yet be marked as refused while another is accepted.

