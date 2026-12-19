/**
 * 批量表格导入（v2.14.0）的前端：读 CSV / XLSX、认列、整理成一行一个商品。
 *
 * XLSX 是 zip 包着的 XML：这里自己读 zip 目录，用浏览器自带的 DecompressionStream 解压，
 * 不加依赖。只读第一张工作表；单元格里嵌的图片不读（用「图片链接」列）。
 */
import { cleanPastedAmount, detectCurrency } from "./fxCalc.ts";

export type ImportField =
  | "orderNo"
  | "name"
  | "quantity"
  | "unitPrice"
  | "amount"
  | "currency"
  | "trackingNo"
  | "carrier"
  | "platform"
  | "forwarder"
  | "warehouse"
  | "orderedAt"
  | "imageUrl";

/** 表头别名（比较前去掉空格、标点，转小写）。 */
const ALIASES: Record<ImportField, string[]> = {
  orderNo: ["订单号", "订单编号", "采购单号", "orderno", "ordernumber", "orderid", "order", "po", "ponumber", "注文番号"],
  name: ["商品名", "商品名称", "商品", "品名", "名称", "item", "itemname", "product", "productname", "title", "商品名称规格"],
  quantity: ["数量", "件数", "qty", "quantity", "数"],
  unitPrice: ["单价", "unitprice", "price", "单品价格", "価格"],
  amount: ["金额", "实付", "实付金额", "小计", "合计", "总价", "amount", "total", "subtotal", "linetotal", "支付金额"],
  currency: ["币种", "货币", "currency"],
  trackingNo: ["国际段单号", "运单号", "单号", "追踪号", "物流单号", "快递单号", "trackingno", "trackingnumber", "tracking", "转运单号"],
  carrier: ["承运商", "物流公司", "快递公司", "carrier"],
  platform: ["平台", "采购来源", "来源", "店铺", "商城", "platform", "store", "shop", "marketplace"],
  forwarder: ["转运商", "转运", "集运", "forwarder"],
  warehouse: ["仓库", "转运仓", "warehouse"],
  orderedAt: ["下单日期", "下单时间", "日期", "订单日期", "orderdate", "date", "orderedat", "注文日"],
  imageUrl: ["图片", "商品图片", "图片链接", "图片地址", "主图", "image", "imageurl", "picture", "photo", "商品链接", "链接", "url", "link"],
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s　_\-/\\|:：·.,，。()（）[\]【】#＃*]/g, "");

/** 每一列是什么；认不出的是 null。一个字段只认第一列。 */
export function detectColumns(headers: string[]): (ImportField | null)[] {
  const taken = new Set<ImportField>();
  return headers.map((h) => {
    const n = norm(h || "");
    if (!n) return null;
    for (const [field, names] of Object.entries(ALIASES) as [ImportField, string[]][]) {
      if (taken.has(field)) continue;
      if (names.some((a) => n === norm(a))) {
        taken.add(field);
        return field;
      }
    }
    // 「商品名（英文）」「国际段单号 / 转运单号」这种：前缀对上也算。
    for (const [field, names] of Object.entries(ALIASES) as [ImportField, string[]][]) {
      if (taken.has(field)) continue;
      if (names.some((a) => norm(a).length >= 2 && n.startsWith(norm(a)))) {
        taken.add(field);
        return field;
      }
    }
    return null;
  });
}

/* ---------------- CSV ---------------- */

/** RFC 4180：引号里的逗号 / 换行 / 两个引号都认；自动认逗号、分号、制表符。 */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const firstLine = t.split(/\r?\n/, 1)[0] || "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0]![1] > 0 ? counts[0]![0] : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (quoted) {
      if (c === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/* ---------------- XLSX ---------------- */

export const MAX_XLSX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 200;
export const MAX_ENTRY_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
export const MAX_XLSX_ROWS = 10_000;
export const MAX_XLSX_COLS = 256;

type ZipEntry = { name: string; method: number; compSize: number; uncompSize: number; offset: number };

function zipEntries(buf: Uint8Array): Map<string, ZipEntry> {
  if (buf.length < 22) throw new Error("不是 XLSX 文件（读不到 zip 目录）");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 XLSX 文件（读不到 zip 目录）");
  const count = dv.getUint16(eocd + 10, true);
  if (count > MAX_ZIP_ENTRIES) throw new Error("XLSX 文件条目过多");
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, ZipEntry>();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p < 0 || p + 46 > buf.length) throw new Error("XLSX 文件损坏");
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("XLSX 文件损坏");
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const uncompSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const nextPos = p + 46 + nameLen + extraLen + commentLen;
    if (nextPos > buf.length) throw new Error("XLSX 文件损坏");
    if (uncompSize > MAX_ENTRY_UNCOMPRESSED_BYTES) throw new Error("XLSX 内容过大");
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, compSize, uncompSize, offset });
    p = nextPos;
  }
  return out;
}

async function zipRead(buf: Uint8Array, e: ZipEntry, remainingBudget: number): Promise<{ text: string; bytes: number }> {
  if (e.offset < 0 || e.offset + 30 > buf.length) throw new Error("XLSX 文件损坏");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new Error("XLSX 文件损坏");
  const localNameLen = dv.getUint16(e.offset + 26, true);
  const localExtraLen = dv.getUint16(e.offset + 28, true);
  const start = e.offset + 30 + localNameLen + localExtraLen;
  if (start < 0 || e.compSize < 0 || start + e.compSize > buf.length) throw new Error("XLSX 文件损坏");
  const data = buf.subarray(start, start + e.compSize);
  const maxBytes = Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, remainingBudget);
  if (e.method === 0) {
    if (data.byteLength > maxBytes) throw new Error("XLSX 内容过大");
    return { text: new TextDecoder().decode(data), bytes: data.byteLength };
  }
  if (e.method !== 8) throw new Error("XLSX 用了不支持的压缩方式");
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("XLSX 内容过大");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    merged.set(ch, off);
    off += ch.byteLength;
  }
  return { text: new TextDecoder().decode(merged), bytes: total };
}

function safeCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return "";
  }
  return String.fromCodePoint(cp);
}

function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => safeCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function isTagBoundary(ch: string | undefined): boolean {
  return ch === ">" || ch === "/" || ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function getXmlAttr(attrs: string, name: string): string | null {
  for (const q of ['"', "'"] as const) {
    const token = `${name}=${q}`;
    let from = 0;
    while (from < attrs.length) {
      const i = attrs.indexOf(token, from);
      if (i < 0) break;
      const prev = i > 0 ? attrs[i - 1]! : " ";
      if (prev === " " || prev === "\t" || prev === "\r" || prev === "\n") {
        const start = i + token.length;
        const end = attrs.indexOf(q, start);
        if (end >= 0) return attrs.slice(start, end);
        return null;
      }
      from = i + token.length;
    }
  }
  return null;
}

function forEachXmlElement(
  xml: string,
  tag: string,
  onEl: (attrs: string, body: string) => void,
): void {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf(open, pos);
    if (start < 0) break;
    const afterName = start + open.length;
    if (!isTagBoundary(xml[afterName])) {
      pos = afterName;
      continue;
    }
    const gt = xml.indexOf(">", afterName);
    if (gt < 0) break;
    if (xml[gt - 1] === "/") {
      onEl(xml.slice(afterName, gt - 1), "");
      pos = gt + 1;
      continue;
    }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0) break;
    onEl(xml.slice(afterName, gt), xml.slice(gt + 1, end));
    pos = end + close.length;
  }
}

/** <si> 里所有 <t> 拼起来（富文本有好几段）。 */
function texts(xml: string): string {
  const parts: string[] = [];
  forEachXmlElement(xml, "t", (_, body) => {
    parts.push(unescapeXml(body));
  });
  return parts.join("");
}

function resolveSheetPath(wb: string, rels: string): string | null {
  let rid: string | null = null;
  let pos = 0;
  while (pos < wb.length) {
    const start = wb.indexOf("<sheet", pos);
    if (start < 0) break;
    const afterName = start + 6;
    if (!isTagBoundary(wb[afterName])) {
      pos = afterName;
      continue;
    }
    const gt = wb.indexOf(">", afterName);
    if (gt < 0) break;
    const attrs = wb.slice(afterName, xmlTrimSlash(wb, gt));
    const found = getXmlAttr(attrs, "r:id");
    if (found) {
      rid = found;
      break;
    }
    pos = gt + 1;
  }
  if (!rid) return null;
  let target: string | null = null;
  pos = 0;
  while (pos < rels.length) {
    const start = rels.indexOf("<Relationship", pos);
    if (start < 0) break;
    const afterName = start + 13;
    if (!isTagBoundary(rels[afterName])) {
      pos = afterName;
      continue;
    }
    const gt = rels.indexOf(">", afterName);
    if (gt < 0) break;
    const attrs = rels.slice(afterName, xmlTrimSlash(rels, gt));
    if (getXmlAttr(attrs, "Id") === rid) {
      target = getXmlAttr(attrs, "Target");
      break;
    }
    pos = gt + 1;
  }
  if (!target) return null;
  if (target.includes("\\") || target.includes("\0")) throw new Error("XLSX 工作表路径不安全");
  const rawPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  const segments = rawPath.split("/");
  if (segments.some((s) => s === ".." || s === ".")) throw new Error("XLSX 工作表路径不安全");
  return segments.filter(Boolean).join("/");
}

function xmlTrimSlash(xml: string, gt: number): number {
  return gt > 0 && xml[gt - 1] === "/" ? gt - 1 : gt;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || "A";
  let n = 0;
  for (const ch of letters) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
    if (n - 1 >= MAX_XLSX_COLS) throw new Error("XLSX 列数超过上限");
  }
  return n - 1;
}

/** XLSX 第一张工作表 → 二维文字表。 */
export async function parseXlsx(data: ArrayBuffer | Uint8Array): Promise<string[][]> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (buf.length > MAX_XLSX_FILE_BYTES) throw new Error("XLSX 文件超过 10 MB 上限");
  const zip = zipEntries(buf);
  let totalUncompressed = 0;
  const read = async (name: string) => {
    const e = zip.get(name);
    if (!e) return null;
    const remaining = MAX_TOTAL_UNCOMPRESSED_BYTES - totalUncompressed;
    if (remaining < 0) throw new Error("XLSX 内容过大");
    const res = await zipRead(buf, e, remaining);
    totalUncompressed += res.bytes;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) throw new Error("XLSX 内容过大");
    return res.text;
  };
  let sheetPath = "xl/worksheets/sheet1.xml";
  const wb = await read("xl/workbook.xml");
  const rels = await read("xl/_rels/workbook.xml.rels");
  if (wb && rels) {
    const resolved = resolveSheetPath(wb, rels);
    if (resolved) sheetPath = resolved;
  }
  const sheet = await read(sheetPath);
  if (!sheet) throw new Error("XLSX 里找不到工作表");
  const sharedXml = await read("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedXml) {
    forEachXmlElement(sharedXml, "si", (_, body) => {
      shared.push(texts(body));
    });
  }

  const rows: string[][] = [];
  let rowCount = 0;
  forEachXmlElement(sheet, "row", (_, rowBody) => {
    rowCount += 1;
    if (rowCount > MAX_XLSX_ROWS) throw new Error("XLSX 行数超过上限");
    const row: string[] = [];
    let next = 0;
    forEachXmlElement(rowBody, "c", (attrs, body) => {
      const ref = getXmlAttr(attrs, "r");
      const validRef = ref && /^[A-Z]+\d+$/.test(ref) ? ref : null;
      const idx = validRef ? colIndex(validRef) : next;
      if (idx < 0 || idx >= MAX_XLSX_COLS) throw new Error("XLSX 列数超过上限");
      next = idx + 1;
      const type = getXmlAttr(attrs, "t") || "n";
      let v: string | undefined;
      forEachXmlElement(body, "v", (_, vBody) => {
        if (v === undefined) v = vBody;
      });
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = texts(body);
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else value = v != null ? unescapeXml(v) : "";
      while (row.length < idx) row.push("");
      row[idx] = value;
    });
    rows.push(row);
  });
  return rows.filter((r) => r.some((c) => c && c.trim() !== ""));
}

/* ---------------- 行 ---------------- */

export type ParsedRow = {
  /** 表格里的行号（第一行表头是 1） */
  row: number;
  orderNo: string;
  name: string;
  quantity: number | null;
  unitPrice: string | null;
  amount: string | null;
  currency: string | null;
  trackingNo: string;
  carrier: string;
  platform: string;
  forwarder: string;
  warehouse: string;
  orderedAt: string;
  imageUrl: string;
  problem: string | null;
};

export type ParsedTable = { headerRow: number; columns: (ImportField | null)[]; rows: ParsedRow[]; unknownHeaders: string[] };

/** 「USD 12.00」「JP¥11,000」「$12」→ 数字 + 币种。 */
export function parseMoney(raw: string): { value: string | null; currency: string | null; bad: boolean } {
  const t = raw.trim();
  if (!t) return { value: null, currency: null, bad: false };
  const value = cleanPastedAmount(t);
  if (!value || !/^\d+(\.\d+)?$/.test(value)) return { value: null, currency: detectCurrency(t), bad: true };
  return { value, currency: detectCurrency(t), bad: false };
}

/** Excel 日期序号（45627）→ 2024-12-01；其他原样。 */
export function excelDay(raw: string): string {
  const t = raw.trim();
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const n = Number(t);
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10);
  }
  return t;
}

/** 前 10 行里认得最多列的那行当表头。 */
export function toRows(table: string[][]): ParsedTable {
  let headerRow = 0;
  let best: (ImportField | null)[] = [];
  for (let i = 0; i < Math.min(10, table.length); i++) {
    const cols = detectColumns(table[i]!);
    if (cols.filter(Boolean).length > best.filter(Boolean).length) {
      best = cols;
      headerRow = i;
    }
  }
  if (!best.includes("name")) {
    return { headerRow: 0, columns: best, rows: [], unknownHeaders: [] };
  }
  const unknownHeaders = (table[headerRow] || []).filter((h, i) => h.trim() && !best[i]);
  const rows: ParsedRow[] = [];
  for (let i = headerRow + 1; i < table.length; i++) {
    const cells = table[i]!;
    const get = (f: ImportField) => {
      const idx = best.indexOf(f);
      return idx >= 0 ? (cells[idx] ?? "").trim() : "";
    };
    const qRaw = get("quantity").replace(/^[×xX*]\s*/, "");
    const quantity = qRaw ? (/^\d+$/.test(qRaw) ? Number(qRaw) : NaN) : null;
    const unit = parseMoney(get("unitPrice"));
    const amount = parseMoney(get("amount"));
    const curCell = get("currency").toUpperCase();
    const currency = (/^[A-Z]{3}$/.test(curCell) ? curCell : curCell ? detectCurrency(curCell) : null) || unit.currency || amount.currency;
    const name = get("name");
    let problem: string | null = null;
    if (!name) problem = "缺商品名";
    else if (quantity != null && !(Number.isInteger(quantity) && quantity >= 1 && quantity <= 9999)) problem = "数量看不懂";
    else if (unit.bad) problem = "单价看不懂";
    else if (amount.bad) problem = "金额看不懂";
    const img = get("imageUrl");
    rows.push({
      row: i + 1,
      orderNo: get("orderNo"),
      name,
      quantity: quantity != null && Number.isFinite(quantity) ? quantity : null,
      unitPrice: unit.value,
      amount: amount.value,
      currency,
      trackingNo: get("trackingNo").replace(/\s+/g, ""),
      carrier: get("carrier"),
      platform: get("platform"),
      forwarder: get("forwarder"),
      warehouse: get("warehouse"),
      orderedAt: excelDay(get("orderedAt")),
      imageUrl: /^https?:\/\//i.test(img) ? img : "",
      problem,
    });
  }
  return { headerRow: headerRow + 1, columns: best, rows, unknownHeaders };
}

/** 读文件：.csv / .txt 按文字，.xlsx 按表格。 */
export async function readTableFile(file: File): Promise<string[][]> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    if (file.size > MAX_XLSX_FILE_BYTES) throw new Error("XLSX 文件超过 10 MB 上限");
    return parseXlsx(await file.arrayBuffer());
  }
  if (lower.endsWith(".xls")) throw new Error("旧版 .xls 读不了，请在 Excel 里另存为 .xlsx 或 .csv");
  const buf = new Uint8Array(await file.arrayBuffer());
  // 先按 UTF-8；Excel 存的中文 CSV 常是 GBK，UTF-8 读出乱码时再试 GB18030。
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (utf8.includes("�")) {
    try {
      return parseCsv(new TextDecoder("gb18030").decode(buf));
    } catch {
      /* 浏览器不支持 GB18030：用 UTF-8 的结果 */
    }
  }
  return parseCsv(utf8);
}

/** 模板（带一行示例）。 */
export const TEMPLATE_CSV =
  "﻿订单号,下单日期,平台,商品名,数量,单价,金额,币种,国际段单号,转运商,仓库,图片链接\n" +
  "DEMO-PO-001,2026-12-01,美国亚马逊,Acme 手环,1,12.00,12.00,USD,DEMO-INT-0001,MyUS,美国仓,https://example.com/demo.jpg\n";

/** 送给服务端的一行。 */
export function toServerRow(r: ParsedRow) {
  return {
    row: r.row,
    orderNo: r.orderNo || null,
    platform: r.platform || null,
    orderedAt: r.orderedAt || null,
    name: r.name,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    amount: r.amount,
    currency: r.currency,
    trackingNo: r.trackingNo || null,
    carrier: r.carrier || null,
    forwarder: r.forwarder || null,
    warehouse: r.warehouse || null,
  };
}

export type ServerImportResult = {
  row: number;
  status: "created" | "duplicate" | "error";
  orderId?: string;
  orderItemId?: string;
  packageId?: string;
  message?: string;
};

/** 送到服务端建单。 */
export async function postTableImport(fileName: string, rows: ParsedRow[]): Promise<ServerImportResult[]> {
  const { boardFetch } = await import("./boardFetch.ts");
  const res = await boardFetch("/api/import/table", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName, rows: rows.map(toServerRow) }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; results?: ServerImportResult[] };
  if (!res.ok || !data.results) throw new Error(data.message || `导入失败（HTTP ${res.status}）`);
  return data.results;
}
