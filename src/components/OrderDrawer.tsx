import { OrderCategoryPicker } from "./OrderCategoryPicker.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardViewId } from "../lib/boardNav.ts";
import { fetchOrderAllocations } from "../lib/allocationsApi.ts";
import { FORWARDER_TABS, FORWARDING_KEY, fetchForwarding, stageChipFor } from "../lib/forwardingApi.ts";
import { itemParcels, money, orderDay, type DrawerItem } from "../lib/orderDrawer.ts";
import { fetchServerOrderDetail, undoCancelOrder } from "../lib/ordersApi.ts";
import { TRADE_KEY } from "../lib/stockApi.ts";
import { imagesFor, imageUrl, kindLabel, type ImageKind, type OrderImage } from "../lib/imagesApi.ts";
import type { Shipment } from "../types.ts";
import { AddImagesDialog } from "./AddImagesDialog.tsx";
import { OrderPointsCard } from "./OrderPointsCard.tsx";
import { OrderTagPicker } from "./OrderTagPicker.tsx";
import { isPointsPlatform, itemsTotal, pointsView } from "../lib/orderPoints.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { useOrderImages } from "./useOrderImages.ts";
import { RouteChip } from "./RouteChip.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { useNow } from "../lib/useNow.ts";
import { useMailRefs } from "../lib/mailRefs.ts";
import { OrderMails } from "./OrderMails.tsx";

/** 一排缩略图（最多 5 张，多的写「+N」）+「添加图片」小格。 */
function ImageStrip({
  images,
  label,
  onOpen,
  onAdd,
}: {
  images: OrderImage[];
  label: string;
  onOpen: (img: OrderImage) => void;
  onAdd: () => void;
}) {
  const shown = images.slice(0, 5);
  return (
    <ul className="od-strip" aria-label={label}>
      {shown.map((img, i) => (
        <li key={img.id}>
          <button type="button" onClick={() => onOpen(img)} title="查看大图">
            <img src={imageUrl(img.id)} alt={`${label} ${i + 1}`} loading="lazy" />
            {img.isMain ? <span className="img-main-badge">主图</span> : null}
            {i === shown.length - 1 && images.length > shown.length ? (
              <span className="od-strip-more">+{images.length - shown.length}</span>
            ) : null}
          </button>
        </li>
      ))}
      <li>
        <button type="button" className="od-strip-add" onClick={onAdd}>
          <span aria-hidden="true">＋</span>
          添加图片
        </button>
      </li>
    </ul>
  );
}

/**
 * 清单 · 订单详情抽屉（v2.11.0，Stitch「清单 · 订单详情抽屉」）：点清单里的一行，
 * 右侧滑出这一单的关联包裹（转运商、单号、状态）和订单商品（单价、在哪个运单）。
 * 底部「打开运单详情」进原来的详情页。只读。
 */
export function OrderDrawer({
  shipment,
  shipments,
  onClose,
  onOpenShipment,
  onOpenView,
  onOrderChanged,
}: {
  shipment: Shipment;
  shipments: Shipment[];
  onClose: () => void;
  onOpenShipment: (pageId: string) => void;
  onOpenView?: (view: BoardViewId) => void;
  /** v2.17.0 改了实付金额 / 积分后刷新列表 */
  onOrderChanged?: () => void | Promise<void>;
}) {
  const orderId = shipment.serverOrderId!;
  const detail = useQuery({
    queryKey: ["order-detail", orderId],
    queryFn: () => fetchServerOrderDetail(orderId),
    staleTime: 15_000,
  });
  const alloc = useQuery({
    queryKey: ["order-allocations", orderId],
    queryFn: () => fetchOrderAllocations(orderId),
    staleTime: 15_000,
  });
  const fwd = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, staleTime: 30_000 });
  const nowMs = useNow();
  const closeRef = useRef<HTMLButtonElement>(null);
  // v2.13.0 图片：一单的商品图 / 入库实拍 / 签收照片。
  const { images, refresh, makeMain, setKind, remove } = useOrderImages(orderId);
  const [adding, setAdding] = useState<{ kind: ImageKind; orderItemId?: string | null; packageId?: string | null; title: string } | null>(null);
  const [viewing, setViewing] = useState<{ list: OrderImage[]; id: string } | null>(null);
  const closeAdding = useCallback(() => setAdding(null), []);
  const closeViewer = useCallback(() => setViewing(null), []);
  // v2.17.0 金额与积分：编辑中按 Esc 只关表单（换 key 让卡片回到只读）。
  const pointsEditing = useRef(false);
  const [pointsKey, setPointsKey] = useState(0);
  const onPointsEditing = useCallback((on: boolean) => {
    pointsEditing.current = on;
  }, []);

  // Esc 关闭；打开时焦点放到 ×，关闭后回到原来的位置。
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pointsEditing.current) {
        pointsEditing.current = false;
        setPointsKey((k) => k + 1);
        return;
      }
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [onClose]);

  // v3.7.1 来信说取消了、其实没有：恢复整单或其中一样
  const client = useQueryClient();
  const [restoring, setRestoring] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState("");
  const restore = async (itemIds?: string[]) => {
    if (!window.confirm(`确定没有取消？\n\n恢复后重新算进库存和账单。这一单以后再来取消信，只提醒，不会自动改。`)) return;
    setRestoring(true);
    const r = await undoCancelOrder(orderId, itemIds);
    setRestoring(false);
    setRestoreMsg(!r.ok ? r.message || "没有恢复成功，稍后再试" : r.status === "已取消" ? "商品恢复了，包裹还是已取消。到「打开运单详情」里把包裹状态改回来。" : "");
    void detail.refetch();
    void client.invalidateQueries({ queryKey: TRADE_KEY });
    await onOrderChanged?.();
  };

  const order = detail.data;
  const { orders: mailsOf } = useMailRefs({ orders: [orderId] });
  const rowByPackage = useMemo(() => {
    const map = new Map<string, Shipment>();
    for (const s of shipments) if (s.serverOrderId === orderId && s.serverPackageId) map.set(s.serverPackageId, s);
    return map;
  }, [shipments, orderId]);

  const items = useMemo(() => (order?.items || []) as DrawerItem[], [order]);
  const pkgs = useMemo(() => order?.packages || [], [order]);
  const parcels = useMemo(
    () => itemParcels(items, pkgs, alloc.data?.allocations || []),
    [items, pkgs, alloc.data],
  );
  const liveItems = items.filter((i) => !i.cancelled);
  const allOff = order?.status === "已取消" && !liveItems.length;
  const total = money(order?.amount, order?.currency);
  const lineTotal = order ? itemsTotal(items, order.currency) : "";
  const pointsLabelled = order ? pointsView(order).hasPoints || isPointsPlatform(order.platform) : false;
  const cny = order?.amountCny && order.currency && order.currency.toUpperCase() !== "CNY" ? `≈ ¥${order.amountCny.cny}` : "";
  const openTarget = shipment.pageId || shipment.id;
  const itemNames = new Map(items.map((i) => [i.id, i.name]));
  const trackingOf = new Map(pkgs.map((p) => [p.id, p.trackingNo]));
  const caption = (img: OrderImage) =>
    img.kind === "product"
      ? (img.orderItemId && itemNames.get(img.orderItemId)) || shipment.item || "商品图"
      : `${kindLabel(img.kind)} · ${(img.packageId && trackingOf.get(img.packageId)) || "包裹"}`;
  // 列表是打开时的快照：设主图 / 删除后按最新数据重新取这一组。
  const viewList = viewing
    ? viewing.list
        .map((v) => images.find((i) => i.id === v.id))
        .filter((i): i is OrderImage => Boolean(i))
    : [];

  return (
    <div className="od-layer" role="presentation">
      <button type="button" className="od-backdrop" aria-label="关闭订单详情" tabIndex={-1} onClick={onClose} />
      <aside className="od-drawer" role="dialog" aria-modal="true" aria-labelledby="od-title">
        <header className="od-head">
          <div className="od-head-line">
            <h2 id="od-title">
              <code>{order?.orderNo || shipment.orderId || "（无订单号）"}</code>
            </h2>
            {order?.platform || shipment.platform ? <span className="od-platform">{order?.platform || shipment.platform}</span> : null}
            <button ref={closeRef} type="button" className="od-close" aria-label="关闭" onClick={onClose}>
              ×
            </button>
          </div>
          <div className="od-head-meta">
            <span>{order && !order.orderedAt ? `录入：${orderDay(order.createdAt)}（没有下单日期）` : `下单日期：${orderDay(order?.orderedAt) || "—"}`}</span>
            <span className="od-total">
              实付金额：<strong>{total || "—"}</strong>
              {cny ? <small>{cny}</small> : null}
            </span>
          </div>
          {/* v2.47.0 货物分类 */}
          <OrderCategoryPicker
            orderId={orderId}
            categoryId={order?.categoryId ?? shipment.categoryId}
            onChanged={async () => {
              void detail.refetch();
              await onOrderChanged?.();
            }}
          />
          {/* v2.37.0 标签 */}
          <OrderTagPicker
            orderId={orderId}
            tagIds={order?.tagIds ?? shipment.tagIds}
            onChanged={async () => {
              void detail.refetch();
              await onOrderChanged?.();
            }}
          />
        </header>

        <div className="od-body">
          {detail.isLoading ? <p className="od-muted">读取中…</p> : null}
          {detail.error ? <p className="form-msg form-msg-error">{(detail.error as Error).message}</p> : null}
          {detail.isSuccess && !order ? <p className="form-msg form-msg-error">这一单在服务端找不到了，可能已经删除。</p> : null}

          {order ? (
            <>
              {allOff ? (
                <p className="form-msg form-msg-warn">
                  这一单已取消，不算进库存和账单。{" "}
                  <button type="button" className="od-link" disabled={restoring} onClick={() => void restore()}>没有取消，恢复</button>
                </p>
              ) : null}
              {order.status === "已取消" && liveItems.length && pkgs.length && !restoreMsg ? (
                <p className="form-msg form-msg-warn">包裹已取消，这一单不算进库存和账单。没有取消的话，到「打开运单详情」里把包裹状态改回来。</p>
              ) : null}
              {restoreMsg ? <p className="form-msg form-msg-error" role="status">{restoreMsg}</p> : null}
              <OrderPointsCard
                key={pointsKey}
                order={order}
                onEditingChange={onPointsEditing}
                onSaved={() => {
                  pointsEditing.current = false;
                  void detail.refetch();
                  void onOrderChanged?.();
                }}
              />

              <section className="od-box" aria-label="关联包裹">
                <div className="od-box-head">
                  <h3>关联包裹</h3>
                  {onOpenView && pkgs.length ? (
                    <button type="button" className="od-link" onClick={() => onOpenView("forwarding")}>
                      在我的转运中查看
                    </button>
                  ) : null}
                </div>
                {pkgs.length ? (
                  <ul className="od-pkgs">
                    {pkgs.map((p) => {
                      const row = rowByPackage.get(p.id);
                      const f = fwd.data?.packages[p.id];
                      const fName = f && f.forwarder !== "other" ? FORWARDER_TABS.find((t) => t.id === f.forwarder)?.name : null;
                      const chip = row ? stageChipFor(row, nowMs) : null;
                      return (
                        <li key={p.id}>
                          {fwd.data ? <RouteChip view={fwd.data.routes?.[p.id] ?? { route: "direct", how: "default" }} /> : null}
                          {fName ? <span className="od-fwd">{fName}</span> : null}
                          {p.trackingNo ? (
                            row ? (
                              <button type="button" className="od-no" title="打开运单详情" onClick={() => onOpenShipment(row.pageId || row.id)}>
                                {p.trackingNo}
                              </button>
                            ) : (
                              <code className="od-no">{p.trackingNo}</code>
                            )
                          ) : (
                            <span className="od-muted">还没有单号</span>
                          )}
                          {chip ? (
                            <span className="pk-state od-state">
                              <StatusLight light={chip.light} />
                              <span className="fwd-chip" data-tone={chip.tone}>
                                {chip.text}
                              </span>
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="od-muted">还没有关联包裹。</p>
                )}
                {pkgs.length > 1 ? <p className="od-note">同一订单拆成 {pkgs.length} 票，每票可由不同转运商分别追踪。</p> : null}
              </section>

              <section className="od-section" aria-label="订单商品">
                <div className="od-section-head">
                  <h3>订单商品</h3>
                  <span>
                    {allOff && items.length ? `${items.length} 个商品行都已取消` : `共 ${liveItems.length} 个商品行`}
                    {lineTotal ? ` · ${pointsLabelled ? "抵扣前合计" : "合计"} ${lineTotal}` : ""}
                  </span>
                </div>
                {items.length ? (
                  <ul className="od-items">
                    {items.map((it) => {
                      const where = parcels.get(it.id) || [];
                      const price = money(it.unitPrice, order.currency);
                      const pics = imagesFor(images, { kind: "product", orderItemId: it.id });
                      const main = pics[0];
                      return (
                        <li key={it.id} className="od-item" data-cancelled={it.cancelled || undefined}>
                          {main ? (
                            <button type="button" className="od-thumb" title="查看大图" onClick={() => setViewing({ list: pics, id: main.id })}>
                              <img src={imageUrl(main.id)} alt={it.name} loading="lazy" />
                            </button>
                          ) : (
                            <span className="od-thumb" aria-hidden="true">
                              {[...it.name][0]}
                            </span>
                          )}
                          <div className="od-item-main">
                            <div className="od-item-name">
                              <strong>{it.name}</strong>
                              <span className="od-qty">×{it.quantity}</span>
                              {it.cancelled ? <span className="od-cancelled">已取消</span> : null}
                              {it.cancelled && items.length > 1 ? <button type="button" className="od-link" disabled={restoring} aria-label={`恢复 ${it.name}`} onClick={() => void restore([it.id])}>恢复</button> : null}
                            </div>
                            <div className="od-item-meta">
                              {price ? <span>单价 {price}</span> : <span className="od-muted">单价未知</span>}
                              {where.length ? (
                                <span>
                                  所在运单{" "}
                                  {where.map((w, i) => (
                                    <code key={w.packageId}>
                                      {i ? "、" : ""}
                                      {w.trackingNo || "（无单号）"}
                                      {where.length > 1 ? ` ×${w.quantity}` : ""}
                                    </code>
                                  ))}
                                </span>
                              ) : !it.cancelled && pkgs.length > 1 ? (
                                <span className="od-muted">还没选在哪个包裹（打开运单详情，在「包裹和商品」里选）</span>
                              ) : null}
                              <span>图片 {pics.length}</span>
                            </div>
                            {!it.cancelled || pics.length ? (
                              <ImageStrip
                                images={pics}
                                label={`${it.name} 的商品图`}
                                onOpen={(img) => setViewing({ list: pics, id: img.id })}
                                onAdd={() => setAdding({ kind: "product", orderItemId: it.id, title: it.name })}
                              />
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="od-muted">这一单没有商品明细。{shipment.item ? `商品：${shipment.item}` : ""}</p>
                )}
              </section>

              {pkgs.length ? (
                <section className="od-section" aria-label="运单照片">
                  <div className="od-section-head">
                    <h3>运单照片</h3>
                    <span>入库实拍、签收照片</span>
                  </div>
                  <ul className="od-photos">
                    {pkgs.map((p) => {
                      const inbound = imagesFor(images, { kind: "inbound", packageId: p.id });
                      const delivery = imagesFor(images, { kind: "delivery", packageId: p.id });
                      const all = [...inbound, ...delivery];
                      const where = fwd.data?.packages[p.id]?.warehouse;
                      return (
                        <li key={p.id} className="od-photo-row">
                          <div className="od-photo-head">
                            <code>{p.trackingNo || "（无单号）"}</code>
                            <span>
                              入库实拍 {inbound.length} 张 · 签收照片 {delivery.length} 张{where ? ` · ${where}` : ""}
                            </span>
                          </div>
                          <ImageStrip
                            images={all}
                            label={`${p.trackingNo || "包裹"} 的运单照片`}
                            onOpen={(img) => setViewing({ list: all, id: img.id })}
                            onAdd={() =>
                              setAdding({ kind: "inbound", packageId: p.id, title: p.trackingNo ? `运单 ${p.trackingNo}` : "这个包裹" })
                            }
                          />
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}

              <OrderMails
                mails={mailsOf[orderId]}
                wrap={(list) => <section className="od-section" aria-label="来信"><div className="od-section-head"><h3>来信</h3></div>{list}</section>}
              />

              {order.remark ? (
                <section className="od-section" aria-label="备注">
                  <div className="od-section-head">
                    <h3>备注</h3>
                  </div>
                  <p className="od-remark">{order.remark}</p>
                </section>
              ) : null}
            </>
          ) : null}
        </div>

        <footer className="od-foot">
          {onOpenView ? (
            <button type="button" className="btn-ghost od-btn" onClick={() => onOpenView("bill")}>
              在账单中查看
            </button>
          ) : null}
          <button type="button" className="btn-primary od-btn" onClick={() => onOpenShipment(openTarget)}>
            打开运单详情
          </button>
        </footer>
      </aside>

      {adding && order ? (
        <AddImagesDialog
          title={adding.title}
          orderId={orderId}
          orderNo={order.orderNo}
          items={liveItems.map((i) => ({ id: i.id, name: i.name }))}
          packages={
            adding.packageId
              ? pkgs.filter((p) => p.id === adding.packageId).concat(pkgs.filter((p) => p.id !== adding.packageId))
              : pkgs
          }
          initial={{ kind: adding.kind, orderItemId: adding.orderItemId, packageId: adding.packageId }}
          existing={images}
          onClose={closeAdding}
          onAdded={refresh}
        />
      ) : null}
      {viewing && viewList.length ? (
        <ImageLightbox
          images={viewList}
          startId={viewing.id}
          caption={caption}
          onClose={closeViewer}
          onSetMain={makeMain}
          onSetKind={setKind}
          onDelete={remove}
        />
      ) : null}
    </div>
  );
}
