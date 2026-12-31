/** 核实队列、物流供应商：手机上详情在列表下面，点了一条要滚过去；左右并排时不动。 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { goToBelow } from "../src/lib/goToBelow.ts";

const box = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }), scrollIntoView: vi.fn() }) as unknown as HTMLElement & { scrollIntoView: ReturnType<typeof vi.fn> };
const file = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
let frame: (() => void)[] = [];
beforeEach(() => {
  frame = [];
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => frame.push(fn));
});
afterEach(() => vi.unstubAllGlobals());
const paint = () => frame.splice(0).forEach((fn) => fn());

it("详情在列表下面：等新的一条画出来，再滚到详情的开头", () => {
  const list = box(150, 900);
  const detail = box(916, 1800);
  goToBelow(list, detail);
  expect(detail.scrollIntoView).not.toHaveBeenCalled();
  paint();
  expect(detail.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
});

it("左右并排、还没有详情：不动", () => {
  const detail = box(150, 700);
  goToBelow(box(150, 900), detail);
  goToBelow(box(150, 900), null);
  goToBelow(null, detail);
  paint();
  expect(detail.scrollIntoView).not.toHaveBeenCalled();
});

it("两页点一条都会滚过去，停在页头下面", () => {
  expect(file("components/ReviewQueue.tsx")).toMatch(/setSelectedId\(item\.id\);\s*goToBelow\(railRef\.current, detailRef\.current\);/);
  expect(file("pages/ProvidersPage.tsx")).toMatch(/setSelectedId\(p\.id\);\s*goToBelow\(listRef\.current, detailRef\.current\);/);
  expect(file("index.css")).toMatch(/\.review-detail,\s*\.providers-detail-panel \{\s*scroll-margin-top: 110px;/);
});

it("上下叠着的宽度说「下面」「上面」，并排时说「右侧」「左侧」", () => {
  const css = file("index.css");
  // 和两页变成一列的宽度一样
  expect(css).toMatch(/@media \(max-width: 1000px\) \{\s*\.say-side \{\s*display: none;\s*\}\s*\.say-stacked \{\s*display: inline;/);
  expect(css).toMatch(/\n\.say-stacked \{\s*display: none;/);
  const review = file("components/ReviewQueue.tsx");
  expect(review).toContain('<BySide side="左列选记录，右侧对比当前值与候选值" stacked="点一条记录，下面对比当前值与候选值" />');
  expect(review).toContain('<BySide side="选择左侧一条记录开始核实。" stacked="点上面一条记录开始核实。" />');
  expect(file("pages/ProvidersPage.tsx")).toContain('<BySide side="选择左侧供应商查看详情。" stacked="点上面一家供应商查看详情。" />');
});
