/** v3.0.2 异地备份停了要看得出来：设置页和主界面。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { DailySyncBar } from "../src/components/DailySyncBar.tsx";
import { OffsiteBackup } from "../src/components/OffsiteBackup.tsx";
import type { BackupsInfo, OffsiteTarget } from "../src/lib/backupsApi.ts";
import { boardKeys } from "../src/queries/boardData.ts";

const target: OffsiteTarget = { dir: "D:\\DemoCloud", verifiedAt: "2026-12-22T00:00:00Z", files: 3, newestAt: "2026-12-22T00:00:00Z", upToDate: true, lastError: null };
const settings = (encrypted: boolean, t: Partial<OffsiteTarget> = {}) =>
  renderToStaticMarkup(
    createElement(OffsiteBackup, {
      info: { encryption: { on: encrypted, fromEnv: false, minLength: 8 }, offsite: { targets: [{ ...target, ...t }], suggestions: [], max: 2 } } as unknown as BackupsInfo,
      onChange: () => {},
    }),
  );
function home(backupProblem: string | null) {
  const qc = new QueryClient();
  qc.setQueryData(boardKeys.syncStatus, { ok: true, backupProblem });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(DailySyncBar, { apiOnline: true, compact: true, onOpenBackupSettings: () => {} })),
  );
}

describe("异地备份的状态", () => {
  it("正常时显示已开启", () => {
    expect(settings(true)).toContain("已开启 1 处");
  });

  it("读不出密码：标红写「已停」，不再说已开启，也说怎么恢复", () => {
    const out = settings(false, { upToDate: false, lastError: "读不出备份密码" });
    expect(out).toContain("已停：读不出备份密码");
    expect(out).toContain('role="alert"');
    expect(out).toContain("重新设置备份密码");
    expect(out).not.toContain("已开启");
    expect(out).not.toContain("每半小时会再试一次");
  });

  it("有一处没连上：写明没更新和那边最新的时间", () => {
    const out = settings(true, { upToDate: false, lastError: "NAS 没连上" });
    expect(out).toContain("其中 1 处没更新");
    expect(out).toContain("没复制成：NAS 没连上");
    expect(out).toContain("那边最新的是");
  });

  it("主界面：停了才提醒，带「去处理」", () => {
    expect(home(null)).not.toContain("daily-sync-alert");
    const out = home("读不出备份密码，异地备份已停。");
    expect(out).toContain("异地备份已停");
    expect(out).toContain("去处理");
  });
});
