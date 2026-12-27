/** 承运商空着时，页面上不能拿运单号顶替。数据全是编造的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { carrierKey, carrierName, realCarrier } from "../shared/domain/names.ts";
import { ServerTrackPanel } from "../src/components/ServerTrackPanel.tsx";
import { CarrierChips } from "../src/components/CarrierChips.tsx";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { routeLine } from "../src/lib/routeLine.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";

const NO = "ESECMJ0000000001";
const row = (carrier: string | null) =>
  apiOrderToShipments({
    id: "o1", platform: "Amazon.co.jp", orderNo: "250-0000001-0000001", status: "运输中", items: [{ id: "i1", name: "DEMO 保温杯", quantity: 1 }],
    packages: [{ id: "p1", carrier, trackingNo: NO, stage: "in_transit" }],
  } as unknown as ApiOrder)[0]!;
const panel = (s: ReturnType<typeof row>) =>
  renderToStaticMarkup(createElement(ServerTrackPanel, { packageId: "p1", trackingNo: s.trackingNo, carrier: s.carrierName, onRefreshed: () => {} }));
const inputs = (html: string) => [...html.matchAll(/<input[^>]*?value="([^"]*)"/g)].map((m) => m[1]).slice(0, 2);

it("运单号填进了承运商的，当没填；「易客满」就是 ECMS", () => {
  expect(realCarrier(NO, NO)).toBe("");
  expect(realCarrier("esecmj 0000-000001", NO)).toBe("");
  expect(realCarrier("易客满", NO)).toBe("ECMS");
  expect(realCarrier("DHL", null)).toBe("DHL");
  expect(realCarrier(null, null)).toBe("");
  expect(carrierName("ECMS（易客满）")).toBe("ECMS");
  expect(carrierKey("易客满")).toBe(carrierKey("ecms"));
});

it("「更新运单号」：承运商没填就空着，填了才显示", () => {
  for (const saved of [null, NO]) {
    const s = row(saved);
    expect(s.carrierName).toBe("");
    expect(s.carrier).toBe(NO);
    expect(inputs(panel(s))).toEqual([NO, ""]);
    expect(routeLine(s)).toBe("Amazon.co.jp");
  }
  expect(inputs(panel(row("易客满")))).toEqual([NO, "ECMS"]);
});

it("常用承运商里有 ECMS（易客满），存着 ECMS 时是选中的", () => {
  const html = renderToStaticMarkup(createElement(CarrierChips, { value: "ECMS", onPick: () => {} }));
  expect(html).toMatch(/aria-pressed="true"[^>]*>ECMS（易客满）/);
});
