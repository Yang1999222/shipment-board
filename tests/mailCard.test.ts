/** v2.20.0 邮件接入状态卡片：状态标签、进度、上次拉取、拉取结果、拉取偏好、打开设置。 */
import { describe, expect, it } from "vitest";
import {
  MAIL_PULL_PREFS_KEY,
  mailLastLine,
  mailPill,
  mailProgress,
  mailPullButtonLabel,
  mailPullSummary,
  mailShortTime,
  prefsWindow,
  readMailPullPrefs,
  writeMailPullPrefs,
  type MailStateView,
} from "../src/lib/mailApi.ts";
import { presetSettingsSection, takeSettingsSection } from "../src/lib/settingsNav.ts";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

const success: MailStateView["lastSuccess"] = {
  startedAt: "2026-12-11T01:29:00Z",
  finishedAt: "2026-12-11T01:30:00Z",
  fetched: 5,
  inserted: 3,
  recognized: 2,
  review: 1,
};

describe("邮件接入状态卡片", () => {
  it("labels the four design states plus connected and offline", () => {
    expect(mailPill("running")).toEqual({ label: "拉取中", tone: "run" });
    expect(mailPill("auth_failed")).toEqual({ label: "需重新授权", tone: "warn" });
    expect(mailPill("failed")).toEqual({ label: "连接失败", tone: "error" });
    expect(mailPill("failed", "network").label).toBe("连接失败");
    expect(mailPill("failed", "other")).toEqual({ label: "拉取失败", tone: "error" });
    expect(mailPill("not_configured")).toEqual({ label: "未连接", tone: "off" });
    expect(mailPill("ok").label).toBe("已连接");
    expect(mailPill("idle")).toEqual({ label: "已设置", tone: "off" });
    expect(mailPill("offline").label).toBe("离线");
  });

  it("shows progress as 「正在拉取 12 / 40 封」", () => {
    const run = { startedAt: "", done: 12, total: 40, stopRequested: false };
    expect(mailProgress(run)).toEqual({ text: "正在拉取 12 / 40 封", ratio: 0.3, percent: "30%" });
    expect(mailProgress({ ...run, total: null }).text).toBe("正在登录邮箱…");
    expect(mailProgress({ ...run, total: 0 }).ratio).toBe(1);
    expect(mailProgress({ ...run, stopRequested: true }).text).toBe("正在停止…已拉取 12 封");
    expect(mailProgress(null).text).toBe("");
  });

  it("writes times in Shanghai time and the last pull line", () => {
    expect(mailShortTime("2026-12-11T01:30:00Z")).toBe("12-11 09:30");
    expect(mailShortTime("nope")).toBe("");
    expect(mailLastLine({ state: "ok", lastSuccess: success })).toBe("上次拉取 12-11 09:30 · 新增 3 封 · 认出 2 封 · 1 封待核实");
    expect(mailLastLine({ state: "failed", lastSuccess: { ...success, review: 0 } })).toBe("上次成功 12-11 09:30 · 新增 3 封 · 认出 2 封");
    expect(mailLastLine({ state: "ok", lastSuccess: { ...success, recognized: null, review: null } })).toBe("上次拉取 12-11 09:30 · 新增 3 封");
    expect(mailLastLine({ state: "not_configured", lastSuccess: null })).toBe("尚未绑定解析邮箱");
    expect(mailLastLine({ state: "idle", lastSuccess: null })).toBe("还没拉取过");
  });

  it("sums up one pull", () => {
    expect(mailPullSummary({ ok: true, fetched: 5, inserted: 3, duplicates: 2, recognized: 2, review: 1 })).toBe(
      "拉取完成：拉取 5 封，新增 3，2 封以前拉过，认出 2 封，1 封待核实",
    );
    expect(mailPullSummary({ ok: true, fetched: 10, inserted: 10, stopped: true })).toBe("已停止：拉取 10 封，新增 10");
    expect(mailPullSummary({ ok: true, fetched: 0, inserted: 0, message: "收件箱为空" })).toBe("收件箱为空");
    expect(mailPullSummary({ ok: true, deferred: true, message: "停写中：邮件同步已入队" })).toBe("停写中：邮件同步已入队");
    expect(mailPullSummary({ ok: false })).toBe("拉取失败");
  });

  it("remembers the pull range and unread choice", () => {
    expect(readMailPullPrefs()).toEqual({ preset: "since_last", window: null, unreadOnly: false });
    writeMailPullPrefs({ preset: "7d", window: null, unreadOnly: true });
    expect(readMailPullPrefs()).toEqual({ preset: "7d", window: null, unreadOnly: true });
    const w = { from: "2026-12-01T00:00", to: "2026-12-11T23:59" };
    writeMailPullPrefs({ preset: "custom", window: w, unreadOnly: false });
    expect(readMailPullPrefs()).toEqual({ preset: "custom", window: w, unreadOnly: false });
    // v2.20.0 stored { range: "30d" }.
    store.set(MAIL_PULL_PREFS_KEY, JSON.stringify({ range: "30d", unreadOnly: true }));
    expect(readMailPullPrefs()).toEqual({ preset: "30d", window: null, unreadOnly: true });
    store.set(MAIL_PULL_PREFS_KEY, JSON.stringify({ preset: "custom", window: { from: "oops", to: 3 } }));
    expect(readMailPullPrefs().preset).toBe("since_last");
    store.set(MAIL_PULL_PREFS_KEY, JSON.stringify({ range: "all", unreadOnly: "yes" }));
    expect(readMailPullPrefs()).toEqual({ preset: "since_last", window: null, unreadOnly: false });
    store.set(MAIL_PULL_PREFS_KEY, "{oops");
    expect(readMailPullPrefs().preset).toBe("since_last");
  });

  it("names the pull button after the range (v2.34.0)", () => {
    const now = Date.UTC(2026, 11, 11, 1, 30);
    expect(mailPullButtonLabel({ preset: "since_last", window: null }, now)).toBe("拉取新邮件");
    expect(mailPullButtonLabel({ preset: "month", window: null }, now)).toBe("拉取 12/1 – 12/11 邮件");
    expect(mailPullButtonLabel({ preset: "today", window: null }, now)).toBe("拉取 12/11 邮件");
    const w = { from: "2026-11-02T00:00", to: "2026-11-30T23:59" };
    expect(prefsWindow({ preset: "custom", window: w }, now)).toEqual(w);
    expect(mailPullButtonLabel({ preset: "custom", window: w }, now)).toBe("拉取 11/2 – 11/30 邮件");
  });

  it("opens 设置 with one section unfolded, once", () => {
    expect(takeSettingsSection()).toBeNull();
    presetSettingsSection("intake");
    expect(takeSettingsSection()).toBe("intake");
    expect(takeSettingsSection()).toBeNull();
  });
});
