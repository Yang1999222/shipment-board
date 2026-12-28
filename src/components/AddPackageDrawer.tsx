import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { extractImages, isEditableTarget } from "../lib/clipboardImages.ts";
import { ACCEPT_ATTR, checkFile, imageUrl, prepareImage, uploadImage } from "../lib/imagesApi.ts";
import {
  PRODUCT_REUSE_KEY,
  fetchProductReuse,
  markName,
  matchProducts,
  productMeta,
  removePreset,
  type ReuseProduct,
} from "../lib/productReuse.ts";
import { platformKey } from "../../shared/domain/names.ts";
import { addPackage, FORWARDER_TABS, PURCHASE_SOURCES, type ForwarderId } from "../lib/forwardingApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { guessCarrier, normalizeTrackingNo } from "../lib/tracking.ts";
import { WAREHOUSES_KEY, fetchWarehouses } from "../lib/warehousesApi.ts";

type Pick = ForwarderId | "unknown";

const MAX_MATCHES = 6;

type ReuseField = "name" | "platform" | "warehouse" | "image";

const forwarderName = (id: string) => (id === "other" ? "其他" : FORWARDER_TABS.find((f) => f.id === id)?.name || id);

function orderLabel(o: ApiOrder): string {
  const name = o.items?.[0]?.name || o.notes || "（没有商品名）";
  const more = (o.items?.length || 0) > 1 ? ` 等 ${o.items!.length} 件` : "";
  return `${o.orderNo || o.platform} · ${name}${more}`;
}

/**
 * 我的转运 · 添加包裹（v2.16.0，Stitch「我的转运 · 添加包裹」）：右侧抽屉，只有物流单号必填。
 * 单号已在追踪时不新建，提示并可直接打开那票包裹。
 * v2.28.0 复用商品信息（Stitch「添加包裹 · 复用商品信息」）：复制上一单、常用商品、
 * 商品名输入时从历史商品里选（↑↓ + Enter）；只填商品图、名称、采购来源、仓库，
 * 填进去的字段旁显示「已复用 · 撤销」；底部勾「保存为常用商品」。
 */
export function AddPackageDrawer({
  orders,
  defaultForwarder,
  onClose,
  onAdded,
  onOpenExisting,
  onOpenTools,
  onNewWarehouse,
}: {
  orders: ApiOrder[];
  /** v2.65.0 仓库下拉末尾「＋ 新建自定义仓库」（会离开抽屉，去转运仓库页新建） */
  onNewWarehouse?: () => void;
  /** 当前页签的转运商（「全部」时不预选） */
  defaultForwarder: ForwarderId | null;
  onClose: () => void;
  /** 加好了：带上新包裹的 pageId，页面去刷新 */
  onAdded: (message: string) => void;
  onOpenExisting: (pageId: string) => void;
  onOpenTools: () => void;
}) {
  const [trackingNo, setTrackingNo] = useState("");
  const [forwarder, setForwarder] = useState<Pick | null>(defaultForwarder);
  const [productName, setProductName] = useState("");
  const [platform, setPlatform] = useState("");
  const [warehouse, setWarehouse] = useState("");
  // v2.18.0 转运仓库：仓库框里可以直接选（这家的服务商仓 + 自定义仓，只列启用的）。
  const whs = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, staleTime: 60_000 });
  const whOptions = useMemo(
    () => (whs.data || []).filter((w) => w.active && (!w.forwarder || w.forwarder === forwarder)),
    [whs.data, forwarder],
  );
  // v2.65.0 选了转运商就预选这家的默认仓（第一个启用的服务商仓）。
  // 只在仓库框空着、或者还是上次自动填的值时改，自己填的、复用来的不动。
  const autoWh = useRef("");
  // 只用来显示「已按转运商预选」
  const [autoShown, setAutoShown] = useState("");
  // 从别的页面回来时会再跑一次（v3.4.0）：转运商和仓库都没变就不动，免得把用户特意清空的又填上。
  const filledFor = useRef<typeof whOptions | null>(null);
  useEffect(() => {
    if (!whs.data || filledFor.current === whOptions) return;
    filledFor.current = whOptions;
    const def = forwarder && forwarder !== "unknown" ? whOptions.find((w) => w.forwarder === forwarder)?.code || "" : "";
    setWarehouse((cur) => {
      if (cur.trim() && cur !== autoWh.current) return cur;
      autoWh.current = def;
      return def;
    });
    setAutoShown(autoWh.current);
  }, [forwarder, whs.data, whOptions]);
  const whPicked = whOptions.find((w) => w.code === warehouse.trim());
  const [orderQuery, setOrderQuery] = useState("");
  const [order, setOrder] = useState<ApiOrder | null>(null);
  const [image, setImage] = useState<{ file: File; preview: string } | null>(null);
  const [error, setError] = useState("");
  const [exists, setExists] = useState<{ pageId: string } | null>(null);
  const [saving, setSaving] = useState<string>("");
  const trackRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // v2.28.0 复用商品信息
  const qc = useQueryClient();
  const reuseQ = useQuery({ queryKey: PRODUCT_REUSE_KEY, queryFn: fetchProductReuse, staleTime: 30_000 });
  const [reuseImage, setReuseImage] = useState<string | null>(null);
  const [reused, setReused] = useState<Partial<Record<ReuseField, string | null>>>({});
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [keepPreset, setKeepPreset] = useState(true);
  const [managing, setManaging] = useState(false);

  // 打开时焦点放在单号；Esc 关闭（保存中不关）。
  const focused = useRef(false);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // 从别的页面回来（v3.4.0 页面留在后台）不把光标抢回单号
    if (!focused.current) trackRef.current?.focus();
    focused.current = true;
    return () => prev?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // 先收起历史商品列表，再按一次才关抽屉
      if (suggestOpen) {
        setSuggestOpen(false);
        return;
      }
      if (!saving) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [saving, onClose, suggestOpen]);
  // 离开这一页时回收预览地址；回来时（v3.4.0 页面留在后台）重新做一份
  const revoked = useRef("");
  useEffect(() => {
    if (!image) return;
    if (revoked.current === image.preview) {
      setImage({ file: image.file, preview: URL.createObjectURL(image.file) });
      return;
    }
    return () => {
      revoked.current = image.preview;
      URL.revokeObjectURL(image.preview);
    };
  }, [image]);

  const normalized = normalizeTrackingNo(trackingNo);
  const carrier = normalized ? guessCarrier(normalized) : null;

  const matches = useMemo(() => {
    const q = orderQuery.trim().toLowerCase();
    if (!q || order) return [];
    const out: ApiOrder[] = [];
    for (const o of orders) {
      const hay = `${o.orderNo || ""} ${o.platform} ${(o.items || []).map((i) => i.name).join(" ")} ${o.notes || ""}`.toLowerCase();
      if (hay.includes(q)) out.push(o);
      if (out.length >= MAX_MATCHES) break;
    }
    return out;
  }, [orders, orderQuery, order]);

  const history = useMemo(() => reuseQ.data?.history ?? [], [reuseQ.data]);
  const presets = reuseQ.data?.presets ?? [];
  const last = history[0] ?? null;
  const suggest = useMemo(() => matchProducts(history, productName), [history, productName]);
  const showSuggest = suggestOpen && !order && suggest.items.length > 0;
  const activeIdx = Math.min(active, Math.max(0, suggest.items.length - 1));
  const platformOptions = platform && !PURCHASE_SOURCES.includes(platform) ? [...PURCHASE_SOURCES, platform] : PURCHASE_SOURCES;

  /**
   * 填入一条历史 / 常用商品，记下原来的值好撤销。这一条没有的字段：如果是上一次复用填的，
   * 退回复用前的值（不把上一个商品的图、仓库留给这个商品）；自己填的不动。
   */
  function applyProduct(p: ReuseProduct) {
    const orig = <T,>(field: ReuseField, now: T) => (field in reused ? (reused[field] as T) : now);
    const marks: Partial<Record<ReuseField, string | null>> = { name: orig("name", productName) };
    setProductName(p.name);
    const fill = (field: "platform" | "warehouse", value: string | null, now: string, set: (v: string) => void) => {
      if (value) {
        marks[field] = orig(field, now);
        set(value);
      } else if (field in reused) set(reused[field] || "");
    };
    // 历史里存的是 Amazon.co.jp 这种，选项写的是「日本亚马逊」：是同一个就选那一项
    fill("platform", PURCHASE_SOURCES.find((x) => platformKey(x) === platformKey(p.platform)) ?? p.platform, platform, setPlatform);
    fill("warehouse", p.warehouse, warehouse, setWarehouse);
    if (!image) {
      if (p.imageId) {
        marks.image = orig("image", reuseImage);
        setReuseImage(p.imageId);
      } else if ("image" in reused) setReuseImage(reused.image ?? null);
    }
    setReused(marks);
    setSuggestOpen(false);
    setError("");
  }

  function undo(field: ReuseField) {
    const prev = reused[field] ?? null;
    if (field === "name") setProductName(prev || "");
    if (field === "platform") setPlatform(prev || "");
    if (field === "warehouse") setWarehouse(prev || "");
    if (field === "image") setReuseImage(prev);
    setReused((r) => {
      const next = { ...r };
      delete next[field];
      return next;
    });
  }

  const dropMark = (field: ReuseField) =>
    setReused((r) => {
      if (!(field in r)) return r;
      const next = { ...r };
      delete next[field];
      return next;
    });

  const reusedTag = (field: ReuseField) =>
    field in reused ? (
      <span className="ap-reused">
        已复用 ·{" "}
        <button type="button" onClick={() => undo(field)} aria-label={`撤销复用的${{ name: "商品名称", platform: "采购来源", warehouse: "仓库", image: "商品图" }[field]}`}>
          撤销
        </button>
      </span>
    ) : null;

  async function dropPreset(id: string) {
    try {
      await removePreset(id);
      await qc.invalidateQueries({ queryKey: PRODUCT_REUSE_KEY });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function pickImage(f: File | undefined) {
    if (!f) return;
    const bad = checkFile(f);
    if (bad) {
      setError(bad);
      return;
    }
    setError("");
    setImage({ file: f, preview: URL.createObjectURL(f) });
    setReuseImage(null);
    dropMark("image");
  }

  // v2.48.0 抽屉开着时 Ctrl+V：剪贴板里有图片就当商品图（已有的换掉）；粘贴文字照常进输入框。
  const pasteRef = useRef<(f: File) => void>(() => undefined);
  useEffect(() => {
    pasteRef.current = pickImage;
  });
  const canPaste = !order;
  useEffect(() => {
    if (!canPaste) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const got = extractImages(e.clipboardData);
      const text = e.clipboardData?.getData("text/plain") || "";
      if (!got.files.length) {
        if (got.urls.length && !text.trim()) setError("剪贴板里是网页图片的链接，不是图片本身：在图片上右键「复制图片」再粘贴，或者先存下来再点「商品图」选");
        return;
      }
      if (isEditableTarget(e.target) && text.trim()) return;
      e.preventDefault();
      pasteRef.current(got.files[0]!);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [canPaste]);

  const [dragOver, setDragOver] = useState(false);
  function onPhotoDrop(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (order) return;
    const f = extractImages(e.dataTransfer).files[0];
    if (f) pickImage(f);
    else setError("拖进来的不是图片文件");
  }
  const dropProps = {
    onDragOver: (e: DragEvent) => {
      if (order) return;
      e.preventDefault();
      setDragOver(true);
    },
    onDragLeave: () => setDragOver(false),
    onDrop: onPhotoDrop,
    "data-over": dragOver ? "true" : undefined,
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError("");
    setExists(null);
    if (!normalized) {
      setError("请填写物流单号");
      trackRef.current?.focus();
      return;
    }
    setSaving("正在添加…");
    try {
      const r = await addPackage({
        trackingNo: normalized,
        forwarder: forwarder && forwarder !== "unknown" ? forwarder : null,
        warehouse: forwarder && forwarder !== "unknown" ? warehouse.trim() || undefined : undefined,
        productName: order ? undefined : productName.trim() || undefined,
        platform: order ? undefined : platform || undefined,
        orderId: order?.id,
        reuseImageId: !order && !image && reuseImage ? reuseImage : undefined,
        savePreset: !order && keepPreset && productName.trim() ? true : undefined,
      });
      if (!r.ok) {
        if (r.code === "exists" && r.packageId) {
          setExists({ pageId: r.orderId ? `server-${r.orderId}-${r.packageId}` : "" });
        }
        setError(r.message);
        return;
      }
      let note = "";
      if (image && !r.linked) {
        setSaving("正在上传商品图…");
        try {
          const prepared = await prepareImage(image.file);
          await uploadImage({
            orderId: r.orderId,
            orderItemId: r.orderItemId,
            kind: "product",
            fileName: image.file.name,
            isMain: true,
            source: "upload",
            ...prepared,
          });
        } catch (err) {
          note = `；商品图没传上去（${(err as Error).message}），可以到运单详情里再加`;
        }
      }
      if (r.presetSaved) void qc.invalidateQueries({ queryKey: PRODUCT_REUSE_KEY });
      onAdded(
        r.filled
          ? `${normalized} 已填进订单 ${order ? orderLabel(order) : ""} 等单号的那个包裹，开始追踪。`
          : `已添加 ${normalized}${r.linked ? `，挂到订单 ${order ? orderLabel(order) : ""}` : ""}，开始追踪${r.presetSaved ? "，已存为常用商品" : ""}${note}。`,
      );
    } catch (err) {
      setError((err as Error).message || "没加上，请再试一次");
    } finally {
      setSaving("");
    }
  }

  return (
    <div className="od-layer" role="presentation">
      <button type="button" className="od-backdrop" aria-label="关闭添加包裹" tabIndex={-1} onClick={() => !saving && onClose()} />
      <form className="od-drawer ap-drawer" role="dialog" aria-modal="true" aria-labelledby="ap-title" onSubmit={(e) => void submit(e)}>
        <header className="od-head">
          <div className="od-head-line">
            <div>
              <h2 id="ap-title" className="ap-title">
                添加包裹
              </h2>
              <p className="ap-sub">只需填写物流单号即可开始追踪，其余信息可稍后补充</p>
            </div>
            <button type="button" className="od-close" aria-label="关闭" disabled={Boolean(saving)} onClick={onClose}>
              ×
            </button>
          </div>
        </header>

        <div className="od-body ap-body">
          <section className="ap-section">
            <div className="ap-row">
              <label htmlFor="ap-tracking" className="ap-label">
                物流单号 <span className="ap-req">*</span>
              </label>
              <span className="ap-badge">仅此项必填</span>
            </div>
            <input
              id="ap-tracking"
              ref={trackRef}
              className="ap-input ap-mono"
              value={trackingNo}
              autoComplete="off"
              spellCheck={false}
              placeholder="输入国际段或转运商物流单号（如 DEMO-INT-6083）"
              aria-invalid={Boolean(error && !normalized) || undefined}
              onChange={(e) => {
                setTrackingNo(e.target.value);
                setExists(null);
                setError("");
              }}
            />
            <p className="ap-hint">
              {carrier ? `看起来是 ${carrier.name} 的单号。` : ""}
              支持国际段、国内段或转运商单号；单号已在追踪时会提示并可直接查看。
            </p>
          </section>

          <section className="ap-section ap-sep">
            <div className="ap-row">
              <span className="ap-label" id="ap-fwd">
                转运商
              </span>
              <span className="ap-hint">不确定时可先选「暂不确定」</span>
            </div>
            <div className="ap-chips" role="radiogroup" aria-labelledby="ap-fwd">
              {[...FORWARDER_TABS.map((f) => ({ id: f.id as Pick, name: f.id === "other" ? "其他" : f.name })), { id: "unknown" as Pick, name: "暂不确定" }].map(
                (f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="radio"
                    aria-checked={forwarder === f.id}
                    className="ap-chip"
                    data-on={forwarder === f.id || undefined}
                    onClick={() => setForwarder(f.id)}
                  >
                    {f.name}
                  </button>
                ),
              )}
            </div>
          </section>

          <section className="ap-section ap-sep">
            <div className="ap-row">
              <h3 className="ap-h3">补充信息（选填）</h3>
              {last && !order ? (
                <button type="button" className="ap-copy-last" onClick={() => applyProduct(last)} title="复用上一单的商品图、名称、采购来源、仓库">
                  复制上一单
                  <small>
                    {last.name}
                    {last.forwarder ? ` · ${forwarderName(last.forwarder)}` : ""}
                  </small>
                </button>
              ) : (
                <span className="ap-hint">不填写也可直接保存追踪</span>
              )}
            </div>

            {!order && (presets.length || history.length) ? (
              <div className="ap-presets">
                <div className="ap-row">
                  <span className="ap-label ap-label-sm" id="ap-presets-label">
                    常用商品
                  </span>
                  {presets.length ? (
                    <button type="button" className="od-link ap-manage" aria-pressed={managing} onClick={() => setManaging((v) => !v)}>
                      {managing ? "完成" : "管理"}
                    </button>
                  ) : null}
                </div>
                {presets.length ? (
                  <div className="ap-preset-chips" role="group" aria-labelledby="ap-presets-label">
                    {presets.map((p) => (
                      <span key={p.id} className="ap-preset" data-managing={managing || undefined}>
                        <button
                          type="button"
                          className="ap-preset-pick"
                          disabled={managing}
                          title={productMeta(p, forwarderName) || p.name}
                          onClick={() => applyProduct(p)}
                        >
                          {p.imageId ? <img src={imageUrl(p.imageId, "thumb")} alt="" loading="lazy" /> : <span aria-hidden="true">▣</span>}
                          {p.name}
                        </button>
                        {managing ? (
                          <button type="button" className="ap-preset-x" aria-label={`从常用商品去掉 ${p.name}`} onClick={() => void dropPreset(p.id)}>
                            ×
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="ap-hint">还没有常用商品：添加时勾选底部「保存为常用商品」，下次点一下就能填好。</p>
                )}
              </div>
            ) : null}

            <div className="ap-name-row">
              {image ? (
                <span className="ap-photo ap-photo-set" title="再粘贴或拖进来一张可以换掉" {...dropProps}>
                  <img src={image.preview} alt="已选的商品图" />
                  <button type="button" aria-label="去掉商品图" onClick={() => setImage(null)}>
                    ×
                  </button>
                </span>
              ) : reuseImage && !order ? (
                <span className="ap-photo ap-photo-set" data-reused="true" title="粘贴或拖进来一张可以换掉" {...dropProps}>
                  <img src={imageUrl(reuseImage, "thumb")} alt="复用的商品图" />
                  <button type="button" aria-label="去掉复用的商品图" onClick={() => (setReuseImage(null), dropMark("image"))}>
                    ×
                  </button>
                  {"image" in reused ? <em>已复用</em> : null}
                </span>
              ) : (
                <button
                  type="button"
                  className="ap-photo"
                  disabled={Boolean(order)}
                  title={order ? "关联已有订单时沿用那一单的商品图" : "点一下选图，也可以直接 Ctrl+V 粘贴截图或把图片拖进来"}
                  aria-label={order ? "商品图（沿用已有订单的）" : "添加商品图：点选、Ctrl+V 粘贴或拖进来"}
                  onClick={() => fileRef.current?.click()}
                  {...dropProps}
                >
                  <span aria-hidden="true">＋</span>
                  商品图
                  {order ? null : <small className="ap-photo-hint">可粘贴</small>}
                </button>
              )}
              <input ref={fileRef} type="file" accept={ACCEPT_ATTR} hidden onChange={(e) => {
                pickImage(e.target.files?.[0]);
                e.target.value = "";
              }} />
              <div className="ap-field ap-grow ap-name-field">
                <span className="ap-field-head">
                  <label htmlFor="ap-name">商品名称（选填）</label>
                  {reusedTag("name")}
                </span>
                <input
                  id="ap-name"
                  className="ap-input"
                  value={order ? "" : productName}
                  disabled={Boolean(order)}
                  autoComplete="off"
                  role="combobox"
                  aria-expanded={showSuggest}
                  aria-controls="ap-suggest"
                  aria-autocomplete="list"
                  aria-activedescendant={showSuggest ? `ap-suggest-${activeIdx}` : undefined}
                  placeholder={order ? "沿用关联订单的商品" : history.length ? "输入商品名，可从历史商品复用" : "如：降噪耳机（可稍后补充）"}
                  onChange={(e) => {
                    setProductName(e.target.value);
                    dropMark("name");
                    // 有匹配才算打开（Esc 先收列表，没列表时直接关抽屉）
                    setSuggestOpen(matchProducts(history, e.target.value).items.length > 0);
                    setActive(0);
                  }}
                  onFocus={() => setSuggestOpen(suggest.items.length > 0)}
                  onBlur={() => setTimeout(() => setSuggestOpen(false), 150)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      if (!suggest.items.length) return;
                      e.preventDefault();
                      setSuggestOpen(true);
                      if (!showSuggest) return;
                      const n = suggest.items.length;
                      setActive((activeIdx + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                    } else if (e.key === "Enter" && showSuggest) {
                      e.preventDefault();
                      applyProduct(suggest.items[activeIdx]!);
                    }
                  }}
                />
                {showSuggest ? (
                  <div className="ap-suggest">
                    <div className="ap-suggest-head">
                      <span>从历史商品复用</span>
                      <span>{suggest.total} 条匹配</span>
                    </div>
                    <ul id="ap-suggest" role="listbox" aria-label="历史商品">
                      {suggest.items.map((p, i) => (
                        <li
                          key={p.key}
                          id={`ap-suggest-${i}`}
                          role="option"
                          aria-selected={i === activeIdx}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseEnter={() => setActive(i)}
                          onClick={() => applyProduct(p)}
                        >
                          <span className="ap-suggest-img">
                            {p.imageId ? <img src={imageUrl(p.imageId, "thumb")} alt="" loading="lazy" /> : <span aria-hidden="true">▣</span>}
                          </span>
                          <span className="ap-suggest-text">
                            <b>
                              {markName(p.name, productName).map((part, j) =>
                                part.hit ? <mark key={j}>{part.text}</mark> : <span key={j}>{part.text}</span>,
                              )}
                            </b>
                            <small>{productMeta(p, forwarderName)}</small>
                          </span>
                          {i === activeIdx ? <span className="ap-suggest-go">一键填入 ↵</span> : null}
                        </li>
                      ))}
                    </ul>
                    <div className="ap-suggest-foot">↑↓ 选择 · Enter 填入商品图、名称、采购来源、仓库 · 物流单号和转运商不会复用</div>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="ap-grid">
              <label className="ap-field">
                <span className="ap-field-head">
                  <span>采购来源（选填）</span>
                  {order ? null : reusedTag("platform")}
                </span>
                <select
                  className="ap-input"
                  value={order ? "" : platform}
                  disabled={Boolean(order)}
                  onChange={(e) => {
                    setPlatform(e.target.value);
                    dropMark("platform");
                  }}
                >
                  <option value="">{order ? "沿用关联订单" : "暂不指定"}</option>
                  {platformOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ap-field">
                <span className="ap-field-head">
                  <span>入库仓库（选填）</span>
                  {reusedTag("warehouse")}
                </span>
                <input
                  className="ap-input"
                  value={warehouse}
                  disabled={!forwarder || forwarder === "unknown"}
                  title={warehouse && (!forwarder || forwarder === "unknown") ? "选了转运商才会记仓库" : undefined}
                  placeholder={!forwarder || forwarder === "unknown" ? "先选转运商" : whOptions.length ? "选转运仓库，或填：日本仓、英国仓" : "如：日本仓、英国仓"}
                  onChange={(e) => {
                    setWarehouse(e.target.value);
                    dropMark("warehouse");
                  }}
                  list={whOptions.length ? "ap-warehouses" : undefined}
                />
                {whOptions.length ? (
                  <datalist id="ap-warehouses">
                    {whOptions.map((w) => (
                      <option key={w.id} value={w.code}>
                        {w.name}
                      </option>
                    ))}
                  </datalist>
                ) : null}
                <span className="ap-wh-foot">
                  {whPicked ? (
                    <small>
                      {whPicked.name}
                      {warehouse === autoShown ? " · 已按转运商预选" : ""}
                    </small>
                  ) : (
                    <small />
                  )}
                  {onNewWarehouse ? (
                    <button type="button" className="fwd-link" title="会离开这里去转运仓库页新建，这里填的不保留" onClick={onNewWarehouse}>
                      ＋ 新建自定义仓库
                    </button>
                  ) : null}
                </span>
              </label>
              <div className="ap-field ap-span">
                <label htmlFor="ap-order">关联已有订单（选填）</label>
                {order ? (
                  <span className="ap-picked">
                    <span>
                      {orderLabel(order)}
                      <small>（沿用这一单的商品图）</small>
                    </span>
                    <button type="button" className="od-link" onClick={() => setOrder(null)}>
                      改为独立追踪
                    </button>
                  </span>
                ) : (
                  <>
                    <input
                      id="ap-order"
                      className="ap-input"
                      value={orderQuery}
                      placeholder="暂不关联，独立追踪；输入订单号或商品名查找"
                      autoComplete="off"
                      onChange={(e) => setOrderQuery(e.target.value)}
                    />
                    {matches.length ? (
                      <ul className="ap-matches" aria-label="匹配的订单">
                        {matches.map((o) => (
                          <li key={o.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setOrder(o);
                                setOrderQuery("");
                              }}
                            >
                              {orderLabel(o)}
                              <small>{o.platform}</small>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : orderQuery.trim() ? (
                      <p className="ap-hint">没有找到匹配的订单。</p>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </section>

        </div>

        <footer className="od-foot ap-foot">
          {/* 放在按钮上面：表单长，写在末尾会被按钮栏挡住 */}
          {error ? (
            <p className="form-msg form-msg-error ap-error sell-error" role="alert">
              {error}
              {exists?.pageId ? (
                <button type="button" className="od-link" onClick={() => onOpenExisting(exists.pageId)}>
                  查看已有包裹
                </button>
              ) : null}
            </p>
          ) : null}
          {!order ? (
            <label className="ap-keep">
              <input type="checkbox" checked={keepPreset} onChange={(e) => setKeepPreset(e.target.checked)} />
              <b>保存为常用商品</b>
              <span>{productName.trim() ? "下次可一键复用" : "填了商品名称才会保存"}</span>
            </label>
          ) : null}
          <button type="button" className="od-link ap-foot-link" onClick={onOpenTools}>
            批量导入 / 邮件解析
          </button>
          <button type="button" className="btn-ghost" disabled={Boolean(saving)} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={Boolean(saving)}>
            {saving || "添加包裹"}
          </button>
        </footer>
      </form>
    </div>
  );
}
