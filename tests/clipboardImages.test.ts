import { describe, expect, it } from "vitest";
import {
  dataUrlToFile,
  dedupeFiles,
  extractImages,
  imgSources,
  isEditableTarget,
  linksIn,
  looksLikeOfficeTable,
  type TransferLike,
} from "../src/lib/clipboardImages.ts";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function png(name = "a.png", extra = ""): File {
  return new File([Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0)), extra], name, { type: "image/png" });
}

function transfer(data: Record<string, string>, files: File[] = []): TransferLike {
  return {
    files,
    items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })),
    types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
    getData: (t) => data[t] ?? "",
  };
}

describe("clipboardImages", () => {
  it("截图 / 复制图片：直接拿文件", () => {
    const f = png();
    const got = extractImages(transfer({}, [f]));
    expect(got.files).toEqual([f]);
    expect(got.urls).toEqual([]);
  });

  it("文件和 items 里是同一个，不算两张；非图片文件不要", () => {
    const f = png();
    const txt = new File(["x"], "a.txt", { type: "text/plain" });
    const dt = transfer({}, [f, txt]);
    expect(extractImages(dt).files).toEqual([f]);
  });

  it("PDF 要写明才收；系统没给类型的按扩展名认", () => {
    const pdf = new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" });
    const untyped = new File(["%PDF-1.4 b"], "B.PDF", { type: "" });
    const txt = new File(["x"], "a.txt", { type: "text/plain" });
    const f = png();
    const dt = transfer({}, [pdf, f, untyped, txt]);
    expect(extractImages(dt).files).toEqual([f]);
    expect(extractImages(dt, { pdf: true }).files).toEqual([pdf, f, untyped]);
    expect(extractImages(transfer({}, [pdf])).files).toEqual([]);
    // 有的浏览器只给 files，不给 items
    expect(extractImages({ files: [pdf], getData: () => "" }, { pdf: true }).files).toEqual([pdf]);
  });

  it("Excel 复制单元格带的截图不当图片", () => {
    const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><table><tr><td>Acme</td><td>2</td></tr></table></html>';
    const got = extractImages(transfer({ "text/html": html, "text/plain": "Acme\t2" }, [png()]));
    expect(got).toEqual({ files: [], urls: [], ignoredOfficeImage: true });
  });

  it("网页上复制的图片：读 <img src>，http 链接交给下载，data: 直接解码", () => {
    const html = `<meta charset="utf-8"><img src="https://img.example.com/p/1.jpg?w=800&amp;h=600" alt="x"><img src='data:image/png;base64,${PNG_B64}'>`;
    const got = extractImages(transfer({ "text/html": html, "text/plain": "" }));
    expect(got.urls).toEqual(["https://img.example.com/p/1.jpg?w=800&h=600"]);
    expect(got.files).toHaveLength(1);
    expect(got.files[0]!.type).toBe("image/png");
    expect(got.files[0]!.name).toBe("粘贴的图片-2.png");
  });

  it("纯文字里的链接、uri-list；没有就什么都不取", () => {
    expect(extractImages(transfer({ "text/plain": "看这个 https://shop.example.com/item/123。" })).urls).toEqual([
      "https://shop.example.com/item/123",
    ]);
    expect(
      extractImages(transfer({ "text/uri-list": "# comment\r\nhttps://a.example.com/x.png", "text/plain": "https://a.example.com/x.png" })).urls,
    ).toEqual(["https://a.example.com/x.png"]);
    expect(extractImages(transfer({ "text/plain": "DEMO-INT-7001" }))).toEqual({ files: [], urls: [], ignoredOfficeImage: false });
    expect(extractImages(transfer({ "text/plain": "ftp://example.com/a.png javascript:alert(1)" })).urls).toEqual([]);
    expect(extractImages(null).files).toEqual([]);
  });

  it("链接最多 10 个", () => {
    const text = Array.from({ length: 15 }, (_, i) => `https://example.com/${i}.png`).join("\n");
    expect(extractImages(transfer({ "text/plain": text })).urls).toHaveLength(10);
  });

  it("小工具：imgSources / linksIn / looksLikeOfficeTable / dataUrlToFile", () => {
    expect(imgSources('<img src=https://a.example.com/1.png><IMG SRC="https://a.example.com/1.png">')).toEqual([
      "https://a.example.com/1.png",
    ]);
    expect(linksIn("(https://a.example.com/x), https://b.example.com/y.")).toEqual(["https://a.example.com/x", "https://b.example.com/y"]);
    expect(looksLikeOfficeTable('<meta name=ProgId content=Excel.Sheet>')).toBe(true);
    expect(looksLikeOfficeTable('<img src="x.png">')).toBe(false);
    expect(dataUrlToFile("data:text/html;base64,PGI+", "x")).toBeNull();
    expect(dataUrlToFile("data:image/svg+xml;base64,PHN2Zz4=", "x")).toBeNull();
  });

  it("同一张图按内容去重（和已有的也算）", async () => {
    const known = new Set<string>();
    const a = png("a.png");
    const b = png("b.png");
    const c = png("c.png", "different");
    const first = await dedupeFiles([a, b, c], known);
    expect(first.map((x) => x.file.name)).toEqual(["a.png", "c.png"]);
    expect(await dedupeFiles([png("d.png")], known)).toEqual([]);
  });

  it("焦点在输入框时不当贴图", () => {
    const el = (tag: string, extra: Record<string, unknown> = {}) => ({ tagName: tag, closest: () => null, isContentEditable: false, ...extra });
    expect(isEditableTarget(el("INPUT", { type: "text" }) as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(el("INPUT", { type: "checkbox" }) as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(el("TEXTAREA") as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(el("DIV", { isContentEditable: true }) as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(el("BUTTON") as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});
