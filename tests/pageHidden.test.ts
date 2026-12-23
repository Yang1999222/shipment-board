import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isFullscreen, keepModal, leaveFullscreen, runQueue } from "../src/lib/pageHidden.ts";

const dialog = (open = false) => ({
  open,
  showModal() {
    this.open = true;
  },
  close() {
    this.open = false;
  },
});

describe("页面留在后台时要收起来的东西", () => {
  it("开着的说明窗：离开时关掉，回来再打开", () => {
    const d = dialog(true);
    const wasOpen = { current: false };
    const leave = keepModal(d, wasOpen);
    leave();
    expect(d.open).toBe(false);
    keepModal(d, wasOpen);
    expect(d.open).toBe(true);
  });

  it("没开着的、离开前自己关掉的，回来不会冒出来", () => {
    const d = dialog();
    const wasOpen = { current: false };
    keepModal(d, wasOpen)();
    const leave = keepModal(d, wasOpen);
    expect(d.open).toBe(false);
    d.showModal();
    d.close();
    leave();
    keepModal(d, wasOpen);
    expect(d.open).toBe(false);
  });

  it("只退出自己那一块的全屏", () => {
    const exitFullscreen = vi.fn(async () => {});
    const doc = (is: string | null) => ({ fullscreenElement: is ? { matches: (s: string) => s === is } : null, exitFullscreen });
    leaveFullscreen(".tm-map", doc(null));
    leaveFullscreen(".tm-map", doc("video"));
    expect(exitFullscreen).not.toHaveBeenCalled();
    expect(isFullscreen(".tm-map", doc(".tm-map"))).toBe(true);
    leaveFullscreen(".tm-map", doc(".tm-map"));
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it("离开后马上回来：上一轮下载停下，每张最多多下正在下的那几张", async () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8];
    const calls: number[] = [];
    const done = new Set<number>();
    const work = async (n: number) => {
      calls.push(n);
      await new Promise((r) => setTimeout(r, 5));
      done.add(n);
    };
    let first = true;
    const a = runQueue(rows, 3, work, () => first);
    first = false;
    const b = runQueue(rows, 3, work, () => true);
    await Promise.all([a, b]);
    expect(done.size).toBe(8);
    expect(calls.length).toBe(8 + 3);
  });
});

// 组件的写法没有浏览器跑不了单元测试，这里盯住源码，防止以后又漏掉。
describe("写法检查", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("pageHidden.ts"))
    .map((f) => ({ f: f.replaceAll("\\", "/"), text: readFileSync(join("src", f), "utf8") }));

  it("用了 showModal 的都接了 keepModal", () => {
    const used = files.filter(({ text }) => /\.showModal\(/.test(text));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter(({ text }) => !text.includes("keepModal(")).map(({ f }) => f)).toEqual([]);
  });

  it("用了全屏的，页面离开时会退出", () => {
    const used = files.filter(({ text }) => /requestFullscreen/.test(text));
    expect(used.map(({ f }) => f)).toEqual(["components/GlobeView.tsx"]);
    expect(files.find(({ f }) => f === "pages/TransitMapPage.tsx")!.text).toContain('() => () => leaveFullscreen(".tm-map")');
  });
});
