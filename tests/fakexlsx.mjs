// Test helper: writes a minimal but valid .xlsx (a zip of XML files) into a Buffer.
import { crc32, deflateRawSync } from "node:zlib";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// entries: [{ name, text }]. Returns a Buffer holding a real zip file.
export function zipOf(entries, { deflate = true } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, text } of entries) {
    const data = Buffer.from(text, "utf8");
    const body = deflate ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

function colName(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Serial number for a "YYYY-MM-DD[THH:MM:SS]" text, in the 1900 or 1904 system.
function serialOf(text, is1904) {
  const ms = Date.parse(text + (text.length > 10 ? "Z" : "T00:00:00Z"));
  const base = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, ms >= Date.UTC(1900, 2, 1) ? 30 : 31);
  return (ms - base) / 86400000;
}

// sheets: [{ name, rows }]; a cell is string | number | boolean | "" | { date } | { dateTime } | { inline } | { formula, value }
export function writeXlsx(sheets, { deflate = true, date1904 = false } = {}) {
  const shared = new Map();
  const sst = (s) => { if (!shared.has(s)) shared.set(s, shared.size); return shared.get(s); };
  const numCell = (ref, style, n) => `<c r="${ref}" s="${style}"><v>${n}</v></c>`;
  const cellXml = (ref, c) => {
    if (c === "" || c === null || c === undefined) return "";
    if (typeof c === "number") return numCell(ref, 0, c);
    if (typeof c === "boolean") return `<c r="${ref}" t="b"><v>${c ? 1 : 0}</v></c>`;
    if (typeof c === "string") return `<c r="${ref}" t="s"><v>${sst(c)}</v></c>`;
    if (c.date) return numCell(ref, 1, serialOf(c.date, date1904));
    if (c.dateTime) return numCell(ref, 2, serialOf(c.dateTime, date1904));
    if (c.inline !== undefined) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(c.inline)}</t></is></c>`;
    const f = `<f>${esc(c.formula)}</f>`;
    if (typeof c.value === "string") return `<c r="${ref}" t="str">${f}<v>${esc(c.value)}</v></c>`;
    return `<c r="${ref}">${f}<v>${c.value}</v></c>`;
  };
  const sheetXml = (rows) => {
    const out = rows.map((row, ri) => {
      const cells = row.map((c, ci) => cellXml(colName(ci) + (ri + 1), c)).join("");
      return cells ? `<row r="${ri + 1}">${cells}</row>` : "";
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${out}</sheetData></worksheet>`;
  };
  const sheetFiles = sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml(s.rows) })); // fills `shared`
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.size}" uniqueCount="${shared.size}">`
    + [...shared.keys()].map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("") + "</sst>";
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return zipOf([
    { name: "[Content_Types].xml", text: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
    { name: "_rels/.rels", text: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", text: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${REL}">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", text: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>` },
    { name: "xl/styles.xml", text: `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="22" applyNumberFormat="1"/></cellXfs></styleSheet>` },
    { name: "xl/sharedStrings.xml", text: sstXml },
    ...sheetFiles,
  ], { deflate });
}
