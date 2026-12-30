import { boardFetch } from "./boardFetch.ts";
import type { MailState } from "../../shared/contracts/mailInbox.ts";
import { MAIL_STATES, mailCountsText } from "../../shared/domain/mailInbox.ts";
import { MAIL_PRESETS, presetWindow, shMs, windowShort, type MailPreset, type MailWindow } from "../domain/mailWindow.ts";
export type MailStatus = {
  configured: boolean;
  provider: string | null;
  userMasked: string | null;
  host: string | null;
  syncLimit: number;
  hasAuthCode: boolean;
};

export type MailSyncResult = {
  ok: boolean;
  message?: string;
  fetched?: number;
  inserted?: number;
  duplicates?: number;
  processed?: number;
  source?: string;
  runId?: string;
  runStatus?: string;
  /** v3.4.0 每个邮箱读得怎么样 */
  mailboxes?: { id: string; label: string; ok: boolean; message?: string }[];
};

export async function syncMail(opts?: {
  limit?: number;
  process?: boolean;
  mode?: string;
}): Promise<MailSyncResult> {
  const res = await boardFetch("/api/mail/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      limit: opts?.limit,
      process: opts?.process ?? true,
      mode: opts?.mode || "manual",
    }),
  });
  return (await res.json()) as MailSyncResult;
}

/* ---- v2.20.0 录入与运维 · 邮件接入状态 ---- */

export type MailCardState = "not_configured" | "running" | "auth_failed" | "failed" | "some_failed" | "ok" | "idle";
export type MailErrorKind = "auth" | "network" | "config" | "stopped" | "other";
export type MailPullRange = "since_last" | "7d" | "30d" | "window";

/** v3.4.0 一个邮箱现在的样子（地址已打码）。 */
export type MailboxStateView = {
  id: string;
  label: string;
  service: string;
  enabled: boolean;
  state: "disabled" | "no_auth" | "idle" | "ok" | "auth_failed" | "failed";
  paused: boolean;
  lastAt: string | null;
  error: string | null;
  errorKind: MailErrorKind | null;
};

export type MailStateView = {
  mail: MailStatus & { source: "settings" | "env" | null; active: number };
  state: MailCardState;
  mailboxes: MailboxStateView[];
  running: {
    startedAt: string;
    done: number;
    total: number | null;
    stopRequested: boolean;
    /** 正在读第几个；只有一个邮箱时没有 */
    mailbox?: { id: string; label: string; index: number; count: number } | null;
  } | null;
  autoPaused: { since: string } | null;
  lastRun: {
    id: string;
    status: string;
    mode: string;
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
    errorKind: MailErrorKind | null;
  } | null;
  lastSuccess: {
    startedAt: string;
    finishedAt: string | null;
    fetched: number;
    inserted: number;
    recognized: number | null;
    review: number | null;
  } | null;
};

export const mailStateKey = ["ops", "mail-state"] as const;

export async function fetchMailState(): Promise<MailStateView> {
  const res = await boardFetch("/api/mail/state", { cache: "no-store" });
  const data = (await res.json().catch(() => null)) as (MailStateView & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `读不到邮件状态（${res.status}）`);
  return data;
}

export async function stopMailSync(): Promise<{ stopping: boolean; message: string }> {
  const res = await boardFetch("/api/mail/sync/stop", { method: "POST" });
  return (await res.json()) as { stopping: boolean; message: string };
}

export type MailPullResult = MailSyncResult & {
  recognized?: number;
  review?: number;
  stopped?: boolean;
  deferred?: boolean;
  /** v3.15.0 这一次新进来的信，每种几封；旧的服务端没有 */
  counts?: Record<MailState, number>;
};

export const mailCount = (c: Record<MailState, number>): number => MAIL_STATES.reduce((n, s) => n + c[s], 0);

/** 分几次拉的加在一起；都没说就不写 */
export function sumMailCounts(pulls: readonly MailPullResult[]): MailPullResult["counts"] {
  const told = pulls.flatMap((p) => p.counts ?? []);
  return told.length ? (Object.fromEntries(MAIL_STATES.map((s) => [s, told.reduce((n, c) => n + c[s], 0)])) as Record<MailState, number>) : undefined;
}

/** 「看这 N 封」打开哪一次。分几次拉的只能打开一次：最后有新信的那次，写明是第几次。没有新信是 null。 */
export function pulledMails(pulls: readonly MailPullResult[]): { runId: string; label: string } | null {
  const at = pulls.findLastIndex((p) => p.runId && p.counts && mailCount(p.counts));
  if (at < 0) return null;
  const n = mailCount(pulls[at]!.counts!);
  return { runId: pulls[at]!.runId!, label: pulls.length > 1 ? `看第 ${at + 1} 次拉的 ${n} 封` : `看这 ${n} 封` };
}

/** v2.34.0 拉取范围: a quick range (recomputed at pull time) or a fixed custom window. */
export type MailPullPrefs = {
  preset: MailPreset;
  window: MailWindow | null;
  unreadOnly: boolean;
  /** v3.4.0 只拉这一个邮箱；空 = 启用的都拉。不记到下次，免得忘了别的邮箱没拉。 */
  mailboxId?: string | null;
};

/** The window a pull would use now; null = 自上次拉取以来. */
export function prefsWindow(p: Pick<MailPullPrefs, "preset" | "window">, nowMs = Date.now()): MailWindow | null {
  if (p.preset === "since_last") return null;
  if (p.preset === "custom") return p.window;
  return presetWindow(p.preset, nowMs);
}

export async function pullMail(opts: { window: MailWindow | null; unreadOnly: boolean; mailboxId?: string | null }): Promise<MailPullResult> {
  const range = opts.window ? { range: "window", from: opts.window.from, to: opts.window.to } : { range: "since_last" };
  const res = await boardFetch("/api/mail/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ process: true, mode: "manual", ...range, unreadOnly: opts.unreadOnly, mailboxId: opts.mailboxId || undefined }),
  });
  return (await res.json().catch(() => ({ ok: false, message: `拉取失败（${res.status}）` }))) as MailPullResult;
}

/** 「预计拉取约 N 封」; null when no mailbox could be asked. missing = 几个邮箱没数到. */
export async function countMailWindow(
  w: MailWindow,
  opts: { unreadOnly: boolean; mailboxId?: string | null },
  signal?: AbortSignal,
): Promise<{ count: number; missing: number } | null> {
  try {
    const res = await boardFetch("/api/mail/count", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: w.from, to: w.to, unreadOnly: opts.unreadOnly, mailboxId: opts.mailboxId || undefined }),
      signal,
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; count?: number; missing?: number } | null;
    return data?.ok && typeof data.count === "number" ? { count: data.count, missing: data.missing ?? 0 } : null;
  } catch {
    return null;
  }
}

/** Days ("YYYY-MM-DD") that brought forwarder mail, with counts. */
export async function fetchMailDays(fromDay: string, toDay: string): Promise<Record<string, number>> {
  const params = new URLSearchParams({ from: fromDay, to: toDay });
  const res = await boardFetch(`/api/mail/days?${params.toString()}`, { cache: "no-store" });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; days?: Record<string, number> } | null;
  return data?.ok && data.days ? data.days : {};
}

export const MAIL_PULL_PREFS_KEY = "wuliu-mail-pull-v1";

const DEFAULT_PREFS: MailPullPrefs = { preset: "since_last", window: null, unreadOnly: false };

export function readMailPullPrefs(): MailPullPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(MAIL_PULL_PREFS_KEY) || "{}") as {
      preset?: string;
      range?: string;
      window?: { from?: unknown; to?: unknown } | null;
      unreadOnly?: unknown;
    };
    const unreadOnly = raw.unreadOnly === true;
    // v2.20.0 stored { range: "7d" | "30d" }.
    const name = raw.preset ?? raw.range;
    let preset: MailPreset = (MAIL_PRESETS as string[]).includes(name || "") ? (name as MailPreset) : "since_last";
    let window: MailWindow | null = null;
    if (preset === "custom") {
      const w = raw.window;
      window = w && typeof w.from === "string" && typeof w.to === "string" ? { from: w.from, to: w.to } : null;
      if (!window || shMs(window.from) === null || shMs(window.to) === null) {
        preset = "since_last";
        window = null;
      }
    }
    return { preset, window, unreadOnly };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function writeMailPullPrefs(p: MailPullPrefs) {
  try {
    localStorage.setItem(
      MAIL_PULL_PREFS_KEY,
      JSON.stringify({ preset: p.preset, window: p.preset === "custom" ? p.window : null, unreadOnly: p.unreadOnly }),
    );
  } catch {
    /* private mode */
  }
}

/** The pull button: 「拉取新邮件」 or 「拉取 12/1 – 12/11 邮件」. */
export function mailPullButtonLabel(p: Pick<MailPullPrefs, "preset" | "window">, nowMs = Date.now()): string {
  const w = prefsWindow(p, nowMs);
  return w ? `拉取 ${windowShort(w)} 邮件` : "拉取新邮件";
}

/** 「12-11 09:30」, Asia/Shanghai. */
export function mailShortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export function mailPill(state: MailCardState | "offline", errorKind?: MailErrorKind | null): { label: string; tone: "run" | "warn" | "error" | "off" | "ok" } {
  switch (state) {
    case "running":
      return { label: "拉取中", tone: "run" };
    case "auth_failed":
      return { label: "需重新授权", tone: "warn" };
    case "failed":
      return { label: errorKind && errorKind !== "network" ? "拉取失败" : "连接失败", tone: "error" };
    case "some_failed":
      return { label: "有邮箱出错", tone: "warn" };
    case "not_configured":
      return { label: "未连接", tone: "off" };
    case "offline":
      return { label: "离线", tone: "off" };
    case "idle":
      // Set in .env but never pulled: the login is not proven yet.
      return { label: "已设置", tone: "off" };
    default:
      return { label: "已连接", tone: "ok" };
  }
}

/**
 * 「正在拉取 12 / 40 封」 and the bar fill (0–1); null total = still logging in.
 * 接了好几个时前面带上是哪个：「第 1/2 个 ab***yz@qq.com · 正在拉取 12 / 40 封」。
 */
export function mailProgress(running: MailStateView["running"]): { text: string; ratio: number; percent: string } {
  if (!running) return { text: "", ratio: 0, percent: "" };
  const box = running.mailbox;
  const at = box ? `第 ${box.index}/${box.count} 个 ${box.label} · ` : "";
  if (running.stopRequested) return { text: `${at}正在停止…已拉取 ${running.done} 封`, ratio: running.total ? running.done / running.total : 0, percent: "" };
  if (running.total === null) return { text: `${at}正在登录邮箱…`, ratio: 0, percent: "" };
  if (running.total === 0) return { text: `${at}没有新邮件，正在收尾…`, ratio: 1, percent: "100%" };
  const ratio = Math.min(1, running.done / running.total);
  return { text: `${at}正在拉取 ${running.done} / ${running.total} 封`, ratio, percent: `${Math.round(ratio * 100)}%` };
}

/** 接了好几个邮箱时，哪几个出错、怎么了。只接一个时用卡片原来的提示，返回空。 */
export function mailTroubles(view: Pick<MailStateView, "mailboxes"> | undefined): { id: string; text: string; error: string | null }[] {
  const on = (view?.mailboxes ?? []).filter((m) => m.enabled);
  if (on.length < 2) return [];
  return on.flatMap((m) => {
    const what =
      m.state === "auth_failed"
        ? `登录失败${m.paused ? "，自动拉取已暂停" : ""}`
        : m.state === "failed"
          ? m.errorKind === "network"
            ? "连不上邮件服务器"
            : "拉取失败"
          : m.state === "no_auth"
            ? "没有可用的授权码，没在读"
            : null;
    return what ? [{ id: m.id, text: `${m.label} ${what}`, error: m.error }] : [];
  });
}

/** Footer line: 「上次拉取 12-11 09:30 · 新增 3 封 · 认出 2 封」. */
export function mailLastLine(view: Pick<MailStateView, "state" | "lastSuccess">): string {
  const last = view.lastSuccess;
  if (!last) return view.state === "not_configured" ? "尚未绑定解析邮箱" : "还没拉取过";
  const head = view.state === "failed" || view.state === "auth_failed" ? "上次成功" : "上次拉取";
  const bits = [`${head} ${mailShortTime(last.finishedAt || last.startedAt)}`, `新增 ${last.inserted} 封`];
  if (last.recognized !== null) bits.push(`认出 ${last.recognized} 封`);
  if (last.review) bits.push(`${last.review} 封待核实`);
  return bits.join(" · ");
}

/** What one manual pull did, for the line under the card. */
export function mailPullSummary(r: MailPullResult): string {
  if (r.deferred) return r.message || "停写中：邮件拉取已排队";
  if (!r.ok) return r.message || "拉取失败";
  const bad = (r.mailboxes ?? []).filter((m) => !m.ok);
  if (r.message && !r.fetched && !bad.length) return r.message;
  const bits = [`拉取 ${r.fetched ?? 0} 封`, `新增 ${r.inserted ?? 0}`];
  if (r.duplicates) bits.push(`${r.duplicates} 封以前拉过`);
  const told = r.counts ? mailCountsText(r.counts) : "";
  if (told) bits.push(told);
  else {
    if (r.recognized) bits.push(`认出 ${r.recognized} 封`);
    if (r.review) bits.push(`${r.review} 封待核实`);
  }
  const tail = bad.length ? `。${bad.map((m) => m.label).join("、")} 没读成` : "";
  return (r.stopped ? "已停止：" : "拉取完成：") + bits.join("，") + tail;
}
