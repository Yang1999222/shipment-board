/** 几个包裹都在等单号：卡片上、编辑框里写着能分清它们的几样；核实队列没办成的那句话后面能直接打开那一单。数据是编造的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParcelsView, ParcelView } from "../shared/domain/parcels.ts";
import { OrderParcelsCard, ParcelsEditor } from "../src/components/OrderParcelsCard.tsx";
import { ReviewProblem } from "../src/components/ReviewProblem.tsx";
import { parcelsKey } from "../src/lib/parcelsApi.ts";

const box = (id: string, v: Partial<ParcelView> = {}): ParcelView => ({ id, trackingNo: null, carrier: null, stage: "pending_ship", boxed: false, items: [], ...v });
const view = (...parcels: ParcelView[]): ParcelsView => ({ orderId: "o", rowVersion: 1, amount: "100", currency: "CNY", waiting: parcels.length, items: [{ id: "i", name: "DEMO 保温杯", quantity: 2, unitPrice: null, cancelled: false }], parcels });
const html = (el: ReactElement, client = new QueryClient()) => renderToString(createElement(QueryClientProvider, { client }, el)).replaceAll("<!-- -->", "");
const card = (v: ParcelsView) => {
  const client = new QueryClient();
  client.setQueryData(parcelsKey("o"), v);
  return html(createElement(OrderParcelsCard, { orderId: "o", packageId: "a", siblings: [], nowMs: 0 }), client);
};
/** 每个包裹那一块里写着的几样 */
const marks = (out: string, each: string) => out.split(each).slice(1).map((part) => [.../<ul class="parcel-marks"[^>]*>(.*?)<\/ul>/.exec(part)?.[1]?.matchAll(/<li>(.*?)<\/li>/g) ?? []].map((m) => m[1]));

describe("「包裹和商品」", () => {
  const two = view(box("a", { marks: { costLines: ["转运费 2 笔：30、50 CNY"], lines: ["转运（MyUS）", "入仓 1.5 kg"] } }), box("b", { marks: { costLines: [], lines: ["直邮"] } }));
  it("每个包裹写着自己那几样，钱在前", () => {
    expect(marks(card(two), '<li class="parcel"')).toEqual([["转运费 2 笔：30、50 CNY", "转运（MyUS）", "入仓 1.5 kg"], ["直邮"]]);
  });
  it("点「编辑」填单号的时候也看得到", () => {
    const out = html(createElement(ParcelsEditor, { opened: two, onCancel: () => {}, onSaved: () => {} }));
    expect(marks(out.split("商品和金额")[0]!, 'class="parcel-edit-box"')).toEqual([["转运费 2 笔：30、50 CNY", "转运（MyUS）", "入仓 1.5 kg"], ["直邮"]]);
  });
  it("没有要分清的，不多一行；没给金额的（帮手）照样写别的", () => {
    expect(card(view(box("a"), box("b")))).not.toContain("parcel-marks");
    expect(marks(card(view(box("a", { marks: { lines: ["直邮"] } }), box("b", { marks: { lines: [] } }))), '<li class="parcel"')).toEqual([["直邮"], []]);
  });
});

describe("核实队列没办成的那句话", () => {
  const line = (open?: { orderId: string; packageId?: string }, onOpenOrder: (() => void) | undefined = () => {}) => html(createElement(ReviewProblem, { text: "这一单有 2 个包裹在等单号", open, onOpenOrder }));
  it("知道是哪一单的，后面有「打开这一单」", () => {
    expect(line({ orderId: "o", packageId: "a" })).toMatch(/在等单号.*<button type="button" class="[^"]*">打开这一单<\/button>/);
  });
  it("不知道是哪一单、开不了的，没有", () => {
    expect(line()).not.toContain("<button");
    expect(html(createElement(ReviewProblem, { text: "先填订单号", open: { orderId: "o" } }))).not.toContain("<button");
  });
  it("一个包裹一行，不挤成一段", () => expect(line()).toMatch(/class="[^"]*which-box/));
  it("是一条提醒，读屏会念", () => expect(line()).toContain('role="alert"'));
});
