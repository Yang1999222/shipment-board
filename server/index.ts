/**
 * Local API server for the board data plane (PGlite / Postgres-compatible).
 * Default: http://127.0.0.1:43125
 *
 * This file only wires the process together: request guards, auth, the
 * write-freeze gate, the route table (server/routes/*), static files and the
 * background pollers. Handlers live in server/routes/<domain>.ts.
 */
import { startUpdateChecker } from "./services/selfUpdate.ts";
import { startCalendarSyncScheduler } from "./services/google/calendarSync.ts";
import { startTaskSyncScheduler } from "./services/taskSync/sync.ts";
import { createServer } from "node:http";
import { loadEnv } from "./loadEnv.ts";
import { applyStorageLocation } from "./storageLocation.ts";
import { dropPageMailSettings } from "./services/appSettings.ts";
import { startLogFile } from "./logFile.ts";
// 刚打包好的服务端先试着加载一遍（scripts/lib/serverBundle.mjs）：代码都能加载就退出，不碰设置和数据。
if (process.env.BOARD_LOAD_ONLY === "1") process.exit(0);
// 输出的窗口或管道没了（EPIPE）：看板照常运行，日志文件照写。
// 不接住的话会当成崩溃，打印它又出错，来回循环，占满一个核、几十秒写满当天的日志。
for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
loadEnv();
// 数据存放位置 (设置页): finish a pending move and point paths at the data
// home before anything opens the database. Paths are read lazily elsewhere.
const storage = applyStorageLocation();
// Copy what the black window shows into <数据文件夹>/logs (after the paths are set).
const LOG_DIR = startLogFile(getDataDir());
if (storage.moved) {
  console.log(`[storage] ${storage.moved.ok ? "数据已搬到" : "搬移失败"} ${storage.moved.to}：${storage.moved.message}`);
}
// v1.5.0: the page no longer keeps a mailbox / authorization code.
try {
  if (dropPageMailSettings()) {
    console.log("[设置] 已删除以前在设置页保存的邮箱和授权码（现在只认 .env 里的 MAIL_*；数据可以手动导入或用接口推送）");
  }
} catch (err) {
  console.warn(`[设置] 删除页面保存的邮箱设置失败：${err instanceof Error ? err.message : String(err)}`);
}

import { closeDb, getDataDir, getDb, getDbClient, type AppDb } from "./db/client.ts";
import { DataDirLockError } from "./db/dataDirLock.ts";
import { applyMigrations } from "./db/migrate.ts";
import { authorizeBoardRequest, configuredBoardToken, trustContainerNetwork } from "./auth.ts";
import { errorResponse } from "./http/errors.ts";
import { send } from "./http/respond.ts";
import { dispatch } from "./http/router.ts";
import { guardBrowserRequest } from "./requestGuard.ts";
import { applySecurityHeaders } from "./http/securityHeaders.ts";
import { handleSession } from "./session.ts";
import { resolveIdentity, runAs } from "./identity.ts";
import { refreshMemberCache } from "./services/members.ts";
import { startOrderListWarmer } from "./http/orderListWarmer.ts";
import { orderListBody } from "./routes/orders.ts";
import { ensureStock } from "./services/stock/reconcile.ts";
import { lanUrls, listensBeyondThisComputer } from "../scripts/lib/lanUrls.mjs";
import { ROUTES } from "./routes/index.ts";
import { startTrackPoller, stopTrackPoller } from "./services/trackRefresh.ts";
import { startDailySyncScheduler } from "./services/dailySync.ts";
import { backfillMailAmounts } from "./services/mailIngest/amounts.ts";
import { seedCoverage } from "./services/mailIngest/coverage.ts";
import { clearOldTitles } from "./services/mailIngest/oldTitles.ts";
import { fillOrderDays } from "./services/mailIngest/orderDays.ts";
import { backfillMailArrivals } from "./services/mailIngest/arrivals.ts";
import { tidySummary } from "./services/tidy.ts";
import { settleReviews } from "./services/mailIngest/reviewSweep.ts";
import { startBackupScheduler } from "./services/autoBackup.ts";
import { startOffsiteSync } from "./services/offsiteBackup.ts";
import { noteRequest } from "./http/activity.ts";
import { refreshIfStale } from "./services/fxRates.ts";
import { healShippedCancelled } from "./services/orders/cancelHeal.ts";
import { backfillOrderRates } from "./services/bill.ts";
import { startTrashPurger } from "./services/trash.ts";
import { startSummaryScheduler } from "./services/ai/summary.ts";
import { appVersion, buildInfo } from "./services/about.ts";
import { applyPendingRestore } from "./services/snapshots.ts";
import { guardBeforeMigrations, recordDataVersion, UpgradeBackupError } from "./services/upgradeGuard.ts";
import { checkDatabase, quickCheck } from "./services/dbCheck.ts";
import { enterRecovery, handleRecovery, type RecoveryKind } from "./recovery.ts";
import { setShutdownHandler } from "./lifecycle.ts";
import {
  isFreezeExemptPath,
  isWriteFrozen,
  readWriteFreeze,
} from "./services/writeFreeze.ts";
import {
  resolveDistDir,
  shouldServeDist,
  tryServeStatic,
} from "./staticServe.ts";

const PORT = Number(process.env.API_PORT || 43125);
// Default loopback. API_HOST=0.0.0.0 opens it to other computers: set an access
// password (BOARD_API_TOKEN) too, or their requests are refused (auth.ts).
const HOST = process.env.API_HOST || "127.0.0.1";
const SERVE_DIST = shouldServeDist();
const DIST_DIR = resolveDistDir();

/** Who can open the board, said once at start so the black window shows it. */
function logAccess() {
  const password = configuredBoardToken();
  if (password && password.length < 12) {
    console.warn(`[访问] 访问密码只有 ${password.length} 位，建议至少 12 位：能连上看板的人可以反复猜。`);
  }
  if (trustContainerNetwork() && !password && !String(process.env.API_TRUSTED_CIDRS || "").trim()) {
    console.warn(
      "[访问] 已开启 API_TRUST_CONTAINER_NETWORK 且未设置 BOARD_API_TOKEN 或 API_TRUSTED_CIDRS：所有内网地址都可直接访问看板，请确认宿主机端口仅绑定到 127.0.0.1。",
    );
  }
  if (!listensBeyondThisComputer(HOST) || trustContainerNetwork()) return;
  if (!password) {
    console.warn("[访问] 看板对其他电脑开放了，但没有设置访问密码（BOARD_API_TOKEN）：其他电脑的请求都会被拒绝。");
    return;
  }
  const urls = lanUrls(HOST, PORT);
  console.log(
    `[访问] 同一网络的电脑可以打开${urls.length ? `：${urls.join("  ")}` : "看板"}（需要输入访问密码）`,
  );
}

class DbCheckError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(`数据库自检发现问题：${problems.slice(0, 3).join("；")}`);
    this.problems = problems;
  }
}

/** 看板打开后过多久开始完整自检：让第一屏先读完。 */
const FULL_CHECK_AFTER_MS = 3_000;

/**
 * Open, back up before an upgrade, migrate, self-check. Throws on any failure.
 *
 * 完整自检（每张表从头读到尾）在刚恢复过备份、刚换过版本时照旧做完才打开；平时先查要紧的，
 * `checked` 为 false，其余的打开以后在后台查（main 里的 finishCheck）。
 */
async function openDatabase(restored: boolean): Promise<{ db: AppDb; checked: boolean }> {
  const db = await getDb({ lockMode: "runtime", lockOwner: "api" });
  const plan = await guardBeforeMigrations(db, getDbClient(), appVersion());
  if (plan.backup) {
    console.log(`[upgrade] 升级前已自动备份：${plan.backup}（${plan.from ? `v${plan.from}` : "旧版本"} → v${plan.to}）`);
  }
  if (plan.downgrade) {
    console.warn(`[upgrade] 这份数据上次由更新的 v${plan.from} 使用，现在运行的是 v${plan.to}。`);
  }
  if (plan.unknown.length) {
    console.warn(`[upgrade] 数据库里有这个版本不认识的更新（${plan.unknown.join(", ")}），可能来自更新的版本。`);
  }
  const ran = await applyMigrations(db);
  if (ran.length) console.log(`[upgrade] 数据库结构已更新：${ran.join(", ")}`);
  recordDataVersion(plan);
  const checked = restored || plan.fresh || plan.from !== plan.to || plan.pending.length > 0;
  const check = await (checked ? checkDatabase(db) : quickCheck(db));
  if (!check.ok) throw new DbCheckError(check.problems);
  await refreshMemberCache(db);
  console.log(
    `[自检] ${checked ? "数据库正常" : "要紧的表正常，其余的打开后接着查"}：${check.tables} 张表，` +
      `订单 ${check.orders ?? 0}、包裹 ${check.packages ?? 0}，用时 ${check.ms} ms`,
  );
  return { db, checked };
}

async function main() {
  const build = buildInfo();
  console.log(
    `物流订单看板 v${appVersion()}${build.commit ? ` (${build.commit})` : ""} · Node ${process.version}` +
      (LOG_DIR ? ` · 日志：${LOG_DIR}` : ""),
  );
  const restored = await applyPendingRestore();
  if (restored) console[restored.ok ? "log" : "error"](`[restore] ${restored.message}`);

  let db: AppDb | null = null;
  let checked = true;
  try {
    ({ db, checked } = await openDatabase(Boolean(restored)));
  } catch (err) {
    // Another board already has the data: nothing to recover, just say so.
    if (err instanceof DataDirLockError) throw err;
    await closeDb().catch(() => {});
    const kind: RecoveryKind =
      err instanceof UpgradeBackupError ? "upgrade_backup" : err instanceof DbCheckError ? "check_failed" : "open_failed";
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[恢复模式] ${message}`, err instanceof DbCheckError ? "" : err);
    enterRecovery(kind, message.slice(0, 400), err instanceof DbCheckError ? err.problems : []);
  }

  const server = createServer(async (req, res) => {
    applySecurityHeaders(res);
    try {
      if (req.method === "OPTIONS") {
        send(res, 204, null);
        return;
      }

      const host = req.headers.host || `${HOST}:${PORT}`;
      let baseUrl = `http://${host}`;
      try {
        new URL(baseUrl);
      } catch {
        baseUrl = "http://127.0.0.1";
      }
      let url: URL;
      try {
        url = new URL(req.url || "/", baseUrl);
      } catch {
        send(res, 400, { ok: false, code: "bad_request", message: "请求路径格式不正确" });
        return;
      }
      const path = url.pathname;
      const method = req.method || "GET";

      const guard = guardBrowserRequest(req, path);
      if (!guard.ok) {
        send(res, guard.status, {
          ok: false,
          code: guard.code,
          message: guard.message,
        });
        return;
      }

      // 登录 / 退出: before the access check, and works in 恢复模式 too.
      if (path === "/api/session") {
        await handleSession(req, res, db);
        return;
      }

      const auth = authorizeBoardRequest(req, path);
      if (!auth.ok) {
        if (auth.retryAfterSec) res.setHeader("Retry-After", String(auth.retryAfterSec));
        send(res, auth.status, { ok: false, code: auth.code, message: auth.message });
        return;
      }

      if (db && isWriteFrozen() && !isFreezeExemptPath(path, method)) {
        const freeze = readWriteFreeze();
        send(res, 503, {
          ok: false,
          code: "write_frozen",
          message: `台账停写中：${freeze?.reason || "maintenance"}`,
          freeze,
        });
        return;
      }

      if (!db) {
        if (await handleRecovery(req, res, path)) return;
      } else {
        noteRequest(method, path);
        const ctx = { req, res, url, path, db };
        // Who is asking: for 成员 permissions and the audit log (identity.ts).
        if (await runAs(resolveIdentity(req), () => dispatch(ROUTES, ctx))) return;
      }

      if (SERVE_DIST && tryServeStatic(req, res, DIST_DIR)) {
        return;
      }

      send(res, 404, { ok: false, message: `未知路径 ${path}` });
    } catch (err) {
      // DB errors hold SQL text and parameters: never sent to the client.
      const { status, body } = errorResponse(err);
      send(res, status, body);
    }
  });

  let dailyScheduler: { stop(): void } | null = null;
  let updateChecker: { stop(): void } | null = null;
  let googleCalendar: { stop(): void } | null = null;
  let taskSync: { stop(): void } | null = null;
  let backupScheduler: { stop(): void } | null = null;
  let offsiteSync: { stop(): void } | null = null;
  let trashPurger: { stop(): void } | null = null;
  let summaries: { stop(): void } | null = null;

  let shuttingDown = false;
  const stopJobs = () => {
    stopTrackPoller();
    dailyScheduler?.stop();
    updateChecker?.stop();
    googleCalendar?.stop();
    taskSync?.stop();
    backupScheduler?.stop();
    offsiteSync?.stop();
    trashPurger?.stop();
    summaries?.stop();
  };
  const shutdown = async (signal: string, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down API (${signal})…`);
    stopJobs();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Force exit if hang
      setTimeout(() => resolve(), 5_000).unref?.();
    });
    await closeDb().catch(() => {});
    process.exit(code);
  };
  setShutdownHandler(shutdown);

  /** 会删旧东西、挤掉旧备份的后台活：确认数据没坏才开始，不然好的备份会被坏的顶掉。 */
  const startAfterCheck = (d: AppDb) => {
    // 最近删除：满 30 天的永久清除（v2.31.0）。
    trashPurger = startTrashPurger(d);
    const client = getDbClient();
    if (client) backupScheduler = startBackupScheduler(client);
    offsiteSync = startOffsiteSync();
  };

  /** 打开页面以后接着查完每张表。有问题就停下所有后台活，换到恢复模式，不带着坏数据运行。 */
  const finishCheck = async (d: AppDb) => {
    const check = await checkDatabase(d, async () => {
      await new Promise((r) => setImmediate(r));
      return !shuttingDown;
    });
    if (!check || shuttingDown) return;
    if (check.ok) {
      console.log(`[自检] 数据库正常：${check.tables} 张表都查完了，用时 ${check.ms} ms`);
      startAfterCheck(d);
      return;
    }
    const { message } = new DbCheckError(check.problems);
    console.error(`[恢复模式] ${message}`);
    stopJobs();
    enterRecovery("check_failed", message.slice(0, 400), check.problems);
    db = null;
    await closeDb().catch(() => {});
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  // A bug must not leave the database half-written: log it, close cleanly, exit.
  process.on("uncaughtException", (err) => {
    console.error("[崩溃] 未处理的错误，看板将安全退出，请重新打开：", err);
    void shutdown("uncaughtException", 1);
  });
  // A forgotten await is logged, not fatal: the request that caused it already failed.
  process.on("unhandledRejection", (reason) => {
    console.error("[警告] 未处理的异步错误：", reason);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `[启动失败] 端口 ${PORT} 已被占用：看板可能已经在另一个黑色窗口里运行（直接打开 http://127.0.0.1:${PORT}/ 试试），` +
          "或者有别的程序占了这个端口，可在 .env 里改 API_PORT。",
      );
    } else if (err.code === "EACCES") {
      console.error(`[启动失败] 没有权限监听 ${HOST}:${PORT}，换一个大于 1024 的 API_PORT。`);
    } else {
      console.error("[启动失败] 服务器出错：", err);
    }
    void shutdown("listen-error", 1);
  });

  server.listen(PORT, HOST, () => {
    console.log(`API server listening on http://${HOST}:${PORT}`);
    logAccess();
    if (SERVE_DIST) {
      console.log(`Serving UI from ${DIST_DIR} (SERVE_DIST / production)`);
    }
    if (!db) {
      console.error("[恢复模式] 看板已打开，但只能在页面上选择一份备份恢复。");
      return;
    }
    // 下面这些活只认现在打开的这个库；自检换到恢复模式后 db 会变成 null。
    const board = db;
    startTrackPoller(board);
    // 订单列表预热：打开看板时直接命中缓存（server/http/orderListWarmer.ts）。
    // 库存账也顺手对好：几千单对一次要大半秒，别让人打开主界面时等。
    startOrderListWarmer(board, async (d) => {
      await orderListBody(d, "board");
      if (!isWriteFrozen()) await ensureStock(d);
    });
    // Exchange rates: today's quote and order-date history, in the background.
    // 邮件里写了实付、订单还空着的先补上，再取汇率，这样补出来的单也有下单那天的汇率。
    const pricesFilled = isWriteFrozen()
      ? Promise.resolve()
      : backfillMailAmounts(board)
          .then((r) => void (r.filled && console.log(`[邮件] 从邮件补了 ${r.filled} 单的采购金额`)))
          .catch((err) => console.warn("[邮件] 补采购金额没做成，下次同步再试：", err instanceof Error ? err.message : err))
          .then(() => fillOrderDays(board))
          .then((days) => void (days && console.log(`[邮件] 从确认信记上了 ${days} 单的下单日期`)))
          .catch((err) => console.warn("[邮件] 补下单日期没做成，下次同步再试：", err instanceof Error ? err.message : err));
    void Promise.all([refreshIfStale(board), pricesFilled]).then(() => backfillOrderRates(board));
    // 数据整理的个数先在后台数一遍：第一次要读几千封旧信，别让人打开主界面时等。
    void pricesFilled.then(() => (isWriteFrozen() ? undefined : tidySummary(board))).catch(() => undefined);
    // 退回旧版本用过一阵的：信取消过、后来又发货了的单，那边没有恢复，这里补上。
    if (!isWriteFrozen()) {
      void healShippedCancelled(board)
        .then((n) => n && console.log(`[订单] ${n} 单取消信之后又发货了，已恢复`))
        .catch((err) => console.warn("[订单] 取消后又发货的单没补算成，下次启动再试：", err instanceof Error ? err.message : err));
    }
    // 升级后第一次打开：旧邮件里写的到货日补给还空着的订单（每封只读一次，不联网）。
    if (!isWriteFrozen()) {
      void backfillMailArrivals(board)
        .then((r) => r.filled && console.log(`[邮件] 从旧邮件补了 ${r.filled} 单的到货日`))
        .catch((err) => console.warn("[邮件] 补到货日没做成，下次同步再试：", err instanceof Error ? err.message : err))
        .then(() => settleReviews(board))
        .then((n) => n && console.log(`[邮件] 核实队列：${n} 封信的单号已经在看板里，自动并进去`))
        .catch((err) => console.warn("[邮件] 核实队列没收拾成，下次同步再试：", err instanceof Error ? err.message : err));
    }
    // 收到的邮件（v3.15）：从以前的拉取记录里认出哪几天读全过；满 90 天的无关旧信清掉标题。
    if (!isWriteFrozen()) {
      void seedCoverage(board)
        .catch((err) => console.warn("[邮件] 以前拉过哪几天没认出来，下次启动再试：", err instanceof Error ? err.message : err))
        .then(() => clearOldTitles(board))
        .then((n) => n && console.log(`[邮件] 清掉 ${n} 封满 90 天的无关旧信的标题`))
        .catch((err) => console.warn("[邮件] 旧信的标题没清成，下次同步再试：", err instanceof Error ? err.message : err));
    }
    dailyScheduler = startDailySyncScheduler(board);
    // AI 每日 / 每周小结（v3 P5）：到点了、还没写的才写。
    summaries = startSummaryScheduler(board);
    updateChecker = startUpdateChecker();
    // Google 日历同步（v2.7.0）：没连接时什么都不做。
    googleCalendar = startCalendarSyncScheduler(board);
    // 待办对接（飞书、Notion、Google Tasks）：没连接时什么都不做。
    taskSync = startTaskSyncScheduler(board);
    if (checked) startAfterCheck(board);
    else setTimeout(() => void finishCheck(board).catch((err) => console.error("[自检] 没查完：", err)), FULL_CHECK_AFTER_MS).unref?.();
  });
}

main().catch(async (err) => {
  console.error("[启动失败]", err);
  await closeDb().catch(() => {});
  process.exit(1);
});
