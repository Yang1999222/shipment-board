import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchServerOrderDetail, refreshServerPackage, type ApiOrder } from "../lib/ordersApi.ts";
import { carrierSite } from "../lib/carrierSite.ts";
import { formatProviderFailure } from "../lib/providerErrors.ts";
import { splitDetail } from "../lib/detailLight.ts";
import type { ApiTimelineEvent } from "../lib/orderTimeline.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import type { Shipment } from "../types.ts";
import { DetailStitchBody } from "./DetailStitchBody.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { DetailTimeOverview } from "./DetailTimeOverview.tsx";
import { DetailFocusCard } from "./DetailFocusCard.tsx";
import { OrderCategoryPicker } from "./OrderCategoryPicker.tsx";
import { FieldLockNotes } from "./FieldLockNotes.tsx";
import { OrderRemark } from "./OrderRemark.tsx";
import { OrderTagPicker } from "./OrderTagPicker.tsx";
import { orderMoney } from "../lib/ticketTitle.ts";
import { ShipmentDetail } from "./ShipmentDetail.tsx";
import { ShipmentEditPanel } from "./ShipmentEditPanel.tsx";
import { MoreMenu, type MoreMenuItem } from "./MoreMenu.tsx";
import { downloadText, trackCsv, trackFileName } from "../lib/exportTrack.ts";
import { useNow } from "../lib/useNow.ts";
import type { Notify } from "./Toast.tsx";

function canConfirmFulfillment(shipment: Shipment): boolean {
  if (shipment.source !== "server" || !shipment.serverOrderId) return false;
  if (shipment.fulfillmentConfirmedAt) return false;
  const orderStatus = shipment.orderStatus || shipment.status;
  return orderStatus === "部分签收" || orderStatus === "待核实";
}

export function ShipmentDetailPage({
  shipment,
  onBack,
  backLabel = "返回看板",
  backHint,
  trackProviderName,
  localPanel,
  siblingPackages,
  onSelectSibling,
  onConfirmFulfillment,
  onUndoConfirmFulfillment,
  confirmingFulfillment,
  onOrdersChanged,
  onOrderRead,
  onOpenCalendar,
  onOpenForwarding,
  onOpenMap,
  shipments,
  onOpenWarehouses,
  onNewWarehouse,
  onOpenSettingsSection,
  embedded = false,
  onDelete,
  onMarkDelivered,
  onNotify,
}: {
  /** v2.31.0 「⋯」菜单：删除运单（确认框在外面）。 */
  onDelete?: () => void;
  /** v2.31.0 「⋯」菜单：标为已签收。 */
  onMarkDelivered?: () => void;
  /** 复制 / 导出的结果提示（页面底部提示条）。 */
  onNotify?: Notify;
  shipment: Shipment | null;
  onBack: () => void;
  /** e.g. 返回物流动态检测 / 返回主界面 */
  backLabel?: string;
  backHint?: string;
  trackProviderName?: string | null;
  localPanel?: ReactNode;
  /** Other packages on the same server order (including current). */
  siblingPackages?: Shipment[];
  onSelectSibling?: (pageId: string) => void;
  onConfirmFulfillment?: () => void | Promise<void>;
  onUndoConfirmFulfillment?: () => void | Promise<void>;
  confirmingFulfillment?: boolean;
  onOrdersChanged?: () => void | Promise<void>;
  /** 保存时服务端带回来的整单：直接换上，不用再读 */
  onOrderRead?: (order: ApiOrder) => void;
  /** v2.19.0 预计送达卡片「在日历中查看」 */
  onOpenCalendar?: () => void;
  onOpenForwarding?: () => void;
  onOpenMap?: (packageId: string) => void;
  /** v2.52.0 选择仓库：全部包裹、管理 / 新建仓库 */
  shipments?: Shipment[];
  onOpenWarehouses?: (warehouseId: string | null) => void;
  onNewWarehouse?: () => void;
  /** v2.54.0 AI 解读跳到「设置 · AI 模型 / AI 操作日志」 */
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
  /** When true, shell already shows the page title — keep a compact back row. */
  embedded?: boolean;
}) {
  const [loaded, setDisplay] = useState<Shipment | null>(shipment);
  // 预计日期是到手还是到仓，要等转运信息读到才知道，可能比详情晚：总是用列表里最新的
  const display = useMemo(
    () => (loaded && shipment && loaded.pageId === shipment.pageId ? { ...loaded, eta: shipment.eta, etaAt: shipment.etaAt } : loaded),
    [loaded, shipment],
  );
  /** 这个包裹自己的轨迹 */
  const [events, setEvents] = useState<ApiTimelineEvent[]>([]);
  const queryClient = useQueryClient();
  /** 包裹还没轨迹时整张订单的记录（下单、发货邮件…）：单独列出来，不当成包裹的轨迹 */
  const [orderEvents, setOrderEvents] = useState<ApiTimelineEvent[]>([]);
  // v2.40.0 时间概览：「首条轨迹」= 时间线里最早的一条
  const nowMs = useNow();
  const firstEventAt = useMemo(() => {
    let min: number | null = null;
    let iso: string | null = null;
    for (const e of events) {
      const raw = e.occurredAt ? (typeof e.occurredAt === "string" ? e.occurredAt : e.occurredAt.toISOString()) : "";
      const ms = Date.parse(raw);
      if (Number.isFinite(ms) && (min === null || ms < min)) {
        min = ms;
        iso = raw;
      }
    }
    return iso;
  }, [events]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [opsOpen, setOpsOpen] = useState(false);
  // 编辑框认打开时的那一单，换一单就关。还没有包裹的单，开着的时候邮件送来了第一个包裹，还算同一单，填了一半的留着。
  const [editOf, setEditOf] = useState<Shipment | null>(null);
  const editing = Boolean(
    editOf && shipment && editOf.serverOrderId === shipment.serverOrderId && (!editOf.serverPackageId || editOf.serverPackageId === shipment.serverPackageId),
  );
  // 「已保存」 of the editor: kept apart from msg, which a re-fetch clears.
  const [savedNote, setSavedNote] = useState<{ orderId?: string; text: string; reread?: "busy" | "failed" } | null>(null);
  const setEditing = (open: boolean) => {
    setEditOf(open ? shipment : null);
    if (open) setSavedNote(null);
  };
  const top = useRef<HTMLElement>(null);

  /** 关掉编辑框，回到这一单的最上面，提示就在那里。 */
  function closeEdit(text: string) {
    setEditing(false);
    setSavedNote({ orderId: shipment?.serverOrderId, text });
    if (top.current?.offsetParent) window.scrollTo({ top: 0, behavior: "instant" });
    else onNotify?.(text); // 等的时候已经去了别的页面
  }
  /** 存完了：先关框，再去更新这一页；更新慢、没更新出来都不耽误。 */
  function afterSave(text: string, order?: ApiOrder) {
    closeEdit(text);
    if (order) onOrderRead?.(order);
    else void rereadSaved(text);
  }
  async function rereadSaved(text: string) {
    const note = { orderId: shipment?.serverOrderId, text };
    setSavedNote({ ...note, reread: "busy" });
    let failed = false;
    try {
      await onOrdersChanged?.();
    } catch {
      failed = true;
    }
    // 等的时候点了「知道了」、又存了一次的，不再动它
    setSavedNote((cur) => (cur?.text === text && cur.reread === "busy" ? { ...note, reread: failed ? "failed" : undefined } : cur));
  }
  /** 没全存上：框留着。存进去的那部分，页面上也要换成新的。 */
  function afterFail(text: string, partly: boolean) {
    if (!top.current?.offsetParent) onNotify?.(text, "error");
    if (partly) void Promise.resolve(onOrdersChanged?.()).catch(() => {});
  }
  const orderId = shipment?.serverOrderId || "";
  const packageId = shipment?.serverPackageId || "";
  const pageKey = shipment?.pageId || shipment?.id || "";
  // 新轨迹的字和上一条一样时，时间、换单号、阶段变了也要重读
  const latestKey = [shipment?.latest, shipment?.eventAt, shipment?.trackingSince, shipment?.packageStage].join("|");
  const statusKey = shipment?.status || "";
  const fulfillKey = shipment?.fulfillmentConfirmedAt || "";
  const lockKey = JSON.stringify(shipment?.fieldLocks || null);
  const versionKey = shipment?.rowVersion ?? 0;
  // 备注 edits do not bump rowVersion (no field lock), so key on the text too.
  const remarkKey = shipment?.remark || "";

  // 从别的页面回来时会再跑一次（v3.4.0 页面留在后台）：内容没变就悄悄重读，不先清空，页面不跳。
  const contentKey = JSON.stringify([pageKey, orderId, packageId, latestKey, statusKey, fulfillKey, lockKey, versionKey, remarkKey]);
  const shownContent = useRef<string | null>(null);
  // 提示只在换了一单时清掉；重读成功只收起「读不出来」那一句，同步结果留着给用户看。
  const packageKey = JSON.stringify([pageKey, orderId, packageId]);
  const shownPackage = useRef<string | null>(null);
  const loadError = useRef("");
  useEffect(() => {
    const again = shownContent.current === contentKey;
    shownContent.current = contentKey;
    if (!again) {
      setDisplay(shipment);
      setEvents([]);
      setOrderEvents([]);
    }
    if (shownPackage.current !== packageKey) {
      shownPackage.current = packageKey;
      loadError.current = "";
      setMsg("");
    }
    if (!shipment) return;
    if (shipment.source !== "server" || !shipment.serverOrderId) return;

    let cancelled = false;
    if (!again) setLoading(true);
    (async () => {
      try {
        const detail = await fetchServerOrderDetail(shipment.serverOrderId!);
        if (cancelled) return;
        const next = splitDetail(shipment, detail);
        setDisplay(next.display);
        setEvents(next.events);
        setOrderEvents(next.orderEvents);
        void queryClient.invalidateQueries({ queryKey: ["track-meta", shipment.serverPackageId] });
        const failed = loadError.current;
        loadError.current = "";
        if (failed) setMsg((m) => (m === failed ? "" : m));
      } catch (err) {
        if (!cancelled) {
          loadError.current = err instanceof Error ? err.message : String(err);
          setMsg(loadError.current);
          if (!again) setDisplay(shipment);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-fetch on target change or after track refresh updates latest/status.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional keying
  }, [
    pageKey,
    orderId,
    packageId,
    latestKey,
    statusKey,
    fulfillKey,
    lockKey,
    versionKey,
    remarkKey,
  ]);

  const showConfirm =
    display && onConfirmFulfillment && canConfirmFulfillment(display);

  const [syncing, setSyncing] = useState(false);
  const syncNow = async () => {
    const packageId = display?.serverPackageId;
    if (!packageId || syncing) return;
    setSyncing(true);
    setMsg("");
    try {
      const data = await refreshServerPackage(packageId, { force: true });
      if (data.ok) {
        setMsg(
          data.skippedProvider || data.cached
            ? data.message || "已是最新轨迹。"
            : `已同步：新增 ${data.inserted ?? 0} 条轨迹。`,
        );
      } else {
        setMsg(
          formatProviderFailure({
            message: data.message || "查询失败或暂无轨迹；不会判定包裹丢失。",
            errorClass: data.errorClass,
            provider: data.provider,
          }),
        );
      }
      await onOrdersChanged?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["track-meta", packageId] });
      setSyncing(false);
    }
  };
  const site = display ? carrierSite(display.carrier, display.trackingNo) : null;

  const canEdit = Boolean(display?.source === "server" && display.serverOrderId);
  const light = display ? shipmentLight(display, nowMs) : null;
  // 只看这个包裹：订单「部分签收」时，还没签收的那个照样能标
  const delivered = display?.packageStage === "delivered";
  // 包裹还没轨迹时，导出整张订单的记录
  const exported = events.length ? events : orderEvents;
  const menuItems: MoreMenuItem[] = display
    ? [
        ...(canEdit ? [{ label: "编辑运单信息", icon: "edit" as const, onSelect: () => setEditing(true) }] : []),
        {
          label: "复制单号",
          icon: "copy",
          disabled: !display.trackingNo,
          onSelect: () => {
            void navigator.clipboard?.writeText(display.trackingNo).then(
              () => onNotify?.(`已复制单号 ${display.trackingNo}`),
              () => onNotify?.("复制失败：浏览器不允许访问剪贴板", "error"),
            );
          },
        },
        ...(onMarkDelivered && display.serverPackageId
          ? [{ label: delivered ? "已签收" : "标为已签收", icon: "check" as const, disabled: delivered, onSelect: onMarkDelivered }]
          : []),
        {
          label: "导出轨迹",
          icon: "download",
          disabled: !exported.length,
          onSelect: () => {
            downloadText(
              trackFileName(display.trackingNo),
              trackCsv({ name: display.name, trackingNo: display.trackingNo, carrier: display.carrierName ?? display.carrier }, exported),
            );
            onNotify?.(`已导出 ${exported.length} 条${events.length ? "轨迹" : "订单记录"}`);
          },
        },
        ...(onDelete && canEdit ? [{ label: "删除运单", icon: "trash" as const, danger: true, separated: true, onSelect: onDelete }] : []),
      ]
    : [];

  return (
    <section ref={top} className="section detail-page detail-page-stitch" aria-labelledby="detail-page-heading">
      <div className="detail-page-bar" data-embedded={embedded ? "true" : undefined}>
        <button type="button" className="btn-ghost detail-back" onClick={onBack}>
          ← {backLabel}
        </button>
        {embedded ? (
          <p id="detail-page-heading" className="detail-page-embed-status">
            {loading
              ? "正在加载物流动态…"
              : display
                ? backHint || "台账下钻"
                : "未找到该运单"}
          </p>
        ) : (
          <div className="detail-page-title">
            <h2 id="detail-page-heading">运单详情</h2>
            <p>
              {loading
                ? "正在加载物流动态…"
                : display
                  ? display.name
                  : "未找到该运单"}
            </p>
          </div>
        )}
        {display ? (
          <div className="detail-page-actions">
            {display.serverPackageId && display.trackingNo ? (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={syncing}
                aria-busy={syncing || undefined}
                onClick={() => void syncNow()}
              >
                {syncing ? "同步中…" : "↻ 立即同步"}
              </button>
            ) : null}
            {site ? (
              <a
                className="btn-primary btn-sm"
                href={site.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`在${site.label}查询 ${display.trackingNo}`}
              >
                去{site.label}查询 ↗
              </a>
            ) : null}
            {menuItems.length ? <MoreMenu label="更多运单操作" items={menuItems} className="more-menu-end" /> : null}
          </div>
        ) : null}
      </div>

      {savedNote && display && savedNote.orderId === display.serverOrderId ? (
        <p className="form-msg form-msg-ok detail-edit-saved" role="status">
          <span>{savedNote.text}</span>
          {savedNote.reread === "busy" ? <span className="detail-edit-reread">正在更新这一页，下面可能还是旧的…</span> : null}
          {savedNote.reread === "failed" ? <span className="form-msg-warn">这一页没更新出来，下面还是旧的；不用再存一次。</span> : null}
          {savedNote.reread === "failed" ? (
            <button type="button" className="btn-secondary btn-sm" onClick={() => void rereadSaved(savedNote.text)}>
              再读一次
            </button>
          ) : null}
          <button type="button" className="btn-ghost btn-sm" onClick={() => setSavedNote(null)}>
            知道了
          </button>
        </p>
      ) : null}

      {display && light ? (
        <header className="detail-stitch-hero detail-stitch-hero-v2">
          <div className="detail-stitch-hero-main">
            <div className="detail-stitch-title-row">
              <h3 className="detail-stitch-title">{display.name}</h3>
              {canEdit ? (
                <button
                  type="button"
                  className="btn-ghost btn-sm detail-edit-toggle"
                  aria-expanded={editing}
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? "收起编辑" : "✎ 编辑"}
                </button>
              ) : null}
            </div>
            <p className="detail-stitch-meta">
              {[display.platform, display.orderId ? `订单 ${display.orderId}` : "", orderMoney(display, display.amount)]
                .filter((v) => v && v !== "—")
                .join(" · ")}
            </p>
            <div className="detail-stitch-track-row">
              <code className="mono-track detail-stitch-track">
                {display.trackingNo || "待回传"}
              </code>
              {display.trackingNo ? <CopyButton text={display.trackingNo} /> : null}
              <span className="pk-state">
                <StatusLight light={light} />
                <span className="detail-stitch-stage-pill" data-stale={light.staleHours != null ? "true" : undefined}>
                  {light.text}
                </span>
              </span>
            </div>
          </div>
          <DetailTimeOverview
            key={display.serverPackageId || display.pageId || display.id}
            shipment={display}
            firstEventAt={firstEventAt}
            providerHint={trackProviderName}
            nowMs={nowMs}
          />
        </header>
      ) : null}

      {editing && editOf && canEdit ? (
        <ShipmentEditPanel
          key={editOf.pageId || editOf.id}
          shipment={editOf}
          onClose={(note) => (note ? closeEdit(note) : setEditing(false))}
          onSaved={afterSave}
          onFailed={afterFail}
        />
      ) : null}

      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}

      {siblingPackages && siblingPackages.length > 1 && onSelectSibling ? (
        <div
          className="detail-sibling-bar"
          role="navigation"
          aria-label="同订单包裹"
        >
          <p className="detail-sibling-label">
            同订单包裹 · {siblingPackages.length} 票
          </p>
          <div className="detail-sibling-list">
            {siblingPackages.map((sib, index) => {
              const pageId = sib.pageId || sib.id;
              const active =
                pageId === (display?.pageId || display?.id || pageKey);
              const sibLight = shipmentLight(active && display ? display : sib, nowMs);
              const label =
                sib.trackingNo ||
                (sib.serverPackageId
                  ? `包裹 ${sib.serverPackageId.slice(0, 8)}…`
                  : `第 ${index + 1} 票`);
              return (
                <button
                  key={pageId}
                  type="button"
                  className="detail-sibling-chip"
                  aria-current={active ? "page" : undefined}
                  disabled={active}
                  onClick={() => onSelectSibling(pageId)}
                  title={sib.carrier || label}
                >
                  <StatusLight light={sibLight} />
                  <span className="detail-sibling-index">#{index + 1}</span>
                  <span className="detail-sibling-track">{label}</span>
                  <span className="detail-sibling-status" data-stale={sibLight.staleHours != null ? "true" : undefined}>
                    {sibLight.text}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {display?.fulfillmentConfirmedAt ? (
        <div className="fulfillment-confirm">
          <p className="form-msg" role="status">
            已确认履约覆盖
            {display.fulfillmentConfirmedBy
              ? `（${display.fulfillmentConfirmedBy}）`
              : ""}
          </p>
          {onUndoConfirmFulfillment ? (
            <button
              type="button"
              className="btn-complete"
              disabled={confirmingFulfillment}
              onClick={() => void onUndoConfirmFulfillment()}
            >
              {confirmingFulfillment ? "处理中…" : "撤销履约确认"}
            </button>
          ) : null}
        </div>
      ) : null}

      {showConfirm ? (
        <div className="fulfillment-confirm">
          <p>
            已知包裹已齐，但商品数量覆盖不足或数量未知。确认无更多待发件后，可放行整单签收。
          </p>
          <button
            type="button"
            className="btn-primary"
            disabled={confirmingFulfillment}
            onClick={() => void onConfirmFulfillment?.()}
          >
            {confirmingFulfillment ? "确认中…" : "确认履约已齐"}
          </button>
        </div>
      ) : null}

      {!display || !light ? (
        <p className="empty">
          这条动态对应的运单不在当前列表里。返回看板后试试搜索运单号。
        </p>
      ) : (
        <>
          {display.serverOrderId ? (
            <div className="detail-tags">
              <OrderCategoryPicker orderId={display.serverOrderId} categoryId={display.categoryId} onChanged={onOrdersChanged} />
              <OrderTagPicker orderId={display.serverOrderId} tagIds={display.tagIds} onChanged={onOrdersChanged} />
            </div>
          ) : null}
          <DetailFocusCard
            key={`focus-${display.serverPackageId || display.pageId || display.id}`}
            shipment={display}
            events={events}
            phase={light.phase}
            nowMs={nowMs}
            providerHint={trackProviderName}
            onOpenCalendar={onOpenCalendar}
            onOpenForwarding={onOpenForwarding}
          />
          <DetailStitchBody shipment={display} light={light} nowMs={nowMs} events={events} orderEvents={orderEvents} loading={loading} trackProviderName={trackProviderName} onOrdersChanged={onOrdersChanged} onOpenCalendar={onOpenCalendar} onOpenMap={onOpenMap} shipments={shipments} onOpenWarehouses={onOpenWarehouses} onNewWarehouse={onNewWarehouse} onOpenSettingsSection={onOpenSettingsSection} onNotify={onNotify} siblingPackages={siblingPackages} onSelectSibling={onSelectSibling} onOrderRead={onOrderRead} />
          <details
            className="detail-ops-fold"
            open={opsOpen}
            onToggle={(e) => setOpsOpen((e.target as HTMLDetailsElement).open)}
          >
            <summary>备注、字段锁定与查件运维</summary>
            <OrderRemark
              shipment={display}
              onSaved={async () => {
                await onOrdersChanged?.();
              }}
            />
            <FieldLockNotes
              shipment={display}
              onSaved={async () => {
                await onOrdersChanged?.();
              }}
            />
            <ShipmentDetail shipment={display} localPanel={localPanel} />
          </details>
        </>
      )}
    </section>
  );
}
