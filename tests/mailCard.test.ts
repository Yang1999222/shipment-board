/** v2.20.0 邮件接入状态卡片：状态标签、进度、上次拉取、拉取结果、拉取偏好、打开设置。 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MAIL_PULL_PREFS_KEY,
  mailLastLine,
  mailPill,
  mailProgress,
  mailPullButtonLabel,
  mailPullSummary,
  mailShortTime,
  mailTroubles,
  prefsWindow,
  pulledMails,
  readMailPullPrefs,
  sumMailCounts,
  writeMailPullPrefs,
  type MailStateView,
  type MailboxStateView,
} from "../src/lib/mailApi.ts";
import { presetSettingsSection, takeSettingsSection } from "../src/lib/settingsNav.ts";

/** 这一份里的日期都在这一天前后：今年的才省掉年份 */
beforeAll(() => void vi.useFakeTimers({ now: Date.parse("2026-12-15T02:00:00Z"), toFake: ["Date"] }));
afterAll(() => void vi.useRealTimers());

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

  it("v3.15 拉完写明每种几封；一封新的都没有时照旧", () => {
    const none = { known: 0, review: 0, missed: 0, payment: 0, failed: 0, other: 0 };
    const counts = { ...none, known: 3, review: 1, missed: 1, other: 13 };
    expect(mailPullSummary({ ok: true, fetched: 20, inserted: 18, duplicates: 2, recognized: 3, review: 1, counts })).toBe(
      "拉取完成：拉取 20 封，新增 18，2 封以前拉过，认出 3 封，2 封要你看，13 封跟买货无关",
    );
    expect(mailPullSummary({ ok: true, fetched: 2, inserted: 0, duplicates: 2, recognized: 1, counts: none })).toBe("拉取完成：拉取 2 封，新增 0，2 封以前拉过，认出 1 封");
  });

  it("v3.15 「看这 N 封」：打开这一次的；分几次拉的，打开最后有新信的那一次，写明第几次", () => {
    const none = { known: 0, review: 0, missed: 0, payment: 0, failed: 0, other: 0 };
    const run = (runId: string, known: number, other = 0) => ({ ok: true, runId, counts: { ...none, known, other } });
    expect(pulledMails([run("a", 2, 3)])).toEqual({ runId: "a", label: "看这 5 封" });
    expect(pulledMails([run("a", 2), run("b", 1, 6)])).toEqual({ runId: "b", label: "看第 2 次拉的 7 封" });
    expect(pulledMails([run("a", 2), run("b", 0)])).toEqual({ runId: "a", label: "看第 1 次拉的 2 封" });
    // 没有新信、没拉成、旧的服务端没说：不给按钮
    expect(pulledMails([run("a", 0)])).toBeNull();
    expect(pulledMails([{ ok: false, message: "连不上" }])).toBeNull();
    expect(pulledMails([{ ok: true, runId: "a", inserted: 4 }])).toBeNull();
    expect(pulledMails([])).toBeNull();
    expect(sumMailCounts([run("a", 2, 3), { ok: false }, run("b", 1)])).toEqual({ ...none, known: 3, other: 3 });
    expect(sumMailCounts([{ ok: true }])).toBeUndefined();
  });

  it("several mailboxes: says which one is being read, and which one failed (v3.4.0)", () => {
    const run = { startedAt: "2026-12-11T01:30:00Z", done: 3, total: 12, stopRequested: false, mailbox: { id: "b", label: "ab***yz@gmail.com", index: 2, count: 3 } };
    expect(mailProgress(run).text).toBe("第 2/3 个 ab***yz@gmail.com · 正在拉取 3 / 12 封");
    expect(mailProgress({ ...run, total: null }).text).toBe("第 2/3 个 ab***yz@gmail.com · 正在登录邮箱…");
    expect(mailPill("some_failed")).toEqual({ label: "有邮箱出错", tone: "warn" });

    const m = (id: string, over: Partial<MailboxStateView> = {}): MailboxStateView => ({
      id, label: `${id}***@qq.com`, service: "QQ 邮箱", enabled: true, state: "ok", paused: false, lastAt: null, error: null, errorKind: null, ...over,
    });
    const auth = m("a", { state: "auth_failed", paused: true, error: "登录失败：…", errorKind: "auth" });
    expect(mailTroubles({ mailboxes: [auth, m("b")] })).toEqual([{ id: "a", text: "a***@qq.com 登录失败，自动拉取已暂停", error: "登录失败：…" }]);
    expect(mailTroubles({ mailboxes: [m("a", { state: "failed", errorKind: "network" }), m("b", { state: "no_auth" })] }).map((t) => t.text)).toEqual([
      "a***@qq.com 连不上邮件服务器",
      "b***@qq.com 没有可用的授权码，没在读",
    ]);
    // 只有一个在用：用卡片原来的提示；停用的不算出错
    expect(mailTroubles({ mailboxes: [auth, m("b", { enabled: false, state: "disabled" })] })).toEqual([]);
    expect(mailTroubles(undefined)).toEqual([]);

    const mailboxes = [{ id: "a", label: "a***@qq.com", ok: false, message: "登录失败" }, { id: "b", label: "b***@qq.com", ok: true }];
    expect(mailPullSummary({ ok: true, fetched: 2, inserted: 1, mailboxes, message: "a***@qq.com：登录失败" })).toBe("拉取完成：拉取 2 封，新增 1。a***@qq.com 没读成");
    expect(mailPullSummary({ ok: true, fetched: 0, inserted: 0, mailboxes, message: "a***@qq.com：登录失败" })).toBe("拉取完成：拉取 0 封，新增 0。a***@qq.com 没读成");
  });

  it("remembers the pull range and unread choice", () => {
    expect(readMailPullPrefs()).toEqual({ preset: "since_last", window: null, unreadOnly: false });
    writeMailPullPrefs({ preset: "7d", window: null, unreadOnly: true, mailboxId: "only-this-time" });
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
