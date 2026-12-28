/** v3.3.0 物流动态检测：每一行前面都有商品图；没有图的给「加图」，不在服务端的单只留空格子。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TrackWatchBoard } from "../src/components/TrackWatchBoard.tsx";
import { MAIN_THUMBS_KEY } from "../src/lib/imagesApi.ts";
import type { Shipment } from "../src/types.ts";

function ship(id: string, serverOrderId?: string, over: Partial<Shipment> = {}): Shipment {
  return {
    id, pageId: id, notionUrl: "", name: `Acme ${id}`, item: `Acme ${id}`, platform: "Amazon.co.jp", orderId: "", carrier: "DHL",
    trackingNo: "1234567890", status: "运输中", tone: "accent", filterTag: "active", pct: 50, latest: "在途", eta: "", amount: "",
    orderedAt: "", note: "", mailUrl: "", steps: [], eventAt: "2020-01-01T10:00:00+08:00", serverOrderId, ...over,
  } as Shipment;
}

function render(shipments: Shipment[], opts: { apiOnline?: boolean; kind?: "all" | "stale" | "no_tracking"; thumbs?: [string, Record<string, string>] } = {}) {
  const qc = new QueryClient();
  if (opts.thumbs) qc.setQueryData([...MAIN_THUMBS_KEY, opts.thumbs[0]], { thumbs: opts.thumbs[1] });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(TrackWatchBoard, { shipments, apiOnline: opts.apiOnline ?? true, kindFilter: opts.kind ?? "all", onKindFilterChange: () => {} }),
    ),
  );
}
const states = (html: string) => [...html.matchAll(/class="track-watch-thumb" data-state="(\w+)"/g)].map((m) => m[1]);

describe("物流动态检测 · 商品图", () => {
  const list = [ship("a", "ord-1"), ship("b", "ord-2"), ship("c")];

  it("every row has one: the main image, an add button, or an empty box", () => {
    const html = render(list, { thumbs: ["ord-1,ord-2", { "ord-1": "img-9" }] });
    expect(states(html)).toEqual(["image", "add", "none"]);
    expect(html).toContain('src="/api/images/img-9/thumb"');
    expect(html).toContain('aria-label="看「Acme a」的图片"');
    expect(html).toContain('aria-label="给「Acme b」添加图片"');
  });

  it("the other filters show them too", () => {
    expect(states(render(list, { kind: "stale", thumbs: ["ord-1,ord-2", { "ord-2": "img-3" }] }))).toEqual(["add", "image", "none"]);
    expect(states(render([ship("n", "ord-5", { trackingNo: "" })], { kind: "no_tracking", thumbs: ["ord-5", {}] }))).toEqual(["add"]);
  });

  it("does not offer 「加图」 before the answer is in, or while offline", () => {
    expect(states(render(list))).toEqual(["loading", "loading", "none"]);
    const off = render(list, { apiOnline: false });
    expect(states(off)).toEqual(["none", "none", "none"]);
    expect(off).not.toContain("/api/images/");
  });
});
