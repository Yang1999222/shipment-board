/** v3.18.0 看板升级后，早就开着的页面自己提示要刷新。 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StalePageBar } from "../src/components/StalePageBar.tsx";
import { entryOf, pageIsStale } from "../src/lib/stalePage.ts";

const page = (file: string) => `<!doctype html><head><script>var theme = 1;</script>\n<script type="module" crossorigin src="/assets/${file}"></script></head>`;
const answer = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("旧页面", () => {
  it("认得出首页里的主程序文件名", () => {
    expect(entryOf(page("index-AAA.js"))).toBe("/assets/index-AAA.js");
    expect(entryOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
  });

  it("文件名变了就是旧的，没变不是", async () => {
    expect(await pageIsStale("/assets/index-AAA.js", answer(page("index-BBB.js")))).toBe(true);
    expect(await pageIsStale("/assets/index-AAA.js", answer(page("index-AAA.js")))).toBe(false);
  });

  it("说不准的不提示：看板没开、正在重启、恢复页、开发时", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await pageIsStale("/assets/index-AAA.js", down)).toBe(false);
    expect(await pageIsStale("/assets/index-AAA.js", answer(page("index-BBB.js"), 503))).toBe(false);
    expect(await pageIsStale("/assets/index-AAA.js", answer("<p>正在升级</p>"))).toBe(false);
    expect(await pageIsStale(null, answer(page("index-BBB.js")))).toBe(false);
  });

  it("旧页面顶上有一条，带「刷新页面」；不旧就没有", () => {
    expect(renderToStaticMarkup(h(StalePageBar, { stale: true }))).toMatch(/role="status".*升级了.*<button[^>]*>刷新页面</s);
    expect(renderToStaticMarkup(h(StalePageBar, { stale: false }))).toBe("");
  });
});
