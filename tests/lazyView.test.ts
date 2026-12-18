import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { lazyView } from "../src/app/lazyView.tsx";

function Hello({ name }: { name: string }) {
  return createElement("p", null, `你好 ${name}`);
}

describe("lazyView", () => {
  it("renders the page straight away once preloaded (no 加载中 fallback)", async () => {
    const load = vi.fn(async () => ({ Hello }));
    const { View, preload } = lazyView(load, (m) => m.Hello);
    await preload();
    expect(renderToString(createElement(View, { name: "Acme" }))).toContain("你好 Acme");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not load anything until asked", () => {
    const load = vi.fn(async () => ({ Hello }));
    lazyView(load, (m) => m.Hello);
    expect(load).not.toHaveBeenCalled();
  });
});
