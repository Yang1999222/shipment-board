/** 设置里保存的地方：等授权能随时停、弹出的面板不压到侧栏底下、断开没成功不说成断开了。数据全是编的。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { addOffsite, ApiError } from "../src/lib/backupsApi.ts";
import { OFFLINE_TEXT } from "../src/lib/boardFetch.ts";
import { disconnectGoogle } from "../src/lib/googleApi.ts";
import { popLeft } from "../src/lib/popLeft.ts";
import { stoppableWait } from "../src/lib/stoppableWait.ts";
import { searchDriveFiles } from "../src/lib/taskLinksApi.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("等授权时能停下", () => {
  it("没人叫停：到点了接着查", async () => {
    vi.useFakeTimers();
    const w = stoppableWait();
    const first = w.wait(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe(false);
  });

  it("点了「不等了」：正在等的这段马上结束，不留计时器；之后再等也是停的", async () => {
    vi.useFakeTimers();
    const w = stoppableWait();
    const now = w.wait(2_000);
    w.stop();
    expect(await now).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(await w.wait(2_000)).toBe(true);
  });
});

describe("按钮下面弹出的面板", () => {
  const area = { left: 232, right: 1024 };

  it("放得下：右边和按钮对齐", () => {
    expect(popLeft({ left: 750, right: 1000 }, 400, area)).toBe(-150);
  });

  it("按钮靠左：往右挪到侧栏右边", () => {
    const box = { left: 250, right: 480 };
    expect(box.left + popLeft(box, 400, area)).toBe(240);
  });

  it("按钮靠右：不出屏幕；窄屏两边都放不下时靠左边", () => {
    const box = { left: 900, right: 1100 };
    expect(box.left + popLeft(box, 400, area)).toBe(616);
    expect(20 + popLeft({ left: 20, right: 200 }, 343, { left: 0, right: 345 })).toBe(8);
  });
});

describe("没成功的不说成成功", () => {
  it("断开 Google 时连不上：ok 是 false，带原因", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await disconnectGoogle()).toMatchObject({ ok: false, message: OFFLINE_TEXT });
  });

  it("搜云端硬盘时连不上：带原因，不当成没搜到", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await searchDriveFiles("x")).toMatchObject({ ok: false, files: [], message: OFFLINE_TEXT });
  });

  it("异地备份：页面靠 wrong_password 分得出是密码不对，还是断网、文件夹不对", async () => {
    const gives = (code: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, code, message: "没开启" }), { status: 400 })));
    gives("wrong_password");
    await expect(addOffsite("/demo", "x")).rejects.toMatchObject({ code: "wrong_password" });
    gives("not_found");
    const err = await addOffsite("/demo", "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("not_found");
  });
});
