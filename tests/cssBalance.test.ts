/**
 * v2.48.0 样式表的花括号要配对：合并冲突时少了一个「}」，后面几百条规则
 * 会全被吞进上一条里（构建不报错，页面样式却整片失效）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function unclosed(css: string): number[] {
  const open: number[] = [];
  let line = 1;
  let comment = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "\n") line++;
    if (comment) {
      if (ch === "*" && css[i + 1] === "/") (comment = false), i++;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      comment = true;
      i++;
    } else if (ch === "{") open.push(line);
    else if (ch === "}") {
      if (!open.length) return [-line];
      open.pop();
    }
  }
  return open;
}

describe("src/index.css", () => {
  it("has balanced braces", () => {
    expect(unclosed(readFileSync("src/index.css", "utf8"))).toEqual([]);
  });
  it("the checker catches a missing brace", () => {
    expect(unclosed(".a {\n  color: red;\n\n.b { color: blue; }\n")).toEqual([1]);
  });
});

/**
 * v2.50.0 石墨夜间的强调色是浅薄荷绿：实底强调色上的文字要用 --on-accent
 * （浅色主题白、深色主题深墨绿），写死白色在深色下几乎看不见。
 */
describe("accent backgrounds", () => {
  it("use --on-accent for their text", () => {
    const css = readFileSync("src/index.css", "utf8");
    const bad: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = m[2]!;
      const bg = /background(?:-color)?:\s*([^;]+);/.exec(body)?.[1] || "";
      const color = /(?<![-\w])color:\s*([^;]+);/.exec(body)?.[1] || "";
      if (bg.includes("var(--accent") && !bg.includes("color-mix") && /^(#fff|#ffffff|white)$/i.test(color.trim())) {
        bad.push(m[1]!.trim().split("\n").pop()!);
      }
    }
    expect(bad).toEqual([]);
  });

  it("defines --on-accent for light and dark palettes", () => {
    const css = readFileSync("src/index.css", "utf8");
    expect(css).toMatch(/html\[data-theme="sand"\] \{\s*--on-accent: #fff;/);
    expect(css).toMatch(/html\[data-theme="ink"\] \{\s*--on-accent: #0c2620;/);
    expect(css).toMatch(/html\[data-theme="slate"\] \{\s*--on-accent: #0c2620;/);
  });
});
