/** 打开看板时先读什么：上次停在别的页面，就等那页读好再显示，不先画「加载中…」。 */
import { afterEach, describe, expect, it, vi } from "vitest";

const loadPages = vi.hoisted(() => vi.fn(async (): Promise<void[]> => []));
vi.mock("../src/App.tsx", () => ({ default: () => null }));
vi.mock("../src/app/lazyView.tsx", async (orig) => ({ ...(await orig<typeof import("../src/app/lazyView.tsx")>()), loadPages }));
const { loadBoard } = await import("../src/app/shells.ts");
const lastView = (view: string | null, hash = "") => {
  vi.stubGlobal("window", { localStorage: { getItem: () => view } });
  vi.stubGlobal("location", { hash });
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("loadBoard", () => {
  it("上次在首页（或第一次用）：只读首页要的", async () => {
    for (const v of ["home", null, "没有这页"]) {
      lastView(v);
      await loadBoard();
    }
    expect(loadPages).not.toHaveBeenCalled();
  });

  it("直接打开某一单的详情：也要等", async () => {
    lastView("home", "#/detail/DEMO-1");
    await loadBoard();
    expect(loadPages).toHaveBeenCalledTimes(1);
  });

  it("上次在别的页面：那页读好了才算好", async () => {
    lastView("ledger");
    let done = () => {};
    loadPages.mockImplementationOnce(() => new Promise((r) => (done = () => r([]))));
    let ready = false;
    const board = loadBoard().then(() => (ready = true));
    await vi.waitFor(() => expect(loadPages).toHaveBeenCalledTimes(1));
    expect(ready).toBe(false);
    done();
    await board;
    expect(ready).toBe(true);
  });
});
