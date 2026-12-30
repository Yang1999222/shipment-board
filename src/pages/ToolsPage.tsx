import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasDraft } from "../lib/addOrderDraft.ts";
import { AddOrderPanel } from "../components/AddOrderPanel.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { AllocationTools } from "../components/AllocationTools.tsx";
import { AuditRecentBar } from "../components/AuditRecentBar.tsx";
import { SplitTools } from "../components/SplitTools.tsx";
import { LedgerExportBar } from "../components/LedgerExportBar.tsx";
import { LocalDraftsBar } from "../components/LocalDraftsBar.tsx";
import { MailIntakeCard } from "../components/MailIntakeCard.tsx";
import { ManualImportPanel } from "../components/ManualImportPanel.tsx";
import { TableImportDialog } from "../components/TableImportDialog.tsx";
import { TEMPLATE_CSV } from "../lib/tableImport.ts";
import type { OrderActions } from "../app/useOrderActions.ts";
import { backupNow } from "../lib/backupsApi.ts";
import { pollActiveTracks } from "../lib/dailySync.ts";
import {
  REVIEW_REASON_LABEL,
  type ApiReviewItem,
} from "../lib/reviewApi.ts";
import { buildReviewCard } from "../lib/reviewCard.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { goToCard } from "../lib/goToCard.ts";
import { OPS_CARD, takeTools } from "../lib/toolsNav.ts";
import type { BoardDataActions } from "../queries/boardData.ts";
import type { Shipment } from "../types.ts";

type IntakeFocus = "import" | "manual" | null;
/** 两张填写表单标题的 id */
const FORM_HEADING = { import: "import-heading", manual: "tools-manual-heading" };

/** 服务端一次全量重刷最多查这么多票（server/services/trackRefresh.ts）。 */
const RETRACK_LIMIT = 50;

/** 录入与运维: Stitch layout — intake cards, review teaser, then ops tools. */
export function ToolsPage({
  apiOnline,
  orders,
  shipments,
  preferredOrderId,
  data,
  actions,
  reviewItems = [],
  onOpenReview,
  onOpenOrder,
  onOpenSettings,
}: {
  apiOnline: boolean;
  orders: ApiOrder[];
  shipments: Shipment[];
  preferredOrderId: string | null;
  data: BoardDataActions;
  actions: OrderActions;
  reviewItems?: ApiReviewItem[];
  onOpenReview?: (reviewItemId?: string) => void;
  onOpenOrder?: (orderId: string, packageId?: string) => void;
  /** v2.20.0 邮件卡片「连接邮箱 / 重新授权 / 检查设置」→ 设置 · 数据接入 */
  onOpenSettings?: () => void;
}) {
  // v2.25.1 有没提交的草稿：回到这页时直接打开手动录入
  // v3.18.0 从首页点过来的，直接到要填的地方
  const [target] = useState(takeTools);
  const [focus, setFocus] = useState<IntakeFocus>(() => target.form ?? (hasDraft("tools-manual-heading") ? "manual" : null));
  // v3.11.0 点了「新建运单记录」「粘贴邮件文本」直接到要填的地方：表单在待核实列表下面，光打开看不见
  const [asked, setAsked] = useState(target.form ? 1 : 0);
  const formRef = useRef<HTMLDivElement>(null);
  const went = useRef(0);
  const openForm = (which: NonNullable<IntakeFocus>) => {
    setFocus(which);
    setAsked((n) => n + 1);
  };
  useEffect(() => {
    // 页面留在后台，再显示出来时这里会重跑一遍：点一次只去一次，不然回来又跳到表单
    if (asked === went.current || !focus) return;
    went.current = asked;
    goToCard(FORM_HEADING[focus]);
    // 粘贴邮件的那张，主题是选填的，光标直接放到正文框
    formRef.current?.querySelector<HTMLElement>(focus === "import" ? "textarea" : "input:not([type=hidden])")?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  // v2.14.0 批量表格导入
  const [tableFile, setTableFile] = useState<File | null>(target.file ?? null);
  const [dropOver, setDropOver] = useState(false);
  const tableInput = useRef<HTMLInputElement>(null);
  const closeTable = useCallback(() => setTableFile(null), []);
  const [opsMsg, setOpsMsg] = useState("");
  const [opsBusy, setOpsBusy] = useState(false);
  const [confirmRetrack, setConfirmRetrack] = useState(false);
  // 和服务端 pollActivePackages 一样的范围：有单号、没签收、没取消，一次最多 50 票。
  const activeTrackCount = useMemo(() => {
    const ids = new Set<string>();
    for (const s of shipments) {
      if (!s.serverPackageId || !s.trackingNo) continue;
      if (s.packageStage === "delivered" || s.packageStage === "cancelled") continue;
      ids.add(s.serverPackageId);
    }
    return ids.size;
  }, [shipments]);
  const retrackCount = Math.min(activeTrackCount, RETRACK_LIMIT);
  const openReviews = useMemo(
    () =>
      reviewItems
        .filter((item) => item.status === "open")
        .map((item) => ({ item, card: buildReviewCard(item) }))
        .slice(0, 6),
    [reviewItems],
  );
  const reviewOpenCount = openReviews.length;

  return (
    <>
    {confirmRetrack ? (
      <ConfirmDialog
        title="确认重刷全部轨迹？"
        confirmLabel="确认重刷"
        onCancel={() => setConfirmRetrack(false)}
        onConfirm={() => {
          setConfirmRetrack(false);
          setOpsBusy(true);
          setOpsMsg("");
          void pollActiveTracks()
            .then(async (result) => {
              await data.refreshAll();
              setOpsMsg(result.ok ? "轨迹重刷已完成" : result.message || "轨迹重刷部分失败");
            })
            .catch((err) => setOpsMsg(err instanceof Error ? err.message : String(err)))
            .finally(() => setOpsBusy(false));
        }}
      >
        将重新请求 {retrackCount} 票在途运单的最新轨迹，约消耗 {retrackCount} 次查件额度
        {activeTrackCount > RETRACK_LIMIT
          ? `（一次最多 ${RETRACK_LIMIT} 票，按最近有变动的先查；共有 ${activeTrackCount} 票在途）`
          : ""}
        。重刷完成后按最新节点重新计算停更状态。
      </ConfirmDialog>
    ) : null}
    <div className="tools-stitch">
      <section className="tools-intake-grid" aria-label="数据录入入口">
        <MailIntakeCard apiOnline={apiOnline} onSynced={data.refreshAll} onOpenSettings={onOpenSettings} />

        <article
          className="tools-intake-card"
          data-active={focus === "import" || dropOver ? "true" : undefined}
          onDragOver={(e) => {
            if (![...e.dataTransfer.types].includes("Files")) return;
            e.preventDefault();
            setDropOver(true);
          }}
          onDragLeave={() => setDropOver(false)}
          onDrop={(e) => {
            const f = e.dataTransfer.files[0];
            setDropOver(false);
            if (!f) return;
            e.preventDefault();
            setTableFile(f);
          }}
        >
          <header className="tools-intake-head">
            <h2>批量表格导入</h2>
            <span className="tools-intake-badge">CSV / XLSX</span>
          </header>
          <p className="tools-intake-copy">
            导入转运商对账表或采购订单清单，「图片链接」列会自动下载并配到对应商品行。可以把文件拖到这里，或先下载模板对照。
          </p>
          <footer className="tools-intake-foot">
            <span className="tools-intake-links">
              <a
                className="od-link"
                href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE_CSV)}`}
                download="批量导入模板.csv"
              >
                下载模板
              </a>
              <button type="button" className="od-link" onClick={() => openForm("import")}>
                粘贴邮件文本
              </button>
            </span>
            <button type="button" className="btn-secondary btn-sm" disabled={!apiOnline} onClick={() => tableInput.current?.click()}>
              选择文件导入
            </button>
            <input
              ref={tableInput}
              type="file"
              accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) setTableFile(f);
              }}
            />
          </footer>
        </article>

        <article className="tools-intake-card" data-active={focus === "manual" ? "true" : undefined}>
          <header className="tools-intake-head">
            <h2>手动录入运单</h2>
            <span className="tools-intake-badge">单笔登记</span>
          </header>
          <p className="tools-intake-copy">
            直接补录新采购商品、转运仓单号或承运商反馈的临时追踪号。
          </p>
          <footer className="tools-intake-foot">
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => openForm("manual")}
            >
              新建运单记录
            </button>
          </footer>
        </article>
      </section>

      <div className="tools-stitch-split">
        <section className="tools-stitch-main" aria-label="录入结果与待核实">
          <header className="tools-stitch-main-head">
            <div>
              <h2>最近录入结果与待核实条目</h2>
              <p className="field-hint">导入冲突与缺键项会进核实队列，不自动覆盖台账。</p>
            </div>
            <div className="tools-stitch-main-actions">
              {reviewOpenCount > 0 ? (
                <span className="tools-review-pill">{reviewOpenCount} 条待核实</span>
              ) : (
                <span className="field-hint">暂无待核实</span>
              )}
              {onOpenReview ? (
                <button type="button" className="btn-primary btn-sm" onClick={() => onOpenReview()}>
                  进入核实队列
                </button>
              ) : null}
            </div>
          </header>

          {openReviews.length > 0 ? (
            <div className="tools-review-table" role="table" aria-label="待核实条目">
              <div className="tools-review-table-head" role="row">
                <span role="columnheader">来源与时间</span>
                <span role="columnheader">关联运单</span>
                <span role="columnheader">识别内容</span>
                <span role="columnheader">处理状态</span>
              </div>
              {openReviews.map(({ item, card }) => (
                <div className="tools-review-table-row" role="row" key={item.id}>
                  <span role="cell">
                    <strong>{card.sourceLabel}</strong>
                    <span className="field-hint">{card.queuedAtLabel}</span>
                  </span>
                  <span role="cell" className="mono">
                    {card.trackingNo || card.orderNo || "—"}
                  </span>
                  <span role="cell">
                    {card.product || card.title}
                    {card.trackingNo ? (
                      <span className="field-hint mono">候选 {card.trackingNo}</span>
                    ) : null}
                  </span>
                  <span role="cell" className="tools-review-table-status">
                    <span className="tools-review-pill">
                      待核实 · {REVIEW_REASON_LABEL[item.reason] || item.reason}
                    </span>
                    {onOpenReview ? (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => onOpenReview(item.id)}
                      >
                        去确认
                      </button>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty tools-review-empty">暂无待核实条目。新导入冲突会显示在这里。</p>
          )}

          <div className="tools-intake-panel" data-focus={focus || "none"} ref={formRef}>
            {focus === "import" ? (
              <ManualImportPanel apiOnline={apiOnline} onImported={data.refreshAll} />
            ) : null}
            {focus === "manual" ? (
              <AddOrderPanel
                existingShipments={shipments}
                apiOnline={apiOnline}
                onConfirm={actions.createOrder}
                initialMode="manual"
                headingId="tools-manual-heading"
                onOpenOrder={onOpenOrder}
              />
            ) : null}
            {!focus ? (
              <p className="empty">点上方入口开始录入，或直接去核实队列处理待办。</p>
            ) : null}
            {tableFile ? <TableImportDialog file={tableFile} onClose={closeTable} onImported={() => void data.refreshAll()} /> : null}
          </div>

          <AuditRecentBar apiOnline={apiOnline} />
        </section>

        <aside className="tools-stitch-ops" aria-label="运维工具">
          <header className="tools-ops-head">
            <h2 id={OPS_CARD} className="tools-ops-title">运维工具</h2>
            <span className="field-hint">TrackingMore API</span>
          </header>
          <ul className="tools-ops-quick">
            <li>
              <div>
                <strong>全量轨迹重刷</strong>
                <p className="field-hint">
                  重新查询 {retrackCount} 票在途运单，约用 {retrackCount} 次查件额度
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!apiOnline || opsBusy || retrackCount === 0}
                onClick={() => setConfirmRetrack(true)}
              >
                执行
              </button>
            </li>
            <li>
              <div>
                <strong>停更规则重检</strong>
                <p className="field-hint">按 48 小时阈值刷新停更标记</p>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!apiOnline || opsBusy}
                onClick={() => {
                  setOpsBusy(true);
                  void data
                    .refreshAll()
                    .then(() => setOpsMsg("停更标记已按当前阈值刷新"))
                    .catch((err) =>
                      setOpsMsg(err instanceof Error ? err.message : String(err)),
                    )
                    .finally(() => setOpsBusy(false));
                }}
              >
                重检
              </button>
            </li>
            <li>
              <div>
                <strong>台账数据备份</strong>
                <p className="field-hint">导出当前服务端台账快照</p>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!apiOnline || opsBusy}
                onClick={() => {
                  setOpsBusy(true);
                  void backupNow()
                    .then((r) => setOpsMsg(r.message || "备份已完成"))
                    .catch((err) =>
                      setOpsMsg(err instanceof Error ? err.message : String(err)),
                    )
                    .finally(() => setOpsBusy(false));
                }}
              >
                备份
              </button>
            </li>
          </ul>
          {opsMsg ? (
            <p className="form-msg" role="status">
              {opsMsg}
            </p>
          ) : null}
          <LocalDraftsBar apiOnline={apiOnline} serverOrders={orders} onImported={data.refreshAll} />
          <details className="tools-ops-more">
            <summary>更多运维（拆箱 / 分摊 / 导出）</summary>
            <SplitTools
              apiOnline={apiOnline}
              orders={orders}
              onChanged={data.refreshOrders}
            />
            <AllocationTools
              apiOnline={apiOnline}
              orders={orders}
              preferredOrderId={preferredOrderId}
              onChanged={data.refreshOrders}
            />
            <LedgerExportBar apiOnline={apiOnline} />
          </details>
        </aside>
      </div>
    </div>
    </>
  );
}
