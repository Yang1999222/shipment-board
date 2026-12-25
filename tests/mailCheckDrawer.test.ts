/** 「按邮件核对」：只叫人看一眼的，没有勾选框、不能点「改」，写清楚信里几件、单上几件。单号、商品全是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import type { MailFix } from "../shared/contracts/stock.ts";
import { MailCheckDrawer } from "../src/components/stock/MailCheck.tsx";
import { lookText, MAIL_CHECK_KEY } from "../src/lib/stockApi.ts";

const CUP = "DEMO 保温杯 480ml";
const look: MailFix = { orderId: "o1", orderNo: "250-9700001-1000001", platform: "Amazon.co.jp", name: CUP, lines: [], looks: [{ name: CUP, rows: 2, have: 2, said: 1 }], amount: null };
const both: MailFix = { ...look, orderId: "o2", lines: [{ itemId: "i", name: "DEMO 台灯", from: 3, to: 2, unitPrice: null }] };
function show(fixes: MailFix[]): string {
  const client = new QueryClient();
  client.setQueryData(MAIL_CHECK_KEY, fixes);
  return renderToString(createElement(QueryClientProvider, { client }, createElement(MailCheckDrawer, { onClose: () => {}, onDone: () => {}, onOpenOrder: () => {} }))).replaceAll("<!-- -->", "");
}

it("写法", () => {
  expect(lookText(look.looks![0]!, false)).toBe("信里 1 件，单上两行共 2 件，看一眼是不是同一样");
  expect(lookText({ name: CUP, rows: 3, have: 5, said: 2 }, true)).toBe(`「${CUP}」信里 2 件，单上 3 行共 5 件，看一眼是不是同一样`);
});

it("只有这一句的：没有勾选框，按钮是「就是这样」，能打开这张单；「按邮件改」不算它", () => {
  const html = show([look]);
  expect(html).toContain("单上两行共 2 件");
  expect(html).toContain("就是这样");
  expect(html).toContain("打开这张单");
  expect(html).toContain("按邮件改 0 单");
  expect(html).not.toContain("checkbox");
  expect(html).not.toContain("不用改<");
});

it("同一单还有别的要改：照旧能勾，这一句也在，写明是哪样", () => {
  const html = show([both]);
  expect(html).toContain("按邮件改 1 单");
  expect(html).toContain("checkbox");
  expect(html).toContain(`「${CUP}」信里 1 件`);
  // 标题是杯子，件数要改的是台灯
  expect(html).toContain("DEMO 台灯 件数");
  expect(html).toContain("不用改<");
});
