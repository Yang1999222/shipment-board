/**
 * G5 §10.6 observation-period cleanup readiness (gate before removing old sources).
 * Does not delete anything — reports blockers and recommended next steps.
 */
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { count, desc, eq } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { getDataDir } from "../db/client.ts";
import { importBatches, notionMirrors, orders } from "../db/schema.ts";
import {
  isLegacyInRepoSnapshotPath,
  resolveSnapshotPath,
} from "./snapshotPath.ts";
import { latestSyncRun } from "./syncRuns.ts";

export type ObservationCheck = {
  id: string;
  ok: boolean;
  detail: string;
};

export type ObservationStatus = {
  ok: boolean;
  readyToArchiveSnapshot: boolean;
  blockers: string[];
  checks: ObservationCheck[];
  snapshot: {
    path: string;
    usingDefaultInRepo: boolean;
    exists: boolean;
    bytes: number | null;
  };
  ledger: {
    orderCount: number;
    releasedBatches: number;
    syncedMirrors: number;
  };
  sync: {
    mail: string | null;
    track: string | null;
    notion: string | null;
  };
  localStorageKeys: string[];
  archiveHint: string;
};

export async function getObservationStatus(
  db: AppDb,
): Promise<ObservationStatus> {
  const path = resolveSnapshotPath();
  const usingDefaultInRepo = isLegacyInRepoSnapshotPath(path);
  let exists = false;
  let bytes: number | null = null;
  try {
    if (existsSync(path)) {
      exists = true;
      bytes = statSync(path).size;
    }
  } catch {
    exists = false;
  }

  const [orderRow] = await db.select({ n: count() }).from(orders);
  const orderCount = Number(orderRow?.n || 0);

  const released = await db
    .select({ id: importBatches.id, summary: importBatches.summary })
    .from(importBatches)
    .orderBy(desc(importBatches.createdAt))
    .limit(50);
  const releasedBatches = released.filter((b) => {
    const s =
      typeof b.summary === "object" && b.summary
        ? (b.summary as Record<string, unknown>)
        : {};
    return typeof s.releasedAt === "string" && s.releasedAt.length > 0;
  }).length;

  const [mirrorRow] = await db
    .select({ n: count() })
    .from(notionMirrors)
    .where(eq(notionMirrors.status, "synced"));
  const syncedMirrors = Number(mirrorRow?.n || 0);

  const [mail, track, notion] = await Promise.all([
    latestSyncRun(db, "mail_sync"),
    latestSyncRun(db, "track_poll"),
    latestSyncRun(db, "notion_mirror"),
  ]);

  const checks: ObservationCheck[] = [
    {
      id: "ledger_has_orders",
      ok: orderCount > 0,
      detail:
        orderCount > 0
          ? `正式台账订单 ${orderCount}`
          : "台账尚无订单，不宜清理旧源",
    },
    {
      id: "cutover_released",
      ok: releasedBatches > 0,
      detail:
        releasedBatches > 0
          ? `已放行导入批次 ${releasedBatches}`
          : "尚无 releasedAt 的导入批次（可先走试导入正式切换）",
    },
    {
      id: "mail_or_track_once",
      ok: Boolean(mail || track),
      detail:
        mail || track
          ? `邮件/查件同步曾运行（mail=${mail?.status || "—"} track=${track?.status || "—"}）`
          : "尚未看到邮件或查件 sync_runs",
    },
    {
      id: "notion_once_or_unconfigured",
      ok:
        Boolean(notion) ||
        !String(process.env.NOTION_TOKEN || "").trim(),
      detail: notion
        ? `镜像同步曾运行（${notion.status}）`
        : String(process.env.NOTION_TOKEN || "").trim()
          ? "已配置 NOTION_TOKEN 但尚无 notion_mirror sync_run"
          : "未配置 Notion，跳过镜像观察项",
    },
    {
      id: "snapshot_relocatable",
      ok: !usingDefaultInRepo,
      detail: usingDefaultInRepo
        ? `快照仍在仓库内（${path}，${exists ? `${bytes} bytes` : "缺失"}）— 新默认为 data/orders-snapshot.json`
        : `快照已外置：${path}`,
    },
    {
      id: "backup_dir_hint",
      ok: existsSync(resolve(getDataDir())),
      detail: `PGlite 数据目录 ${getDataDir()}`,
    },
  ];

  const blockers = checks.filter((c) => !c.ok).map((c) => c.detail);
  // Archive the in-repo legacy file when ledger is healthy; cutover soft.
  const hard = checks.filter(
    (c) =>
      !c.ok &&
      c.id !== "cutover_released" &&
      c.id !== "snapshot_relocatable",
  );
  const readyToArchiveSnapshot =
    hard.length === 0 && orderCount > 0 && exists && usingDefaultInRepo;

  return {
    ok: blockers.length === 0,
    readyToArchiveSnapshot,
    blockers,
    checks,
    snapshot: {
      path,
      usingDefaultInRepo,
      exists,
      bytes,
    },
    ledger: {
      orderCount,
      releasedBatches,
      syncedMirrors,
    },
    sync: {
      mail: mail?.status || null,
      track: track?.status || null,
      notion: notion?.status || null,
    },
    localStorageKeys: [
      "wuliu-local-packages-v1",
      "wuliu-last-daily-sync-v1",
    ],
    archiveHint:
      "Dry-run: npm run observation:cleanup · Apply archive: npm run observation:cleanup -- --apply --i-have-backup · New writes: data/orders-snapshot.json",
  };
}

/** Suggested archive destination under data/archive/ (not deleting by default). */
export function suggestedSnapshotArchivePath(
  when = new Date(),
): string {
  const stamp = when.toISOString().replace(/[:.]/g, "-");
  return resolve(getDataDir(), "..", "archive", `orders-${stamp}.json`);
}
