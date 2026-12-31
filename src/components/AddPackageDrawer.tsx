import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { extractImages, fileHash, isEditableTarget } from "../lib/clipboardImages.ts";
import { imageUrl, prepareImage, uploadImage } from "../lib/imagesApi.ts";
import { addImages, canAddGoods, goodsTyped, newGoods, readGoods, rejectedText, type PackageGoods } from "../lib/packageGoods.ts";
import {
  PRODUCT_REUSE_KEY,
  fetchProductReuse,
  productMeta,
  removePreset,
  type ReuseProduct,
} from "../lib/productReuse.ts";
import { platformKey } from "../../shared/domain/names.ts";
import { addPackage, FORWARDER_TABS, PURCHASE_SOURCES, type ForwarderId } from "../lib/forwardingApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { guessCarrier, normalizeTrackingNo } from "../lib/tracking.ts";
import { MAX_PACKAGE_GOODS } from "../../shared/domain/parcels.ts";
import { chipOf, reusedPlace, warehouseChips, withDefault, type Place } from "../lib/warehousePick.ts";
import { WAREHOUSES_KEY, fetchWarehouses } from "../lib/warehousesApi.ts";
import { PackageGoodsRow } from "./PackageGoodsRow.tsx";

const MAX_MATCHES = 6;

/** 复用填进来之前的采购来源、转运仓库，撤销时放回去；没有的就是自己填的 */
type Reused = { platform?: string; place?: Place };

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
 * 商品名输入时从历史商品里选（↑↓ + Enter）；只填商品图、名称、采购来源、转运仓库，
 * 填进去的字段旁显示「已复用 · 撤销」；底部勾「保存为常用商品」。
 * v3.13.0 直接点登记过的转运仓库（转运商跟着它走）；商品能加好几样，每样能放几张图。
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
  /** v2.65.0「＋ 新建自定义仓库」（会离开抽屉，去转运仓库页新建） */
  onNewWarehouse?: () => void;
  /** 当前页签的转运商（「全部」时不预选）；它登记过仓库就先选上第一个 */
  defaultForwarder: ForwarderId | null;
  onClose: () => void;
  /** 加好了：带上新包裹的 pageId，页面去刷新 */
  onAdded: (message: string) => void;
  onOpenExisting: (pageId: string) => void;
  onOpenTools: () => void;
}) {
  const [trackingNo, setTrackingNo] = useState("");
  const [platform, setPlatform] = useState("");
  // v2.18.0 转运仓库：登记过、在用的一个一格，没登记的转运商留着名字
  const whs = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, staleTime: 60_000 });
  const chips = useMemo(() => warehouseChips(whs.data), [whs.data]);
  const [picked, setPicked] = useState<Place>({ forwarder: defaultForwarder, warehouse: "", byHand: false });
  const place = withDefault(picked, chips);
  const chip = chipOf(chips, place);
  // 「其他」里还能说是哪家的：只列自己没有单独一格的转运商
  const others = FORWARDER_TABS.filter((f) => f.id !== "other" && !chips.some((c) => !c.code && c.forwarder === f.id));
  const [orderQuery, setOrderQuery] = useState("");
  const [order, setOrder] = useState<ApiOrder | null>(null);
  const [goods, setGoods] = useState<PackageGoods[]>(() => [newGoods()]);
  /** 光标最后在哪一样：粘贴的图、点的常用商品放进它 */
  const [aim, setAim] = useState("");
  const aimed = goods.find((g) => g.key === aim) ?? goods.at(-1)!;
  const [error, setError] = useState("");
  const [exists, setExists] = useState<{ pageId: string; label: string } | null>(null);
  const [saving, setSaving] = useState<string>("");
  const trackRef = useRef<HTMLInputElement>(null);
  // v2.28.0 复用商品信息
  const qc = useQueryClient();
  const reuseQ = useQuery({ queryKey: PRODUCT_REUSE_KEY, queryFn: fetchProductReuse, staleTime: 30_000 });
  const [reused, setReused] = useState<Reused>({});
  /** 哪一样的历史商品列表开着 */
  const [suggestFor, setSuggestFor] = useState<string | null>(null);
  /** null = 没动过：只有一样时默认勾上，几样的要自己勾（会把旧的常用商品挤掉） */
  const [keepPreset, setKeepPreset] = useState<boolean | null>(null);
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
      if (suggestFor) {
        setSuggestFor(null);
        return;
      }
      if (!saving) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [saving, onClose, suggestFor]);
  // 加了一样以后光标放到新的那一行
  const focusLast = useRef(false);
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    document.getElementById(`ap-name-${goods.length - 1}`)?.focus();
  }, [goods.length]);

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
  const platformOptions = platform && !PURCHASE_SOURCES.includes(platform) ? [...PURCHASE_SOURCES, platform] : PURCHASE_SOURCES;

  const patchGoods = (key: string, patch: Partial<PackageGoods>) => {
    setGoods((prev) => prev.map((g) => (g.key === key ? { ...g, ...patch } : g)));
    setError("");
  };

  /**
   * 填入一条历史 / 常用商品，记下原来的值好撤销。没说填进哪一样的：光标那一样还空着就填它，
   * 不然填第一个空着的，都填过了就换掉光标那一样。这一条没有的字段：如果是上一次复用填的，
   * 退回复用前的值（不把上一个商品的图、仓库留给这个商品）；自己填的不动。
   */
  function applyProduct(p: ReuseProduct, into?: string) {
    const g = goods.find((x) => x.key === into) ?? (goodsTyped(aimed) ? goods.find((x) => !goodsTyped(x)) : null) ?? aimed;
    const was: PackageGoods["was"] = { name: "name" in g.was ? g.was.name : g.name };
    const patch: Partial<PackageGoods> = { name: p.name, was };
    if (!g.images.length) {
      if (p.imageId) {
        was.image = "image" in g.was ? g.was.image : g.reuseImage;
        patch.reuseImage = p.imageId;
      } else if ("image" in g.was) patch.reuseImage = g.was.image ?? null;
    }
    patchGoods(g.key, patch);
    setAim(g.key);
    setSuggestFor(null);
    // 采购来源、转运仓库整个包裹只有一份：别的样已经填着东西时，只补还空着的
    const alone = !goods.some((x) => x.key !== g.key && goodsTyped(x));
    const marks: Reused = alone ? {} : { ...reused };
    // 历史里存的是 Amazon.co.jp 这种，选项写的是「日本亚马逊」：是同一个就选那一项
    const from = PURCHASE_SOURCES.find((x) => platformKey(x) === platformKey(p.platform)) ?? p.platform;
    if (from && (alone || !platform)) {
      marks.platform = reused.platform ?? platform;
      setPlatform(from);
    } else if (alone && reused.platform !== undefined) setPlatform(reused.platform);
    if (p.warehouse && (alone || !place.forwarder)) {
      marks.place = reused.place ?? picked;
      setPicked(reusedPlace(chips, { forwarder: p.forwarder, warehouse: p.warehouse }, place));
    } else if (alone && reused.place) setPicked(reused.place);
    setReused(marks);
  }

  const dropMark = (field: keyof Reused) => setReused((r) => ({ ...r, [field]: undefined }));

  const reusedTag = (field: keyof Reused) =>
    reused[field] !== undefined ? (
      <span className="ap-reused">
        已复用 ·{" "}
        <button
          type="button"
          aria-label={`撤销复用的${field === "place" ? "转运仓库" : "采购来源"}`}
          onClick={() => {
            if (field === "place") setPicked(reused.place!);
            else setPlatform(reused.platform!);
            dropMark(field);
          }}
        >
          撤销
        </button>
      </span>
    ) : null;

  const choose = (next: Place) => {
    setPicked(next);
    dropMark("place");
  };

  async function dropPreset(id: string) {
    try {
      await removePreset(id);
      await qc.invalidateQueries({ queryKey: PRODUCT_REUSE_KEY });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function takeFiles(key: string, files: File[]) {
    if (!files.length) return setError("放进来的不是图片文件");
    const hashes = await Promise.all(files.map((f) => fileHash(f).catch(() => `${f.name}:${f.size}:${Math.random()}`)));
    const now = goodsRef.current.find((g) => g.key === key);
    if (!now) return;
    const r = addImages(now, files, hashes);
    patchGoods(key, { images: r.goods.images });
    setError(rejectedText(r.rejected));
  }

  // v2.48.0 抽屉开着时 Ctrl+V：剪贴板里有图片就加给光标所在的那一样；粘贴文字照常进输入框。
  const goodsRef = useRef(goods);
  const pasteRef = useRef<(files: File[]) => void>(() => undefined);
  useEffect(() => {
    goodsRef.current = goods;
    pasteRef.current = (files) => void takeFiles(aimed.key, files);
  });
  const canPaste = !order && !saving;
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
      pasteRef.current(got.files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [canPaste]);

  const named = goods.filter((g) => g.name.trim()).length;
  const keep = keepPreset ?? named <= 1;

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
    const list = order ? { items: [], photos: [] } : readGoods(goods);
    if ("error" in list) {
      setError(list.error);
      document.getElementById(`ap-name-${goods.findIndex((g) => g.key === list.key)}`)?.focus();
      return;
    }
    const forwarder: ForwarderId | null = place.forwarder === "unknown" ? null : place.forwarder;
    setSaving("正在添加…");
    try {
      const r = await addPackage({
        trackingNo: normalized,
        forwarder,
        warehouse: forwarder ? place.warehouse.trim() || undefined : undefined,
        items: list.items.length ? list.items : undefined,
        platform: order ? undefined : platform || undefined,
        orderId: order?.id,
        savePreset: keep && list.items.length ? true : undefined,
      });
      if (!r.ok) {
        if (r.code === "exists" && r.packageId) {
          setExists({ pageId: r.orderId ? `server-${r.orderId}-${r.packageId}` : "", label: "查看已有包裹" });
        } else if (r.packageId && r.orderId) {
          // 那一单有几个包裹在等单号，分不清是哪个：要打开它自己填
          setExists({ pageId: `server-${r.orderId}-${r.packageId}`, label: "打开这一单" });
        }
        setError(r.message);
        return;
      }
      const failed: string[] = [];
      for (const [i, ph] of list.photos.entries()) {
        setSaving(list.photos.length > 1 ? `正在上传商品图 ${i + 1} / ${list.photos.length}…` : "正在上传商品图…");
        try {
          const prepared = await prepareImage(ph.image.file);
          await uploadImage({
            orderId: r.orderId,
            orderItemId: ph.item == null ? null : (r.orderItemIds[ph.item] ?? null),
            kind: "product",
            fileName: ph.image.file.name,
            isMain: ph.first,
            source: "upload",
            ...prepared,
          });
        } catch (err) {
          failed.push(`「${ph.image.file.name}」（${(err as Error).message}）`);
        }
      }
      const note = failed.length ? `；${failed.length} 张商品图没传上去：${failed.join("、")}，可以到运单详情里再加` : "";
      // 「复制上一单」和历史商品也多了这几样，不只是常用商品
      void qc.invalidateQueries({ queryKey: PRODUCT_REUSE_KEY });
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
                转运仓库
              </span>
              {reusedTag("place") ?? <span className="ap-hint">不确定时可先选「暂不确定」</span>}
            </div>
            <div className="ap-chips" role="radiogroup" aria-labelledby="ap-fwd">
              {[...chips, { key: "unknown", forwarder: "unknown" as const, code: "", name: "暂不确定", from: "" }].map((c) => {
                const on = c.key === "unknown" ? place.forwarder === "unknown" : chip?.key === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className="ap-chip"
                    data-on={on || undefined}
                    title={c.code ? `${c.name}（${c.code}）` : undefined}
                    onClick={() => (on ? undefined : choose({ forwarder: c.forwarder, warehouse: c.code, byHand: !c.code }))}
                  >
                    {c.name}
                    {c.from ? <small>{c.from}</small> : null}
                  </button>
                );
              })}
            </div>
            {chip && !chip.code ? (
              <div className="ap-grid">
                <label className="ap-field">
                  <span>仓库名（选填，还没登记的在这里写）</span>
                  <input
                    className="ap-input"
                    value={place.warehouse}
                    maxLength={80}
                    placeholder="如：日本仓、英国仓"
                    onChange={(e) => choose({ forwarder: place.forwarder, warehouse: e.target.value, byHand: true })}
                  />
                </label>
                {chip.key === "other" && others.length ? (
                  <label className="ap-field">
                    <span>哪家的</span>
                    <select className="ap-input" value={place.forwarder ?? "other"} onChange={(e) => choose({ forwarder: e.target.value as ForwarderId, warehouse: place.warehouse, byHand: true })}>
                      <option value="other">别家 / 说不清</option>
                      {others.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            ) : null}
            {onNewWarehouse ? (
              <span className="ap-wh-foot">
                <small>{whs.isError ? "没读到登记过的仓库，先按转运商选" : ""}</small>
                <button type="button" className="fwd-link" title="会离开这里去转运仓库页新建，这里填的不保留" onClick={onNewWarehouse}>
                  ＋ 新建自定义仓库
                </button>
              </span>
            ) : null}
          </section>

          <section className="ap-section ap-sep">
            <div className="ap-row">
              <h3 className="ap-h3">补充信息（选填）</h3>
              {last && !order ? (
                <button type="button" className="ap-copy-last" onClick={() => applyProduct(last)} title="复用上一单的商品图、名称、采购来源、转运仓库">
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

            <div className="ap-goods" role="group" aria-label="商品">
              {(order ? goods.slice(0, 1) : goods).map((g, n) => (
                <PackageGoodsRow
                  key={g.key}
                  goods={g}
                  n={n}
                  many={!order && goods.length > 1}
                  locked={Boolean(order)}
                  aimed={g.key === aimed.key}
                  history={history}
                  suggestOpen={suggestFor === g.key}
                  forwarderName={forwarderName}
                  onSuggest={(open) => setSuggestFor((cur) => (open ? g.key : cur === g.key ? null : cur))}
                  onAim={() => setAim(g.key)}
                  onChange={(patch) => patchGoods(g.key, patch)}
                  onFiles={(files) => void takeFiles(g.key, files)}
                  onApply={(p) => applyProduct(p, g.key)}
                  onUndo={(field) => {
                    const { [field]: before, ...was } = g.was;
                    patchGoods(g.key, field === "name" ? { name: before ?? "", was } : { reuseImage: before ?? null, was });
                  }}
                  onRemove={() => setGoods((prev) => prev.filter((x) => x.key !== g.key))}
                />
              ))}
              {order ? null : canAddGoods(goods) ? (
                <button
                  type="button"
                  className="btn-secondary btn-sm ap-goods-add"
                  onClick={() => {
                    const g = newGoods();
                    focusLast.current = true;
                    setGoods((prev) => [...prev, g]);
                    setAim(g.key);
                  }}
                >
                  ＋ 再加一样商品
                </button>
              ) : (
                <span className="ap-hint">一次最多填 {MAX_PACKAGE_GOODS} 样</span>
              )}
            </div>

            <div className="ap-grid">
              <label className="ap-field ap-span">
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
            <p className="form-msg form-msg-error ap-error sell-error which-box" role="alert">
              {error}
              {exists?.pageId ? (
                <button type="button" className="od-link" onClick={() => onOpenExisting(exists.pageId)}>
                  {exists.label}
                </button>
              ) : null}
            </p>
          ) : null}
          {!order ? (
            <label className="ap-keep">
              <input type="checkbox" checked={keep} onChange={(e) => setKeepPreset(e.target.checked)} />
              <b>保存为常用商品</b>
              <span>{named > 1 ? `${named} 样都会存；常用商品最多 ${reuseQ.data?.max ?? 8} 个，旧的会被挤掉` : named ? "下次可一键复用" : "填了商品名称才会保存"}</span>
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
