import { useEffect, useRef, useState, type DragEvent } from "react";
import { dedupeFiles, extractImages, type ClipboardImages } from "../lib/clipboardImages.ts";
import {
  ACCEPT_ATTR_PDF,
  ALL_KINDS,
  checkAttachment,
  fetchImageFromUrl,
  formatBytes,
  isPdfFile,
  pdfMisplaced,
  prepareImage,
  preparePdf,
  takesPdf,
  uploadImage,
  type ImageKind,
  type OrderImage,
} from "../lib/imagesApi.ts";
import { PdfIcon } from "./PdfFile.tsx";

type Entry = {
  key: string;
  file: File;
  name: string;
  preview: string;
  source: "upload" | "paste" | "url";
  /** 内容的 SHA-256：同一张图不重复加（v2.15.0） */
  hash: string;
  /** 文件本身不行（格式、大小）或没传上去。PDF 放错类别不记在这里：换了类别就好了（pdfMisplaced） */
  error: string | null;
  status: "ready" | "working" | "done" | "failed";
  progress: number;
};

let seq = 0;

/**
 * 添加图片（v2.13.0，Stitch「运单详情 · 添加图片」）：选类别（商品图 / 入库实拍 / 签收照片），
 * 拖进来、点选或直接粘贴截图；不合格的（格式不对、超过 10 MB）标红可移除；商品图可勾「设为主图」。
 * 「或从链接获取」（v2.14.0）：服务端下载图片，商品页取主图。
 * 发票（v3.10.0）：整单的，图片和 PDF 都收；PDF 放在只收图片的类别里会标红，换了类别就恢复。
 */
export function AddImagesDialog({
  title,
  orderId,
  orderNo,
  items,
  packages,
  initial,
  existing,
  initialFiles,
  initialUrls,
  initialSource = "paste",
  onClose,
  onAdded,
}: {
  title: string;
  orderId: string;
  orderNo?: string | null;
  items: { id: string; name: string }[];
  packages: { id: string; trackingNo: string | null }[];
  initial: { kind: ImageKind; orderItemId?: string | null; packageId?: string | null };
  existing: OrderImage[];
  /** v2.15.0：在运单详情页直接粘贴 / 拖进来的图片和链接，打开时就加进列表 */
  initialFiles?: File[];
  initialUrls?: string[];
  /** 拖进来的本机文件保留原名；粘贴的叫「粘贴的截图-时分秒」 */
  initialSource?: "paste" | "upload";
  onClose: () => void;
  onAdded: () => void;
}) {
  const [kind, setKind] = useState<ImageKind>(initial.kind);
  const [itemId, setItemId] = useState<string>(initial.orderItemId || items[0]?.id || "");
  const [packageId, setPackageId] = useState<string>(initial.packageId || packages[0]?.id || "");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [mainKey, setMainKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // v2.14.0 从链接获取
  const [link, setLink] = useState("");
  const [fetching, setFetching] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [note, setNote] = useState("");
  const hashes = useRef(new Set<string>());
  const started = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const lineHasMain = existing.some(
    (i) => i.kind === "product" && i.isMain && (items.length ? i.orderItemId === itemId : i.orderItemId == null),
  );

  async function addFiles(files: File[], source: "upload" | "paste" | "url") {
    if (!files.length) return;
    setMsg("");
    const capped = files.slice(0, 20);
    const fresh = await dedupeFiles(capped, hashes.current);
    if (capped.length > fresh.length) setNote(`${capped.length - fresh.length} 个和已经选的一样，没重复添加。`);
    if (!fresh.length) return;
    const added = fresh.map(({ file, hash }, i): Entry => {
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
      const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg");
      const pdf = isPdfFile(file);
      const name = source === "paste" && !pdf ? `粘贴的截图-${stamp}${fresh.length > 1 ? `-${i + 1}` : ""}.${ext}` : file.name;
      const error = checkAttachment(file);
      return {
        key: `f${++seq}`,
        file,
        name,
        preview: error || pdf ? "" : URL.createObjectURL(file),
        source,
        hash,
        error,
        status: "ready",
        progress: 0,
      };
    });
    setEntries((list) => [...list, ...added]);
    // 这一行还没有主图：默认第一张合格的当主图。
    setMainKey((k) => k ?? (lineHasMain ? null : added.find((e) => !e.error && !isPdfFile(e.file))?.key ?? null));
  }

  /** 一个个下载链接里的图（服务端下载，商品页取主图）。 */
  async function addLinks(urls: string[]) {
    if (!urls.length) return;
    setFetching(true);
    setLinkError("");
    const errors: string[] = [];
    for (const u of urls) {
      try {
        await addFiles([await fetchImageFromUrl(u)], "url");
      } catch (e) {
        errors.push(`${u.length > 60 ? `${u.slice(0, 57)}…` : u}：${(e as Error).message}`);
      }
    }
    if (errors.length) setLinkError(errors.join("；"));
    setFetching(false);
  }

  /** 一次粘贴 / 拖放取到的东西：文件直接加，链接去下载。 */
  async function take(got: ClipboardImages, source: "upload" | "paste") {
    setNote(got.ignoredOfficeImage ? "复制的是表格内容，没当图片添加。" : "");
    await addFiles(got.files, source);
    await addLinks(got.urls);
  }

  // 在运单详情页直接粘贴 / 拖进来的：打开就加上（只做一次）。
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (initialFiles?.length || initialUrls?.length) void take({ files: initialFiles || [], urls: initialUrls || [], ignoredOfficeImage: false }, initialSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 粘贴截图；Esc 只关对话框（捕获阶段，不连带关抽屉）。
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>("input[type=radio]:checked")?.focus();
    const onPaste = (e: ClipboardEvent) => {
      const got = extractImages(e.clipboardData, { pdf: true });
      // 在「从链接获取」框里粘文字：照常进输入框。
      const inLinkBox = (e.target as HTMLElement | null)?.id === "img-link-input";
      if (inLinkBox && !got.files.length) return;
      if (!got.files.length && !got.urls.length && !got.ignoredOfficeImage) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void take(got, "paste");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy) onClose();
    };
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
    // addFiles 只用 setState 和 lineHasMain；打开时绑一次就够。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, onClose]);

  // 离开这一页时回收预览地址；回来时（v3.4.0 页面留在后台）重新做一份
  const revoked = useRef(false);
  useEffect(() => {
    if (revoked.current) setEntries((list) => list.map((e) => (e.preview ? { ...e, preview: URL.createObjectURL(e.file) } : e)));
    revoked.current = false;
    return () => {
      revoked.current = true;
      for (const e of entriesRef.current) if (e.preview) URL.revokeObjectURL(e.preview);
    };
  }, []);

  async function fetchLink() {
    const url = link.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) {
      setLinkError("请贴 http:// 或 https:// 开头的链接");
      return;
    }
    setFetching(true);
    setLinkError("");
    try {
      await addFiles([await fetchImageFromUrl(url)], "url");
      setLink("");
    } catch (e) {
      setLinkError((e as Error).message);
    } finally {
      setFetching(false);
    }
  }

  function remove(key: string) {
    setEntries((list) => {
      const gone = list.find((e) => e.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      if (gone) hashes.current.delete(gone.hash);
      return list.filter((e) => e.key !== key);
    });
    if (mainKey === key) setMainKey(null);
  }

  function patch(key: string, p: Partial<Entry>) {
    setEntries((list) => list.map((e) => (e.key === key ? { ...e, ...p } : e)));
  }

  const problem = (e: Entry) => e.error ?? (e.status === "done" ? null : pdfMisplaced(e.file, kind));
  const todo = entries.filter((e) => !problem(e) && e.status !== "done");
  const misplaced = entries.filter((e) => !e.error && problem(e)).length;
  // 面单 / 订单截图 / 其他挂在订单上，包裹可选（v2.32.0）；能放 PDF 的正是这几类和发票。
  const needsPackage = kind !== "product" && !takesPdf(kind) && !packageId;
  const hasPackage = kind !== "product" && kind !== "invoice";
  const noun = kind === "invoice" ? "发票" : "图片";
  const count = !todo.length ? noun : todo.some((e) => isPdfFile(e.file)) ? ` ${todo.length} 个文件` : ` ${todo.length} 张图片`;

  async function submit() {
    if (!todo.length || needsPackage) return;
    setBusy(true);
    setMsg("");
    let failed = 0;
    let done = 0;
    for (const e of todo) {
      patch(e.key, { status: "working", progress: 0.05, error: null });
      try {
        const prepared = isPdfFile(e.file) ? await preparePdf(e.file) : await prepareImage(e.file);
        patch(e.key, { progress: 0.2 });
        await uploadImage(
          {
            orderId,
            kind,
            orderItemId: kind === "product" ? itemId || null : null,
            packageId: hasPackage ? packageId || null : null,
            fileName: e.name,
            isMain: kind === "product" && mainKey === e.key,
            source: e.source,
            ...prepared,
          },
          (f) => patch(e.key, { progress: 0.2 + f * 0.8 }),
        );
        patch(e.key, { status: "done", progress: 1 });
        done += 1;
      } catch (err) {
        failed += 1;
        patch(e.key, { status: "failed", error: (err as Error).message });
      }
    }
    setBusy(false);
    if (done) onAdded();
    // 放错类别的 PDF 还在列表里：不关窗口，换个类别就能接着加。
    if (!failed && !misplaced) onClose();
    else if (failed) setMsg(`${done ? `已添加 ${done} 个，` : ""}${failed} 个没传上去，看上面的原因。`);
    else setNote(`已添加 ${done} 个。还有 ${misplaced} 个 PDF 没加：把类别换成「发票」或单据再添加。`);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    // 本机文件，或从别的网页拖来的图片（只有链接）。
    void take(extractImages(e.dataTransfer, { pdf: true }), "upload");
  }

  const itemIndex = items.findIndex((i) => i.id === itemId);

  return (
    <div className="img-dialog-layer" role="presentation">
      <button type="button" className="img-dialog-backdrop" aria-label="关闭" tabIndex={-1} onClick={() => !busy && onClose()} />
      <div ref={dialogRef} className="img-dialog" role="dialog" aria-modal="true" aria-labelledby="img-dialog-title">
        <header className="img-dialog-head">
          <div>
            <h2 id="img-dialog-title">
              为 {title} 添加{noun}
            </h2>
            <p className="img-dialog-sub">
              {orderNo ? (
                <>
                  订单 <code>{orderNo}</code>
                </>
              ) : null}
              {kind === "product" && items.length ? (
                items.length > 1 ? (
                  <label>
                    {" "}
                    · 商品行{" "}
                    <select value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={busy}>
                      {items.map((it, i) => (
                        <option key={it.id} value={it.id}>
                          {i + 1}. {it.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <> · 商品行 {itemIndex + 1}</>
                )
              ) : null}
              {hasPackage ? (
                packages.length > 1 ? (
                  <label>
                    {" "}
                    · 包裹{" "}
                    <select value={packageId} onChange={(e) => setPackageId(e.target.value)} disabled={busy}>
                      {packages.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.trackingNo || "（无单号）"}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : packages[0] ? (
                  <>
                    {" "}
                    · 包裹 <code>{packages[0].trackingNo || "（无单号）"}</code>
                  </>
                ) : null
              ) : null}
            </p>
          </div>
          <button type="button" className="img-dialog-close" aria-label="关闭" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>

        <div className="img-dialog-kinds" role="radiogroup" aria-label="图片类别">
          {ALL_KINDS.map((k) => (
            <label key={k.id}>
              <input type="radio" name="img-kind" checked={kind === k.id} disabled={busy} onChange={() => setKind(k.id)} /> {k.label}
            </label>
          ))}
        </div>
        {needsPackage ? <p className="form-msg form-msg-error">这一单还没有包裹，入库实拍 / 签收照片没地方挂。</p> : null}

        <div
          className="img-drop"
          data-over={dragging || undefined}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <span className="img-drop-icon" aria-hidden="true">
            ⇪
          </span>
          <strong>{fetching ? "正在下载链接里的图片…" : "拖入图片或 PDF、点击选择，或直接粘贴"}</strong>
          <span>支持 JPG、PNG、WEBP、PDF，单个不超过 10 MB</span>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT_ATTR_PDF}
            multiple
            hidden
            onChange={(e) => {
              void addFiles([...(e.target.files || [])], "upload");
              e.target.value = "";
            }}
          />
        </div>

        <div className="img-link">
          <label htmlFor="img-link-input">或从链接获取</label>
          <div className="img-link-row">
            <input
              id="img-link-input"
              type="url"
              value={link}
              placeholder="粘贴采购商品页链接或图片地址"
              disabled={busy || fetching}
              onChange={(e) => {
                setLink(e.target.value);
                setLinkError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void fetchLink();
                }
              }}
            />
            <button type="button" className="btn-ghost" disabled={busy || fetching || !link.trim()} onClick={() => void fetchLink()}>
              {fetching ? "获取中…" : "获取"}
            </button>
          </div>
          {linkError ? <p className="img-link-error">{linkError}</p> : null}
        </div>

        {entries.length ? (
          <ul className="img-entries">
            {entries.map((e) => (
              <li key={e.key} className="img-entry" data-error={problem(e) ? "1" : undefined} data-status={e.status}>
                {isPdfFile(e.file) && (!e.error || e.status === "failed") ? (
                  <span className="img-entry-thumb">
                    <PdfIcon />
                  </span>
                ) : (e.error && e.status !== "failed") || !e.preview ? (
                  <span className="img-entry-thumb" data-bad="1" aria-hidden="true">
                    !
                  </span>
                ) : (
                  <img className="img-entry-thumb" src={e.preview} alt="" />
                )}
                <div className="img-entry-main">
                  <div className="img-entry-line">
                    <code title={e.name}>{e.name}</code>
                    <span className="tabular-nums">{formatBytes(e.file.size)}</span>
                  </div>
                  {problem(e) ? (
                    <span className="img-entry-error">{problem(e)}</span>
                  ) : (
                    <span className="img-entry-bar" aria-hidden="true">
                      <span style={{ width: `${Math.round((e.status === "ready" ? 0 : e.progress) * 100)}%` }} />
                    </span>
                  )}
                </div>
                {kind === "product" && !problem(e) && e.status !== "done" ? (
                  <label className="img-entry-main-pick">
                    <input
                      type="checkbox"
                      checked={mainKey === e.key}
                      disabled={busy}
                      onChange={(ev) => setMainKey(ev.target.checked ? e.key : null)}
                    />{" "}
                    设为主图
                  </label>
                ) : null}
                {e.status === "done" ? (
                  <span className="img-entry-done">已添加</span>
                ) : (
                  <button type="button" className="img-entry-remove" disabled={busy} onClick={() => remove(e.key)}>
                    移除
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}

        {note ? <p className="img-dialog-note">{note}</p> : null}
        {msg ? (
          <p className="form-msg form-msg-error" role="alert">
            {msg}
          </p>
        ) : null}

        <footer className="img-dialog-foot">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-primary" disabled={busy || !todo.length || needsPackage} onClick={() => void submit()}>
            {busy ? "添加中…" : `添加${count}`}
          </button>
        </footer>
      </div>
    </div>
  );
}
