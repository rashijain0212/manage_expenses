// Invented sample data in the same shape the Sheets API returns, so sample
// mode exercises the real decoder and calculations. None of it is real.

import { addDays, previousMonth } from "./dates.mjs";

export function sampleValues(today) {
  const month = today.slice(0, 7);
  const prior = previousMonth(month);
  const snapshot = addDays(today, -1);
  const inMonth = (day) => `${month}-${String(Math.min(day, Number(today.slice(8)))).padStart(2, "0")}`;
  return {
    accounts: [
      ["Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source", "Account last 4", "Vault item"],
      ["Everyday Checking", "Northgate Bank", "Bank", 6240.18, "", snapshot, "Sample connection", "4417", "Northgate checking"],
      ["Rainy Day Savings", "Northgate Bank", "Bank", 11800, "", snapshot, "Sample connection", "9021", "Northgate savings"],
      ["Share Checking", "Harbor Credit Union", "Bank", 1315.42, "", addDays(today, -5), "Sample connection"],
      ["Roth IRA", "Summit Brokerage", "Investment", 5120.77, "", snapshot, "Sample connection"],
      ["Health Savings", "Summit Brokerage", "Investment", 2030.1, "", snapshot, "Sample connection"],
      ["Cedar Card", "Cedar Financial", "Credit", 1230.55, 3000, snapshot, "Sample connection", "1005", "Cedar Card"],
      ["Maple Rewards Visa", "Maple Bank", "Credit", 964.2, 8000, snapshot, "Sample connection", "7730", ""],
      ["Birch Card", "Birch Lending", "Credit", "", 2500, "", "Manual entry"],
    ],
    spending: [
      ["Month", "Category", "Net USD", "Source"],
      [month, "Housing", 1650, "Northgate Bank"],
      [month, "Groceries", 284.36, "Maple Rewards Visa"],
      [month, "Shopping", 312.9, "Maple Rewards Visa"],
      [month, "Software & AI", 148, "Cedar Card"],
      [month, "Dining", 96.45, "Cedar Card"],
      [month, "Health & Wellness", 80, "Cedar Card"],
      [month, "Bank fees", 12, "Harbor Credit Union"],
      [month, "Transportation", 77.9, "Cedar Card"],
      [month, "Entertainment", 15.99, "Cedar Card"],
      [prior, "Housing", 1650, "Northgate Bank"],
      [prior, "Groceries", 402.11, "Maple Rewards Visa"],
      [prior, "Shopping", 188.4, "Maple Rewards Visa"],
      [prior, "Software & AI", 96, "Cedar Card"],
      [prior, "Dining", 143.2, "Cedar Card"],
      [prior, "Travel", 265, "Maple Rewards Visa"],
      [prior, "Health & Wellness", 160, "Cedar Card"],
    ],
    deadlines: [
      ["Account", "Due date", "Statement USD", "Minimum USD", "Status", "Notes", "Pay/check by"],
      ["Cedar Card", addDays(today, 6), "", "", "Check statement", "Sample row", addDays(today, 4)],
      ["Maple Rewards Visa", addDays(today, 19), 712.35, 35, "Upcoming", "Sample row", ""],
    ],
    transfers: [
      ["Date", "Description", "Amount USD", "Type"],
      [inMonth(2), "Sample remittance service", 400, "International transfer"],
      [inMonth(5), "Cedar Card repayment", 350, "Credit card repayment"],
    ],
    settings: [
      ["Key", "Value"],
      ["Data refreshed", snapshot],
      ["Source", "Sample data, not your finances"],
      ["Coverage", "Invented accounts for demonstration"],
      ["Credit score", 712],
      ["Credit score model", "Sample Score 2.0"],
      ["Credit score source", "Sample bureau"],
      ["Credit score date", snapshot],
      ["Payment history", 1],
      ["Reported utilization", 0.09],
      ["Total reported credit limit", 14000],
      ["Oldest account", "3 yr 2 mo"],
      ["Credit inquiries", 1],
      ["Favorite stores", "Greenleaf Market, Harbor Fuel"],
    ],
    zolve: [
      ["Date", "Time", "Merchant", "Amount USD", "Category", "Type", "Source", "Coverage"],
      [inMonth(3), "10:12", "Cloud Notes Pro", 48, "Software & AI", "Purchase", "Sample", ""],
      [inMonth(4), "19:40", "Corner Noodle House", 31.25, "Dining", "Purchase", "Sample", ""],
      [inMonth(5), "08:00", "Payment received", 350, "Card payment", "Payment", "Sample", ""],
      [inMonth(6), "14:05", "Stillwater Massage", 80, "Health & Wellness", "Purchase", "Sample", ""],
      [inMonth(7), "11:30", "Corner Noodle House", 12.5, "Dining", "Refund", "Sample", ""],
      [inMonth(8), "18:20", "CORNER NOODLE HOUSE #12", 22.4, "Dining", "Purchase", "Sample", ""],
      [inMonth(8), "09:15", "Riverside Grocer", 64.1, "Groceries", "Purchase", "Sample", ""],
      [inMonth(9), "09:40", "Riverside Grocer", 41.9, "Groceries", "Purchase", "Sample", ""],
    ],
    // Every account's individual purchases in one tab. The store names are
    // written the way statements write them, to show they are grouped.
    transactions: (() => {
      const two = previousMonth(prior);
      const day = (m, d) => `${m}-${String(d).padStart(2, "0")}`;
      const rows = [["Transaction ID", "Date", "Description", "Amount USD", "Category", "Subcategory", "Type", "Account", "Source"]];
      let n = 0;
      const add = (date, merchant, amount, category, type = "Purchase", account = "Maple Rewards Visa", sub = "") => rows.push([`S-${String(++n).padStart(4, "0")}`, date, merchant, amount, category, sub, type, account, "Sample"]);
      for (const [m, scale] of [[two, 1.1], [prior, 1.25], [month, 1]]) {
        const d = (x) => (m === month ? inMonth(x) : day(m, x));
        add(d(1), "GREENLEAF MARKET #204", Math.round(8840 * scale) / 100, "Groceries");
        add(d(2), "Greenleaf Market", Math.round(6420 * scale) / 100, "Groceries");
        add(d(3), "Harbor Fuel 0031", 41.2, "Transportation", "Purchase", "Maple Rewards Visa", "Gas");
        add(d(4), "PINE STREAM TV", 15.99, "Entertainment", "Purchase", "Cedar Card");
        add(d(4), "Cloud Notes Pro", 48, "Software & AI", "Purchase", "Cedar Card");
        add(d(5), "Northside General Store", Math.round(5210 * scale) / 100, "Shopping");
        add(d(6), "Northside General Store", 36.4, "Groceries");
        add(d(7), "QuickBite Delivery", Math.round(2890 * scale) / 100, "Dining", "Purchase", "Cedar Card", "Food delivery");
        add(d(8), "QUICKBITE DELIVERY*ORDER", 19.75, "Dining", "Purchase", "Cedar Card", "Food delivery");
        add(d(8), "City Rides", 14.6, "Transportation", "Purchase", "Cedar Card", "Rides");
        add(d(9), "City Rides", 22.1, "Transportation", "Purchase", "Cedar Card", "Rides");
        add(d(9), "Parcel Depot Online", Math.round(7460 * scale) / 100, "Shopping");
      }
      add(day(prior, 12), "Parcel Depot Online", 31.5, "Shopping", "Refund");
      add(day(prior, 14), "Skyline Air", 265, "Travel");
      add(inMonth(5), "Summit Brokerage transfer", 500, "Investment", "Transfer", "Everyday Checking");
      add(inMonth(5), "Cedar Card payment", 350, "Card payment", "Payment", "Everyday Checking");
      return rows;
    })(),
    offers: [
      ["Account", "Offer / benefit", "Reward", "Requirement", "Deadline / renewal", "Progress", "Status", "Notes", "Source", "Recorded"],
      ["Rainy Day Savings", "Savings interest", "4% a year, paid monthly", "", "", "", "Active", "Rate terms not yet verified", "", snapshot],
      ["Rainy Day Savings", "Monthly savings habit", "", "Move $300 or more each month", "", "", "Personal goal", "", "", snapshot],
      ["Maple Rewards Visa", "Welcome bonus", "$200 statement credit", "Spend $500 on purchases", addDays(today, 40), "$180 of $500", "In progress", "Progress counts verified purchases only", "", snapshot],
      ["Harbor Checking", "Monthly maintenance fee", "$8/month", "One posted deposit or transfer each month", "", "", "Not met this month", "Published account terms", "", snapshot],
      ["Harbor Checking", "Expected incoming transfer", "$250", "", "", "", "Expected", "", "", snapshot],
      ["Harbor Checking", "New account bonus", "$300", "Qualifying deposits, exact terms to confirm", "", "", "Unconfirmed", "", "", snapshot],
    ],
    benefits: [
      ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Source URL", "Checked"],
      ["Cedar Card", "Restaurants and entertainment", 5, "%", addDays(today, -40), addDays(today, 20), "$1,500 per quarter", "Activation required each quarter", "Verified", "", snapshot],
      ["Cedar Card", "Other purchases", 1, "%", "", "", "", "", "Verified", "", snapshot],
      ["Maple Rewards Visa", "Groceries (excluding warehouse clubs)", 3, "%", "", "", "", "", "Verified", "", snapshot],
      ["Maple Rewards Visa", "Gas and local transit", 2, "%", "", "", "", "", "Verified", "", snapshot],
      ["Maple Rewards Visa", "Other purchases", 1.5, "%", "", "", "", "", "Verified", "", snapshot],
      ["Birch Card", "Hotels", 7, "x points", "", "", "", "Points, not cash back", "Assumed, confirm card variant", "", snapshot],
      ["Birch Card", "Other purchases", 1, "%", "", "", "", "", "Tentative", "", snapshot],
    ],
    inAccounts: [
      ["Account", "Institution", "Type", "Balance INR", "Credit limit INR", "Snapshot", "Source", "Account last 4", "IFSC", "Vault item"],
      ["Lotus Savings", "Lotus Bank", "Bank", 184250.4, "", snapshot, "Statement", "4471", "LOTS0001234", "Lotus Bank savings"],
      ["Banyan Salary Account", "Banyan Bank", "Bank", 52310, "", snapshot, "Statement", "9902", "BNYN0000456", ""],
      ["Lotus Platinum Card", "Lotus Bank", "Credit", 12480.75, 150000, snapshot, "Statement", "3310", "", ""],
      ["Two-wheeler loan", "Banyan Bank", "Loan", 64000, "", snapshot, "Statement", "", "", ""],
      ["Sample Broker ledger", "Sample Broker", "Other liability", 1250, "", snapshot, "Statement", "", "", ""],
      ["Sample Gold App", "Sample Gold App", "Investment", "", "", "", "Email statement", "", "", ""],
    ],
    inTransactions: [
      ["Date", "Description", "Amount INR", "Category", "Type", "Account", "Source"],
      [addDays(today, -2), "Fresh Basket", 1840.5, "Groceries", "Purchase", "Lotus Savings", "Statement"],
      [addDays(today, -4), "City Power Board", 3150, "Utilities", "Purchase", "Lotus Savings", "Statement"],
      [addDays(today, -6), "Spice Garden", 2760, "Dining", "Purchase", "Lotus Platinum Card", "Statement"],
    ],
    inCashFlow: [
      ["Month", "Account", "Credits INR", "Debits INR", "Closing balance INR", "Notes"],
      [month, "Lotus Savings", 95000, 61200, 184250.4, ""],
      [prior, "Lotus Savings", 95000, 88400, 150450.4, ""],
    ],
    inSpending: [
      ["Month", "Category", "Net INR", "Source"],
      [month, "Groceries", 8420.5, "Lotus Savings"],
      [month, "Utilities", 3150, "Lotus Savings"],
      [month, "Dining", 2760, "Lotus Platinum Card"],
      [prior, "Groceries", 9105, "Lotus Savings"],
      [prior, "Travel", 14200, "Lotus Platinum Card"],
      [prior, "Utilities", 2980, "Lotus Savings"],
    ],
    inDeadlines: [
      ["Account", "Due date", "Statement INR", "Minimum INR", "Status", "Notes", "Pay/check by"],
      ["Lotus Platinum Card", addDays(today, 12), 12480.75, 625, "Upcoming", "Sample row", ""],
    ],
    inHoldings: [
      ["Source", "Type", "Name", "ISIN", "Quantity", "Average price INR", "Invested INR", "Last price INR", "Current value INR", "Profit/loss INR", "As of"],
      ["Sample Broker", "Stock", "ALPHATECH", "INE000A00001", 20, 115, 2300, 120, 2400, 100, snapshot],
      ["Sample Broker", "Mutual fund", "Sample Index Fund", "INF000C00003", 312.5, 40, 12500, 44.2, 13812.5, 1312.5, snapshot],
      ["Sample Gold App", "Lease certificate", "Gold lease, month 1", "", 0.24, "", "", "", "", "", snapshot],
      ["Sample Gold App", "Lease certificate", "Gold lease, month 2", "", 0.26, "", "", "", "", "", snapshot],
    ],
  };
}
