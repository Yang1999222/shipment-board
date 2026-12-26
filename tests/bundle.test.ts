/** 打包出来的文件分得对不对：看板常装在机械硬盘上，打开时少读几个文件比少读几 KB 更要紧（vite.config.ts · chunkFiles）。 */
import { build, type Rolldown } from "vite";
import { beforeAll, describe, expect, it } from "vitest";

let files: (Rolldown.OutputChunk | Rolldown.OutputAsset)[];
const chunks = () => files.filter((f) => f.type === "chunk");
const holder = (src: string) => chunks().find((c) => c.moduleIds.some((id) => id.endsWith(src)))!;
/** 打开一个模块要读的所有脚本：它所在的文件，加上那些文件直接引用的 */
function needs(...srcs: string[]): Rolldown.OutputChunk[] {
  const seen = new Set<Rolldown.OutputChunk>();
  const todo = srcs.map(holder);
  for (let c = todo.pop(); c; c = todo.pop()) {
    if (seen.has(c)) continue;
    seen.add(c);
    todo.push(...c.imports.map((f) => chunks().find((x) => x.fileName === f)!));
  }
  return [...seen];
}
const has = (list: Rolldown.OutputChunk[], src: string) => list.some((c) => c.moduleIds.some((id) => id.endsWith(src)));

beforeAll(async () => {
  const done = (await build({ logLevel: "silent", build: { write: false } })) as Rolldown.RolldownOutput;
  files = done.output;
}, 60_000);

describe("打包", () => {
  it("首页：网页、样式各一个，脚本最多四个", () => {
    const js = needs("/src/main.tsx", "/src/App.tsx");
    expect(js.map((c) => c.name).sort()).toEqual(["board", "index", "rolldown-runtime", "trade"]);
    expect(has(js, "/src/pages/TransitMapPage.tsx")).toBe(false);
    expect(files.filter((f) => f.fileName.endsWith(".css"))).toHaveLength(1);
    const html = String((files.find((f) => f.fileName === "index.html") as Rolldown.OutputAsset).source);
    expect([...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]!.replace(/-[\w-]{8}\./, "."))).toEqual([
      "/assets/index.js",
      "/assets/rolldown-runtime.js",
      "/assets/index.css",
    ]);
  });

  it("字体写在样式里，不用另外读", () => {
    const css = String((files.find((f) => f.fileName.endsWith(".css")) as Rolldown.OutputAsset).source);
    expect(css).toContain("data:font/woff2;base64,");
    expect(files.filter((f) => f.fileName.endsWith(".woff2"))).toEqual([]);
  });

  it("别的页面合在一份里，后台只多读两个文件；拼音等用到再读", () => {
    const more = needs("/src/pages/TransitMapPage.tsx", "/src/pages/DetailView.tsx", "/src/pages/SettingsPage.tsx").filter((c) => !needs("/src/main.tsx", "/src/App.tsx").includes(c));
    expect(more.map((c) => c.name).filter((n) => !["pages", "sales-import"].includes(n))).toEqual([]);
    expect(has([...needs("/src/App.tsx"), ...more], "/pinyin-pro/dist/index.mjs")).toBe(false);
  });

  it("登录页、恢复模式、帮手页面不下载看板", () => {
    for (const src of ["/src/pages/LoginPage.tsx", "/src/pages/RecoveryPage.tsx", "/src/helper/HelperShell.tsx", "/src/helper/HelperToday.tsx", "/src/pages/StockPage.tsx", "/src/pages/SalesPage.tsx"]) {
      const names = needs("/src/main.tsx", src).map((c) => c.name);
      expect([src, names.includes("board"), names.includes("pages")]).toEqual([src, false, false]);
    }
  });
});
