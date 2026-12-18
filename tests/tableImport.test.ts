/** v2.14.0 批量表格导入：CSV / XLSX 读取、认列、金额和币种、问题行。 */
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { detectColumns, excelDay, parseCsv, parseMoney, parseXlsx, TEMPLATE_CSV, toRows } from "../src/lib/tableImport.ts";

/** 最小 zip（存储或 deflate）。 */
function zip(files: Record<string, string>, deflate: boolean): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

const XLSX_FILES = {
  "xl/workbook.xml": `<workbook><sheets><sheet name="清单" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/data.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>订单号</t></si><si><t>商品名</t></si><si><t>数量</t></si><si><t>金额</t></si><si><r><t>Acme </t></r><r><t>手环 &amp; 表带</t></r></si><si><t>下单日期</t></si></sst>`,
  "xl/worksheets/data.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="F1" t="s"><v>5</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>DEMO-PO-1</t></is></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>2</v></c><c r="D2" t="str"><v>USD 24.00</v></c><c r="F2"><v>46357</v></c></row>
    <row r="3"/>
  </sheetData></worksheet>`,
};

describe("parseCsv", () => {
  it("handles quotes, BOM, CRLF and semicolons", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
    ]);
    expect(parseCsv("a;b\n1;2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv('a\tb\n"multi\nline"\t2')).toEqual([
      ["a", "b"],
      ["multi\nline", "2"],
    ]);
  });
});

describe("parseXlsx", () => {
  it.each([false, true])("reads the first sheet (deflate=%s)", async (deflate) => {
    const rows = await parseXlsx(zip(XLSX_FILES, deflate));
    expect(rows[0]).toEqual(["订单号", "商品名", "数量", "金额", "", "下单日期"]);
    expect(rows[1]).toEqual(["DEMO-PO-1", "Acme 手环 & 表带", "2", "USD 24.00", "", "46357"]);
    expect(rows).toHaveLength(2);
  });
  it("refuses something that is not a zip", async () => {
    await expect(parseXlsx(new TextEncoder().encode("hello"))).rejects.toThrow(/不是 XLSX/);
  });
});

describe("columns and rows", () => {
  it("knows Chinese and English headers", () => {
    expect(detectColumns(["订单号", "商品名称", "Qty", "单价", "实付", "币种", "国际段单号", "采购来源", "转运商", "仓库", "下单日期", "图片链接", "备注"])).toEqual([
      "orderNo",
      "name",
      "quantity",
      "unitPrice",
      "amount",
      "currency",
      "trackingNo",
      "platform",
      "forwarder",
      "warehouse",
      "orderedAt",
      "imageUrl",
      null,
    ]);
    expect(detectColumns(["Order No.", "Product Name", "Tracking Number", "Image URL"])).toEqual(["orderNo", "name", "trackingNo", "imageUrl"]);
  });

  it("finds the header row, reads money and currency, flags bad rows", () => {
    const t = toRows([
      ["2026-12 采购订单清单"],
      ["订单号", "商品名", "数量", "单价", "金额", "国际段单号", "图片链接", "备注"],
      ["DEMO-PO-1", "Acme 手环", "×1", "USD 12.00", "", "DEMO-INT 6083", "https://example.com/a.jpg", "x"],
      ["DEMO-PO-2", "Acme 耳机", "1", "", "JP¥11,000", "", "not a link", ""],
      ["DEMO-PO-3", "", "1", "", "", "", "", ""],
      ["DEMO-PO-4", "Acme 笔", "两个", "", "", "", "", ""],
      ["DEMO-PO-5", "Acme 滤网", "2", "abc", "", "", "", ""],
    ]);
    expect(t.headerRow).toBe(2);
    expect(t.unknownHeaders).toEqual(["备注"]);
    expect(t.rows[0]).toMatchObject({ row: 3, quantity: 1, unitPrice: "12.00", currency: "USD", trackingNo: "DEMO-INT6083", imageUrl: "https://example.com/a.jpg", problem: null });
    expect(t.rows[1]).toMatchObject({ amount: "11000", currency: "JPY", imageUrl: "" });
    expect(t.rows.slice(2).map((r) => r.problem)).toEqual(["缺商品名", "数量看不懂", "单价看不懂"]);
  });

  it("no product-name column → no rows", () => {
    expect(toRows([["a", "b"], ["1", "2"]]).rows).toEqual([]);
  });

  it("parses money and Excel dates; the template reads back", () => {
    expect(parseMoney("$1,234.50")).toEqual({ value: "1234.50", currency: "USD", bad: false });
    expect(parseMoney("")).toEqual({ value: null, currency: null, bad: false });
    expect(parseMoney("n/a").bad).toBe(true);
    expect(excelDay("46357")).toBe("2026-12-01");
    expect(excelDay("2026-12-01")).toBe("2026-12-01");
    const tpl = toRows(parseCsv(TEMPLATE_CSV));
    expect(tpl.rows).toHaveLength(1);
    expect(tpl.rows[0]).toMatchObject({ orderNo: "DEMO-PO-001", name: "Acme 手环", currency: "USD", forwarder: "MyUS", problem: null });
  });
});
