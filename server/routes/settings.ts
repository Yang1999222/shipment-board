/**
 * 设置页 / 初始设置向导: mail account, automatic 查件 interval, setup state.
 *
 * Mail: the mailbox form has its own routes (mailSettings.ts, v2.27.0); the
 * authorization code is sealed in data/app-settings.json and never returned.
 * Changes are audited without values.
 */
import { lastRemoteVisit } from "../forwarded.ts";
import { configuredAllowedHosts } from "../requestGuard.ts";
import { currentActor, currentIdentity, requireAdmin } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import {
  TRACK_POLL_CHOICES,
  effectiveTrackPollMinutes,
  readAppSettings,
  saveDailySyncSchedule,
  saveMailAuto,
  saveTrackPollMinutes,
  setSetupDone,
} from "../services/appSettings.ts";
import { mailPublicStatus } from "../services/mailIngest/config.ts";
import { applyTrackPollSchedule } from "../services/trackRefresh.ts";
import {
  applyDailySyncSchedule,
  dailySyncSchedule,
  effectiveSyncSchedule,
} from "../services/dailySync.ts";
import {
  MAX_SYNC_DATES,
  MAX_SYNC_TIMES,
  SYNC_INTERVAL_CHOICES,
  checkSyncSchedule,
  syncScheduleLabel,
} from "../services/syncSchedule.ts";
import { providerCatalog } from "../../scripts/providers/index.mjs";
import { getDataDir } from "../db/client.ts";
import { backupDir } from "../services/autoBackup.ts";
import { saveStorageLocation, storagePayload } from "../storageLocation.ts";
import { aboutPayload } from "../services/about.ts";
import { canRestart } from "../lifecycle.ts";
import { checkForUpdate, lastUpdateStatus, startUpgrade, updateCheckDue } from "../services/selfUpdate.ts";
import { configuredBoardToken, trustContainerNetwork } from "../auth.ts";
import { lanUrls, listensBeyondThisComputer } from "../../scripts/lib/lanUrls.mjs";

/** 外网访问: which names are allowed, and how it looked the last time someone came through a proxy. */
function remotePayload() {
  const hosts = configuredAllowedHosts();
  return {
    port: Number(process.env.API_PORT || 43125),
    anyHost: hosts === "any",
    hosts: hosts === "any" ? [] : [...hosts].filter((h) => !/^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(h)),
    lastVisit: lastRemoteVisit(),
  };
}

/**
 * 访问与登录: who can open the board. Never the password; only whether one is
 * set and whether it is short.
 */
export function accessPayload() {
  const password = configuredBoardToken();
  const host = process.env.API_HOST || "127.0.0.1";
  const port = Number(process.env.API_PORT || 43125);
  // compose.yaml listens on 0.0.0.0 inside the container but publishes the
  // port on the host's 127.0.0.1 only: that is still this computer only.
  const lan = listensBeyondThisComputer(host) && !trustContainerNetwork();
  return {
    authRequired: Boolean(password),
    lan,
    urls: lan ? lanUrls(host, port) : [],
    weakPassword: Boolean(password) && password.length < 12,
    remote: remotePayload(),
  };
}

/** 同步时间: the saved schedule plus what the scheduler planned from it. */
export function syncPayload() {
  const { config, source } = effectiveSyncSchedule();
  const planned = dailySyncSchedule();
  return {
    config,
    source,
    nextAt: planned.nextAt,
    label: syncScheduleLabel(config, Date.now()),
    intervalChoices: SYNC_INTERVAL_CHOICES,
    maxTimes: MAX_SYNC_TIMES,
    maxDates: MAX_SYNC_DATES,
  };
}

/** Everything the settings page and the wizard need. No secrets. */
export function settingsPayload() {
  const settings = readAppSettings();
  const mail = mailPublicStatus();
  const poll = effectiveTrackPollMinutes();
  const providers = providerCatalog();
  const active = providers.providers.find((p) => p.id === providers.active);
  return {
    ok: true as const,
    setup: {
      done: settings.setupDone,
      // Show the wizard only to someone who has set nothing up yet.
      needed: !settings.setupDone && !mail.configured,
    },
    // Mail: 设置页 (v2.27.0, /api/settings/mail) or .env. Never the authorization code.
    mail: {
      configured: mail.configured,
      source: mail.source,
      userMasked: mail.userMasked,
      // v2.38.0 false = 手动：定时同步不读邮箱
      auto: settings.mailAuto,
      // v3.4.0 同时读几个邮箱；只有一个时不带
      active: mail.active > 1 ? mail.active : undefined,
    },
    // 同步时间 (v2.4.0): when the server runs the system sync.
    sync: syncPayload(),
    // 版本更新 (v2.6.0): the last check only; GET /api/settings/update?check=1 goes online.
    update: lastUpdateStatus(),
    track: {
      pollMinutes: poll.minutes,
      source: poll.source,
      choices: TRACK_POLL_CHOICES,
    },
    storage: storagePayload(getDataDir(), backupDir()),
    // Started by the launcher: the page can restart it (数据存放位置, 恢复备份).
    canRestart: canRestart(),
    access: accessPayload(),
    provider: {
      active: providers.active,
      activeName: active?.name || providers.active,
      manual: providers.manual,
      isMock: providers.active === "mock",
    },
  };
}

async function audit(db: AppDb, action: string, summary: string, diff: Record<string, unknown>) {
  try {
    await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "settings", objectId: null, summary, diff });
  } catch (err) {
    console.error("[api] settings audit failed", err);
  }
}

/** A page crash report: trimmed, one line per stack frame, never echoed back. */
function clientErrorText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const clip = (v: unknown, n: number) =>
    // eslint-disable-next-line no-control-regex -- strip control chars, keep \t and \n
    typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, n) : "";
  const message = clip(b.message, 500);
  if (!message) return null;
  const page = clip(b.page, 40);
  const version = clip(b.version, 20);
  const stack = clip(b.stack, 2000).split("\n").slice(0, 12).join("\n");
  return `[页面错误] ${page ? `（${page}）` : ""}${message}${version ? ` · 页面版本 ${version}` : ""}${stack ? `\n${stack}` : ""}`;
}

export const settingsRoutes: Route[] = [
  {
    // 关于与诊断: version, build, paths, sizes. No secrets.
    method: "GET",
    pattern: "/api/settings/about",
    role: "admin",
    handle: async ({ res, db }) => {
      send(res, 200, await aboutPayload(db));
    },
  },
  {
    // The page's error boundary reports crashes here so they land in the log file.
    method: "POST",
    pattern: "/api/client-error",
    helper: true, // 只写日志，不返回数据
    handle: async ({ req, res }) => {
      const limited = checkRateLimit("client_error");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const text = clientErrorText(await readBody(req));
      if (!text) {
        send(res, 400, { ok: false, message: "缺少错误信息" });
        return;
      }
      console.error(text);
      send(res, 200, { ok: true });
    },
  },
  {
    method: "GET",
    pattern: "/api/settings",
    handle: async ({ res }) => {
      send(res, 200, settingsPayload());
    },
  },
  {
    // { pollMinutes: 0 | 15 | 30 | … }; null = back to TRACK_POLL_MINUTES.
    method: "PUT",
    pattern: "/api/settings/track",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const m = body.pollMinutes;
      if (m !== null && !(typeof m === "number" && TRACK_POLL_CHOICES.includes(m))) {
        send(res, 400, {
          ok: false,
          message: `pollMinutes 须为 ${TRACK_POLL_CHOICES.join(" / ")} 或 null`,
        });
        return;
      }
      saveTrackPollMinutes(m as number | null);
      const minutes = applyTrackPollSchedule();
      await audit(db, "settings.track", minutes ? `自动查件改为每 ${minutes} 分钟` : "关闭自动查件", {
        pollMinutes: m,
      });
      send(res, 200, settingsPayload());
    },
  },
  {
    // 版本更新: ?check=1 fetches tags from GitHub (git), otherwise the last result.
    // ?check=auto（v3.4.2 打开设置页时）：上次查得太久了才查，管理员以外的只给上次的结果。
    method: "GET",
    pattern: "/api/settings/update",
    handle: async ({ res, url }) => {
      let status;
      if (url.searchParams.get("check") === "1") {
        if (!requireAdmin(res)) return;
        const limited = checkRateLimit("storage", currentActor());
        if (!limited.ok) {
          res.setHeader("Retry-After", String(limited.retryAfterSec));
          send(res, 429, { ok: false, message: limited.message });
          return;
        }
        status = await checkForUpdate();
      } else if (url.searchParams.get("check") === "auto" && currentIdentity().role === "admin" && updateCheckDue()) {
        status = await checkForUpdate();
      } else {
        status = lastUpdateStatus();
      }
      send(res, 200, { ok: true, update: status });
    },
  },
  {
    // { version: "2.6.0" }: switch the code and restart through the launcher.
    method: "POST",
    pattern: "/api/settings/update",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("storage");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const version = typeof body?.version === "string" ? body.version.replace(/^v/, "").trim() : "";
      const result = await startUpgrade(version);
      if (!result.ok) {
        send(res, result.code === "busy" ? 409 : 400, result);
        return;
      }
      await audit(db, "settings.upgrade", `从页面升级：v${result.from} → v${result.to}`, { from: result.from, to: result.to });
      send(res, 200, { ...result, restarting: true });
    },
  },
  {
    // 同步时间: { mode, everyMinutes, times, weekdays, dates }; null = back to
    // DAILY_SYNC_MINUTES. Takes effect at once (the scheduler re-plans).
    method: "PUT",
    pattern: "/api/settings/sync",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!body || typeof body !== "object" || !("config" in body)) {
        send(res, 400, { ok: false, message: "缺少 config" });
        return;
      }
      let config = null;
      if (body.config !== null) {
        const checked = checkSyncSchedule(body.config, Date.now());
        if (!checked.ok) {
          send(res, 400, { ok: false, message: checked.message });
          return;
        }
        config = checked.value;
      }
      saveDailySyncSchedule(config);
      await applyDailySyncSchedule();
      await audit(
        db,
        "settings.sync",
        config ? `同步时间改为：${syncScheduleLabel(config, Date.now())}` : "同步时间恢复默认（.env）",
        { config },
      );
      send(res, 200, settingsPayload());
    },
  },
  {
    // 数据存放位置: { dataDir?: string | null, backupDir?: string | null,
    // acceptCloud?, useExisting? }. null = default; absent = unchanged.
    method: "PUT",
    pattern: "/api/settings/storage",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("storage");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        send(res, 400, { ok: false, message: "请求格式不对" });
        return;
      }
      const pick = (key: "dataDir" | "backupDir") => {
        if (!(key in body)) return { ok: true as const, value: undefined };
        const v = body[key];
        if (v === null || typeof v === "string") return { ok: true as const, value: v };
        return { ok: false as const };
      };
      const dataDir = pick("dataDir");
      const backup = pick("backupDir");
      if (!dataDir.ok || !backup.ok || (dataDir.value === undefined && backup.value === undefined)) {
        send(res, 400, { ok: false, message: "dataDir / backupDir 须为路径文字或 null" });
        return;
      }
      const r = saveStorageLocation({
        dataDir: dataDir.value,
        backupDir: backup.value,
        acceptCloud: body.acceptCloud === true,
        useExisting: body.useExisting === true,
      });
      if (!r.ok) {
        send(res, r.code === "cloud" || r.code === "has_data" ? 409 : 400, r);
        return;
      }
      await audit(db, "settings.storage", r.message, {
        dataDir: dataDir.value,
        backupDir: backup.value,
      });
      send(res, 200, { ...settingsPayload(), result: r });
    },
  },
  {
    // v2.38.0 { auto: true | false }：邮件自动读 / 只手动拉取
    method: "PUT",
    pattern: "/api/settings/mail-auto",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (typeof body.auto !== "boolean") {
        send(res, 400, { ok: false, message: "auto 必须是 true 或 false" });
        return;
      }
      saveMailAuto(body.auto);
      await audit(db, "settings.mail_auto", body.auto ? "邮件改为自动读取" : "邮件改为手动拉取", { auto: body.auto });
      send(res, 200, settingsPayload());
    },
  },
  {
    // The wizard: { done: true } when finished or skipped; false shows it again.
    method: "PUT",
    pattern: "/api/settings/setup",
    role: "admin",
    handle: async ({ req, res }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (typeof body.done !== "boolean") {
        send(res, 400, { ok: false, message: "done 必须是 true 或 false" });
        return;
      }
      setSetupDone(body.done);
      send(res, 200, settingsPayload());
    },
  },
];
