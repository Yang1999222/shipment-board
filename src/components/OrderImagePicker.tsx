import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from "react";
import { extractImages, fileHash, isEditableTarget } from "../lib/clipboardImages.ts";
import { formatBytes, ORDER_EDGE, ORDER_IMAGE_KINDS, ORDER_MAX_IMAGES, prepareImage } from "../lib/imagesApi.ts";
import {
  admitFiles,
  guessKind,
  mainKeyOf,
  moveItem,
  nextKey,
  type DraftImage,
  type OrderImageKind,
  type Rejected,
} from "../lib/orderImageDraft.ts";
import { dialogOpen } from "../lib/dialogOpen.ts";

const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";

function pastedName(f: File, i: number): string {
  if (f.name && f.name !== "image.png") return f.name;
  const t = new Date();
  const hh = [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
  return `粘贴的截图-${hh}${i ? `-${i + 1}` : ""}.png`;
}

/**
 * v2.32.0 新增订单 · 图片（可选）：拖入、点选、拍照（手机）或 Ctrl+V 粘贴；最多 9 张、单张 ≤10 MB，
 * 在本机压到长边 1600 px；每张选类别（商品图 / 面单 / 订单截图 / 其他），第一张商品图是主图，
 * 拖动调顺序。不合格的在红框里逐张说明原因。确认写入前只在本机。
 */
export function OrderImagePicker({
  entries,
  setEntries,
  disabled,
  pasteActive,
}: {
  entries: DraftImage[];
  setEntries: Dispatch<SetStateAction<DraftImage[]>>;
  disabled?: boolean;
  /** 整页 Ctrl+V 收图（表单显示时才开） */
  pasteActive: boolean;
}) {
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [over, setOver] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const entriesRef = useRef(entries);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);
  const full = entries.length >= ORDER_MAX_IMAGES;
  const mainKey = mainKeyOf(entries);

  async function addFiles(files: File[], source: "upload" | "paste") {
    if (!files.length || disabled) return;
    const named = files.map((f, i) => (source === "paste" ? new File([f], pastedName(f, i), { type: f.type }) : f));
    const hashes = await Promise.all(named.map((f) => fileHash(f).catch(() => `${f.name}:${f.size}:${Math.random()}`)));
    const { accept, rejected: bad } = admitFiles(
      entriesRef.current,
      named.map((f, i) => ({ name: f.name, size: f.size, type: f.type, hash: hashes[i]! })),
    );
    setRejected(bad);
    let hasProduct = entriesRef.current.some((e) => e.kind === "product");
    const added: DraftImage[] = accept.map((i) => {
      const f = named[i]!;
      // 按原来的文件名认：粘贴的会改名成「粘贴的截图」
      const kind = guessKind(files[i]!.name, hasProduct);
      hasProduct ||= kind === "product";
      return {
        key: nextKey(),
        file: f,
        name: f.name,
        size: f.size,
        preview: URL.createObjectURL(f),
        kind,
        source,
        hash: hashes[i]!,
        status: "processing",
        progress: 0,
      };
    });
    if (!added.length) return;
    setEntries((prev) => [...prev, ...added]);
    // 在本机压缩（长边 1600 px）；打不开的（损坏、浏览器不支持 HEIC）拿掉并说明。
    for (const e of added) {
      try {
        const prepared = await prepareImage(e.file, ORDER_EDGE);
        setEntries((prev) => prev.map((x) => (x.key === e.key ? { ...x, prepared, status: "ready" } : x)));
      } catch (err) {
        URL.revokeObjectURL(e.preview);
        setEntries((prev) => prev.filter((x) => x.key !== e.key));
        setRejected((prev) => [...prev, { name: e.name, size: e.size, reason: err instanceof Error ? err.message : "图片打不开" }]);
      }
    }
  }

  // 整页 Ctrl+V：剪贴板里有图片就收进来（在输入框里粘贴文字不受影响）。
  useEffect(() => {
    if (!pasteActive || disabled) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || dialogOpen()) return;
      const got = extractImages(e.clipboardData);
      if (!got.files.length) return;
      const text = e.clipboardData?.getData("text/plain") || "";
      if (isEditableTarget(e.target) && text.trim()) return;
      e.preventDefault();
      void addFiles(got.files, "paste");
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- addFiles reads refs
  }, [pasteActive, disabled]);

  function onDrop(e: DragEvent) {
    setOver(false);
    if (dragKey) return; // 拖的是已有的缩略图（调顺序），不是文件
    const got = extractImages(e.dataTransfer);
    if (!got.files.length) return;
    e.preventDefault();
    void addFiles(got.files, "upload");
  }

  function remove(key: string) {
    setEntries((prev) => {
      const hit = prev.find((x) => x.key === key);
      if (hit) URL.revokeObjectURL(hit.preview);
      return prev.filter((x) => x.key !== key);
    });
  }
  const setKind = (key: string, kind: OrderImageKind) =>
    setEntries((prev) => prev.map((x) => (x.key === key ? { ...x, kind } : x)));
  const move = (key: string, delta: number) =>
    setEntries((prev) => {
      const i = prev.findIndex((x) => x.key === key);
      return moveItem(prev, i, i + delta);
    });
  const makeMain = (key: string) =>
    setEntries((prev) => {
      const i = prev.findIndex((x) => x.key === key);
      const first = prev.findIndex((x) => x.kind === "product");
      if (i < 0) return prev;
      const next = prev.map((x) => (x.key === key ? { ...x, kind: "product" as const } : x));
      return moveItem(next, i, first < 0 ? 0 : Math.min(first, i));
    });

  return (
    <div className="oi" data-over={over || undefined}>
      <div className="oi-head">
        <span className="oi-title">
          图片（可选）
          {entries.length ? (
            <span className="oi-count" data-full={full || undefined}>
              {entries.length} / {ORDER_MAX_IMAGES} 张
            </span>
          ) : null}
        </span>
        <span className="oi-limits">最多 {ORDER_MAX_IMAGES} 张 · 单张 ≤10 MB · 自动压缩到长边 {ORDER_EDGE} px</span>
      </div>

      {rejected.length ? (
        <div className="oi-errors" role="alert">
          <div>
            <strong>有 {rejected.length} 张图片未能添加</strong>
            <ul>
              {rejected.map((r, i) => (
                <li key={`${r.name}-${i}`}>
                  <code>{r.name}</code> · {formatBytes(r.size)} · {r.reason}
                </li>
              ))}
            </ul>
          </div>
          <button type="button" className="oi-errors-x" aria-label="关闭这条提示" onClick={() => setRejected([])}>
            ×
          </button>
        </div>
      ) : null}

      <div
        className="oi-drop"
        data-full={full || undefined}
        onDragOver={(e) => {
          if (dragKey || full || disabled) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {full ? (
          <p className="oi-drop-text">已达 {ORDER_MAX_IMAGES} 张上限，删除后可继续添加</p>
        ) : (
          <>
            <span className="oi-drop-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5" width="18" height="15" rx="2" />
                <path d="m3 16 5-5 4 4 3-3 6 6M15 3v5M12.5 5.5 15 3l2.5 2.5" />
              </svg>
            </span>
            <p className="oi-drop-text">
              拖入图片、点击选择，或直接 <kbd>Ctrl</kbd> <kbd>V</kbd> 粘贴截图
            </p>
          </>
        )}
        <div className="oi-drop-btns">
          <button type="button" className="btn-secondary btn-sm" disabled={full || disabled} onClick={() => fileRef.current?.click()}>
            选择文件
          </button>
          <button type="button" className="btn-secondary btn-sm" disabled={full || disabled} onClick={() => camRef.current?.click()}>
            拍照（手机）
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files || [])], "upload");
            e.target.value = "";
          }}
        />
        <input
          ref={camRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files || [])], "upload");
            e.target.value = "";
          }}
        />
      </div>

      {entries.length ? (
        <ul className="oi-grid" aria-label="已添加的图片（可拖动调整顺序）">
          {entries.map((e, i) => {
            const isMain = e.key === mainKey;
            const working = e.status === "processing" || e.status === "uploading";
            return (
              <li
                key={e.key}
                className="oi-item"
                data-main={isMain || undefined}
                data-dragging={dragKey === e.key || undefined}
                data-status={e.status}
                draggable={!disabled && !working}
                onDragStart={(ev) => {
                  setDragKey(e.key);
                  ev.dataTransfer.effectAllowed = "move";
                  ev.dataTransfer.setData("text/x-oi", e.key);
                }}
                onDragEnd={() => setDragKey(null)}
                onDragOver={(ev) => {
                  if (!dragKey || dragKey === e.key) return;
                  ev.preventDefault();
                  setEntries((prev) => moveItem(prev, prev.findIndex((x) => x.key === dragKey), i));
                }}
              >
                <div className="oi-thumb">
                  <img src={e.preview} alt={e.name} draggable={false} />
                  {isMain ? <span className="oi-main">主图</span> : null}
                  {working ? (
                    <span className="oi-busy" role="status">
                      <span className="oi-ring" style={{ ["--p" as string]: `${Math.round(e.progress * 100)}%` }} aria-hidden="true" />
                      {e.status === "uploading" ? `${Math.round(e.progress * 100)}%` : "处理中…"}
                    </span>
                  ) : null}
                  {e.status === "done" ? <span className="oi-done" aria-label="已上传">✓</span> : null}
                  {e.status === "failed" ? (
                    <span className="oi-failed" title={e.error}>
                      没传上
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="oi-x"
                    aria-label={`移除 ${e.name}`}
                    disabled={disabled || e.status === "uploading"}
                    onClick={() => remove(e.key)}
                  >
                    ×
                  </button>
                  <span className="oi-grip" aria-hidden="true" title="拖动调整顺序">
                    ⠿
                  </span>
                </div>
                <select
                  className="oi-kind"
                  value={e.kind}
                  aria-label={`${e.name} 的类别`}
                  disabled={disabled || e.status === "uploading" || e.status === "done"}
                  onChange={(ev) => setKind(e.key, ev.target.value as OrderImageKind)}
                >
                  {ORDER_IMAGE_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
                <span className="oi-moves">
                  <button type="button" aria-label={`${e.name} 往前移`} disabled={disabled || i === 0} onClick={() => move(e.key, -1)}>
                    ‹
                  </button>
                  {!isMain ? (
                    <button type="button" className="oi-setmain" disabled={disabled} onClick={() => makeMain(e.key)}>
                      设为主图
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`${e.name} 往后移`}
                    disabled={disabled || i === entries.length - 1}
                    onClick={() => move(e.key, 1)}
                  >
                    ›
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      <details className="oi-rules">
        <summary>图片规则</summary>
        <ul>
          <li>支持拖入、点击选择、粘贴截图，手机上可以直接拍照；</li>
          <li>放进来的先当商品图，不是的在图下面改成面单 / 订单截图 / 其他；第一张商品图作为主图，显示在列表和运单详情中；</li>
          <li>单张超过 10 MB、格式不支持的不会加进来，上面会说明原因；满 {ORDER_MAX_IMAGES} 张后不能再加；</li>
          <li>确认写入前图片只暂存在本机（切到别的页面再回来还在，刷新浏览器会清空）；某张上传失败可以单独重试，不影响其他图片。</li>
        </ul>
      </details>
    </div>
  );
}
