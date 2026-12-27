/** 没有包裹的单第一次填上运单号：编号从 server-订单-订单-none 变成 server-订单-包裹，详情页还是这一单。数据是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrderActions } from "../src/app/useOrderActions.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import { DetailView } from "../src/pages/DetailView.tsx";
import { boardDataActions } from "../src/queries/boardData.ts";

const pkg = (id: string, trackingNo: string) => ({ id, trackingNo, carrier: null, stage: "in_transit", latestSummary: null, expectedDeliveryDate: null });
const order = (packages: ReturnType<typeof pkg>[]) =>
  ({ id: "o1", orderNo: "DEMO-1", platform: "样例平台", status: "运输中", items: [{ id: "i1", name: "样例水杯", quantity: 1 }], packages, tagIds: [], fieldLocks: null, rowVersion: 1 }) as unknown as ApiOrder;

function page(detailId: string, orders: ApiOrder[]) {
  const qc = new QueryClient();
  const nothing = () => {};
  const view = h(DetailView, {
    detailId,
    shipments: orders.flatMap(apiOrderToShipments),
    data: boardDataActions(qc),
    actions: { notify: nothing, busyKeys: new Set() } as unknown as OrderActions,
    onOpen: nothing,
    onRenamed: nothing,
    onBack: nothing,
  });
  return renderToStaticMarkup(h(QueryClientProvider, { client: qc }, view));
}

describe("运单详情：旧编号", () => {
  it("第一次填上运单号以后，拿旧编号也看得到这一单", () => {
    const [before] = apiOrderToShipments(order([]));
    expect(page(before!.pageId!, [order([])])).toContain("样例水杯");

    const html = page(before!.pageId!, [order([pkg("p1", "DEMO-0001")])]);
    expect(html).toContain("样例水杯");
    expect(html).toContain("DEMO-0001");
    expect(html).not.toContain("不在当前列表里");
  });

  it("这一单删了、换成别的单的，照旧说找不到", () => {
    const [before] = apiOrderToShipments(order([]));
    expect(page(before!.pageId!, [])).toContain("不在当前列表里");
    expect(page("server-o1-p9", [order([pkg("p1", "DEMO-0001")])])).toContain("不在当前列表里");
  });
});
