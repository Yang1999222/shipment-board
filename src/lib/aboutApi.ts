/**
 * 关于与诊断 (server/services/about.ts) and page crash reports.
 * The diagnostics text holds versions, paths and counts only: safe to paste
 * into a bug report.
 */
import { version as pageVersion } from "../../package.json";
import { boardFetch } from "./boardFetch.ts";

/** Version of the page bundle the browser is running. */
export const PAGE_VERSION: string = pageVersion;

export type AboutInfo = {
  app: { name: string; version: string; commit: string | null; date: string | null };
  runtime: {
    node: string;
    os: string;
    startedAt: string;
    uptimeSec: number;
    memoryMb: number;
    /** v2.62.0: started by the launcher, so 「关闭看板」 works. */
    supervised?: boolean;
    /** v2.62.0: running in the background (no window). */
    background?: boolean;
  };
  data: { database: string; databaseBytes: number; orders: number; packages: number };
  backups: {
    dir: string;
    count: number;
    latest: { name: string; bytes: number; at: string } | null;
    nextAt: string | null;
  };
  logs: { dir: string | null; keepDays: number; files: { name: string; bytes: number; day: string }[] };
};

export async function fetchAbout(): Promise<AboutInfo> {
  const res = await boardFetch("/api/settings/about", { cache: "no-store" });
  let data: (AboutInfo & { message?: string }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) throw new Error(data?.message || `请求失败（HTTP ${res.status}）`);
  return data;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}

function localTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** v2.62.0 关闭看板: the launcher exits with the server. */
export async function stopBoard(): Promise<void> {
  const res = await boardFetch("/api/shutdown", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  if (res.ok) return;
  let message = "";
  try {
    message = ((await res.json()) as { message?: string }).message || "";
  } catch {
    /* non-JSON */
  }
  throw new Error(message || `请求失败（HTTP ${res.status}）`);
}

/** Server version differs from the page: the tab was open across an upgrade. */
export function versionMismatch(info: AboutInfo, page = PAGE_VERSION): boolean {
  return info.app.version !== page;
}

/** Plain text for 「复制诊断信息」. */
export function diagnosticsText(info: AboutInfo, extra?: { userAgent?: string; page?: string }): string {
  const lines = [
    `${info.app.name} v${info.app.version}${info.app.commit ? ` (${info.app.commit}${info.app.date ? `, ${info.app.date.slice(0, 10)}` : ""})` : ""}`,
    `页面版本：v${extra?.page ?? PAGE_VERSION}`,
    `Node ${info.runtime.node} · ${info.runtime.os}`,
    `已运行：${formatUptime(info.runtime.uptimeSec)}（启动于 ${localTime(info.runtime.startedAt)}）· 内存 ${info.runtime.memoryMb} MB`,
    `数据库：${info.data.database}（${formatBytes(info.data.databaseBytes)}）· 订单 ${info.data.orders} · 包裹 ${info.data.packages}`,
    `备份：${info.backups.dir} · 共 ${info.backups.count} 份` +
      (info.backups.latest ? ` · 最近 ${localTime(info.backups.latest.at)}（${formatBytes(info.backups.latest.bytes)}）` : " · 还没有备份"),
    `日志：${info.logs.dir ?? "未写入文件"}`,
  ];
  if (extra?.userAgent) lines.push(`浏览器：${extra.userAgent}`);
  return lines.join("\n");
}

/** Copy text; falls back to a hidden textarea where the Clipboard API is blocked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    // writeText can wait forever on a permission prompt: give it 1.5 s.
    await Promise.race([
      navigator.clipboard.writeText(text),
      new Promise((_, reject) => setTimeout(() => reject(new Error("clipboard timeout")), 1500)),
    ]);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Send a page crash to the server log. Best effort: never throws. */
export function reportClientError(error: unknown, page?: string): void {
  try {
    const err = error instanceof Error ? error : new Error(String(error));
    void boardFetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: err.message || String(error),
        stack: err.stack || "",
        page: page || "",
        version: PAGE_VERSION,
      }),
    }).catch(() => {});
  } catch {
    /* offline or blocked */
  }
}
