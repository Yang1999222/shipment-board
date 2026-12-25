/** 核实队列的一条该问什么、按钮怎么写。单号、商品名都是编的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewChoices } from "../src/components/ReviewChoices.tsx";
import { createAgainText, reviewAsk } from "../src/lib/reviewAsk.ts";
import type { ApiReviewItem, ReviewChoice } from "../src/lib/reviewApi.ts";

const NO = "250-9600021-1000021";
const choice = (name: string, status = "待发货"): ReviewChoice => ({ orderId: `id${name}`, name, status, day: "2026-12-05", goods: ["DEMO 保温杯 ×1"] });
const item = (reason: string, status: string, choices: ReviewChoice[], more: object = {}): ApiReviewItem => ({ id: "r", reason, candidates: null, proposed: { status, orderNo: NO }, sourceRecordId: null, status: "open", resolution: null, resolvedBy: null, resolvedAt: null, createdAt: "", choices, ...more });
const html = (i: ApiReviewItem) => renderToStaticMarkup(createElement(ReviewChoices, { ask: reviewAsk(i), busy: false, onPick: () => {}, onOpenOrder: () => {} }));
const buttons = (i: ApiReviewItem) => [...html(i).matchAll(/btn-secondary[^>]*>([^<]*)</g)].map((m) => m[1]);
const two = [choice(NO), choice(`${NO}-2`, "已取消")];

describe("是哪一单", () => {
  it("没有下单日期的写录入", () => {
    expect(html(item("same_order_unclear", "已取消", [two[0]!, { ...two[1]!, dayRecorded: true }]))).toMatch(/2026-12-05 下单.*2026-12-05 录入/);
  });
  it.each(["same_order_unclear", "split_parts_only", "untrusted_sender"])("取消信（%s）：每张一个「是这一单」，取消了的也列；不能新建", (reason) => {
    const i = item(reason, "已取消", two);
    expect(reviewAsk(i)).toMatchObject({ picking: true, cancelling: true, split: false, dismiss: "都不是，收起" });
    expect(buttons(i)).toEqual(["是这一单", "是这一单"]);
    expect(html(i)).toContain(">已取消<");
  });
  it("取消信只有一张：按钮上写清楚取消的是哪一单；一张都没有：只能收起或填订单号", () => {
    expect(buttons(item("split_parts_only", "已取消", [two[0]!]))).toEqual([`取消 ${NO} 这一单`]);
    expect(reviewAsk(item("unknown_site", "已取消", []))).toMatchObject({ picking: true, choices: [], dismiss: "看过了，收起" });
  });
  it("只有拆开记的：能新建，先说清楚会重复算", () => {
    expect(reviewAsk(item("split_parts_only", "待发货", [two[1]!]))).toMatchObject({ picking: true, split: true });
    expect(createAgainText(NO, [two[1]!])).toContain(`已经有 ${NO}-2`);
    expect(createAgainText(NO, [two[1]!])).toContain("重复算");
  });
  it("没有几张要挑的，照旧", () => {
    expect(reviewAsk(item("missing_keys", "运输中", []))).toMatchObject({ picking: false });
    expect(reviewAsk(item("untrusted_sender", "运输中", [two[0]!]))).toMatchObject({ picking: false });
    expect(reviewAsk(item("ambiguous_tracking", "运输中", two, { sameTracking: true }))).toMatchObject({ picking: false, choices: [] });
  });
});
