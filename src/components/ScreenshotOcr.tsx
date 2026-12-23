import { useEffect, useRef, useState, type DragEvent } from "react";
import { extractImages, isEditableTarget } from "../lib/clipboardImages.ts";
import { checkOrderFile } from "../lib/imagesApi.ts";
import { AMOUNT_CURRENCIES } from "../domain/orderInput.ts";
import { recognizeImage, type OcrProgress } from "../lib/ocr.ts";
import { CONF_LABEL, extractOcrFields, OCR_FIELD_LABELS, type OcrExtract, type OcrField, type OcrFieldKey } from "../lib/ocrFields.ts";
import { dialogOpen } from "../lib/dialogOpen.ts";

/** 填进表单的值（只含勾选的项）。 */
export type OcrFillValues = Partial<Record<OcrFieldKey, string>> & { currency?: string };

type Shot = {
  file: File;
  preview: string;
  source: "upload" | "paste";
  status: "running" | "done" | "failed";
  progress?: OcrProgress;
  error?: string;
  width?: number;
  height?: number;
  ms?: number;
  extract?: OcrExtract;
  values: Partial<Record<OcrFieldKey, string>>;
  currency: string;
  checked: Partial<Record<OcrFieldKey, boolean>>;
  /** 改过的项算核对过了 */
  edited?: Partial<Record<OcrFieldKey, boolean>>;
};

/** 切到别的页面再回来还在（按表单各存一份）；刷新浏览器清空。 */
const store = new Map<string, Shot | null>();

const PLATFORMS = ["Amazon.co.jp", "Amazon.de", "Amazon.co.uk", "Amazon.com", "Buy&Ship", "MyUS", "iHerb", "其他平台"];

function statusText(s: Shot): string {
  if (s.status === "failed") return s.error || "识别失败";
  if (s.status === "done") {
    const n = s.extract?.fields.filter((f) => !f.inferred).length ?? 0;
    return n ? `已识别 ${n} 项 · 用时 ${((s.ms ?? 0) / 1000).toFixed(1)} 秒` : `没认出订单信息 · 用时 ${((s.ms ?? 0) / 1000).toFixed(1)} 秒`;
  }
  const p = s.progress;
  if (!p || p.stage === "load") return "正在加载本机识别程序…（第一次约 10 MB，之后就快了）";
  return `正在本机识别… ${Math.round(p.progress * 100)}%`;
}

/**
 * v2.33.0 粘贴识别 · 截图：粘贴（Ctrl+V）、拖入或选择一张订单截图，在这台电脑上识别（不联网），
 * 认出订单号、物品名称、金额、运单号、购物平台，并在截图上标出位置。可信度中 / 低的标黄要核对。
 * 勾选要用的项「填入后切到手动填写」，或直接「确认并写入台账」；截图作为「订单截图」一起保存。
 */
export function ScreenshotOcr({
  draftKey,
  active,
  disabled,
  onFill,
}: {
  draftKey: string;
  /** 粘贴识别这一栏显示时才收 Ctrl+V 的图片 */
  active: boolean;
  disabled?: boolean;
  /** submit=false 填入后切到手动填写；true 直接写入台账。返回 true 表示做完了，清掉这张截图。 */
  onFill: (values: OcrFillValues, shot: { file: File; source: "upload" | "paste" }, submit: boolean) => Promise<boolean>;
}) {
  const [shot, setShotState] = useState<Shot | null>(() => store.get(draftKey) ?? null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState<OcrFieldKey | null>(null);
  /** 勾选的项里有可信度低、又没改过的：直接写入前先提醒一次 */
  const [askLow, setAskLow] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const runId = useRef(0);

  const setShot = (next: Shot | null | ((prev: Shot | null) => Shot | null)) => {
    setShotState((prev) => {
      const v = typeof next === "function" ? next(prev) : next;
      store.set(draftKey, v);
      return v;
    });
  };

  async function start(file: File, source: "upload" | "paste") {
    if (disabled) return;
    const bad = checkOrderFile(file);
    if (bad) {
      setShot((prev) => {
        if (prev) URL.revokeObjectURL(prev.preview);
        return { file, preview: "", source, status: "failed", error: `${file.name || "这张图片"}：${bad}`, values: {}, currency: "", checked: {} };
      });
      return;
    }
    const id = ++runId.current;
    setAskLow(false);
    const preview = URL.createObjectURL(file);
    setShot((prev) => {
      if (prev?.preview) URL.revokeObjectURL(prev.preview);
      return { file, preview, source, status: "running", values: {}, currency: "", checked: {} };
    });
    try {
      const r = await recognizeImage(file, (progress) => {
        if (runId.current === id) setShot((prev) => (prev && prev.preview === preview ? { ...prev, progress } : prev));
      });
      if (runId.current !== id) return;
      const extract = extractOcrFields(r.lines);
      const values: Shot["values"] = {};
      const checked: Shot["checked"] = {};
      let currency = "";
      for (const f of extract.fields) {
        values[f.key] = f.value;
        checked[f.key] = true;
        if (f.key === "amount") currency = f.currency || "";
      }
      setShot((prev) =>
        prev && prev.preview === preview
          ? { ...prev, status: "done", width: r.width, height: r.height, ms: r.ms, extract, values, checked, currency }
          : prev,
      );
    } catch (err) {
      if (runId.current !== id) return;
      setShot((prev) =>
        prev && prev.preview === preview
          ? { ...prev, status: "failed", error: `识别没成功：${err instanceof Error ? err.message : String(err)}` }
          : prev,
      );
    }
  }

  function clear() {
    runId.current++;
    setShot((prev) => {
      if (prev?.preview) URL.revokeObjectURL(prev.preview);
      return null;
    });
  }

  // 粘贴识别这一栏：Ctrl+V 里有图片就识别（在输入框里粘贴文字不受影响）。
  useEffect(() => {
    if (!active || disabled) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || dialogOpen()) return;
      const got = extractImages(e.clipboardData);
      if (!got.files.length) return;
      const text = e.clipboardData?.getData("text/plain") || "";
      if (isEditableTarget(e.target) && text.trim()) return;
      e.preventDefault();
      const f = got.files[0]!;
      void start(f.name && f.name !== "image.png" ? f : new File([f], "粘贴的截图.png", { type: f.type || "image/png" }), "paste");
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- start reads refs / setters only
  }, [active, disabled]);

  function onDrop(e: DragEvent) {
    setOver(false);
    const got = extractImages(e.dataTransfer);
    const first = got.files[0] ?? e.dataTransfer.files?.[0];
    if (!first) return;
    e.preventDefault();
    // 不是图片的文件（PDF 等）也接住，说明为什么不能识别
    void start(first, "upload");
  }

  const fields: OcrField[] = shot?.extract?.fields ?? [];
  const chosen = fields.filter((f) => shot?.checked[f.key]);
  const allChecked = fields.length > 0 && chosen.length === fields.length;
  const lowUnchecked = chosen.filter((f) => f.conf === "low" && !f.inferred && !shot?.edited?.[f.key]);

  async function fill(submit: boolean) {
    if (!shot || busy) return;
    if (submit && lowUnchecked.length && !askLow) {
      setAskLow(true);
      return;
    }
    setAskLow(false);
    const v: OcrFillValues = {};
    for (const f of fields) {
      if (!shot.checked[f.key]) continue;
      v[f.key] = (shot.values[f.key] ?? "").trim();
      if (f.key === "amount") v.currency = shot.currency || undefined;
    }
    setBusy(true);
    try {
      const done = await onFill(v, { file: shot.file, source: shot.source }, submit);
      if (done) {
        runId.current++;
        setShot(null); // 预览地址交给图片列表了，不在这里释放
      }
    } finally {
      setBusy(false);
    }
  }

  const input = (
    <input
      ref={fileRef}
      type="file"
      accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) void start(f, "upload");
        e.target.value = "";
      }}
    />
  );

  if (!shot) {
    return (
      <div
        className="ocr-drop"
        data-over={over || undefined}
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <span>
          也可以直接 <kbd>Ctrl</kbd> <kbd>V</kbd> 粘贴订单截图，或拖入图片：在这台电脑上识别，不联网
        </span>
        <button type="button" className="btn-secondary btn-sm" disabled={disabled} onClick={() => fileRef.current?.click()}>
          选择截图
        </button>
        {input}
      </div>
    );
  }

  const W = shot.width || 1;
  const H = shot.height || 1;
  const missing = (shot.extract?.missing ?? []).filter((k) => !(k === "platform" && fields.some((f) => f.key === "platform")));
  const inferredPlatform = fields.find((f) => f.key === "platform" && f.inferred);

  return (
    <div className="ocr" data-status={shot.status}>
      <div className="ocr-shot">
        <div className="ocr-shot-head">
          <span className="ocr-shot-name" title={shot.file.name}>
            {shot.file.name || "截图"}
          </span>
          <button type="button" className="btn-ghost btn-sm" disabled={busy || disabled} onClick={() => fileRef.current?.click()}>
            换一张
          </button>
          <button type="button" className="ocr-x" aria-label="移除这张截图" disabled={busy} onClick={clear}>
            ×
          </button>
          {input}
        </div>
        {shot.preview ? (
          <div className="ocr-canvas">
            <img src={shot.preview} alt="要识别的截图" />
            {shot.status === "done"
              ? fields.map((f, i) =>
                  f.box ? (
                    <span
                      key={f.key}
                      className="ocr-box"
                      data-conf={f.conf}
                      data-hover={hover === f.key || undefined}
                      data-off={!shot.checked[f.key] || undefined}
                      style={{
                        left: `${(f.box.x / W) * 100}%`,
                        top: `${(f.box.y / H) * 100}%`,
                        width: `${(f.box.w / W) * 100}%`,
                        height: `${(f.box.h / H) * 100}%`,
                      }}
                    >
                      <b>{i + 1}</b>
                    </span>
                  ) : null,
                )
              : null}
            {shot.status === "running" ? <span className="ocr-scan" aria-hidden="true" /> : null}
          </div>
        ) : null}
        <p className="ocr-status" role="status" data-status={shot.status}>
          {shot.status === "done" ? <span aria-hidden="true">✓ </span> : null}
          {statusText(shot)}
        </p>
      </div>

      {shot.status === "done" ? (
        <div className="ocr-result">
          <div className="ocr-result-head">
            <strong>识别结果</strong>
            {fields.length ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() =>
                  setShot((prev) =>
                    prev ? { ...prev, checked: Object.fromEntries(fields.map((f) => [f.key, !allChecked])) } : prev,
                  )
                }
              >
                {allChecked ? "全部不选" : "全部勾选"}
              </button>
            ) : null}
          </div>
          {fields.length ? (
            <ol className="ocr-fields">
              {fields.map((f, i) => (
                <li
                  key={f.key}
                  className="ocr-field"
                  data-conf={f.conf}
                  data-inferred={f.inferred || undefined}
                  onMouseEnter={() => setHover(f.key)}
                  onMouseLeave={() => setHover(null)}
                >
                  <label className="ocr-field-top">
                    <input
                      type="checkbox"
                      checked={!!shot.checked[f.key]}
                      onChange={(e) =>
                        setShot((prev) => (prev ? { ...prev, checked: { ...prev.checked, [f.key]: e.target.checked } } : prev))
                      }
                    />
                    <span className="ocr-num">{f.box ? i + 1 : "–"}</span>
                    <span className="ocr-label">{OCR_FIELD_LABELS[f.key]}</span>
                    <span className="ocr-conf" data-conf={f.conf}>
                      {f.inferred ? "推断" : CONF_LABEL[f.conf]}
                    </span>
                  </label>
                  <div className="ocr-field-val">
                    {f.key === "platform" ? (
                      <select
                        value={shot.values.platform ?? ""}
                        aria-label="购物平台"
                        onChange={(e) => setShot((prev) => (prev ? { ...prev, values: { ...prev.values, platform: e.target.value } } : prev))}
                      >
                        {[...new Set([shot.values.platform ?? "", ...PLATFORMS])].filter(Boolean).map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={shot.values[f.key] ?? ""}
                        aria-label={OCR_FIELD_LABELS[f.key]}
                        onChange={(e) =>
                          setShot((prev) =>
                            prev
                              ? { ...prev, values: { ...prev.values, [f.key]: e.target.value }, edited: { ...prev.edited, [f.key]: true } }
                              : prev,
                          )
                        }
                      />
                    )}
                    {f.key === "amount" ? (
                      <select
                        value={shot.currency}
                        aria-label="币种"
                        onChange={(e) => setShot((prev) => (prev ? { ...prev, currency: e.target.value } : prev))}
                      >
                        <option value="">币种</option>
                        {AMOUNT_CURRENCIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  {f.inferred ? (
                    <p className="ocr-hint">截图里没写，已根据订单号和币种推断为 {f.value}，可修改</p>
                  ) : f.hint ? (
                    <p className="ocr-hint">{f.hint}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="ocr-empty">没在截图里找到订单号、金额或运单号。可以换一张更清楚的截图，或切到手动填写。</p>
          )}
          {missing.length ? (
            <p className="ocr-missing">
              未识别到：{missing.map((k) => OCR_FIELD_LABELS[k]).join(" · ")}
              {inferredPlatform ? "（购物平台是推断的）" : ""}
            </p>
          ) : null}
          <details className="ocr-raw">
            <summary>识别出的文字</summary>
            <pre>{shot.extract?.text || "（空）"}</pre>
          </details>
          <p className="ocr-note">附带的截图将作为「订单截图」保存到运单图片</p>
          {askLow && lowUnchecked.length ? (
            <p className="ocr-warn" role="alert">
              {lowUnchecked.map((f) => OCR_FIELD_LABELS[f.key]).join("、")}的可信度低，可能认错了。核对没问题再点「仍然写入」，或者改一下、取消勾选，也可以先填入手动填写再改。
            </p>
          ) : null}
          <div className="ocr-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={clear}>
              取消
            </button>
            <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => void fill(false)}>
              填入后切到手动填写
            </button>
            <button type="button" className="btn-primary" disabled={busy || disabled || !chosen.length} onClick={() => void fill(true)}>
              {busy ? "写入中…" : askLow && lowUnchecked.length ? "仍然写入" : "确认并写入台账"}
            </button>
          </div>
        </div>
      ) : shot.status === "failed" ? (
        <div className="ocr-result">
          <p className="form-msg form-msg-error">{shot.error}</p>
          <div className="ocr-actions">
            <button type="button" className="btn-secondary" disabled={disabled} onClick={() => fileRef.current?.click()}>
              换一张
            </button>
            {shot.preview ? (
              <button type="button" className="btn-ghost" onClick={() => void start(shot.file, shot.source)}>
                再试一次
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
