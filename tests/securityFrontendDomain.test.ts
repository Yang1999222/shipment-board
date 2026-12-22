import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { extractMail } from "../src/domain/extract.ts";
import {
  sessionMarkdown,
  type AnalysisData,
  type AnalysisSession,
} from "../src/lib/aiAnalysis.ts";
import { DEFAULT_PRIVACY, redactText } from "../src/lib/aiCatalog.ts";
import {
  clearSensitiveClientStorage,
  CURRENT_KEY,
  SESSIONS_KEY,
} from "../src/lib/aiSessions.ts";
import { boardFetch } from "../src/lib/boardFetch.ts";
import { dataUrlToFile, imgSources } from "../src/lib/clipboardImages.ts";
import { cleanOcrText, extractOcrFields, type OcrLine } from "../src/lib/ocrFields.ts";
import { parsePasteHeuristic } from "../src/lib/pasteParse.ts";
import { openBlankPopup, safeExternalUrl } from "../src/lib/safeUrl.ts";
import { readableMailBody } from "../src/lib/sourceOriginal.ts";
import {
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_XLSX_COLS,
  MAX_XLSX_FILE_BYTES,
  MAX_XLSX_ROWS,
  MAX_ZIP_ENTRIES,
  parseXlsx,
} from "../src/lib/tableImport.ts";

function buildZip(files: Record<string, string | Buffer>, deflate = false): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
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

describe("frontend/domain ReDoS hardening", () => {
  it("parsePasteHeuristic runs in linear time on Total: + 25k spaces", () => {
    const start = performance.now();
    const res = parsePasteHeuristic(`Total:${" ".repeat(25_000)}abc`);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    expect(res.candidates.map((c) => c.amount).filter((a) => a != null)).toEqual([]);
  });

  it("parsePasteHeuristic preserves normal amount detection", () => {
    const res = parsePasteHeuristic(
      "Amazon.com\nOrder #112-9001002-2002002\nTotal: USD 219.99",
    );
    expect(res.candidates[0]?.amount).toBe(219.99);
    const jp = parsePasteHeuristic(
      "Amazon.co.jp\n注文番号: 250-9001001-1001001\n合計：¥12800",
    );
    expect(jp.candidates[0]?.amount).toBe(12800);
  });

  it("extractMail bounds bodyText in heuristic fallback", () => {
    const start = performance.now();
    const got = extractMail({
      subject: "Generic notice",
      bodyText: `Total:${" ".repeat(30_000)}abc`,
    });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    expect(got.amount).toBeUndefined();
  });

  it("extractOcrFields finishes quickly on 30k spaces", () => {
    const line: OcrLine = {
      text: `${" ".repeat(30_000)}abc`,
      conf: 90,
      box: { x: 0, y: 0, w: 100, h: 20 },
    };
    const start = performance.now();
    const res = extractOcrFields([line]);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    expect(res.fields.find((f) => f.key === "amount")).toBeUndefined();
    expect(cleanOcrText("JPY 4 , 980")).toBe("JPY 4,980");
  });

  it("imgSources runs linearly on 10,000 unclosed <img tags", () => {
    const start = performance.now();
    const got = imgSources("<img ".repeat(10_000));
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    expect(got).toEqual([]);
  });

  it("readableMailBody strips script/style linearly on unclosed tags", () => {
    const start = performance.now();
    const out = readableMailBody("<script>".repeat(10_000));
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    expect(out).not.toContain("<script>");
    expect(readableMailBody("<STYLE>body{}</STYLE><p>您好</p>")).toContain("您好");
  });
});

describe("XLSX parser hardening", () => {
  it("rejects files over MAX_XLSX_FILE_BYTES", async () => {
    const oversized = new Uint8Array(MAX_XLSX_FILE_BYTES + 1);
    await expect(parseXlsx(oversized)).rejects.toThrow();
  });

  it("rejects zip archives exceeding MAX_ZIP_ENTRIES", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`f${i}.txt`] = "x";
    await expect(parseXlsx(buildZip(files))).rejects.toThrow(/条目过多/);
  });

  it("rejects path traversal in workbook relationship Target", async () => {
    const z = buildZip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="s" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="../secret.xml"/></Relationships>`,
      "secret.xml": `<worksheet><sheetData/></worksheet>`,
    });
    await expect(parseXlsx(z)).rejects.toThrow(/路径不安全/);
  });

  it("treats regex metacharacters in r:id literally", async () => {
    const z = buildZip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="s" r:id="rId(1)+"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId(1)+" Target="worksheets/s1.xml"/></Relationships>`,
      "xl/worksheets/s1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>`,
    });
    expect(await parseXlsx(z)).toEqual([["ok"]]);
  });

  it("rejects out-of-range/surrogate XML code points without throwing RangeError", async () => {
    const z = buildZip({
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a&#xD800;b&#99999999;c&#65;</t></is></c></row></sheetData></worksheet>`,
    });
    expect(await parseXlsx(z)).toEqual([["abcA"]]);
  });

  it("ignores column index >= MAX_XLSX_COLS and rejects rows > MAX_XLSX_ROWS", async () => {
    const badCol = buildZip({
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="IW1"><v>1</v></c></row></sheetData></worksheet>`,
    });
    // 只设了格式的远端列不读，也不让整张表导入失败。
    expect((await parseXlsx(badCol)).flat().join("")).toBe("");
    expect(MAX_XLSX_COLS).toBe(256);

    const manyRows = Array.from({ length: MAX_XLSX_ROWS + 1 }, () => "<row/>").join("");
    const badRow = buildZip({
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${manyRows}</sheetData></worksheet>`,
    });
    await expect(parseXlsx(badRow)).rejects.toThrow(/行数超过上限/);
  });

  it("rejects streaming deflate bomb exceeding MAX_ENTRY_UNCOMPRESSED_BYTES", async () => {
    const big = Buffer.alloc(MAX_ENTRY_UNCOMPRESSED_BYTES + 1024, 0x41);
    const z = buildZip({ "xl/worksheets/sheet1.xml": big }, true);
    // Tamper header uncompSize to 0 so the streaming byte counter is what stops it.
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    let eocd = z.length - 22;
    const cdOff = dv.getUint32(eocd + 16, true);
    dv.setUint32(cdOff + 24, 0, true);
    await expect(parseXlsx(z)).rejects.toThrow(/内容过大/);
  });

  it("rejects truncated central directory offsets safely", async () => {
    const z = buildZip({ "xl/worksheets/sheet1.xml": "<worksheet><sheetData/></worksheet>" });
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    dv.setUint32(z.length - 22 + 16, z.length + 100, true);
    await expect(parseXlsx(z)).rejects.toThrow(/损坏/);
  });
});

describe("clipboardImages, safeUrl, aiCatalog, aiAnalysis, storage & boardFetch", () => {
  it("dataUrlToFile rejects SVG and allows raster image MIME types", () => {
    const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect(dataUrlToFile("data:image/svg+xml;base64,PHN2Zz4=", "x")).toBeNull();
    expect(dataUrlToFile(`data:image/png;base64,${pngB64}`, "ok")?.name).toBe("ok.png");
    expect(dataUrlToFile(`data:image/jpeg;base64,${pngB64}`, "ok")?.name).toBe("ok.jpg");
    expect(dataUrlToFile(`data:image/jpg;base64,${pngB64}`, "ok")?.type).toBe("image/jpeg");
    expect(dataUrlToFile(`data:image/webp;base64,${pngB64}`, "ok")?.name).toBe("ok.webp");
    expect(dataUrlToFile(`data:image/gif;base64,${pngB64}`, "ok")?.name).toBe("ok.gif");
  });

  it("safeExternalUrl and openBlankPopup enforce protocol and host allowlist", () => {
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeExternalUrl("http://accounts.google.com/o/oauth2/auth", ["accounts.google.com"])).toBeNull();
    expect(safeExternalUrl("https://evil.example.com/o/oauth2/auth", ["accounts.google.com"])).toBeNull();
    expect(safeExternalUrl("https://user@accounts.google.com/o/oauth2/auth", ["accounts.google.com"])).toBeNull();
    expect(safeExternalUrl("https://accounts.google.com/o/oauth2/auth", ["accounts.google.com"])).toBe(
      "https://accounts.google.com/o/oauth2/auth",
    );

    const fakeWin = { opener: {} as unknown, location: { href: "" } };
    const openSpy = vi.fn(() => fakeWin);
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { open: openSpy },
    });
    try {
      expect(openBlankPopup("https://evil.example.com", ["accounts.google.com"])).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();
      const win = openBlankPopup("https://accounts.google.com/o/oauth2/auth", ["accounts.google.com"]);
      expect(win).toBe(fakeWin);
      expect(fakeWin.opener).toBeNull();
      expect(fakeWin.location.href).toBe("https://accounts.google.com/o/oauth2/auth");
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
    }
  });

  it("redactText redacts JP and separated international phones without touching tracking numbers", () => {
    expect(redactText("090-1234-5678 / 080-1234-5678 / 070-1234-5678", DEFAULT_PRIVACY)).toBe(
      "[电话] / [电话] / [电话]",
    );
    expect(redactText("+81 90-1234-5678 / +819012345678 / +44 20 7946 0958 / +1-555-010-0000", DEFAULT_PRIVACY)).toBe(
      "[电话] / [电话] / [电话] / [电话]",
    );
    for (const no of ["1234567890", "123456789012", "1234-5678-9012", "1Z999AA10123456784", "SF1234567890123"]) {
      expect(redactText(`单号 ${no}`, DEFAULT_PRIVACY)).toBe(`单号 ${no}`);
    }
    expect(redactText("派送员demo@example.com mailto:a.b+1@example.co.jp", DEFAULT_PRIVACY)).toBe(
      "派送员[邮箱] mailto:[邮箱]",
    );
    const start = performance.now();
    redactText(`+1 ${"1234-".repeat(5_000)}x`, DEFAULT_PRIVACY);
    redactText(`${"a".repeat(25_000)}@example.com`, DEFAULT_PRIVACY);
    expect(performance.now() - start).toBeLessThan(20);
  });

  it("sessionMarkdown escapes |, CR, LF, <, > in headings, table cells, and refs", () => {
    const data: AnalysisData = {
      days: 30,
      groupBy: "forwarder",
      amounts: true,
      rows: [{ label: "A|B\r\n<script>x</script>", orders: 1, packages: 1, cny: 100 }],
      total: { orders: 1, packages: 1, cny: 100, uncounted: 0 },
      trend: { unit: "week", buckets: [] },
    };
    const s: AnalysisSession = {
      id: "s1",
      title: "T|1\n<b>",
      model: null,
      createdAt: "",
      updatedAt: "",
      messages: [
        { id: "q1", role: "user", content: "Q|1\r\n<img src=x>", at: "" },
        {
          id: "a1",
          role: "assistant",
          content: "Answer",
          at: "",
          model: null,
          fallbackFrom: null,
          refs: [{ packageId: "p1", trackingNo: "123|<script>", label: "x", stage: "运输中" }],
          actions: [],
          actionState: {},
          tools: [],
        },
      ],
      data: { a1: data },
    };
    const md = sessionMarkdown(s);
    expect(md).toContain("# T\\|1 &lt;b&gt;");
    expect(md).toContain("## 问：Q\\|1 &lt;img src=x&gt;");
    expect(md).toContain("| A\\|B &lt;script&gt;x&lt;/script&gt; | 1 | 1 | 100 |");
    expect(md).toContain("引用运单：[1] 123\\|&lt;script&gt;");
  });

  it("clearSensitiveClientStorage clears AI chats, analyses, pins, drafts, and source records", () => {
    const makeStore = () => {
      const m = new Map<string, string>();
      return {
        get length() {
          return m.size;
        },
        key: (i: number) => [...m.keys()][i] ?? null,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        clear: () => m.clear(),
      };
    };
    const ls = makeStore();
    const ss = makeStore();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: ls });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: ss });

    ls.setItem(SESSIONS_KEY, "[]");
    ls.setItem(CURRENT_KEY, "c1");
    ls.setItem("wuliu-ai-analysis", "[]");
    ls.setItem("wuliu-ai-analysis-pins", "[]");
    ls.setItem("wuliu-source-records-v1", "[]");
    ls.setItem("unrelated-key", "keep");
    ss.setItem("wuliu-ai-chat", "{}");
    ss.setItem("wuliu-ai-chat-history", "[]");
    ss.setItem("wuliu-add-order-draft-v1:list", "{}");
    ss.setItem("wuliu-add-order-draft-v1:ops", "{}");
    ss.setItem("other-session-key", "keep");

    clearSensitiveClientStorage();

    expect(ls.getItem(SESSIONS_KEY)).toBeNull();
    expect(ls.getItem(CURRENT_KEY)).toBeNull();
    expect(ls.getItem("wuliu-ai-analysis")).toBeNull();
    expect(ls.getItem("wuliu-ai-analysis-pins")).toBeNull();
    expect(ls.getItem("wuliu-source-records-v1")).toBeNull();
    expect(ls.getItem("unrelated-key")).toBe("keep");
    expect(ss.getItem("wuliu-ai-chat")).toBeNull();
    expect(ss.getItem("wuliu-ai-chat-history")).toBeNull();
    expect(ss.getItem("wuliu-add-order-draft-v1:list")).toBeNull();
    expect(ss.getItem("wuliu-add-order-draft-v1:ops")).toBeNull();
    expect(ss.getItem("other-session-key")).toBe("keep");
  });

  it("boardFetch always forces credentials: same-origin", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      await boardFetch("/api/health", { credentials: "include" });
      expect(fetchMock).toHaveBeenCalledWith("/api/health", { credentials: "same-origin" });
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
