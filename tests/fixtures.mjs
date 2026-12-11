// Synthetic fixtures only. No real balances, merchants or IDs belong here.
import { decode } from "../src/schema.mjs";

export const TODAY = "2026-12-11";

export function values(overrides = {}) {
  const v = {
    accounts: [
      ["Account", "Institution", "Type", "Balance USD", "Credit limit USD", "Snapshot", "Source"],
      ["Checking", "Alpha Bank", "Bank", 1000.1, "", "2026-12-10", "Connected"],
      ["Savings", "Alpha Bank", "Bank", 2000.2, "", "2026-12-10", "Connected"],
      ["Empty Checking", "Beta Bank", "Bank", 0, "", "2026-12-10", "Connected"],
      ["IRA", "Gamma Invest", "Investment", 5000, "", "2026-12-10", "Connected"],
      ["Red Card", "Red Issuer", "Credit", 400, 1000, "2026-12-10", "Connected"],
      ["Blue Card", "Blue Issuer", "Credit", 100, 4000, "2026-12-10", "Connected"],
      ["Grey Card", "Grey Issuer", "Credit", "", 2000, "", "Manual entry"],
      ["No Limit Card", "Plain Issuer", "Credit", 50, "", "2026-12-10", "Connected"],
    ],
    spending: [
      ["Month", "Category", "Net USD", "Source"],
      ["2026-12", "Housing", 1500, "Alpha Bank"],
      ["2026-12", "Groceries", 200.5, "Red Card"],
      ["2026-12", "Groceries", -20.5, "Red Card refund"],
      ["2026-12", "Software & AI", 120, "Red Card"],
      ["2026-12", "Bank fees", 10, "Beta Bank"],
      ["2026-11", "Housing", 1500, "Alpha Bank"],
      ["2026-11", "Groceries", 300, "Red Card"],
      ["2026-11", "Software & AI", 60, "Red Card"],
      ["2026-10", "Housing", 1500, "Alpha Bank"],
    ],
    deadlines: [
      ["Account", "Due date", "Statement USD", "Minimum USD", "Status", "Notes", "Pay/check by"],
      ["Red Card", "2026-12-18", "", "", "Check statement", "", "2026-12-16"],
      ["Blue Card", "2026-12-31", 90, 25, "Upcoming", "", ""],
    ],
    transfers: [
      ["Date", "Description", "Amount USD", "Type"],
      ["2026-12-02", "Remit Co", 500, "International transfer"],
      ["2026-12-07", "Red Card repayment", 250, "Credit card repayment"],
    ],
    settings: [["Key", "Value"], ["Data refreshed", "2026-12-10"], ["Credit score", "Unavailable"], ["Source", "Test"]],
    offers: [
      ["Account", "Offer / benefit", "Reward", "Requirement", "Deadline / renewal", "Progress", "Status", "Notes", "Source", "Recorded"],
      ["Alpha", "Savings interest", "5% reported", "", "", "", "Active, rate unconfirmed", "", "", ""],
      ["Savings", "Monthly savings", "", "Move $500 each month", "", "", "Personal goal", "", "", ""],
      ["Blue Card", "Welcome bonus", "$200", "Spend $500", "2026-12-20", "$120 of $500", "In progress", "", "", ""],
      ["Red Card", "Gift card", "$200", "", "", "", "Used, pending confirmation", "", "", ""],
      ["New Bank Checking", "Welcome offer", "$400", "Qualifying deposits", "", "", "Unconfirmed", "", "", ""],
    ],
    benefits: [
      ["Card", "Benefit / category", "Rate", "Unit", "Start", "End / duration", "Cap", "Conditions / notes", "Status", "Source URL", "Checked"],
      ["Red Card", "Restaurants and entertainment", 0.05, "%", "2026-10-01", "2026-12-31", "$1,500 per quarter", "Activation required", "Verified", "", "2026-12-10"],
      ["Red Card", "Grocery stores (excluding Target)", 5, "%", "2027-01-01", "2027-03-31", "", "Activation required", "Verified", "", ""],
      ["Red Card", "Other purchases", "1%", "%", "", "", "", "", "Verified", "", ""],
      ["Blue Card", "Groceries", 3, "%", "", "", "", "", "Verified", "", ""],
      ["Blue Card", "Old launch offer", 9, "%", "2026-01-01", "2026-06-30", "", "", "Verified", "", ""],
      ["Blue Card", "Other purchases", 2, "%", "", "first 365 days", "", "", "User-reported", "", ""],
      ["Grey Card", "Hotels", 7, "x points", "", "", "", "", "Assumed", "", ""],
    ],
    zolve: [
      ["Date", "Time", "Merchant", "Amount USD", "Category", "Type", "Source", "Coverage"],
      ["2026-12-03", "", "Tool Shop", 20, "Shopping", "Purchase", "Manual", ""],
      ["2026-12-07", "", "Payment received", 250, "Card payment", "Payment", "Manual", ""],
    ],
    ...overrides,
  };
  // The Card Benefits tab as the sheet displays it: a cell formatted as a
  // percentage stores 0.05 and shows "5%".
  v.benefitsFormatted ??= (v.benefits ?? []).map((row) => row.map((cell) => (cell === 0.05 ? "5%" : String(cell))));
  return v;
}

export const model = (overrides) => decode(values(overrides));
