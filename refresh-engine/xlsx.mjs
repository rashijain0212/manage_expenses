// Small .xlsx reader with no dependencies. Reads a spreadsheet the owner downloaded
// from Google Sheets. Only node: built-ins are used.
import { inflateRawSync } from "node:zlib";

const MAX_BYTES = 200 * 1024 * 1024; // zip-bomb guard: biggest allowed uncompressed entry
const MAX_ENTRIES = 10000;
const NOT_XLSX = "Not an .xlsx file.";

// Built-in number format ids that mean a date, a date with time, or a time only.
const DATE_IDS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, ...range(50, 58)]);
const DATETIME_IDS = new Set([22]);
const TIME_IDS = new Set([18, 19, 20, 21, 45, 46, 47]);
function range(a, b) { return Array.from({ length: b - a + 1 }, (_, i) => a + i); }

// ---- ZIP: walk the central directory found from the end of the file ----
function openZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(NOT_XLSX);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error("ZIP64 files are not supported.");
  if (count > MAX_ENTRIES) throw new Error("Zip has too many entries (too large).");
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error(NOT_XLSX);
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, {
      method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20),
      usize: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42),
    });
    if (buf.readUInt32LE(p + 24) > MAX_BYTES) throw new Error("Zip entry is too large.");
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  // Returns the entry as text, or null when the file is not in the zip.
  return (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(start, start + e.size);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = inflateRawSync(raw, { maxOutputLength: MAX_BYTES });
    else throw new Error("Unsupported zip compression method " + e.method + ".");
    return data.toString("utf8").replace(/^\uFEFF/, "");
  };
}

// ---- small XML helpers (regex based, enough for spreadsheet files) ----
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
  });
}
function attr(tag, name) {
  const m = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')").exec(tag);
  return m ? decode(m[1] ?? m[2]) : null;
}
// Every <name ...> or <name .../> start tag (attributes only).
function tags(xml, name) {
  return [...xml.matchAll(new RegExp("<" + name + "\\b([^>]*?)/?>", "g"))].map((m) => m[1]);
}
// All text inside <t> elements, skipping phonetic <rPh> runs.
function textOf(xml) {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  return [...clean.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((m) => decode(m[1] ?? "")).join("");
}

// ---- date handling ----
function formatKind(code) {
  const c = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "").toLowerCase();
  if (/[yd]/.test(c)) return /[hs]/.test(c) ? "datetime" : "date";
  if (/[hs]/.test(c)) return "time";
  return /m/.test(c) ? "date" : null;
}
// For each cell style index, "date", "datetime", "time" or null.
function styleKinds(styles) {
  const custom = new Map();
  for (const t of tags(styles, "numFmt")) custom.set(Number(attr(t, "numFmtId")), attr(t, "formatCode") ?? "");
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles);
  return tags(block ? block[1] : "", "xf").map((t) => {
    const id = Number(attr(t, "numFmtId") ?? 0);
    if (custom.has(id)) return formatKind(custom.get(id));
    if (DATE_IDS.has(id)) return "date";
    if (DATETIME_IDS.has(id)) return "datetime";
    if (TIME_IDS.has(id)) return "time";
    return null;
  });
}
function serialToText(serial, kind, is1904) {
  // The 1900 system wrongly counts a 29 Feb 1900, so serials from 61 on start at 1899-12-30.
  const base = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial >= 61 ? 30 : 31);
  const iso = new Date(base + Math.round(serial * 86400) * 1000).toISOString();
  return kind === "date" ? iso.slice(0, 10) : iso.slice(0, 19);
}

function colIndex(ref) {
  let n = 0;
  for (const ch of /^[A-Za-z]+/.exec(ref)[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

// ---- sheet ----
function readSheet(xml, strings, kinds, is1904) {
  const grid = new Map(); // row index -> array of cells
  let nextRow = 0;
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rNum = attr(row[1], "r");
    const ri = rNum ? Number(rNum) - 1 : nextRow;
    nextRow = ri + 1;
    const cells = grid.get(ri) ?? [];
    grid.set(ri, cells);
    let nextCol = 0;
    for (const c of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], "r");
      const ci = ref ? colIndex(ref) : nextCol;
      nextCol = ci + 1;
      const type = attr(c[1], "t") ?? "n";
      const body = c[2] ?? "";
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
      const raw = v ? decode(v[1]) : "";
      let value = "";
      if (type === "inlineStr") value = textOf(body);
      else if (raw === "") value = "";
      else if (type === "s") value = strings[Number(raw)] ?? "";
      else if (type === "b") value = raw === "1" || raw.toLowerCase() === "true";
      else if (type === "str" || type === "e") value = raw;
      else {
        const num = Number(raw);
        const kind = kinds[Number(attr(c[1], "s") ?? 0)];
        value = Number.isNaN(num) ? raw : kind === "date" || kind === "datetime" ? serialToText(num, kind, is1904) : num;
      }
      cells[ci] = value;
    }
  }
  const last = Math.max(-1, ...grid.keys());
  let rows = Array.from({ length: last + 1 }, (_, i) => Array.from(grid.get(i) ?? [], (x) => x ?? ""));
  while (rows.length && rows.at(-1).every((x) => x === "")) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => { while (r.length < width) r.push(""); return r; });
}

export function readXlsx(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const file = openZip(buf);
  const workbook = file("xl/workbook.xml");
  if (workbook === null) throw new Error(NOT_XLSX);
  const targets = new Map(tags(file("xl/_rels/workbook.xml.rels") ?? "", "Relationship").map((t) => [attr(t, "Id"), attr(t, "Target")]));
  const sst = file("xl/sharedStrings.xml");
  const strings = sst ? [...sst.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => textOf(m[1] ?? "")) : [];
  const kinds = styleKinds(file("xl/styles.xml") ?? "");
  const pr = tags(workbook, "workbookPr")[0];
  const is1904 = pr ? ["1", "true"].includes(attr(pr, "date1904")) : false;
  return {
    sheets: tags(workbook, "sheet").map((t) => {
      const target = targets.get(attr(t, "r:id"));
      const xml = target ? file(target.startsWith("/") ? target.slice(1) : "xl/" + target) : null;
      if (xml === null) throw new Error("Sheet file is missing from the .xlsx.");
      return { name: attr(t, "name") ?? "", rows: readSheet(xml, strings, kinds, is1904) };
    }),
  };
}
