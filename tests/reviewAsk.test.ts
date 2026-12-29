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
  it("退货、退款的信，看板里没有这一单：看过收起，也能新建；写清楚以后会自己归过去", () => {
    const ask = reviewAsk(item("return_no_order", "", []));
    expect(ask).toMatchObject({ returned: true, picking: false, dismiss: "看过了，收起" });
    expect(ask.hint).toMatch(/不会自动建单.*会自己归过去.*看板不动/);
  });
  it("换货寄来的写着新单号：不自己归过去，写的是要点一下", () => {
    const more = { proposed: { orderNo: NO, trackingNo: "JD9600000001" } };
    const ask = reviewAsk(item("return_no_order", "", [], more));
    expect(ask.hint).toMatch(/点一下就把信里的快递单号记上去/);
    expect(ask.hint).not.toContain("自己归过去");
    expect(reviewAsk(item("return_no_order", "", [two[0]!], more)).hint).toContain("快递单号就记到哪一单");
  });
  it("退货信后来有了一单、两单：挑是哪一单，不说会改商品和金额", () => {
    for (const choices of [[two[0]!], two]) {
      const i = item("return_no_order", "", choices);
      expect(reviewAsk(i)).toMatchObject({ returned: true, picking: true, dismiss: choices.length > 1 ? "都不是，收起" : "不是这一单，收起" });
      expect(reviewAsk(i).hint).toMatch(/这封信就归到哪一单，商品、金额和件数不改/);
      expect(buttons(i)).toHaveLength(choices.length);
    }
  });
  it("别的信不算退货信；单号已经在看板里的照旧并进去", () => {
    for (const reason of ["missing_keys", "same_order_unclear", "untrusted_sender"]) expect(reviewAsk(item(reason, "运输中", [])).returned, reason).toBe(false);
    expect(reviewAsk(item("return_no_order", "", two, { sameTracking: true }))).toMatchObject({ returned: false, picking: false, choices: [] });
  });
  it("正好有一张同号的：点确认就是并进去，不用选站点", () => {
    for (const reason of ["untrusted_sender", "unknown_site", "manual", "extract_fail"]) expect(reviewAsk(item(reason, "运输中", [two[0]!])), reason).toMatchObject({ picking: false, merging: true, split: false });
    // 记下的那张不是这个号，点确认会不会并进去说不准；没有的、要挑的也不是
    for (const i of [item("needs_action", "运输中", [choice("250-9600099-1000099")]), item("untrusted_sender", "运输中", []), item("untrusted_sender", "运输中", two), item("untrusted_sender", "已取消", [two[0]!]), item("return_no_order", "", [two[0]!])]) {
      expect(reviewAsk(i).merging).toBe(false);
    }
  });
  it("只有拆开记的「号-2」：不管什么原因排的队，都要人点是哪一单，不当成会并进去", () => {
    for (const reason of ["untrusted_sender", "unknown_site", "manual"]) {
      expect(reviewAsk(item(reason, "运输中", [two[1]!])), reason).toMatchObject({ picking: true, split: true, merging: false });
      expect(buttons(item(reason, "运输中", [two[1]!]))).toEqual(["是这一单"]);
    }
    // 整号那张也在，就是两张里挑
    expect(reviewAsk(item("untrusted_sender", "运输中", two))).toMatchObject({ picking: true, split: false });
  });
  it("没有几张要挑的，照旧", () => {
    expect(reviewAsk(item("missing_keys", "运输中", []))).toMatchObject({ picking: false });
    expect(reviewAsk(item("untrusted_sender", "运输中", [two[0]!]))).toMatchObject({ picking: false });
    expect(reviewAsk(item("ambiguous_tracking", "运输中", two, { sameTracking: true }))).toMatchObject({ picking: false, choices: [] });
  });
});
