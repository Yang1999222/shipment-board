import { useState } from "react";
import { formatBytes, imageUrl, pdfName, type OrderImage } from "../lib/imagesApi.ts";

/** PDF 的文件图标：缩略图条、添加窗口、文件卡、大图共用。大小和颜色跟着外层走。 */
export function PdfIcon() {
  return (
    <svg className="pdf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2.75h8.5L19 7.25v14H6a1 1 0 0 1-1-1V3.75a1 1 0 0 1 1-1Z" />
      <path d="M14.25 2.75v4.75H19" />
      <text x="12" y="17.25" textAnchor="middle" fontSize="6" fontWeight="700" stroke="none" fill="currentColor">
        PDF
      </text>
    </svg>
  );
}

/** 图片卡片里的一个 PDF（v3.10.0）：点开在新标签看；下载、删除（要再点一次确认，和大图一样）。 */
export function PdfCard({ img, note, onDelete }: { img: OrderImage; /** 大小后面写什么：类别、时间 */ note?: string; onDelete: (img: OrderImage) => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = pdfName(img);

  async function remove() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onDelete(img);
    } catch (e) {
      setError((e as Error).message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <a className="pdf-card" href={imageUrl(img.id, "full")} target="_blank" rel="noopener noreferrer" title={name} aria-label={`打开 PDF：${name}（新标签）`}>
        <PdfIcon />
        <span className="pdf-card-copy">
          <strong>{name}</strong>
          <span className="tabular-nums">{[formatBytes(img.byteSize), note].filter(Boolean).join(" · ")}</span>
        </span>
      </a>
      <span className="pdf-card-actions">
        <a href={imageUrl(img.id, "full")} download={name} aria-label={`下载 ${name}`}>
          下载
        </a>
        <button
          type="button"
          data-confirm={confirming || undefined}
          disabled={busy}
          aria-label={`${confirming ? "确认删除" : "删除"} ${name}`}
          onClick={() => void remove()}
          onBlur={() => setConfirming(false)}
        >
          {busy ? "删除中…" : confirming ? "确认删除" : "删除"}
        </button>
      </span>
      {error ? (
        <span className="pdf-card-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}
