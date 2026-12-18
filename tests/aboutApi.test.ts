/** 关于与诊断: formatting, version mismatch, the copy-paste text holds no secrets. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  diagnosticsText,
  formatBytes,
  formatUptime,
  PAGE_VERSION,
  versionMismatch,
  type AboutInfo,
} from "../src/lib/aboutApi.ts";

const info: AboutInfo = {
  app: { name: "物流订单看板", version: "1.1.0", commit: "abc1234", date: "2026-12-06T10:00:00+08:00" },
  runtime: { node: "v24.1.0", os: "win32 10.0.22631 (x64)", startedAt: "2026-12-06T02:00:00.000Z", uptimeSec: 3720, memoryMb: 180 },
  data: { database: "D:\\物流看板数据\\pglite", databaseBytes: 42 * 1024 * 1024, orders: 812, packages: 903 },
  backups: { dir: "D:\\OneDrive\\物流看板备份", count: 3, latest: { name: "pglite-x.tar.gz", bytes: 4_900_000, at: "2026-12-06T01:00:00.000Z" }, nextAt: null },
  logs: { dir: "D:\\物流看板数据\\logs", keepDays: 14, files: [] },
};

describe("aboutApi", () => {
  it("page version is package.json's", () => {
    expect(PAGE_VERSION).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
  });

  it("formats sizes and uptime", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(42 * 1024 * 1024)).toBe("42.0 MB");
    expect(formatUptime(59)).toBe("0 分钟");
    expect(formatUptime(3720)).toBe("1 小时 2 分");
    expect(formatUptime(2 * 86400 + 7200)).toBe("2 天 2 小时");
  });

  it("flags a page left open across an upgrade", () => {
    expect(versionMismatch(info, "1.1.0")).toBe(false);
    expect(versionMismatch(info, "1.0.0")).toBe(true);
  });

  it("diagnostics text has versions, paths and counts", () => {
    const t = diagnosticsText(info, { userAgent: "Chrome/140", page: "1.1.0" });
    expect(t).toContain("物流订单看板 v1.1.0 (abc1234, 2026-12-06)");
    expect(t).toContain("页面版本：v1.1.0");
    expect(t).toContain("订单 812 · 包裹 903");
    expect(t).toContain("42.0 MB");
    expect(t).toContain("共 3 份");
    expect(t).toContain("浏览器：Chrome/140");
    expect(diagnosticsText({ ...info, backups: { ...info.backups, count: 0, latest: null } })).toContain("还没有备份");
  });
});
