/** v3.10.0 发票附件的页面：PDF 在卡片、缩略图条、大图里都是文件卡，不用 <img> 去读（会是破图）。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageLightbox } from "../src/components/ImageLightbox.tsx";
import { PdfCard } from "../src/components/PdfFile.tsx";
import { ProductImagesCard } from "../src/components/ProductImagesCard.tsx";
import type { OrderImage } from "../src/lib/imagesApi.ts";
import type { Shipment } from "../src/types.ts";

const file = (id: string, p: Partial<OrderImage>): OrderImage => ({
  id, orderId: "o1", orderItemId: null, packageId: null, kind: "product", isMain: false, fileName: null,
  mimeType: "image/png", width: 10, height: 10, byteSize: 2048, hasThumb: true, source: "upload", createdAt: "2026-12-01T00:00:00Z", ...p,
});
const photo = file("photo", { fileName: "photo.png" });
const pdf = file("pdf", { kind: "invoice", mimeType: "application/pdf", fileName: "Acme 发票.pdf", hasThumb: false, width: null, height: null });
const nop = async () => {};

function card() {
  const qc = new QueryClient();
  qc.setQueryData(["order-images", "o1"], [photo, pdf]);
  qc.setQueryData(["order-detail", "o1"], { id: "o1", orderNo: "TEST-1", items: [], packages: [] });
  const shipment = { id: "s1", serverOrderId: "o1", item: "测试商品" } as unknown as Shipment;
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ProductImagesCard, { shipment })));
}

afterEach(() => vi.unstubAllGlobals());

describe("发票附件", () => {
  it("文件卡：新标签打开、下载用原来的名字、有删除", () => {
    const html = renderToStaticMarkup(createElement(PdfCard, { img: pdf, note: "12-01 08:00", onDelete: nop }));
    expect(html).toContain('href="/api/images/pdf/full" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('download="Acme 发票.pdf"');
    expect(html).toContain("2 KB · 12-01 08:00");
    expect(html).toContain("删除 Acme 发票.pdf");
    expect(html).not.toContain("<img");
  });

  it("大图翻到 PDF 是文件卡，没有名字也不空着；下面一排里也是图标", () => {
    const html = renderToStaticMarkup(createElement(ImageLightbox, { images: [photo, { ...pdf, fileName: null }], startId: "pdf", onClose: () => {}, onDelete: nop }));
    expect(html).toContain("打开 PDF");
    expect(html).toContain('download="发票.pdf"');
    expect(html).not.toContain("打开原图");
    expect(html).not.toContain("/api/images/pdf/thumb");
    expect(html).toContain("/api/images/photo/thumb");
  });

  it("大图看照片时和以前一样", () => {
    const html = renderToStaticMarkup(createElement(ImageLightbox, { images: [photo], startId: "photo", onClose: () => {}, onDelete: nop }));
    expect(html).toContain('<img src="/api/images/photo/full"');
    expect(html).toContain("打开原图");
  });

  it("收起时：写着「发票 1」，PDF 是小图标", () => {
    const html = card();
    expect(html).toContain("发票 1");
    expect(html).toContain("pdf-icon");
    expect(html).not.toContain("/api/images/pdf/thumb");
  });

  it("展开时：标题是「图片和发票」，最后一个标签是发票", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => "1" } });
    const html = card();
    expect(html).toContain("图片和发票");
    const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((m) => m[1]!.trim());
    expect(tabs).toEqual(["商品图", "入库实拍", "签收照片", "单据", "发票"]);
  });
});
