/** v2.13.0 图片：文件检查、缩放尺寸、大小显示、按行分组。 */
import { describe, expect, it } from "vitest";
import { checkFile, fitWithin, formatBytes, imagesFor, type OrderImage } from "../src/lib/imagesApi.ts";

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
