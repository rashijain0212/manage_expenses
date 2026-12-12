// Small HTML helpers. Every value that comes from the sheet goes through esc().

import { formatCents, formatPercent } from "../money.mjs";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const PATHS = {
  vault: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  spending: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  accounts: '<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
  credit: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  trend: '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>',
  bag: '<path d="M16 10a4 4 0 0 1-8 0"/><path d="M3.103 6.034h17.794"/><path d="M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z"/>',
  swap: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
  income: '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  flag: '<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/>',
};

export const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] ?? ""}</svg>`;

// Formatters bound to the privacy setting, so masking is applied in one place.
// Escaped text in which a web address becomes a short link, so a long
// address never fills a row. Only https links are made clickable.
export const rich = (text) => esc(text).replace(/https:\/\/[^\s<]+[^\s<.,;)]/g, (url) => ` <a href="${url}" target="_blank" rel="noopener noreferrer">${/mail|statement|pdf|certificate/i.test(url) ? "View statement" : "View source"}</a>`);

export function formatters(masked, currency = "USD") {
  return {
    currency, symbol: currency === "INR" ? "₹" : "$",
    money: (cents, unknown = "Not recorded") => esc(formatCents(cents, { masked, unknown, currency })),
    percent: (ratio, unknown = "Unknown") => esc(formatPercent(ratio, { masked, unknown })),
    // Bars are drawn with SVG attributes, which a strict style-src CSP allows.
    bar: (ratio, kind = "") => {
      const width = masked || ratio === null || !Number.isFinite(ratio) ? 0 : Math.max(0, Math.min(1, ratio)) * 100;
      return `<svg class="bar ${kind}" width="100%" height="8" aria-hidden="true" focusable="false"><rect class="bar-track" width="100%" height="8" rx="4"/>${width > 0 ? `<rect class="bar-fill" width="${Math.max(1.5, width).toFixed(2)}%" height="8" rx="4"/>` : ""}</svg>`;
    },
    masked,
  };
}

// One colour per spending category, the same on every page. Known names get
// a fixed slot; anything else is spread over the palette by a stable hash.
const CATEGORY_SLOTS = [[/rent|hous|mortgage/i, 0], [/grocer/i, 1], [/shop/i, 2], [/software|subscri|\bai\b/i, 3], [/dining|restaurant|food/i, 4], [/health|wellness|medical/i, 5], [/fee|uncategor|other/i, 6], [/travel|transport|transit/i, 7]];
const hash = (text) => { let h = 0; for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const SLOTS = 12;
export const colorKey = (name) => { for (const [pattern, slot] of CATEGORY_SLOTS) if (pattern.test(name)) return `k${slot}`; return `k${hash(name) % SLOTS}`; };

// One distinct colour per category across the whole app. Known names keep
// their usual slot; the rest take the next free one in alphabetical order, so
// two categories only share a colour once all twelve are in use.
export function palette(names) {
  const map = new Map(), used = new Set();
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  for (const name of list) {
    const fixed = CATEGORY_SLOTS.find(([pattern]) => pattern.test(name));
    if (fixed && !used.has(fixed[1])) { map.set(name, fixed[1]); used.add(fixed[1]); }
  }
  let next = 0;
  for (const name of list) {
    if (map.has(name)) continue;
    while (used.has(next) && used.size < SLOTS) next += 1;
    const slot = used.size < SLOTS ? next : hash(name) % SLOTS;
    map.set(name, slot); used.add(slot);
  }
  return (name) => (map.has(name) ? `k${map.get(name)}` : "k6");
}

// Up to two letters standing in for an institution logo.
export const avatar = (name) => {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
  return `<span class="avatar k${hash(words[0] ?? "") % 8}" aria-hidden="true">${esc(letters)}</span>`;
};

// Donut drawn with SVG attributes only. items: [{ value, key }]. No arcs when masked.
export function donut(items, masked) {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  let offset = 0;
  const arcs = masked || total <= 0 ? "" : items.filter((item) => item.value > 0).map((item) => {
    const share = (100 * item.value) / total;
    const length = Math.max(share - 0.7, 0.35);
    const arc = `<circle class="arc ${item.key}" r="15.915" cx="21" cy="21" fill="none" stroke-width="5.5" stroke-dasharray="${length.toFixed(2)} ${(100 - length).toFixed(2)}" stroke-dashoffset="${(25 - offset).toFixed(2)}"/>`;
    offset += share;
    return arc;
  }).join("");
  return `<svg class="donut-svg" viewBox="0 0 42 42" aria-hidden="true" focusable="false"><circle class="arc-track" r="15.915" cx="21" cy="21" fill="none" stroke-width="5.5"/>${arcs}</svg>`;
}

// Utilization ring. The colour comes from the card it sits on.
export function ring(ratio, masked) {
  const known = ratio !== null && Number.isFinite(ratio);
  const pct = known ? Math.max(0, Math.min(1, ratio)) * 100 : 0;
  const label = !known ? "?" : masked ? "••" : `${Math.round(ratio * 100)}%`;
  return `<svg class="ring" viewBox="0 0 42 42" aria-hidden="true" focusable="false"><circle class="ring-track" r="15.915" cx="21" cy="21" fill="none" stroke-width="4"/>${known && !masked && pct > 0 ? `<circle class="ring-fill" r="15.915" cx="21" cy="21" fill="none" stroke-width="4" stroke-linecap="round" stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="25"/>` : ""}<text class="ring-text" x="21" y="23.6" text-anchor="middle">${label}</text></svg>`;
}

export const stub = (iso) => {
  if (!iso) return '<div class="stub stub-empty" aria-hidden="true"><span class="stub-m">No</span><span class="stub-d">date</span></div>';
  const [, m, d] = iso.split("-").map(Number);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `<div class="stub" aria-hidden="true"><span class="stub-m">${names[m - 1]}</span><span class="stub-d">${d}</span></div>`;
};

export const panel = (title, body, { id = "", aside = "", cls = "" } = {}) =>
  `<section class="panel ${cls}"${id ? ` id="${id}"` : ""}><header class="panel-head"><h2>${esc(title)}</h2>${aside}</header>${body}</section>`;

export const empty = (title, text) => `<div class="empty"><strong>${esc(title)}</strong><p>${esc(text)}</p></div>`;
