import { useCallback, useEffect, useRef, useState } from "react";
import { formatBytes, imageUrl, isPdf, kindLabel, pdfName, switchKinds, type ImageKind, type OrderImage } from "../lib/imagesApi.ts";
import { PdfIcon } from "./PdfFile.tsx";

/**
 * 大图查看（v2.13.0，Stitch「运单详情 · 大图查看」）：遮罩上看原图，← → 翻页，Esc 关闭。
 * 商品图可以设为主图；放错类别的能直接改（v3.11.0）；每张都能删（要再点一次确认）、在新标签打开原图。
 * 翻到 PDF（v3.10.0）时放一张文件卡：在新标签打开，或下载。
 */
export function ImageLightbox({
  images,
  startId,
  caption,
  onClose,
  onSetMain,
  onSetKind,
  onDelete,
}: {
  images: OrderImage[];
  startId: string;
  /** 每张图下面的说明（商品名、包裹单号…） */
  caption?: (img: OrderImage) => string;
  onClose: () => void;
  onSetMain?: (img: OrderImage) => Promise<void>;
  onSetKind?: (img: OrderImage, kind: ImageKind) => Promise<void>;
  onDelete?: (img: OrderImage) => Promise<void>;
}) {
  // 按 id 记住看的是哪张：设为主图后列表会重新排序，不能跟着跳到别的图。
  // 这张被删了就看原来位置上的那张。
  const [cur, setCur] = useState(() => ({ id: startId, at: Math.max(0, images.findIndex((i) => i.id === startId)) }));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  const count = images.length;
  const found = images.findIndex((i) => i.id === cur.id);
  const index = found >= 0 ? found : Math.max(0, Math.min(cur.at, count - 1));
  const img = images[index];
  /** 翻页：顺手收起「确认删除」和错误提示。 */
  const go = useCallback(
    (to: number) => {
      const n = ((to % count) + count) % count;
      const target = images[n];
      if (target) setCur({ id: target.id, at: n });
      setConfirmDelete(false);
      setError("");
    },
    [images, count],
  );

  useEffect(() => {
    if (!count) onClose();
  }, [count, onClose]);

  // 打开时焦点放到 ×，关掉后回到原来的位置。
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => prev?.focus?.();
  }, []);

  // 捕获阶段处理键盘：Esc 只关大图，不连带关掉底下的抽屉。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(index + 1);
      else if (e.key === "ArrowLeft") go(index - 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, go, index]);

  if (!img) return null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const when = new Date(img.createdAt);
  const meta = [
    kindLabel(img.kind),
    img.width && img.height ? `${img.width}×${img.height}` : "",
    formatBytes(img.byteSize),
    Number.isFinite(when.getTime())
      ? when.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      : "",
  ].filter(Boolean);

  return (
    <div className="img-lightbox" role="dialog" aria-modal="true" aria-label="大图查看">
      <button type="button" className="img-lightbox-backdrop" aria-label="关闭大图" tabIndex={-1} onClick={onClose} />
      <header className="img-lightbox-head">
        <span className="img-lightbox-count tabular-nums">
          {index + 1} / {count}
        </span>
        <span className="img-lightbox-title">
          {caption?.(img) || img.fileName || kindLabel(img.kind)}
          {img.isMain ? <span className="img-main-badge">主图</span> : null}
        </span>
        <button ref={closeRef} type="button" className="img-lightbox-close" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </header>

      <div className="img-lightbox-stage">
        {count > 1 ? (
          <button type="button" className="img-lightbox-nav" data-dir="prev" aria-label="上一张" onClick={() => go(index - 1)}>
            ‹
          </button>
        ) : null}
        {isPdf(img) ? (
          <div key={img.id} className="img-lightbox-pdf">
            <PdfIcon />
            <strong>{pdfName(img)}</strong>
            <span className="tabular-nums">PDF · {formatBytes(img.byteSize)}</span>
            <span className="img-lightbox-pdf-actions">
              <a className="btn-primary" href={imageUrl(img.id, "full")} target="_blank" rel="noopener noreferrer">
                打开 PDF
              </a>
              <a className="btn-secondary" href={imageUrl(img.id, "full")} download={pdfName(img)}>
                下载
              </a>
            </span>
          </div>
        ) : (
          <img key={img.id} src={imageUrl(img.id, "full")} alt={img.fileName || kindLabel(img.kind)} />
        )}
        {count > 1 ? (
          <button type="button" className="img-lightbox-nav" data-dir="next" aria-label="下一张" onClick={() => go(index + 1)}>
            ›
          </button>
        ) : null}
      </div>

      <footer className="img-lightbox-foot">
        <span className="img-lightbox-meta">
          {img.fileName ? <code>{img.fileName}</code> : null}
          {meta.join(" · ")}
        </span>
        {error ? (
          <span className="img-lightbox-error" role="alert">
            {error}
          </span>
        ) : null}
        <span className="img-lightbox-actions">
          {onSetKind && switchKinds(img).length ? (
            <label className="img-lightbox-kind">
              类别
              <select value={img.kind} disabled={busy} onChange={(e) => void run(() => onSetKind(img, e.target.value as ImageKind))}>
                {switchKinds(img).map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {onSetMain && img.kind === "product" && !img.isMain ? (
            <button type="button" className="img-lightbox-btn" disabled={busy} onClick={() => void run(() => onSetMain(img))}>
              设为主图
            </button>
          ) : null}
          {isPdf(img) ? null : (
            <a className="img-lightbox-btn" href={imageUrl(img.id, "full")} target="_blank" rel="noopener noreferrer">
              打开原图
            </a>
          )}
          {onDelete ? (
            confirmDelete ? (
              <button
                type="button"
                className="img-lightbox-btn"
                data-danger="1"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await onDelete(img);
                    setConfirmDelete(false);
                  })
                }
              >
                确认删除
              </button>
            ) : (
              <button type="button" className="img-lightbox-btn" disabled={busy} onClick={() => setConfirmDelete(true)}>
                删除
              </button>
            )
          ) : null}
        </span>
      </footer>

      {count > 1 ? (
        <ol className="img-lightbox-strip" aria-label="全部图片">
          {images.map((im, i) => (
            <li key={im.id}>
              <button type="button" aria-label={`第 ${i + 1} 张`} aria-current={i === index || undefined} onClick={() => go(i)}>
                {isPdf(im) ? <PdfIcon /> : <img src={imageUrl(im.id, "thumb")} alt="" loading="lazy" />}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
