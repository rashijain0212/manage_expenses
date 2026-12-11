// Dates are plain calendar days as "YYYY-MM-DD" strings. No time zones are
// involved in comparisons, so a due date never shifts by a day.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n) => String(n).padStart(2, "0");

function build(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

// Accepts ISO text, US m/d/yyyy, "Dec 18, 2026", or a Google Sheets serial number.
export function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 1 || value > 80000) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return build(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const text = String(value).trim();
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (m) return build(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return build(+m[3], +m[1], +m[2]);
  m = text.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    return month < 0 ? null : build(+m[3], month + 1, +m[2]);
  }
  return null;
}

// Accepts "2026-12", a full date, or a Sheets serial. Returns "YYYY-MM" or null.
export function parseMonth(value) {
  if (typeof value === "string") {
    const m = value.trim().match(/^(\d{4})-(\d{1,2})$/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad(+m[2])}`;
  }
  const date = parseDate(value);
  return date ? date.slice(0, 7) : null;
}

const dayNumber = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

export function addDays(iso, days) {
  const d = new Date((dayNumber(iso) + days) * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// Whole calendar days from `from` to `to`. Negative when `to` is earlier.
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

export function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function previousMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

const NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function formatDate(iso, { year = false } = {}) {
  if (!iso) return "Unknown";
  const [y, m, d] = iso.split("-").map(Number);
  return `${NAMES[m - 1]} ${d}${year ? `, ${y}` : ""}`;
}

export function formatMonth(month) {
  if (!month) return "Unknown";
  const [y, m] = month.split("-").map(Number);
  return `${FULL[m - 1]} ${y}`;
}

export function relativeDays(days) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}
