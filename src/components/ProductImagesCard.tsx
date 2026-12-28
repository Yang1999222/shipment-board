import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { extractImages, isEditableTarget, type ClipboardImages } from "../lib/clipboardImages.ts";
import { DOC_KINDS, IMAGE_KINDS, imagesFor, imageUrl, INVOICE_KIND, isDocKind, isPdf, kindLabel, kindToAdd, pdfName, takesPdf, type OrderImage } from "../lib/imagesApi.ts";

import { fetchServerOrderDetail } from "../lib/ordersApi.ts";
import type { Shipment } from "../types.ts";
import { AddImagesDialog } from "./AddImagesDialog.tsx";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { PdfCard, PdfIcon } from "./PdfFile.tsx";
import { useOrderImages } from "./useOrderImages.ts";
import { dialogOpen } from "../lib/dialogOpen.ts";

/** v2.32.0 第四个标签「单据」：面单、订单截图、其他（整单的）；v3.10.0 第五个「发票」，也是整单的。 */
type Tab = (typeof IMAGE_KINDS)[number]["id"] | "docs" | "invoice";
const TABS: { id: Tab; label: string }[] = [...IMAGE_KINDS, { id: "docs", label: "单据" }, INVOICE_KIND];
const EMPTY_TEXT: Partial<Record<Tab, string>> = {
  product: "还没有商品图。",
  docs: "还没有面单、订单截图这类单据图。",
  invoice: "这一单还没有发票，PDF 和图片都能放。",
};

function shortTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d
    .toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .replace(/\//g, "-");
}

const IMAGES_OPEN_KEY = "wuliu-detail-images-open-v1";
/** 缩略图条最多放几张 */
const STRIP_MAX = 6;

function readImagesOpen(): boolean {
  try {
    return window.localStorage.getItem(IMAGES_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 运单详情 ·「图片和发票」（v2.13.0 起叫「商品图片」）：商品图（整单）、入库实拍 / 签收照片（这个包裹）、
 * 单据、发票（整单，v3.10.0）。点缩略图看大图，PDF 是一张文件卡、点开在新标签看；最后一格是添加。
 * 把 PDF 拖进来或粘贴，添加窗口直接选好「发票」。只对服务端的单显示。
 */
export function ProductImagesCard({ shipment }: { shipment: Shipment }) {
  const orderId = shipment.serverOrderId!;
  const packageId = shipment.serverPackageId || null;
  const detail = useQuery({
    queryKey: ["order-detail", orderId],
    queryFn: () => fetchServerOrderDetail(orderId),
    staleTime: 15_000,
  });
  const { images, loading, error, refresh, makeMain, setKind, remove } = useOrderImages(orderId);
  /** 人点过的那一栏；没点过时，商品图是空的就直接打开有图的 */
  const [picked, setPicked] = useState<Tab | null>(null);
  // v2.15.0：在页面上直接粘贴 / 拖进来的图片，带进添加对话框。
  const [adding, setAdding] = useState<false | { got?: ClipboardImages; source?: "paste" | "upload" }>(false);
  const [dropOver, setDropOver] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  // 关闭回调要稳定：大图 / 对话框的键盘监听按它重新绑定。
  const closeViewer = useCallback(() => setViewing(null), []);
  const closeAdding = useCallback(() => setAdding(false), []);
  const addRef = useRef<HTMLButtonElement>(null);
  // v2.40.0 优先跟进：默认收成一条缩略图，首屏留给时间线；展开 / 收起记在本机。
  const [expanded, setExpanded] = useState(readImagesOpen);
  function toggleExpanded() {
    const next = !expanded;
    setExpanded(next);
    try {
      window.localStorage.setItem(IMAGES_OPEN_KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }

  // 整页 Ctrl+V：焦点不在输入框、没开别的对话框时，剪贴板里有图片 / 图片链接就打开添加对话框。
  useEffect(() => {
    if (adding || viewing) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isEditableTarget(e.target) || dialogOpen()) return;
      const got = extractImages(e.clipboardData, { pdf: true });
      if (!got.files.length && !got.urls.length) return;
      e.preventDefault();
      setAdding({ got, source: "paste" });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [adding, viewing]);

  function onDragOver(e: DragEvent) {
    const types = [...e.dataTransfer.types];
    if (!types.includes("Files") && !types.includes("text/uri-list") && !types.includes("text/html")) return;
    e.preventDefault();
    setDropOver(true);
  }
  function onDrop(e: DragEvent) {
    setDropOver(false);
    // 不收的文件也要拦下：不拦的话浏览器会离开看板去打开它。
    e.preventDefault();
    const got = extractImages(e.dataTransfer, { pdf: true });
    if (!got.files.length && !got.urls.length) return;
    setAdding({ got, source: "upload" });
  }

  const order = detail.data;
  const items = useMemo(() => ((order?.items || []) as { id: string; name: string; cancelled?: boolean }[]).filter((i) => !i.cancelled).map((i) => ({ id: i.id, name: i.name })), [order]);
  const itemName = useMemo(() => new Map(items.map((i) => [i.id, i.name])), [items]);
  const pkgs = useMemo(() => (order?.packages || []).map((p) => ({ id: p.id, trackingNo: p.trackingNo })), [order]);

  const byTab = useMemo(
    () => ({
      product: imagesFor(images, { kind: "product" }),
      inbound: packageId ? imagesFor(images, { kind: "inbound", packageId }) : [],
      delivery: packageId ? imagesFor(images, { kind: "delivery", packageId }) : [],
      docs: images
        .filter((i) => isDocKind(i.kind))
        .sort((a, b) => DOC_KINDS.findIndex((d) => d.id === a.kind) - DOC_KINDS.findIndex((d) => d.id === b.kind) || a.createdAt.localeCompare(b.createdAt)),
      invoice: imagesFor(images, { kind: "invoice" }),
    }),
    [images, packageId],
  );
  const tab: Tab = picked ?? (byTab.product.length ? "product" : (TABS.find((k) => byTab[k.id].length)?.id ?? "product"));
  const shown = byTab[tab];

  const caption = (img: OrderImage) =>
    img.kind === "product"
      ? (img.orderItemId && items.length > 1 ? itemName.get(img.orderItemId) : null) || shipment.item || "商品图"
      : takesPdf(img.kind)
        ? `${kindLabel(img.kind)} · ${shortTime(img.createdAt)}`
        : `${shipment.trackingNo || "包裹"} · ${shortTime(img.createdAt)}`;

  const strip = [...byTab.product, ...byTab.inbound, ...byTab.delivery, ...byTab.docs, ...byTab.invoice];
  /** 删掉一个 PDF：键盘删的，焦点挪到添加的格子上，不掉到页面开头。 */
  async function removePdf(img: OrderImage) {
    await remove(img);
    addRef.current?.focus();
  }
  const dialogs = (
    <>
      {adding ? (
        <AddImagesDialog
          title={shipment.item || "这一单"}
          orderId={orderId}
          orderNo={order?.orderNo}
          items={items}
          packages={packageId ? pkgs.filter((p) => p.id === packageId).concat(pkgs.filter((p) => p.id !== packageId)) : pkgs}
          initial={{ kind: kindToAdd(expanded && !adding.source ? tab : (picked ?? "product"), adding.got?.files ?? [], Boolean(packageId)), packageId, orderItemId: shipment.packed?.itemIds[0] }}
          initialFiles={adding.got?.files}
          initialUrls={adding.got?.urls}
          initialSource={adding.source}
          existing={images}
          onClose={closeAdding}
          onAdded={refresh}
        />
      ) : null}
      {viewing ? (
        <ImageLightbox
          images={expanded ? shown : strip}
          startId={viewing}
          caption={caption}
          onClose={closeViewer}
          onSetMain={makeMain}
          onSetKind={async (img, kind) => {
            await setKind(img, kind);
            const to: Tab = isDocKind(kind) ? "docs" : kind;
            if (!expanded || to === tab) return;
            // 换到别的栏了：跟着过去，不然像是不见了
            setPicked(to);
            closeViewer();
          }}
          onDelete={remove}
        />
      ) : null}
    </>
  );

  if (!expanded) {
    return (
      <section
        className="detail-images detail-images-strip"
        aria-labelledby="detail-img-h"
        data-over={dropOver || undefined}
        onDragOver={onDragOver}
        onDragLeave={() => setDropOver(false)}
        onDrop={onDrop}
      >
        <ul className="detail-images-strip-thumbs" aria-label="图片缩略图">
          {strip.slice(0, STRIP_MAX).map((img) => (
            <li key={img.id}>
              <button type="button" className="detail-images-strip-thumb" onClick={() => setViewing(img.id)} title={isPdf(img) ? `${caption(img)} · ${pdfName(img)}` : caption(img)}>
                {isPdf(img) ? <PdfIcon /> : <img src={imageUrl(img.id, "thumb")} alt={caption(img)} loading="lazy" />}
              </button>
            </li>
          ))}
          {strip.length > STRIP_MAX ? <li className="detail-images-strip-more">+{strip.length - STRIP_MAX}</li> : null}
          {!strip.length ? (
            <li className="detail-images-strip-empty" aria-hidden="true">
              ▣
            </li>
          ) : null}
        </ul>
        <div className="detail-images-strip-copy">
          <h3 id="detail-img-h" className="tabular-nums">
            商品图 {byTab.product.length} · 入库实拍 {byTab.inbound.length} · 签收照片 {byTab.delivery.length}
            {byTab.docs.length ? ` · 单据 ${byTab.docs.length}` : ""} · 发票 {byTab.invoice.length}
          </h3>
          <p>
            {order?.orderNo ? (
              <>
                订单 <code>{order.orderNo}</code>
                {" · "}
              </>
            ) : null}
            图片、PDF 发票可直接 <kbd>Ctrl</kbd>+<kbd>V</kbd> 粘贴或拖进来
          </p>
        </div>
        <div className="detail-images-strip-actions">
          <button type="button" className="btn-ghost btn-sm" disabled={detail.isLoading} onClick={() => setAdding({})}>
            ＋ 添加图片
          </button>
          <button type="button" className="btn-secondary btn-sm" aria-expanded={false} onClick={toggleExpanded}>
            展开图片 ⌄
          </button>
        </div>
        {error ? <p className="form-msg form-msg-error">{error.message}</p> : null}
        {dialogs}
      </section>
    );
  }

  return (
    <section
      className="detail-images"
      aria-labelledby="detail-img-h"
      data-over={dropOver || undefined}
      onDragOver={onDragOver}
      onDragLeave={() => setDropOver(false)}
      onDrop={onDrop}
    >
      <header className="detail-images-head">
        <h3 id="detail-img-h">
          图片和发票
          {order?.orderNo ? (
            <small>
              来自订单 <code>{order.orderNo}</code>
            </small>
          ) : null}
        </h3>
        <button type="button" className="btn-ghost btn-sm detail-images-collapse" aria-expanded={true} onClick={toggleExpanded}>
          收起图片 ⌃
        </button>
        <div className="detail-images-tabs" role="tablist" aria-label="图片类别">
          {TABS.map((k) => (
            <button
              key={k.id}
              type="button"
              role="tab"
              aria-selected={tab === k.id}
              onClick={() => setPicked(k.id)}
            >
              {k.label} <span className="tabular-nums">{byTab[k.id].length}</span>
            </button>
          ))}
        </div>
      </header>

      {error ? <p className="form-msg form-msg-error">{error.message}</p> : null}
      <ul className="detail-images-grid" role="tabpanel" aria-label={TABS.find((k) => k.id === tab)?.label}>
        {shown.map((img) =>
          isPdf(img) ? (
            <li key={img.id} className="detail-images-pdf">
              <PdfCard img={img} note={isDocKind(img.kind) ? caption(img) : shortTime(img.createdAt)} onDelete={removePdf} />
            </li>
          ) : (
            <li key={img.id}>
              <button type="button" className="detail-images-thumb" onClick={() => setViewing(img.id)} title="查看大图">
                <img src={imageUrl(img.id)} alt={caption(img)} loading="lazy" />
                {img.isMain ? <span className="img-main-badge">主图</span> : null}
              </button>
              <span className="detail-images-cap">
                {img.kind === "product" || isDocKind(img.kind) ? caption(img) : shortTime(img.createdAt)}
              </span>
            </li>
          ),
        )}
        <li>
          <button
            ref={addRef}
            type="button"
            className="detail-images-add"
            disabled={detail.isLoading || ((tab === "inbound" || tab === "delivery") && !packageId)}
            onClick={() => setAdding({})}
          >
            <span aria-hidden="true">＋</span>
            {tab === "invoice" ? "添加发票" : "添加图片"}
          </button>
        </li>
      </ul>
      {!loading && !shown.length ? (
        <p className="detail-images-empty">
          {EMPTY_TEXT[tab] ?? `这个包裹还没有${TABS.find((k) => k.id === tab)?.label}。`}
          可以拖进来、点选，或在这一页直接粘贴。
        </p>
      ) : null}
      <p className="detail-images-hint">
        在这一页直接按 <kbd>Ctrl</kbd>+<kbd>V</kbd> 粘贴截图、复制的图片、PDF 发票或图片链接，也可以把文件拖到这里。
      </p>

      {dialogs}
    </section>
  );
}
