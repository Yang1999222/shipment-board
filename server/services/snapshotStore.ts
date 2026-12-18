/**
 * Server-only Notion snapshot loader (`data/orders-snapshot.json` by default).
 * Never import this from the React client bundle.
 */
import { readFile } from "node:fs/promises";
import { buildMergeKey } from "../../src/domain/mergeKey.ts";
import type { SnapshotShipmentLike } from "../../src/domain/notionMirror.ts";
import type { LedgerCandidate } from "../../src/lib/ledgerMigrate.ts";
import {
  classifyLedgerCandidate,
  summarizeLedgerMigrate,
  type LedgerMigrateRow,
} from "../../src/lib/ledgerMigrate.ts";
import type { AppDb } from "../db/client.ts";
import { listOrders } from "./orders.ts";
import { resolveSnapshotPath } from "./snapshotPath.ts";

export type SnapshotFile = {
  source?: string;
  asOfLabel?: string;
  syncedAt?: string;
  orders?: SnapshotShipmentLike[];
};

export async function loadSnapshotFile(
  path = resolveSnapshotPath(),
): Promise<SnapshotFile | null> {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as SnapshotFile;
  } catch {
    return null;
  }
}

export async function loadSnapshotShipments(): Promise<SnapshotShipmentLike[]> {
  const file = await loadSnapshotFile();
  return Array.isArray(file?.orders) ? file!.orders! : [];
}

function orderToCandidate(order: {
  id: string;
  platform: string;
  orderNo: string | null;
  mergeKey: string | null;
  packages?: { trackingNo: string | null }[];
}): LedgerCandidate {
  return {
    id: order.id,
    platform: order.platform,
    orderNo: order.orderNo,
    mergeKey: order.mergeKey,
    trackingNo: order.packages?.find((p) => p.trackingNo)?.trackingNo || null,
  };
}

function snapshotToCandidate(s: SnapshotShipmentLike): LedgerCandidate {
  const platform = s.platform || null;
  const orderNo = s.orderId || null;
  return {
    id: s.pageId || s.id || "",
    platform,
    orderNo,
    mergeKey: buildMergeKey({ platform, orderNo }),
    trackingNo: s.trackingNo || null,
  };
}

export type TrialClassifyResult = {
  ok: true;
  source: "notion_snapshot";
  asOfLabel?: string;
  syncedAt?: string;
  summary: ReturnType<typeof summarizeLedgerMigrate>;
  rows: LedgerMigrateRow[];
};

export async function classifySnapshotAgainstLedger(
  db: AppDb,
): Promise<TrialClassifyResult | { ok: false; message: string }> {
  const file = await loadSnapshotFile();
  if (!file?.orders?.length) {
    return {
      ok: false,
      message:
        "没有可用的 Notion 快照（默认 data/orders-snapshot.json；先运行 npm run sync:notion）",
    };
  }
  const server = (await listOrders(db)).map(orderToCandidate);
  const rows = file.orders.map((s) =>
    classifyLedgerCandidate(snapshotToCandidate(s), server),
  );
  return {
    ok: true,
    source: "notion_snapshot",
    asOfLabel: file.asOfLabel,
    syncedAt: file.syncedAt,
    summary: summarizeLedgerMigrate(rows),
    rows,
  };
}
