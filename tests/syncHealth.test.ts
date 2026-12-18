import { describe, expect, it } from "vitest";
import {
  describeMailRun,
  describeNotionRun,
  describeTaggedError,
  describeTrackRun,
  firstMirrorError,
  packageStageLabel,
} from "../src/lib/syncHealth.ts";

describe("syncHealth", () => {
  it("describes missing and failed runs", () => {
    expect(describeNotionRun(null)).toContain("尚未做过");
    expect(describeMailRun(null)).toContain("尚未同步邮件");
    expect(describeTrackRun(null)).toContain("尚未轮询查件");
    expect(
      describeNotionRun({
        status: "partial",
        synced: 2,
        failed: 1,
        skipped: 0,
        finishedAt: "2026-12-02T12:00:00.000Z",
      }),
    ).toMatch(/部分失败/);
    expect(
      describeMailRun({
        status: "ok",
        synced: 3,
        failed: 0,
        skipped: 1,
        finishedAt: "2026-12-02T12:00:00.000Z",
      }),
    ).toMatch(/邮件/);
  });

  it("surfaces first mirror error", () => {
    expect(
      firstMirrorError([
        { orderId: "a", lastError: null },
        { orderId: "b", lastError: "Notion API 503: unavailable" },
      ]),
    ).toContain("503");
  });

  it("labels transport segment separately from pull clock", () => {
    expect(packageStageLabel("at_warehouse")).toContain("转运仓");
    expect(packageStageLabel("delivered")).toBe("最终签收");
  });

  it("pretty-prints tagged sync_runs errors", () => {
    expect(describeTaggedError("[quota] 429 too many")).toMatch(/额度/);
    expect(describeTaggedError("[auth] invalid key")).toMatch(/凭证/);
    expect(describeTaggedError(null)).toBeNull();
  });
});
