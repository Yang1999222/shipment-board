/** 结果提示：能带两个按钮（顺着再问一句的在前，「撤销」在后），每个按钮各做各的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Toast, type ToastMessage } from "../src/components/Toast.tsx";
import { toastLift } from "../src/lib/toastLift.ts";

const run = () => {};
const labels = (over: Partial<ToastMessage>) =>
  [...renderToStaticMarkup(createElement(Toast, { message: { id: 1, text: "已标记完成：DEMO 杯子", tone: "ok", ...over }, onDismiss: run })).matchAll(/toast-action"[^>]*>([^<]*)</g)].map((m) => m[1]);

it("没有按钮、只有撤销、同一箱还有别的没标", () => {
  expect(labels({})).toEqual([]);
  expect(labels({ action: { label: "撤销", run } })).toEqual(["撤销"]);
  expect(labels({ action: { label: "撤销", run }, also: { label: "一起标完成", run } })).toEqual(["一起标完成", "撤销"]);
});

it("手机上底下有按键条：浮在它上面，不压住「保存」；没压住的照平常放", () => {
  const screen = 844;
  const toast = 80;
  const clear = (bars: { top: number; bottom: number }[]) => {
    const bottom = screen - Math.max(20, toastLift(bars, toast, screen));
    return bars.every((b) => b.top >= bottom || b.bottom <= bottom - toast);
  };
  expect(toastLift([], toast, screen)).toBe(0);
  // 抽屉底部的一排按键
  const foot = { top: 773, bottom: 844 };
  expect(toastLift([foot], toast, screen)).toBe(81);
  expect(clear([foot])).toBe(true);
  // 离底边 16px 的勾选条；矮一点、换成两行的也一样
  for (const bar of [{ top: 662, bottom: 828 }, { top: 700, bottom: 828 }, { top: 640, bottom: 844 }]) expect(clear([bar]), JSON.stringify(bar)).toBe(true);
  // 上下叠着两条：放到上面那条的上面
  const two = [{ top: 640, bottom: 760 }, foot];
  expect(clear(two)).toBe(true);
  expect(clear([...two].reverse())).toBe(true);
  // 在屏幕中间的弹窗按键没压着，不用挪
  expect(toastLift([{ top: 600, bottom: 690 }], toast, screen)).toBe(0);
  // 横过来拿、屏幕很矮：挪上去也不出屏幕
  expect(360 - toastLift([{ top: 60, bottom: 360 }], toast, 360) - toast).toBeGreaterThanOrEqual(0);
});
