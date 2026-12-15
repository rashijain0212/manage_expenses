// "What should I pay next?" and the insight list. Everything is a deterministic
// rule over recorded data. Nothing here initiates a payment or predicts a score.

import { formatCents, formatPercent, sumCents } from "./money.mjs";
import { daysBetween, formatDate, formatMonth, previousMonth, relativeDays } from "./dates.mjs";
import {
  cards as buildCards, categoryAmount, deadlines as buildDeadlines, freshness, isPartialMonth, limitedCoverage,
  monthSpending, months, openDeadlines, payToReach, totals,
} from "./calc.mjs";

export const HIGH_UTILIZATION = 0.3;

export function paymentPlan(model, today, { masked = false } = {}) {
  const money = (cents) => formatCents(cents, { masked, currency: model.currency });
  const pct = (ratio) => formatPercent(ratio, { masked });
  const cash = totals(model).cash;
  const items = [];
  for (const card of buildCards(model, today)) {
    const d = card.deadline;
    if (d && d.state === "overdue") {
      items.push({
        priority: 1, tone: "bad", account: card.name, amount: d.statement, payBy: d.payBy,
        amountLabel: d.statement === null ? "Check statement" : "Statement balance",
        title: `Confirm the ${card.name} payment now`,
        why: `The official due date was ${formatDate(d.due)} (${relativeDays(d.daysToDue)}) and your records do not show it as paid.`,
        action: "Open the issuer app. If it is unpaid, pay at least the minimum today, then update the status in your sheet.",
      });
    } else if (d && d.statement === 0 && d.state !== "paid") {
      // A statement recorded as zero is already covered: nothing to pay.
    } else if (d && (d.state === "past-target" || d.state === "due-soon")) {
      const covered = d.statement !== null && cash >= d.statement;
      items.push({
        priority: 2, tone: "warn", account: card.name, amount: d.statement, payBy: d.payBy,
        amountLabel: d.statement === null ? "Check statement" : "Statement balance",
        // Without a confirmed amount this is a check, not a bill: the current
        // balance is never presented as the amount to pay.
        title: d.statement === null
          ? (d.state === "past-target" ? `Check the ${card.name} statement today` : `Check the ${card.name} statement by ${formatDate(d.payBy)}`)
          : (d.state === "past-target" ? `Pay ${card.name} today` : `Pay ${card.name} by ${formatDate(d.payBy)}`),
        why: d.state === "past-target"
          ? `Your personal target of ${formatDate(d.payBy)} has passed. The official due date is ${formatDate(d.due)} (${relativeDays(d.daysToDue)}).`
          : `Your target is ${formatDate(d.payBy)} (${relativeDays(d.daysToPayBy)}), ${daysBetween(d.payBy, d.due)} days before the official due date of ${formatDate(d.due)}.`,
        action: d.statement === null
          ? "The amount due is not recorded. Check the statement in the issuer app. If something is due, pay the statement balance in full if you can."
          : covered
            ? `Paying the full statement balance of ${money(d.statement)} avoids interest. Recorded bank cash covers it.`
            : `The statement balance is more than recorded bank cash. Pay at least the minimum${d.minimum === null ? "" : ` of ${money(d.minimum)}`} and as much of the statement as you can.`,
      });
    } else if (d && d.state === "upcoming" && d.statement !== null && d.statement > 0) {
      items.push({
        priority: 3, tone: "info", account: card.name, amount: d.statement, payBy: d.payBy, amountLabel: "Statement balance",
        title: `Plan to pay the ${card.name} statement in full`,
        why: `Paying the statement balance by the due date avoids interest. Target ${formatDate(d.payBy)}, official due date ${formatDate(d.due)}.`,
        action: cash >= d.statement ? "Recorded bank cash covers it." : "Recorded bank cash does not cover it yet, so plan the transfer early.",
      });
    } else if (!d && card.balance !== null && card.balance > 0) {
      items.push({
        priority: 3, tone: "info", account: card.name, amount: null, payBy: null, amountLabel: "Check statement",
        title: `Find the ${card.name} due date`,
        why: `This card has a recorded balance of ${money(card.balance)} but no due date in your sheet.`,
        action: "Check the due date and statement balance in the issuer app and add them to the Deadlines tab.",
      });
    }
    if (card.utilization !== null && card.utilization > HIGH_UTILIZATION) {
      const amount = payToReach(card.balance, card.limit, HIGH_UTILIZATION);
      items.push({
        priority: 4, tone: "info", account: card.name, amount, payBy: card.closing, amountLabel: "Optional, to reach 30%", optional: true,
        title: `Optional early payment on ${card.name}`,
        why: `Current utilization is ${pct(card.utilization)}. A payment before the statement closes lowers the balance the issuer reports. This is separate from the amount due and not needed to avoid interest.`,
        action: card.closing
          ? `The statement closes ${formatDate(card.closing)}. Pay before then if your cash flow allows.`
          : "The statement closing date is not recorded. Check it in the issuer app first, and only pay early if your cash flow allows.",
      });
    }
    if (card.apr && card.balance !== null && card.balance > 0 && d && d.state === "overdue") {
      items.push({
        priority: 5, tone: "warn", account: card.name, amount: card.balance, payBy: null, amountLabel: "Current balance",
        title: `${card.name} may be accruing interest`,
        why: `A payment is past due and your sheet records an APR of ${card.apr} for this card.`,
        action: "Paying this balance down first reduces interest. Confirm the rate and balance with the issuer.",
      });
    }
  }
  return items.sort((a, b) => a.priority - b.priority || String(a.payBy ?? "9").localeCompare(String(b.payBy ?? "9")));
}

const FALLBACK_TIPS = [
  { title: "Check your credit reports", what: "You can review your reports from all three bureaus for free.", why: "Errors on a report can lower a score without you knowing.", action: "Look for accounts or late payments you do not recognize and dispute them." },
  { title: "Space out new credit applications", what: "Each application can add a hard inquiry.", why: "Several inquiries in a short time can weigh on a score.", action: "Apply only when a new account clearly helps you." },
  { title: "Keep older no-fee cards open", what: "Account age and total available credit both count.", why: "Closing an old card shortens your history and raises utilization.", action: "Keep no-annual-fee cards open with a small occasional purchase." },
  { title: "Review annual fees before they post", what: "Some cards charge a yearly fee.", why: "A fee is only worth paying if you use the benefits.", action: "Check each card's fee date and decide ahead of time." },
];

function isoWeek(today) {
  const [y, m, d] = today.split("-").map(Number);
  return Math.floor((Date.UTC(y, m - 1, d) / 86400000 + 3) / 7);
}

// Returns ranked insights. Each has what happened, why it matters and what to do.
export function insights(model, today, { masked = false } = {}) {
  const money = (cents) => formatCents(cents, { masked, currency: model.currency });
  const pct = (ratio) => formatPercent(ratio, { masked });
  const list = [];
  const sums = totals(model);
  const cardList = buildCards(model, today);
  const open = openDeadlines(buildDeadlines(model, today));
  const fresh = freshness(model, today);
  const add = (rank, tone, tags, item) => list.push({ rank, tone, tags, ...item });

  const urgent = open.filter((d) => ["overdue", "past-target", "due-soon"].includes(d.state));
  if (urgent.length) {
    const overdue = urgent.filter((d) => d.state === "overdue").length;
    add(1, overdue ? "bad" : "warn", ["bills", "credit"], {
      title: overdue ? `${overdue} payment${overdue > 1 ? "s" : ""} past the official due date` : `${urgent.length} card payment${urgent.length > 1 ? "s" : ""} coming up`,
      what: urgent.map((d) => `${d.account}: target ${formatDate(d.payBy)}, due ${formatDate(d.due)}`).join(". ") + ".",
      why: "A payment made on time is the largest factor in credit scores, and paying the statement in full avoids interest.",
      action: "Pay or confirm each one by its target date.", account: urgent.map((d) => d.account).join(", "), page: "credit",
    });
  }

  const known = open.filter((d) => d.statement !== null);
  const owed = sumCents(known.map((d) => d.statement));
  if (known.length && owed > sums.cash) {
    add(1, "bad", ["bills"], {
      title: "Recorded cash does not cover upcoming statements",
      what: `Confirmed statement balances total ${money(owed)} and recorded bank cash is ${money(sums.cash)}.`,
      why: "A shortfall can mean a missed payment or interest.", action: "Move money early or plan which card to pay in full first.", account: "Bank accounts", page: "credit",
    });
  }

  for (const d of open.filter((x) => x.statement === null && x.due)) {
    add(2, "warn", ["bills", "credit"], {
      title: `${d.account} statement amount needs confirmation`,
      what: `The payment due ${formatDate(d.due)} has no confirmed statement amount in your sheet.`,
      why: "The current balance is not the amount due, so the dashboard will not guess it.",
      action: "Check the statement balance in the issuer app.", account: d.account, page: "credit",
    });
  }

  // Money owed outside cards and loans has no bill to remind about it, so
  // it gets an action of its own even without a due date.
  for (const a of model.accounts.filter((a) => a.type === "liability" && a.balance > 0)) {
    add(2, "warn", ["owed"], {
      title: `Settle the ${a.name} balance`, what: `${money(a.balance)} is recorded as owed, with no due date.`,
      why: "A balance like this can keep adding late charges until it is cleared.", action: "Check the latest amount with the institution and pay it there.", account: a.name, page: "accounts",
    });
  }

  if (fresh.level !== "fresh") {
    add(2, "warn", ["data"], {
      title: fresh.level === "unknown" ? "Bank data date is unknown" : `Bank data is ${fresh.age} days old`,
      what: !fresh.snapshot ? "Your sheet does not record when balances were last updated."
        : fresh.balancesBehind ? `The sheet says it was refreshed on ${formatDate(fresh.snapshot, { year: true })}, but no connected balance has changed since ${formatDate(fresh.balancesAsOf, { year: true })}.`
        : `The latest bank snapshot in your sheet is from ${formatDate(fresh.snapshot, { year: true })}. The daily refresh has not updated it since.`,
      why: "Balances and spending may have changed since then.", action: "Check that the daily refresh ran, then reload.", account: "All accounts", page: "settings",
    });
  }

  // A connected account left behind by the refresh, while the others moved on.
  const behind = fresh.lagging.filter((a) => a.snapshot && /connect|live|sync|linked|feed/i.test(a.source ?? ""));
  if (behind.length) {
    add(3, "warn", ["data"], {
      title: `${behind.length} connected account${behind.length > 1 ? "s were" : " was"} not updated`,
      what: behind.map((a) => `${a.name}: last balance ${formatDate(a.snapshot)}`).join(". ") + ".",
      why: "The other accounts were refreshed later, so the connection for these may need attention.", action: "Reconnect or check these accounts at the source.", account: behind.map((a) => a.name).join(", "), page: "accounts",
    });
  }

  for (const card of cardList.filter((c) => c.utilization !== null && c.utilization > HIGH_UTILIZATION)) {
    add(3, "warn", ["credit", "planner"], {
      title: `${card.name} utilization is ${pct(card.utilization)}`,
      what: `The recorded balance is ${money(card.balance)} of a ${money(card.limit)} limit.`,
      why: "High reported utilization can weigh on a score. This is the current balance, which may differ from what the bureaus see.",
      action: `Reducing the balance by ${money(payToReach(card.balance, card.limit, HIGH_UTILIZATION))} before the statement closes would bring it to 30%. Check the closing date first.`,
      account: card.name, page: "credit",
    });
    add(6, "info", ["credit"], {
      title: `Ask about a limit increase on ${card.name}`,
      what: "A higher limit lowers utilization for the same spending.",
      why: "Some issuers use a hard inquiry for this, which can lower a score for a while.",
      action: "Ask the issuer whether the request is a soft or hard inquiry before you submit it. Approval is not guaranteed.",
      account: card.name, page: "credit",
    });
  }

  if (sums.missing.length) {
    add(4, "warn", ["data", "credit"], {
      title: `${sums.missing.length} account balance${sums.missing.length > 1 ? "s are" : " is"} missing`,
      what: `${sums.missing.map((a) => a.name).join(", ")} ${sums.missing.length > 1 ? "have" : "has"} no recorded balance.`,
      why: "Net worth and utilization leave these out, so they are partial figures.",
      action: "Add the balance to the Accounts tab when you have it.", account: sums.missing.map((a) => a.name).join(", "), page: "accounts",
    });
  }

  const month = months(model)[0];
  if (month) {
    const current = monthSpending(model, month);
    for (const fee of current.categories.filter((c) => /\bfees?\b/i.test(c.category) && c.amount > 0)) {
      add(4, "warn", ["spending"], {
        title: `${money(fee.amount)} in ${fee.category.toLowerCase()} recorded`,
        what: `${formatMonth(month)} includes ${money(fee.amount)} under ${fee.category}${fee.sources.length ? ` (${fee.sources.join(", ")})` : ""}.`,
        why: "Account fees can often be waived with a minimum balance or direct deposit.",
        action: "Check the bank's waiver rules or ask for a refund.", account: fee.sources.join(", ") || fee.category, page: "spending",
      });
    }
    const software = /software|subscription|\bai\b/i;
    const now = categoryAmount(model, month, software);
    const before = categoryAmount(model, previousMonth(month), software);
    // Only when both months cover the same institutions.
    const comparable = !limitedCoverage(model, month) && !limitedCoverage(model, previousMonth(month));
    if (comparable && now > 0 && before > 0 && now > before) {
      const partial = isPartialMonth(month, today);
      add(5, "info", ["spending"], {
        title: partial ? "Software spending is already above last month" : "Software spending went up",
        what: `${money(now)} recorded in ${formatMonth(month)}${partial ? " so far" : ""}, against ${money(before)} for all of ${formatMonth(previousMonth(month))}.`,
        why: "Subscriptions renew quietly and can overlap.", action: "Review the charges and cancel any plan you no longer use.", account: "Software", page: "spending",
      });
    }
    if (current.housing > 0) {
      add(8, "info", ["spending"], {
        title: `${money(current.excludingHousing)} spent outside housing`,
        what: `${formatMonth(month)} recorded spending is ${money(current.total)}, of which ${money(current.housing)} is housing.`,
        why: "Housing is fixed, so the rest is the part you can adjust.", action: "See the category breakdown.", account: "All categories", page: "spending",
      });
    }
  }

  // General tips are about US credit files, so they stay out of India. The
  // annual-fee tip appears only when the sheet records a card with a fee.
  const hasFee = [...(model.offers ?? []), ...(model.benefits ?? [])].some((r) => /annual fee/i.test(`${r.offer ?? ""} ${r.category ?? ""} ${r.requirement ?? ""} ${r.notes ?? ""}`) && !/no annual fee|\$0 annual fee/i.test(`${r.offer ?? ""} ${r.notes ?? ""}`));
  const tips = FALLBACK_TIPS.filter((t) => hasFee || !/annual fee/i.test(t.title));
  if (model.currency !== "INR" && list.filter((i) => i.tags.includes("credit")).length < 2) {
    const tip = tips[isoWeek(today) % tips.length];
    add(9, "info", ["credit", "general"], { ...tip, account: "All cards", page: "credit" });
  }
  return list.sort((a, b) => a.rank - b.rank);
}
