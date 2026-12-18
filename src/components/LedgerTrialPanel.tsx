import { useEffect, useMemo, useState } from "react";
import { buildMergeKey } from "../domain/mergeKey.ts";
import {
  classifyLedgerCandidate,
  summarizeLedgerMigrate,
  type LedgerCandidate,
  type LedgerMigrateRow,
} from "../lib/ledgerMigrate.ts";
import {
  listLocalPackages,
  listPendingLocalPackages,
  markLocalPackagesImported,
} from "../lib/localPackages.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { boardFetch } from "../lib/boardFetch.ts";
import {
  approveImportReconcile,
  commitImportBatch,
  getImportReconcile,
  previewLocalPackagesImportBatch,
  previewSnapshotImportBatch,
  releaseImportCutover,
} from "../lib/importBatchesApi.ts";
import { freezeWritesApi } from "../lib/opsApi.ts";

type SnapshotTrial = {
  ok: boolean;
  message?: string;
  asOfLabel?: string;
  summary?: { create: number; matched: number; conflict: number };
  rows?: LedgerMigrateRow[];
};

function serverToCandidates(orders: ApiOrder[]): LedgerCandidate[] {
  return orders.map((o) => ({
    id: o.id,
    platform: o.platform,
    orderNo: o.orderNo,
    mergeKey: o.mergeKey,
    trackingNo: o.packages?.find((p) => p.trackingNo)?.trackingNo || null,
  }));
}

export function LedgerTrialPanel({
  apiOnline,
  serverOrders,
  onPromoted,
}: {
  apiOnline: boolean;
  serverOrders: ApiOrder[];
  onPromoted?: () => void | Promise<void>;
}) {
  const [snapshot, setSnapshot] = useState<SnapshotTrial | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [localsTick, setLocalsTick] = useState(0);
  const [previewBatchId, setPreviewBatchId] = useState<string | null>(null);
  const [previewDigest, setPreviewDigest] = useState<string | null>(null);

  const localRows = useMemo(() => {
    void localsTick;
    const server = serverToCandidates(serverOrders);
    const locals = listPendingLocalPackages();
    return locals.map((p) =>
      classifyLedgerCandidate(
        {
          id: p.id,
          platform: p.platform || "本地录入",
          orderNo: p.orderNo || null,
          mergeKey: buildMergeKey({
            platform: p.platform || "本地录入",
            orderNo: p.orderNo,
          }),
          trackingNo: p.trackingNo || null,
        },
        server,
      ),
    );
  }, [serverOrders, localsTick]);

  const localSummary = useMemo(
    () => summarizeLedgerMigrate(localRows),
    [localRows],
  );
  const importedLocalCount = useMemo(() => {
    void localsTick;
    return listLocalPackages().length - listPendingLocalPackages().length;
  }, [localsTick]);

  async function refreshSnapshotTrial() {
    if (!apiOnline) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await boardFetch("/api/ledger/trial", { cache: "no-store" });
      const data = (await res.json()) as SnapshotTrial;
      setSnapshot(data);
      if (!data.ok) setMsg(data.message || "试导入分类失败");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!apiOnline) {
      setSnapshot(null);
      return;
    }
    void refreshSnapshotTrial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiOnline, serverOrders.length]);

  async function runSnapshotPreview() {
    setBusy(true);
    setMsg("");
    try {
      const result = await previewSnapshotImportBatch();
      if (!result.ok || !result.batch) {
        setMsg(result.message || "生成预演失败");
        return;
      }
      setPreviewBatchId(result.batch.id);
      setPreviewDigest(result.ledgerDigest || result.batch.ledgerDigest);
      setMsg(
        `已生成导入预演 ${result.batch.id.slice(0, 8)}…（可新增 ${result.summary?.create ?? "?"} · digest ${result.ledgerDigest?.slice(0, 8) || "?"}）`,
      );
      await refreshSnapshotTrial();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runSnapshotCommit() {
    if (!previewBatchId) {
      setMsg("请先生成快照导入预演");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const result = await commitImportBatch(previewBatchId, {
        expectedLedgerDigest: previewDigest || undefined,
        idempotencyKey: `snapshot-commit:${previewBatchId}`,
      });
      if (!result.ok) {
        setMsg(result.message || "按预演提交失败");
        return;
      }
      setMsg(
        result.idempotent
          ? "该预演已提交过（幂等）"
          : result.complete
            ? `预演提交完成：新建 ${result.created ?? 0} · 跳过 ${result.skipped ?? 0} · 失败 ${result.failed ?? 0}`
            : `部分提交：新建 ${result.created ?? 0}，剩余 ${result.remaining ?? 0}（可再点提交续跑）`,
      );
      await onPromoted?.();
      await refreshSnapshotTrial();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  /** G3: freeze → (commit if needed) → reconcile → release(+unfreeze). */
  async function runCutoverWizard() {
    if (!previewBatchId) {
      setMsg("请先生成快照导入预演");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const froze = await freezeWritesApi("g3_cutover");
      if (!froze.ok) {
        setMsg(froze.message || "停写失败");
        return;
      }
      const committed = await commitImportBatch(previewBatchId, {
        expectedLedgerDigest: previewDigest || undefined,
        idempotencyKey: `snapshot-commit:${previewBatchId}`,
      });
      if (!committed.ok) {
        setMsg(committed.message || "冻结窗口内提交失败");
        return;
      }
      const report = await getImportReconcile(previewBatchId);
      if (!report.ok || !report.report) {
        setMsg(report.message || "对账报告失败");
        return;
      }
      const approved = await approveImportReconcile(previewBatchId, {
        force: !report.report.readyToRelease,
      });
      if (!approved.ok) {
        setMsg(
          approved.message ||
            `对账未通过：${approved.report?.blockers?.join("；") || ""}`,
        );
        return;
      }
      const released = await releaseImportCutover(previewBatchId, {
        unfreeze: true,
      });
      if (!released.ok) {
        setMsg(released.message || "放行失败");
        return;
      }
      setMsg(
        `切换放行完成：对账已确认，已解除停写${released.unfroze ? "" : "（原本未冻结）"}。`,
      );
      setPreviewBatchId(null);
      setPreviewDigest(null);
      await onPromoted?.();
      await refreshSnapshotTrial();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function promoteLocalCreates() {
    const createIds = new Set(
      localRows.filter((r) => r.bucket === "create").map((r) => r.id),
    );
    // Already in the server ledger: nothing to send, just archive them.
    const matchedIds = localRows
      .filter((r) => r.bucket === "matched")
      .map((r) => r.id);
    const locals = listPendingLocalPackages().filter((p) => createIds.has(p.id));
    if (!locals.length) {
      const n = markLocalPackagesImported(matchedIds);
      setLocalsTick((t) => t + 1);
      setMsg(n ? `${n} 条本机草稿服务端已有，已标记为已入库。` : "没有可新增的本机草稿");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const preview = await previewLocalPackagesImportBatch(
        locals.map((p) => ({
          id: p.id,
          platform: p.platform || "本地录入",
          orderNo: p.orderNo,
          trackingNo: p.trackingNo,
          carrier: p.carrier,
          itemNote: p.itemNote,
          status: p.status,
          currency: p.currency,
          amount: p.amount,
          orderedAt: p.orderedAt,
          eta: p.eta,
        })),
      );
      if (!preview.ok || !preview.batch) {
        setMsg(preview.message || "本机草稿预演失败");
        return;
      }
      const committed = await commitImportBatch(preview.batch.id, {
        expectedLedgerDigest: preview.ledgerDigest,
        idempotencyKey: `local-commit:${preview.batch.id}`,
      });
      if (!committed.ok) {
        setMsg(committed.message || "本机草稿提交失败");
        return;
      }
      // Only a clean commit archives the drafts; on failures they stay
      // pending, and a retry finds the ones that did land as "matched".
      const archived =
        (committed.failed ?? 0) === 0
          ? markLocalPackagesImported([...createIds, ...matchedIds])
          : markLocalPackagesImported(matchedIds);
      setLocalsTick((n) => n + 1);
      setMsg(
        `已归档 ${archived} 条本机草稿 · 本机草稿批次 ${preview.batch.id.slice(0, 8)}…：新建 ${committed.created ?? 0} · 跳过 ${committed.skipped ?? 0} · 失败 ${committed.failed ?? 0}`,
      );
      await onPromoted?.();
      await refreshSnapshotTrial();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!apiOnline) return null;

  return (
    <section className="section mail-section" aria-labelledby="ledger-trial-heading">
      <div className="section-label">
        <h2 id="ledger-trial-heading">试导入对照</h2>
        <p>
          切换正式台账前先分类：可新增 / 已匹配 / 有冲突。正式切换：停写 →
          按预演提交 → 对账 → 放行解冻。
        </p>
      </div>
      <div className="ledger-trial-grid">
        <div>
          <h3 className="ledger-trial-title">本机草稿（只读存档）</h3>
          <p className="field-hint">
            待入库：可新增 {localSummary.create} · 服务端已有{" "}
            {localSummary.matched} · 冲突 {localSummary.conflict}
            {importedLocalCount ? ` · 已入库 ${importedLocalCount}` : ""}
          </p>
        </div>
        <div>
          <h3 className="ledger-trial-title">Notion 快照（服务端）</h3>
          <p className="field-hint">
            {snapshot?.ok && snapshot.summary
              ? `可新增 ${snapshot.summary.create} · 已匹配 ${snapshot.summary.matched} · 冲突 ${snapshot.summary.conflict}`
              : snapshot?.message || "尚未对照"}
            {snapshot?.asOfLabel ? ` · ${snapshot.asOfLabel}` : ""}
          </p>
        </div>
      </div>
      <div className="mail-actions">
        <button
          type="button"
          className="btn-ghost"
          disabled={busy}
          onClick={() => void refreshSnapshotTrial()}
        >
          {busy ? "对照中…" : "重新对照快照"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => void runSnapshotPreview()}
        >
          生成快照导入预演
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={busy || !previewBatchId}
          onClick={() => void runSnapshotCommit()}
        >
          按预演提交
          {previewBatchId ? `（${previewBatchId.slice(0, 8)}…）` : ""}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || !previewBatchId}
          onClick={() => void runCutoverWizard()}
        >
          正式切换（停写·对账·放行）
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || localSummary.create + localSummary.matched === 0}
          onClick={() => void promoteLocalCreates()}
        >
          入库本机草稿（新增 {localSummary.create}）
        </button>
      </div>
      {localSummary.conflict > 0 || (snapshot?.summary?.conflict || 0) > 0 ? (
        <p className="form-msg form-msg-warn" role="status">
          存在冲突项：请在核实队列或手动处理后，再决定是否应用快照暂存。
        </p>
      ) : null}
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
