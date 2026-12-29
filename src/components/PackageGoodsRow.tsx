import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { extractImages } from "../lib/clipboardImages.ts";
import { ACCEPT_ATTR, imageUrl, ORDER_MAX_IMAGES } from "../lib/imagesApi.ts";
import type { PackageGoods } from "../lib/packageGoods.ts";
import { markName, matchProducts, productMeta, type ReuseProduct } from "../lib/productReuse.ts";

/** 本机的图：离开页面就回收预览地址，回来时（v3.4.0 页面留在后台）重新做一份。 */
function LocalImage({ file, alt }: { file: File; alt: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 预览地址跟着这个文件走，只能在这里做
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? <img src={url} alt={alt} /> : null;
}

/**
 * 我的转运 · 添加包裹里的一样商品（v3.13.0）：几张图（第一张是主图）、名称、数量。
 * 名称输入时从历史商品里选（v2.28.0）；图能点选、拖进来，Ctrl+V 由抽屉收、放进光标所在的这一样。
 */
export function PackageGoodsRow({
  goods,
  n,
  many,
  locked,
  aimed,
  history,
  suggestOpen,
  forwarderName,
  onSuggest,
  onAim,
  onChange,
  onFiles,
  onApply,
  onUndo,
  onRemove,
}: {
  goods: PackageGoods;
  /** 第几样，从 0 数 */
  n: number;
  many: boolean;
  /** 关联了已有订单：沿用那一单的商品 */
  locked: boolean;
  /** 粘贴的图会放进这一样 */
  aimed: boolean;
  history: ReuseProduct[];
  suggestOpen: boolean;
  forwarderName: (id: string) => string;
  onSuggest: (open: boolean) => void;
  onAim: () => void;
  onChange: (patch: Partial<PackageGoods>) => void;
  onFiles: (files: File[]) => void;
  onApply: (p: ReuseProduct) => void;
  onUndo: (field: "name" | "image") => void;
  onRemove: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(0);
  const [over, setOver] = useState(false);
  const suggest = useMemo(() => matchProducts(history, goods.name), [history, goods.name]);
  const showSuggest = suggestOpen && !locked && suggest.items.length > 0;
  const activeIdx = Math.min(active, Math.max(0, suggest.items.length - 1));
  const nth = many ? ` ${n + 1}` : "";
  const id = `ap-name-${n}`;
  const list = `ap-suggest-${n}`;
  const count = goods.images.length + (goods.reuseImage ? 1 : 0);
  const without = (field: "name" | "image") => {
    const was = { ...goods.was };
    delete was[field];
    return was;
  };
  const dropImage = (key: string) => onChange({ images: goods.images.filter((x) => x.key !== key) });
  const toFront = (key: string) => onChange({ images: [...goods.images.filter((x) => x.key === key), ...goods.images.filter((x) => x.key !== key)] });

  return (
    <div
      className="ap-name-row ap-good"
      role="group"
      aria-label={many ? `第 ${n + 1} 样商品` : "商品"}
      data-many={many || undefined}
      data-aimed={(many && aimed) || undefined}
      onFocus={onAim}
      onPointerDown={onAim}
      onDragOver={(e: DragEvent) => {
        if (locked) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        setOver(false);
        if (!locked) onFiles(extractImages(e.dataTransfer).files);
      }}
    >
      <div className="ap-photos">
        {goods.reuseImage && !locked ? (
          <span className="ap-photo ap-photo-set">
            <img src={imageUrl(goods.reuseImage, "thumb")} alt="复用的商品图" />
            <button type="button" aria-label={`去掉第 ${n + 1} 样复用的商品图`} onClick={() => onChange({ reuseImage: null, was: without("image") })}>
              ×
            </button>
            {"image" in goods.was ? <em>已复用</em> : null}
          </span>
        ) : null}
        {locked
          ? null
          : goods.images.map((im, i) => (
              <span key={im.key} className="ap-photo ap-photo-set">
                <LocalImage file={im.file} alt={`第 ${n + 1} 样的第 ${i + 1} 张图`} />
                <button type="button" aria-label={`去掉第 ${n + 1} 样的第 ${i + 1} 张图`} onClick={() => dropImage(im.key)}>
                  ×
                </button>
                {goods.reuseImage || count < 2 ? null : i === 0 ? (
                  <em>主图</em>
                ) : (
                  <button type="button" className="ap-photo-main" aria-label={`把第 ${n + 1} 样的第 ${i + 1} 张图设为主图`} onClick={() => toFront(im.key)}>
                    设为主图
                  </button>
                )}
              </span>
            ))}
        {locked || count < ORDER_MAX_IMAGES ? (
          <button
            type="button"
            className="ap-photo"
            disabled={locked}
            data-over={over ? "true" : undefined}
            title={locked ? "关联已有订单时沿用那一单的商品图" : `点一下选图，可以一次选几张；也可以直接 Ctrl+V 粘贴截图，或把图片拖进来。每样最多 ${ORDER_MAX_IMAGES} 张`}
            aria-label={locked ? "商品图（沿用已有订单的）" : `添加商品图${nth}：点选、Ctrl+V 粘贴或拖进来，可以放几张`}
            onClick={() => fileRef.current?.click()}
          >
            <span aria-hidden="true">＋</span>
            {count ? "再加图" : "商品图"}
            {locked ? null : <small className="ap-photo-hint">{count ? `${count} / ${ORDER_MAX_IMAGES}` : "可放几张"}</small>}
          </button>
        ) : null}
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT_ATTR}
          multiple
          hidden
          onChange={(e) => {
            onFiles([...(e.target.files || [])]);
            e.target.value = "";
          }}
        />
      </div>
      <div className="ap-good-fields">
        <div className="ap-field ap-name-field">
          <span className="ap-field-head">
            <label htmlFor={id}>{many ? `第 ${n + 1} 样` : "商品名称（选填）"}</label>
            {"name" in goods.was && !locked ? (
              <span className="ap-reused">
                已复用 ·{" "}
                <button type="button" aria-label="撤销复用的商品名称" onClick={() => onUndo("name")}>
                  撤销
                </button>
              </span>
            ) : null}
          </span>
          <input
            id={id}
            className="ap-input"
            value={locked ? "" : goods.name}
            disabled={locked}
            autoComplete="off"
            role="combobox"
            aria-expanded={showSuggest}
            aria-controls={list}
            aria-autocomplete="list"
            aria-activedescendant={showSuggest ? `${list}-${activeIdx}` : undefined}
            placeholder={locked ? "沿用关联订单的商品" : history.length ? "输入商品名，可从历史商品复用" : "如：降噪耳机（可稍后补充）"}
            onChange={(e) => {
              onChange({ name: e.target.value, was: without("name") });
              // 有匹配才算打开（Esc 先收列表，没列表时直接关抽屉）
              onSuggest(matchProducts(history, e.target.value).items.length > 0);
              setActive(0);
            }}
            onFocus={() => onSuggest(suggest.items.length > 0)}
            onBlur={() => setTimeout(() => onSuggest(false), 150)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                if (!suggest.items.length) return;
                e.preventDefault();
                onSuggest(true);
                if (!showSuggest) return;
                const size = suggest.items.length;
                setActive((activeIdx + (e.key === "ArrowDown" ? 1 : size - 1)) % size);
              } else if (e.key === "Enter" && showSuggest) {
                e.preventDefault();
                onApply(suggest.items[activeIdx]!);
              }
            }}
          />
          {showSuggest ? (
            <div className="ap-suggest">
              <div className="ap-suggest-head">
                <span>从历史商品复用</span>
                <span>{suggest.total} 条匹配</span>
              </div>
              <ul id={list} role="listbox" aria-label="历史商品">
                {suggest.items.map((p, i) => (
                  <li
                    key={p.key}
                    id={`${list}-${i}`}
                    role="option"
                    aria-selected={i === activeIdx}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => onApply(p)}
                  >
                    <span className="ap-suggest-img">{p.imageId ? <img src={imageUrl(p.imageId, "thumb")} alt="" loading="lazy" /> : <span aria-hidden="true">▣</span>}</span>
                    <span className="ap-suggest-text">
                      <b>{markName(p.name, goods.name).map((part, j) => (part.hit ? <mark key={j}>{part.text}</mark> : <span key={j}>{part.text}</span>))}</b>
                      <small>{productMeta(p, forwarderName)}</small>
                    </span>
                    {i === activeIdx ? <span className="ap-suggest-go">一键填入 ↵</span> : null}
                  </li>
                ))}
              </ul>
              <div className="ap-suggest-foot">↑↓ 选择 · Enter 填入商品图、名称、采购来源、转运仓库 · 物流单号不会复用</div>
            </div>
          ) : null}
        </div>
        <label className="ap-field ap-good-qty">
          <span>数量</span>
          <input
            className="ap-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={9999}
            step={1}
            value={locked ? "" : goods.qty}
            disabled={locked}
            aria-label={`数量${nth}`}
            onChange={(e) => onChange({ qty: e.target.value })}
          />
        </label>
        {many && !locked ? (
          <button type="button" className="btn-ghost btn-sm" aria-label={`删掉第 ${n + 1} 样商品`} onClick={onRemove}>
            删掉
          </button>
        ) : null}
      </div>
    </div>
  );
}
