import { describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("../src/lib/boardFetch.ts", () => ({
  boardFetch: (...args: unknown[]) => fetchMock(...args),
}));

describe("runDailySync (client)", () => {
  it("asks the server to run the daily sync", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        runStatus: "ok",
        steps: { mail: "skipped", track: "ok", notion: "skipped" },
        summary: "邮件未配置，跳过 · 查件 轮询2/新事件0 · 镜像未配置",
      }),
    });
    const { runDailySync } = await import("../src/lib/dailySync.ts");
    const result = await runDailySync();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sync/daily",
      expect.objectContaining({ method: "POST" }),
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toMatch(/查件/);
  });

  it("reports a partial run as not ok", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, runStatus: "partial", summary: "邮件失败：x" }),
    });
    const { runDailySync } = await import("../src/lib/dailySync.ts");
    const result = await runDailySync();
    expect(result.ok).toBe(false);
    expect(result.summary).toBe("邮件失败：x");
  });

  it("turns a rate limit into a readable message", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({ ok: false, message: "请求过于频繁" }),
    });
    const { runDailySync } = await import("../src/lib/dailySync.ts");
    const result = await runDailySync();
    expect(result.ok).toBe(false);
    expect(result.summary).toBe("请求过于频繁");
  });
});
