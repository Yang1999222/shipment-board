/** v3.11.0 分过的包裹在表格里怎么写：件数写它自己的，钱标「整单」。没分过的一个字不变。数据是编的。 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { packedGoods } from "../shared/domain/packed.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShipmentDetailPage } from "../src/components/ShipmentDetailPage.tsx";
import { LedgerTable } from "../src/components/LedgerTable.tsx";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { filterShipmentsByQuery } from "../src/lib/boardSearch.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import { orderMoney, packedText, packedView } from "../src/lib/ticketTitle.ts";

const pkg = (id: string, contents?: { itemId: string; quantity: number }[]) => ({ id, trackingNo: `DEMO000${id}`, carrier: "UPS", stage: "in_transit", latestSummary: null, expectedDeliveryDate: null, contents });
const order = (split: boolean) =>
  ({
    id: "o1", orderNo: "DEMO-1", platform: "样例平台", status: "运输中", amount: "3000", currency: "JPY", tagIds: [], fieldLocks: null, rowVersion: 1,
    items: [{ id: "i1", name: "DEMO 保温杯", quantity: 1 }, { id: "i2", name: "DEMO 台灯", quantity: 2 }],
    packages: [pkg("p1", split ? [{ itemId: "i1", quantity: 1 }] : undefined), pkg("p2", split ? [{ itemId: "i2", quantity: 2 }] : undefined)],
  }) as unknown as ApiOrder;
const table = (split: boolean) => render(order(split));
const render = (o: ApiOrder) =>
  renderToStaticMarkup(h(LedgerTable, { shipments: apiOrderToShipments(o), columns: ["cost"], caption: "清单", onCopy: () => {}, costs: { o1: { cost: "141.00", units: 3, uncosted: 0, approx: false } } }));

describe("清单", () => {
  it("分过的：各写各的名字、件数，成本标「整单」", () => {
    const [a, b] = table(true).split("<tbody>")[1]!.split("</tr>");
    expect(a).toContain("DEMO 保温杯");
    expect(a).not.toContain("DEMO 台灯");
    expect(a).toContain("装 1 件");
    expect(b).toContain("DEMO 台灯");
    expect(b).not.toContain("DEMO 保温杯");
    expect(b).toContain("装 2 件");
    for (const row of [a, b]) expect(row).toMatch(/141[^<]*<small>整单/);
  });

  it("没分过的：名字和件数不多字；两行都是整单的成本，也标「整单」", () => {
    const html = table(false);
    expect(html.match(/141[^<]*<small>整单/g)).toHaveLength(2);
    expect(html).not.toMatch(/装 \d|没选包裹/);
    expect(html).not.toContain("DEMO 台灯");
  });
});

it("就一个包裹的单，成本不标", () => {
  const one = { ...order(false), packages: [pkg("p1")] } as unknown as ApiOrder;
  expect(render(one)).not.toContain("整单");
});

it("还没分到东西的包裹：标「没选包裹 2 件」", () => {
  const half = { ...order(false), packages: [pkg("p1", [{ itemId: "i1", quantity: 1 }]), { ...pkg("p2"), left: [{ itemId: "i2", quantity: 2 }] }] } as unknown as ApiOrder;
  const [a, b] = render(half).split("<tbody>")[1]!.split("</tr>");
  expect(a).toContain("装 1 件");
  expect(b).toContain("没选包裹 2 件");
  expect(b).toContain("DEMO 台灯");
});

it("同订单包裹：没有单号的写「包裹 2 · 还没有单号」，不写一串编号", () => {
  const rows = apiOrderToShipments({ ...order(true), packages: [pkg("p1"), { ...pkg("p2"), trackingNo: null }] } as unknown as ApiOrder);
  const html = renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() }, h(ShipmentDetailPage, { shipment: rows[0]!, siblingPackages: rows, onSelectSibling: () => {}, onBack: () => {} } as never)));
  const bar = html.slice(html.indexOf("detail-sibling-list")).split("</button>");
  expect(bar[0]).toContain("DEMO000p1");
  expect(bar[1]).toContain("包裹 2 · 还没有单号");
  expect(bar[1]).not.toContain("#2");
});

it("搜商品名，只找到装着它的那个包裹", () => {
  const rows = apiOrderToShipments(order(true));
  expect(filterShipmentsByQuery(rows, "台灯").map((s) => s.serverPackageId)).toEqual(["p2"]);
});

it("长名字也看得到「等 2 样」；说明件数、金额的写法", () => {
  const long = "DEMO 很长的商品名".repeat(12);
  const v = packedView([{ id: "a", name: long }, { id: "b", name: "DEMO 台灯" }], { contents: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 2 }] })!;
  expect(v.name).toHaveLength(48);
  expect(v.name.endsWith("… 等 2 样")).toBe(true);
  expect(v.item).toBe(`${long}、DEMO 台灯`);
  expect(packedText(v)).toBe("装 2 样 3 件");
  expect(packedText({})).toBe("");
  expect([orderMoney(v, "¥3,000"), orderMoney(v, ""), orderMoney({}, "¥3,000")]).toEqual(["整单 ¥3,000", "", "¥3,000"]);
});

it("分配里的商品已经不在单上了，当没分过", () => {
  expect(packedGoods([{ id: "a" }], { contents: [{ itemId: "gone", quantity: 1 }] })).toBeNull();
});
