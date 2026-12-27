/** v2.67.0 首页「最近更新」：有商品主图的行显示主图（类型图标缩成角标），没有的照旧是图标。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { RecentUpdates } from "../src/components/RecentUpdates.tsx";
import { MAIN_THUMBS_KEY } from "../src/lib/imagesApi.ts";
import { pickRecentUpdates, type RecentUpdateItem } from "../src/lib/recentUpdates.ts";
import type { Shipment } from "../src/types.ts";

const base = {
  pageId: "",
  notionUrl: "",
  platform: "Amazon.co.jp",
  orderId: "",
  carrier: "DHL",
  status: "运输中",
  tone: "accent",
  filterTag: "active",
  pct: 50,
  latest: "Shipment picked up",
  eta: "",
  amount: "",
  orderedAt: "",
} as unknown as Shipment;

function ship(id: string, serverOrderId?: string): Shipment {
  return { ...base, id, pageId: id, name: `Acme ${id}`, item: `Acme ${id}`, trackingNo: "1234567890", eventAt: "2026-12-18T10:00:00+08:00", serverOrderId };
}

describe("最近更新 · 商品主图", () => {
  it("carries the server order id so the row can find its main image", () => {
    const [a, b] = pickRecentUpdates([ship("a", "ord-1"), ship("b")]);
    expect([a.serverOrderId, b.serverOrderId].sort()).toEqual(["ord-1", undefined].sort());
  });

  it("shows the main image with a small kind badge; rows without one keep the icon", () => {
    const items: RecentUpdateItem[] = pickRecentUpdates([ship("a", "ord-1"), ship("b", "ord-2"), ship("c")]);
    const qc = new QueryClient();
    qc.setQueryData([...MAIN_THUMBS_KEY, "ord-1,ord-2"], { thumbs: { "ord-1": "img-9" } });
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc }, createElement(RecentUpdates, { items, apiOnline: true })),
    );
    expect(html.match(/class="recent-event-thumb"/g)?.length).toBe(1);
    expect(html).toContain('src="/api/images/img-9/thumb"');
    expect(html.match(/data-badge="true"/g)?.length).toBe(1);
    expect(html.match(/class="recent-event-icon"/g)?.length).toBe(3);
  });

  it("offline: no image requests, icons only", () => {
    const items = pickRecentUpdates([ship("a", "ord-1")]);
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RecentUpdates, { items })),
    );
    expect(html).not.toContain("/api/images/");
  });
});
