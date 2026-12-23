/**
 * v3.4.2：抽屉开着时点侧栏去别的页面，以前点到的是遮罩，抽屉关掉、填的内容没了。
 * 侧栏要在抽屉上面；窗口都得画在 .app-main 里，挂到 body 又会盖住侧栏。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8").replace(/\r\n/g, "\n");
const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("抽屉开着也能点侧栏", () => {
  it("电脑上侧栏叠在 .app-main 上面，.app-main 自成一层", () => {
    expect(css).toMatch(/@media \(min-width: 901px\) \{\n {2}\.board-sidebar \{\n {4}z-index: 1;/);
    expect(rule(".app-main")).toContain("isolation: isolate");
  });

  it("页面里的窗口不直接挂到 body", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
    const bad = files.filter((f) => !f.endsWith("BoardSidebar.tsx") && /createPortal\([^;]*?,\s*document\.body\s*\)/.test(readFileSync(join("src", f), "utf8")));
    expect(bad).toEqual([]);
  });
});
