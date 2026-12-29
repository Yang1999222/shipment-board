/** 结果提示：能带两个按钮（顺着再问一句的在前，「撤销」在后），每个按钮各做各的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Toast, type ToastMessage } from "../src/components/Toast.tsx";

const run = () => {};
const labels = (over: Partial<ToastMessage>) =>
  [...renderToStaticMarkup(createElement(Toast, { message: { id: 1, text: "已标记完成：DEMO 杯子", tone: "ok", ...over }, onDismiss: run })).matchAll(/toast-action"[^>]*>([^<]*)</g)].map((m) => m[1]);

it("没有按钮、只有撤销、同一箱还有别的没标", () => {
  expect(labels({})).toEqual([]);
  expect(labels({ action: { label: "撤销", run } })).toEqual(["撤销"]);
  expect(labels({ action: { label: "撤销", run }, also: { label: "一起标完成", run } })).toEqual(["一起标完成", "撤销"]);
});
