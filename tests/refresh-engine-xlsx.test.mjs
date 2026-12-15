import test from "node:test";
import assert from "node:assert/strict";
import { readXlsx } from "../refresh-engine/xlsx.mjs";
import { writeXlsx, zipOf } from "./fakexlsx.mjs";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const WB = `<workbook ${NS}><sheets><sheet name="Hand Built" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELS = '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/></Relationships>';
const handBuilt = (sheet, extra = []) => zipOf([
  { name: "xl/workbook.xml", text: WB }, { name: "xl/_rels/workbook.xml.rels", text: RELS },
  { name: "xl/worksheets/sheet1.xml", text: sheet }, ...extra,
]);

test("round trip: several sheets in order, odd names, values", () => {
  const blank26 = Array(26).fill("");
  const sheets = [
    { name: "Red Card & Co", rows: [
      ["Date", "Merchant", "Amount", "Paid"],
      ["2026-12-01", "Corner Grocer", 31.4, true],
      ["2026-12-02", "Meridian Bank", -20.5, false],
      ["", "", "", ""],
      ["x", "", "y", ""],
      ["only", 0.01],
      [...blank26, "far AA", "far AB"],
    ] },
    { name: "Second Sheet", rows: [["a", 1], ["b", 2]] },
    { name: "Third", rows: [["z"]] },
  ];
  const out = readXlsx(writeXlsx(sheets));
  assert.deepEqual(out.sheets.map((s) => s.name), ["Red Card & Co", "Second Sheet", "Third"]);
  const rows = out.sheets[0].rows;
  assert.equal(rows.length, 7);
  assert.ok(rows.every((r) => r.length === 28));
  assert.deepEqual(rows[1].slice(0, 4), ["2026-12-01", "Corner Grocer", 31.4, true]);
  assert.deepEqual(rows[2].slice(0, 4), ["2026-12-02", "Meridian Bank", -20.5, false]);
  assert.ok(rows[3].every((c) => c === ""));
  assert.deepEqual(rows[4].slice(0, 4), ["x", "", "y", ""]);
  assert.deepEqual(rows[5].slice(0, 3), ["only", 0.01, ""]);
  assert.deepEqual(rows[6].slice(24), ["", "", "far AA", "far AB"]);
  assert.deepEqual(out.sheets[1].rows, [["a", 1], ["b", 2]]);
  assert.deepEqual(out.sheets[2].rows, [["z"]]);
});

test("trailing empty rows are dropped and short rows padded", () => {
  const out = readXlsx(writeXlsx([{ name: "S", rows: [["a"], ["b", "c", "d"], ["", ""], [""]] }]));
  assert.deepEqual(out.sheets[0].rows, [["a", "", ""], ["b", "c", "d"]]);
});

test("inline strings, entities and line breaks", () => {
  const out = readXlsx(writeXlsx([{ name: "S", rows: [
    [{ inline: "Fish & <Chips> \"Red\" 'Card'" }, "Line one\nLine two", "  padded  ", { inline: " lead" }],
  ] }]));
  assert.deepEqual(out.sheets[0].rows[0], ["Fish & <Chips> \"Red\" 'Card'", "Line one\nLine two", "  padded  ", " lead"]);
});

test("dates and date-times, 1900 system", () => {
  const rows = [[{ date: "2026-12-13" }, { date: "2024-02-29" }, { date: "1900-03-01" }, { dateTime: "2026-12-13T08:05:09" }, { dateTime: "2024-02-29T23:59:59" }]];
  const out = readXlsx(writeXlsx([{ name: "S", rows }]));
  assert.deepEqual(out.sheets[0].rows[0], ["2026-12-13", "2024-02-29", "1900-03-01", "2026-12-13T08:05:09", "2024-02-29T23:59:59"]);
});

test("dates and date-times, 1904 system", () => {
  const rows = [[{ date: "2026-12-13" }, { date: "2024-02-29" }, { dateTime: "2026-12-13T08:05:09" }, 5]];
  const out = readXlsx(writeXlsx([{ name: "S", rows }], { date1904: true }));
  assert.deepEqual(out.sheets[0].rows[0], ["2026-12-13", "2024-02-29", "2026-12-13T08:05:09", 5]);
});

test("stored and deflated zips read the same", () => {
  const sheets = [{ name: "S", rows: [["Red Card", 31.4, { date: "2026-12-13" }]] }];
  const a = readXlsx(writeXlsx(sheets, { deflate: true }));
  const b = readXlsx(writeXlsx(sheets, { deflate: false }));
  assert.deepEqual(a, b);
  assert.deepEqual(a.sheets[0].rows[0], ["Red Card", 31.4, "2026-12-13"]);
});

test("formula cells return the cached value", () => {
  const out = readXlsx(writeXlsx([{ name: "S", rows: [[1, { formula: "A1+2", value: 3 }, { formula: 'B1&"x"', value: "3x" }]] }]));
  assert.deepEqual(out.sheets[0].rows[0], [1, 3, "3x"]);
});

test("not a zip, and zip without workbook.xml", () => {
  assert.throws(() => readXlsx(Buffer.from("id,amount\n1,2\n")), /Not an \.xlsx file/);
  assert.throws(() => readXlsx(new Uint8Array(0)), /Not an \.xlsx file/);
  assert.throws(() => readXlsx(zipOf([{ name: "hello.txt", text: "hi" }])), /Not an \.xlsx file/);
});

test("too many entries is refused as too large", () => {
  const buf = zipOf([{ name: "a", text: "a" }]);
  buf.writeUInt16LE(10001, buf.length - 22 + 10);
  assert.throws(() => readXlsx(buf), /too large/);
});

test("cells without r attributes are read in sequence", () => {
  const sheet = `<worksheet ${NS}><sheetData><row><c t="inlineStr"><is><t>Red Card</t></is></c><c><v>5</v></c></row><row/><row><c t="b"><v>1</v></c><c/><c><v>2.5</v></c></row></sheetData></worksheet>`;
  const out = readXlsx(handBuilt(sheet));
  assert.equal(out.sheets[0].name, "Hand Built");
  assert.deepEqual(out.sheets[0].rows, [["Red Card", 5, ""], ["", "", ""], [true, "", 2.5]]);
});

test("rich text runs join and phonetic runs are ignored", () => {
  const sst = `<sst ${NS}><si><r><t>Meridian </t></r><r><rPr><b/></rPr><t>Bank</t></r><rPh sb="0" eb="1"><t>IGNORED</t></rPh></si><si><t>Plain</t></si></sst>`;
  const sheet = `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>`;
  const out = readXlsx(handBuilt(sheet, [{ name: "xl/sharedStrings.xml", text: sst }]));
  assert.deepEqual(out.sheets[0].rows, [["Meridian Bank", "Plain"]]);
});

test("built-in numFmtId 14 is a date, 18 (time) stays a number, errors become text", () => {
  const styles = `<styleSheet ${NS}><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="18"/></cellXfs></styleSheet>`;
  const serial = (Date.UTC(2026, 11, 13) - Date.UTC(1899, 11, 30)) / 86400000;
  const sheet = `<worksheet ${NS}><sheetData><row r="1"><c r="A1" s="1"><v>${serial}</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1" t="e"><v>#DIV/0!</v></c></row></sheetData></worksheet>`;
  const out = readXlsx(handBuilt(sheet, [{ name: "xl/styles.xml", text: styles }]));
  assert.deepEqual(out.sheets[0].rows, [["2026-12-13", 0.5, "#DIV/0!"]]);
});

test("custom formats: quoted and bracketed parts are ignored", () => {
  const styles = `<styleSheet ${NS}><numFmts count="3"><numFmt numFmtId="170" formatCode="0.00&quot; days&quot;"/><numFmt numFmtId="171" formatCode="[$-409]h:mm:ss"/><numFmt numFmtId="172" formatCode="mmm yyyy"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="172"/></cellXfs></styleSheet>`;
  const sheet = `<worksheet ${NS}><sheetData><row r="1"><c r="A1" s="1"><v>3</v></c><c r="B1" s="2"><v>0.25</v></c><c r="C1" s="3"><v>46369</v></c></row></sheetData></worksheet>`;
  const out = readXlsx(handBuilt(sheet, [{ name: "xl/styles.xml", text: styles }]));
  assert.deepEqual(out.sheets[0].rows, [[3, 0.25, "2026-12-13"]]);
});
