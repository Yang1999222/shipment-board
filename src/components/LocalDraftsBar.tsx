import { useMemo, useState } from "react";
import { buildMergeKey } from "../domain/mergeKey.ts";
import { classifyLedgerCandidate } from "../lib/ledgerMigrate.ts";
import { listPendingLocalPackages, markLocalPackagesImported } from "../lib/localPackages.ts";
import { commitImportBatch, previewLocalPackagesImportBatch } from "../lib/importBatchesApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";

/**
 * 很早的版本把录入存在浏览器里。还有没入库的才显示，一键补进台账；没有就什么都不显示。
 * （v3 撤下「试导入对照」时把这一半留下来，免得旧草稿找不回来。）
 */
export function LocalDraftsBar({ apiOnline, serverOrders, onImported }: { apiOnline: boolean; serverOrders: ApiOrder[]; onImported?: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [tick, setTick] = useState(0);
  const rows = useMemo(() => {
    void tick;
    const pending = listPendingLocalPackages();
    if (!pending.length) return [];
    const server = serverOrders.map((o) => ({
      id: o.id,
      platform: o.platform,
      orderNo: o.orderNo,
      mergeKey: o.mergeKey,
      trackingNo: o.packages?.find((p) => p.trackingNo)?.trackingNo || null,
    }));
    return pending.map((p) => {
      const platform = p.platform || "本地录入";
      const { bucket } = classifyLedgerCandidate(
        { id: p.id, platform, orderNo: p.orderNo || null, mergeKey: buildMergeKey({ platform, orderNo: p.orderNo }), trackingNo: p.trackingNo || null },
        server,
      );
      return { p, platform, bucket };
    });
  }, [serverOrders, tick]);

  const creates = rows.filter((r) => r.bucket === "create");
  const matched = rows.filter((r) => r.bucket === "matched");
  const conflicts = rows.filter((r) => r.bucket === "conflict");

  async function importAll() {
    setBusy(true);
    setMsg("");
    try {
      const done = matched.map((r) => r.p.id); // 台账里已经有的，只标记
      let created = 0;
      if (creates.length) {
        const preview = await previewLocalPackagesImportBatch(
          creates.map(({ p, platform }) => ({
            id: p.id,
            platform,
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
        if (!preview.ok || !preview.batch) throw new Error(preview.message || "草稿入库失败");
        const committed = await commitImportBatch(preview.batch.id, {
          expectedLedgerDigest: preview.ledgerDigest,
          idempotencyKey: `local-commit:${preview.batch.id}`,
        });
        if (!committed.ok) throw new Error(committed.message || "草稿入库失败");
        // 全部成功才标记；有失败的留着，再点一次时已入库的会认成「已有」
        if (committed.failed) throw new Error(`${committed.failed} 条没有入库，可以再点一次`);
        created = committed.created ?? 0;
        done.push(...creates.map((r) => r.p.id));
      }
      markLocalPackagesImported(done);
      setMsg(`已补进台账：新建 ${created} 条${matched.length ? `，另有 ${matched.length} 条台账里已经有` : ""}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTick((t) => t + 1);
      setBusy(false);
    }
    await onImported?.();
  }

  if (!apiOnline || (!rows.length && !msg)) return null;
  return (
    <section className="section mail-section" aria-labelledby="local-drafts-heading">
      <div className="section-label">
        <h2 id="local-drafts-heading">浏览器里的旧草稿</h2>
        {rows.length ? <p>早期版本把录入存在浏览器里，还有 {rows.length} 条没进台账。</p> : null}
      </div>
      {creates.length + matched.length ? (
        <div className="mail-actions">
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void importAll()}>
            {busy ? "正在入库…" : `补进台账（${creates.length + matched.length} 条）`}
          </button>
        </div>
      ) : null}
      {conflicts.length ? (
        <p className="field-hint">
          {conflicts.length} 条和台账里的单对不上，请手动核对：
          {conflicts.map((r) => r.p.orderNo || r.p.trackingNo || r.p.itemNote).filter(Boolean).join("、")}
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
