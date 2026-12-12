# Information architecture audit

Status: review of the pages as they stand on branch `feature/vault-expansion`, which includes the navigation simplification from pull request 2. Items marked "done" are in that branch; the rest are proposals, not built.

## One place for each thing

| Information or action | Canonical place | Elsewhere | State |
| --- | --- | --- | --- |
| Net worth, month's cash flow, next actions | Home | none | as is |
| Spending charts, categories, transactions, recurring charges | Spending | Home shows a folded "Spending overview" that links to Spending | done: folded by default |
| Balances and details of bank, investment and card accounts | Accounts | Cards › My cards repeats each card's balance, limit and dates | open: see 1 |
| Which card to use (own and household) | Cards › Use a card | none | done |
| Payment dates and what to pay | Cards › Payments | Home "Upcoming payments" lists the next three and links to Payments | done |
| Card rewards, offers and benefits | Cards › My cards | Home "Don't miss your benefits"; the guide's own conditions | open: see 2 |
| Credit score, utilisation, report facts | Cards › Credit health | none | done |
| Private account and card details | Vault | Links from Accounts and Settings | done: own tab on every width |
| Privacy, sign-out, data source, freshness | Settings | Header shows freshness and hide-amounts | as is |
| Import, storage tests, migration preview, data checks | Settings › Advanced data tools | none | done: folded |

## Remaining findings

1. **Credit cards appear twice with different detail.** Accounts lists every card with balance and limit; Cards › My cards lists them again with dates, rewards and offers. Proposal: Accounts keeps one line per card (name, balance, limit) and links to the card in My cards; My cards is the only place with dates, rewards and offers. The link already exists; the Accounts card rows still expand to a partial copy.
2. **Benefits are surfaced in two voices.** Home's "Don't miss your benefits" and the benefit rows under My cards are built from the same rules but worded separately. Proposal: Home keeps only benefits with a date or an action due, each linking to its card.
3. **The page is called "Credit & Bills" in the title and sidebar and "Cards" in the phone tab bar.** One name everywhere. Proposal: "Cards".
4. **Home's action list and "Upcoming payments" can name the same payment.** The first action is the next payment, and the panel beside it lists the same one. Proposal: the action list leaves out a payment that the panel already shows.
5. **Settings shows data freshness that the header also shows.** Keep the header line; Settings keeps the detail (source, last refresh, revision).
6. **Accounts groups by type (bank, investments, cards); the Vault will group by institution.** Proposal: both group by institution with the type as a label, so a bank's accounts, cards and Vault records line up under one name. This belongs with the Vault expansion.
7. **Country and owner.** India is outside the active finance scope, so finance pages have no country filter today. The Vault needs country and owner filters from the start; finance pages should gain them only if India returns to scope. Household cards stay recommendation-only and appear nowhere but Cards › Use a card.
8. **Explanatory text.** Hints under most panels repeat on every visit (pay-by date rule, sample-data notice, "tracked by hand"). Proposal: one line each, with the rest behind "More detail", as the card guide already does.
9. **Cards sub-navigation at 320px.** Four labels fit, two of them on two lines. Acceptable; shorter labels ("Use", "Pay", "Cards", "Health") would fit on one line if wanted.

## Not changed by any of this

Financial calculations, reward logic, data-coverage warnings, privacy mode, the Vault's encryption and locking, the daily refresh and the Drive migration switch.
