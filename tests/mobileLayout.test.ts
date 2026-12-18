/** v2.24.0 手机 / 窄屏：几张宽表在手机上改成卡片，窄屏规则不能被后面的默认规则盖掉。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const src = (f: string) => readFileSync(new URL(`../src/pages/${f}`, import.meta.url), "utf8");

/** 最后一条写到 selector 的 grid-template-columns 所在的 @media（没有就是 null）。 */
function lastColumnsRule(selector: string): { media: string | null; value: string } {
  let media: string | null = null;
  let depth = 0;
  let found: { media: string | null; value: string } | null = null;
  const re = /(@media[^{]+)\{|([^{}]+)\{([^{}]*)\}|\}/g;
  for (const m of css.matchAll(re)) {
    if (m[1]) {
      media = m[1].trim();
      depth = 1;
    } else if (m[2] !== undefined) {
      const sels = m[2].split(",").map((s) => s.trim());
      const col = /grid-template-columns:\s*([^;]+);/.exec(m[3]!);
      if (col && sels.includes(selector)) found = { media: depth ? media : null, value: col[1]!.trim() };
    } else if (depth) {
      depth = 0;
      media = null;
    }
  }
  if (!found) throw new Error(`no rule for ${selector}`);
  return found;
}

describe("手机 / 窄屏排版", () => {
  it("providers page is one column on narrow screens", () => {
    expect(lastColumnsRule(".providers-stitch-split")).toEqual({ media: "@media (max-width: 1000px)", value: "1fr" });
  });

  it("wide tables turn into labelled cards on phones", () => {
    for (const t of [".fwd-table", ".bill-fee-table"]) {
      expect(css).toMatch(new RegExp(`@media \\(max-width: 640px\\)[\\s\\S]*\\${t} thead \\{\\s*display: none;`));
      expect(css).toContain(`${t} td::before {\n    content: attr(data-label);`);
    }
    expect(src("ForwardingPage.tsx").match(/data-label="/g)?.length).toBe(5);
    expect(src("WarehousesPage.tsx").match(/data-label="/g)?.length).toBe(7);
    expect(src("BillPage.tsx").match(/data-label="/g)?.length).toBe(5);
  });

  it("enlarges touch targets only for coarse pointers", () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.tm-link,/);
  });
});
