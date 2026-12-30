/** v3 主界面同步栏「按日期拉邮件」，和录入与运维的邮件卡片共用一套逻辑。 */
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { DailySyncBar } from "../src/components/DailySyncBar.tsx";
import { HomeMailPullStatus } from "../src/components/HomeMailPull.tsx";
import { MailIntakeCard } from "../src/components/MailIntakeCard.tsx";
import { mailStateKey, type MailStateView } from "../src/lib/mailApi.ts";
import type { MailPull } from "../src/lib/useMailPull.ts";

const ok: MailStateView = {
  mail: { configured: true, provider: "qq", userMasked: "***@example.com", host: "imap.example.com", syncLimit: 30, hasAuthCode: true, source: "settings" },
  state: "ok",
  running: null,
  autoPaused: null,
  lastRun: null,
  lastSuccess: null,
};

function html(el: ReactElement, state: MailStateView) {
  const qc = new QueryClient();
  qc.setQueryData(mailStateKey, state);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
}
const home = (state: MailStateView) => html(createElement(DailySyncBar, { apiOnline: true, compact: true }), state);

describe("主界面 · 按日期拉邮件", () => {
  it("同步栏有「按日期拉邮件」和「立即同步」", () => {
    const out = home(ok);
    expect(out).toContain("按日期拉邮件");
    expect(out).toContain("立即同步");
    expect(out).not.toContain("disabled");
  });

  it("没接邮箱时给「连接邮箱」", () => {
    const out = home({ ...ok, state: "not_configured", mail: { ...ok.mail, configured: false } });
    expect(out).toContain("连接邮箱");
    expect(out).not.toContain("按日期拉邮件");
  });

  it("正在拉取时显示进度和停止，两个按钮都停用", () => {
    const out = home({ ...ok, state: "running", running: { startedAt: "2026-12-22T00:00:00Z", done: 3, total: 12, stopRequested: false } });
    expect(out).toContain("正在拉取 3 / 12 封");
    expect(out).toContain("停止拉取");
    expect(out.match(/disabled=""/g)).toHaveLength(2);
  });

  it("登录失败时提示重新授权", () => {
    const out = home({ ...ok, state: "auth_failed", autoPaused: { since: "2026-12-22T00:00:00Z" } });
    expect(out).toContain("自动拉取已暂停");
    expect(out).toContain("重新授权");
  });

  it("v3.15 拉完那一行旁边有「看这 N 封」；没有新信、正在拉的时候没有", () => {
    const line = (over: Partial<MailPull>) =>
      renderToStaticMarkup(createElement(HomeMailPullStatus, { mail: { view: ok, running: null, pulling: false, busy: false, msg: "拉取完成：拉取 5 封，新增 5，认出 5 封", pulled: { runId: "r1", label: "看这 5 封" }, ...over } as MailPull, onOpenMail: () => {} }));
    expect(line({})).toMatch(/认出 5 封<button[^>]*>看这 5 封<\/button>/);
    expect(line({ pulled: null })).not.toContain("看这");
    expect(line({ pulling: true, busy: true })).not.toContain("看这");
  });

  it("录入与运维的卡片照旧：先选范围，再点拉取", () => {
    const out = html(createElement(MailIntakeCard, { apiOnline: true }), ok);
    expect(out).toContain("拉取范围");
    expect(out).toContain("拉取新邮件");
    expect(out).not.toContain("按日期拉邮件");
  });
});
