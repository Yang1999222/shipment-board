/** v2.13.0 图片：文件检查、缩放尺寸、大小显示、按行分组。 */
import { describe, expect, it, vi } from "vitest";
import { checkAttachment, checkFile, checkOrderFile, fitWithin, formatBytes, imagesFor, kindLabel, kindToAdd, ORDER_IMAGE_KINDS, pdfMisplaced, preparePdf, type ImageKind, type OrderImage } from "../src/lib/imagesApi.ts";

describe("checkFile", () => {
  it("accepts JPG/PNG/WEBP up to 10 MB", () => {
    expect(checkFile({ type: "image/png", size: 1024 })).toBe(null);
    expect(checkFile({ type: "image/webp", size: 10 * 1024 * 1024 })).toBe(null);
    expect(checkFile({ type: "image/jpeg", size: 10 * 1024 * 1024 + 1 })).toBe("文件超过 10 MB");
    expect(checkFile({ type: "image/gif", size: 10 })).toMatch(/只支持/);
    expect(checkFile({ type: "image/svg+xml", size: 10 })).toMatch(/只支持/);
    expect(checkFile({ type: "image/png", size: 0 })).toBe("文件是空的");
  });
});

describe("fitWithin / formatBytes", () => {
  it("scales the long edge down, never up", () => {
    expect(fitWithin(4000, 3000, 2560)).toEqual({ width: 2560, height: 1920 });
    expect(fitWithin(1000, 3000, 320)).toEqual({ width: 107, height: 320 });
    expect(fitWithin(800, 600, 2560)).toEqual({ width: 800, height: 600 });
  });
  it("prints sizes", () => {
    expect(formatBytes(12.6 * 1024 * 1024)).toBe("12.6 MB");
    expect(formatBytes(820 * 1024)).toBe("820 KB");
    expect(formatBytes(10)).toBe("1 KB");
  });
});

describe("imagesFor", () => {
  const img = (id: string, p: Partial<OrderImage>): OrderImage => ({
    id,
    orderId: "o",
    orderItemId: null,
    packageId: null,
    kind: "product",
    isMain: false,
    fileName: null,
    mimeType: "image/png",
    width: 1,
    height: 1,
    byteSize: 1,
    hasThumb: true,
    source: "upload",
    createdAt: "2026-12-01T00:00:00Z",
    ...p,
  });
  const all = [
    img("a", { orderItemId: "i1", createdAt: "2026-12-01T00:00:00Z" }),
    img("b", { orderItemId: "i1", isMain: true, createdAt: "2026-12-02T00:00:00Z" }),
    img("c", { orderItemId: "i2" }),
    img("d", { kind: "inbound", packageId: "p1" }),
    img("e", { kind: "delivery", packageId: "p1" }),
  ];
  it("filters by line / package and puts the main image first", () => {
    expect(imagesFor(all, { kind: "product", orderItemId: "i1" }).map((i) => i.id)).toEqual(["b", "a"]);
    expect(imagesFor(all, { kind: "product" }).map((i) => i.id)).toEqual(["b", "a", "c"]);
    expect(imagesFor(all, { kind: "inbound", packageId: "p1" }).map((i) => i.id)).toEqual(["d"]);
    expect(imagesFor(all, { kind: "delivery", packageId: "p2" })).toEqual([]);
  });
});

describe("发票和 PDF（v3.10.0）", () => {
  const pdf = { type: "application/pdf", size: 2048, name: "invoice.pdf" };

  it("添加窗口收 PDF 和图片；大小、空文件、别的格式照样拦", () => {
    expect(checkAttachment(pdf)).toBe(null);
    expect(checkAttachment({ ...pdf, type: "" })).toBe(null);
    expect(checkAttachment({ type: "image/png", size: 10 })).toBe(null);
    expect(checkAttachment({ ...pdf, size: 10 * 1024 * 1024 + 1 })).toBe("文件超过 10 MB");
    expect(checkAttachment({ ...pdf, size: 0 })).toBe("文件是空的");
    expect(checkAttachment({ type: "text/plain", size: 10, name: "a.txt" })).toBe("只支持 JPG、PNG、WEBP、PDF");
  });

  it("只收图片的地方不变：PDF 仍然不收，新增订单里也没有「发票」", () => {
    expect(checkFile(pdf)).toMatch(/只支持 JPG、PNG、WEBP$/);
    expect(checkOrderFile(pdf)).toMatch(/不支持的格式/);
    expect(ORDER_IMAGE_KINDS.map((k) => k.id)).toEqual(["product", "label", "order_shot", "other"]);
  });

  it("PDF 只能放在单据或发票里，图片放哪都行", () => {
    const bad = (["product", "inbound", "delivery", "label", "order_shot", "other", "invoice"] as ImageKind[]).filter((k) => pdfMisplaced(pdf, k));
    expect(bad).toEqual(["product", "inbound", "delivery"]);
    expect(pdfMisplaced(pdf, "product")).toBe("PDF 只能放在单据或发票里");
    expect(pdfMisplaced({ type: "image/png", name: "a.png" }, "product")).toBe(null);
    expect(kindLabel("invoice")).toBe("发票");
  });

  it("打开添加窗口时选好的类别：有 PDF 就是发票，不然跟着标签", () => {
    expect(kindToAdd("product", [{ type: "image/png" }, pdf], true)).toBe("invoice");
    expect(kindToAdd("docs", [pdf], true)).toBe("invoice");
    expect(kindToAdd("invoice", [], false)).toBe("invoice");
    expect(kindToAdd("docs", [], true)).toBe("label");
    expect(kindToAdd("inbound", [], true)).toBe("inbound");
    expect(kindToAdd("inbound", [], false)).toBe("product");
  });

  it("PDF 原样传：内容一个字节不变，不带缩略图和宽高", async () => {
    class Reader {
      result = "";
      onload: (() => void) | null = null;
      readAsDataURL(b: Blob) {
        void b.arrayBuffer().then((buf) => {
          this.result = `data:application/pdf;base64,${Buffer.from(buf).toString("base64")}`;
          this.onload?.();
        });
      }
    }
    vi.stubGlobal("FileReader", Reader);
    const body = "%PDF-1.4 编造的发票";
    const got = await preparePdf(new Blob([body], { type: "application/pdf" }));
    vi.unstubAllGlobals();
    expect(Buffer.from(got.data, "base64").toString()).toBe(body);
    expect(Object.keys(got).sort()).toEqual(["bytes", "data"]);
  });
});
