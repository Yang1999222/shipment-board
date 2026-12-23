import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currencyInfo } from "../lib/fxCalc.ts";
import { runQueue } from "../lib/pageHidden.ts";
import { fetchImageFromUrl, prepareImage, uploadImage, type PreparedImage } from "../lib/imagesApi.ts";
import {
  postTableImport,
  readTableFile,
  toRows,
  type ParsedRow,
  type ParsedTable,
  type ServerImportResult,
} from "../lib/tableImport.ts";

type ImgState =
  | { status: "none" }
  | { status: "fetching" }
  | { status: "ready"; preview: string; file: File; prepared: PreparedImage; fileName: string }
  | { status: "failed"; message: string }
  | { status: "skipped" };

type Phase =
  | { step: "reading" }
  | { step: "error"; message: string }
  | { step: "preview" }
  | { step: "importing"; text: string }
  | { step: "done"; summary: string[]; results: ServerImportResult[] };

/** 同时下几张图（太多会被限流）。 */
const FETCH_CONCURRENCY = 3;

function money(r: ParsedRow): string {
  const cur = r.currency ? `${r.currency} ` : "";
  // 日元、韩元没有小数；其他按两位。
  const fmt = (v: string) =>
    Number(v).toLocaleString("en-US", {
      minimumFractionDigits: r.currency ? currencyInfo(r.currency).decimals : 2,
      maximumFractionDigits: r.currency ? currencyInfo(r.currency).decimals : 2,
    });
  if (r.amount) return `${cur}${fmt(r.amount)}`;
  if (r.unitPrice) return `${cur}${fmt(r.unitPrice)}${(r.quantity ?? 1) > 1 ? " / 件" : ""}`;
  return "";
}

/**
 * 批量表格导入预览（v2.14.0，Stitch「录入与运维 · 导入图片预览」）。
 * 读表 → 预览（每行先把「图片链接」下载好，失败的可跳过）→ 确认后建单，再把图片挂到对应商品行。
 */
export function TableImportDialog({
  file,
  onClose,
  onImported,
}: {
  file: File;
  onClose: () => void;
  onImported: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ step: "reading" });
  const [table, setTable] = useState<ParsedTable | null>(null);
  const [importError, setImportError] = useState("");
  const [imgs, setImgs] = useState<Record<number, ImgState>>({});
  // 卸载时要回收预览地址：用 ref 拿到最新的一份。
  const imgsRef = useRef(imgs);
  useEffect(() => {
    imgsRef.current = imgs;
  }, [imgs]);
  const closeRef = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  const busy = phase.step === "importing";

  const setImg = useCallback((row: number, s: ImgState) => {
    if (!live.current) return;
    setImgs((m) => {
      const old = m[row];
      if (old?.status === "ready" && (s.status !== "ready" || s.preview !== old.preview)) URL.revokeObjectURL(old.preview);
      return { ...m, [row]: s };
    });
  }, []);

  const fetchOne = useCallback(
    async (r: ParsedRow) => {
      setImg(r.row, { status: "fetching" });
      try {
        const f = await fetchImageFromUrl(r.imageUrl);
        const prepared = await prepareImage(f);
        setImg(r.row, { status: "ready", preview: URL.createObjectURL(f), file: f, prepared, fileName: f.name });
      } catch (e) {
        setImg(r.row, { status: "failed", message: (e as Error).message });
      }
    },
    [setImg],
  );

  const download = useCallback(
    (rows: ParsedRow[], alive: () => boolean) => runQueue(rows, FETCH_CONCURRENCY, fetchOne, alive),
    [fetchOne],
  );

  // 读表 + 并发下载图片。从别的页面回来时（v3.4.0 页面留在后台）不重新读表：预览图重新做一份，没下完的接着下。
  const readTable = useRef<ParsedTable | null>(null);
  useEffect(() => {
    live.current = true;
    // 这一轮还算不算数：离开后很快又回来时会另起一轮，上一轮不能接着读表、下载
    let current = true;
    const alive = () => current;
    const stop = () => {
      live.current = false;
      current = false;
      for (const s of Object.values(imgsRef.current)) if (s.status === "ready") URL.revokeObjectURL(s.preview);
    };
    if (readTable.current) {
      setImgs((m) => Object.fromEntries(Object.entries(m).map(([row, s]) => [row, s.status === "ready" ? { ...s, preview: URL.createObjectURL(s.file) } : s])));
      void download(readTable.current.rows.filter((r) => imgsRef.current[r.row]?.status === "fetching"), alive);
      return stop;
    }
    void (async () => {
      let parsed: ParsedTable;
      try {
        parsed = toRows(await readTableFile(file));
      } catch (e) {
        if (current) setPhase({ step: "error", message: (e as Error).message });
        return;
      }
      if (!current) return;
      if (!parsed.rows.length) {
        setPhase({
          step: "error",
          message: parsed.columns.length
            ? "找不到「商品名」列，或表里没有数据。第一行要是表头，可以先下载模板对照。"
            : "表格是空的。",
        });
        return;
      }
      readTable.current = parsed;
      setTable(parsed);
      const init: Record<number, ImgState> = {};
      for (const r of parsed.rows) init[r.row] = r.imageUrl && !r.problem ? { status: "fetching" } : { status: "none" };
      setImgs(init);
      setPhase({ step: "preview" });
      await download(parsed.rows.filter((r) => r.imageUrl && !r.problem), alive);
    })();
    return stop;
  }, [file, download]);

  // Esc 关闭（导入中不关）；焦点放到 ×。
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => prev?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [busy, onClose]);

  const rows = useMemo(() => table?.rows || [], [table]);
  const good = rows.filter((r) => !r.problem);
  const withImage = rows.filter((r) => r.imageUrl).length;
  const states = good.map((r) => imgs[r.row]?.status || "none");
  const fetching = states.filter((s) => s === "fetching").length;
  const failedRows = good.filter((r) => imgs[r.row]?.status === "failed");
  const readyCount = states.filter((s) => s === "ready").length;

  async function confirm() {
    if (!good.length) return;
    setImportError("");
    setPhase({ step: "importing", text: `正在写入 ${good.length} 个商品…` });
    let results: ServerImportResult[];
    try {
      results = await postTableImport(file.name, good);
    } catch (e) {
      setPhase({ step: "preview" });
      setImportError((e as Error).message);
      return;
    }
    const byRow = new Map(results.map((r) => [r.row, r]));
    const toUpload = good.filter((r) => {
      const res = byRow.get(r.row);
      return res?.status === "created" && res.orderId && imgs[r.row]?.status === "ready";
    });
    let uploaded = 0;
    let uploadFailed = 0;
    const mainDone = new Set<string>();
    for (const r of toUpload) {
      const res = byRow.get(r.row)!;
      const st = imgs[r.row] as Extract<ImgState, { status: "ready" }>;
      setPhase({ step: "importing", text: `正在写入图片 ${uploaded + uploadFailed + 1} / ${toUpload.length}…` });
      const scope = res.orderItemId || res.orderId!;
      try {
        await uploadImage({
          orderId: res.orderId!,
          orderItemId: res.orderItemId || null,
          kind: "product",
          fileName: st.fileName,
          isMain: !mainDone.has(scope),
          source: "import",
          ...st.prepared,
        });
        mainDone.add(scope);
        uploaded += 1;
      } catch {
        uploadFailed += 1;
      }
    }
    const created = results.filter((r) => r.status === "created");
    const orders = new Set(created.map((r) => r.orderId)).size;
    const dup = results.filter((r) => r.status === "duplicate");
    const dupOrders = new Set(dup.map((r) => r.orderId || r.row)).size;
    const errs = results.filter((r) => r.status === "error");
    const summary = [
      `新建 ${orders} 单、${created.length} 个商品${uploaded ? `，${uploaded} 张商品图` : ""}。`,
      ...(dup.length ? [`${dupOrders} 单台账里已经有了（${dup.length} 个商品），没改动，已进核实队列。`] : []),
      ...(errs.length ? [`${errs.length} 行没导入：${[...new Set(errs.map((e) => e.message))].join("；")}。`] : []),
      ...(rows.length - good.length ? [`${rows.length - good.length} 行表格里就有问题，没送去导入。`] : []),
      ...(uploadFailed ? [`${uploadFailed} 张图片没传上去，可以到运单详情里再加。`] : []),
    ];
    onImported();
    setPhase({ step: "done", summary, results });
  }

  const title = (
    <div className="ti-title">
      <h2 id="ti-title">批量表格导入预览</h2>
      <code className="ti-file">{file.name}</code>
    </div>
  );

  return (
    <div className="img-dialog-layer" role="presentation">
      <button type="button" className="img-dialog-backdrop" aria-label="关闭" tabIndex={-1} onClick={() => !busy && onClose()} />
      <div className="img-dialog ti-dialog" role="dialog" aria-modal="true" aria-labelledby="ti-title">
        <header className="img-dialog-head">
          <div>
            {title}
            {phase.step === "preview" || phase.step === "importing" ? (
              <p className="img-dialog-sub">
                识别到 {rows.length} 个商品，其中 {withImage} 个带图片
                {rows.length - good.length ? `，${rows.length - good.length} 行有问题不导入` : ""}
                {table?.unknownHeaders.length ? `；没用上的列：${table.unknownHeaders.join("、")}` : ""}
              </p>
            ) : null}
          </div>
          <button ref={closeRef} type="button" className="img-dialog-close" aria-label="关闭" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>

        {phase.step === "reading" ? <p className="od-muted">正在读表格…</p> : null}
        {phase.step === "error" ? (
          <p className="form-msg form-msg-error" role="alert">
            {phase.message}
          </p>
        ) : null}

        {phase.step === "preview" || phase.step === "importing" ? (
          <div className="ti-table-wrap">
            <table className="ti-table">
              <thead>
                <tr>
                  <th scope="col">商品图片</th>
                  <th scope="col">订单号 / 商品名</th>
                  <th scope="col">国际段单号</th>
                  <th scope="col">采购来源 / 转运商</th>
                  <th scope="col">数量 / 金额</th>
                  <th scope="col">图片抓取状态</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = imgs[r.row] || { status: "none" };
                  const bad = Boolean(r.problem) || st.status === "failed";
                  const fwd = [r.forwarder, r.warehouse].filter(Boolean).join(" · ");
                  return (
                    <tr key={r.row} data-bad={bad || undefined} data-skipped={st.status === "skipped" || undefined}>
                      <td>
                        {st.status === "ready" ? (
                          <img className="ti-thumb" src={st.preview} alt="" />
                        ) : (
                          <span className="ti-thumb" data-state={st.status} aria-hidden="true">
                            {st.status === "failed" || r.problem ? "!" : st.status === "fetching" ? "…" : ""}
                          </span>
                        )}
                      </td>
                      <td>
                        <strong>{r.name || "（没有商品名）"}</strong>
                        {r.orderNo ? <code>{r.orderNo}</code> : <span className="od-muted">无订单号（单独一单）</span>}
                      </td>
                      <td>
                        <code>{r.trackingNo || "—"}</code>
                      </td>
                      <td>
                        {r.platform || <span className="od-muted">—</span>}
                        {fwd ? <span className="ti-fwd">{fwd}</span> : null}
                      </td>
                      <td className="ti-money">
                        ×{r.quantity ?? 1}
                        {money(r) ? ` · ${money(r)}` : ""}
                      </td>
                      <td className="ti-status">
                        {r.problem ? (
                          <span className="ti-bad">这一行不导入：{r.problem}</span>
                        ) : st.status === "ready" ? (
                          <span className="ti-ok">✓ 已下载</span>
                        ) : st.status === "fetching" ? (
                          <span className="od-muted">抓取中…</span>
                        ) : st.status === "failed" ? (
                          <span className="ti-failed">
                            <span className="ti-bad" title={st.message}>
                              ⚠ {st.message}
                            </span>
                            <button type="button" className="od-link" disabled={busy} onClick={() => setImg(r.row, { status: "skipped" })}>
                              跳过
                            </button>
                            <button type="button" className="od-link" disabled={busy} onClick={() => void fetchOne(r)}>
                              重试
                            </button>
                          </span>
                        ) : st.status === "skipped" ? (
                          <span className="od-muted">已跳过，不带图片导入</span>
                        ) : (
                          <span className="od-muted">无图片</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {importError ? (
          <p className="form-msg form-msg-error" role="alert">
            {importError}
          </p>
        ) : null}

        {phase.step === "done" ? (
          <div className="ti-done" role="status">
            <strong>导入完成</strong>
            <ul>
              {phase.summary.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <footer className="img-dialog-foot ti-foot">
          {phase.step === "preview" ? (
            <span className="ti-foot-note">
              {fetching
                ? `还有 ${fetching} 张图片在抓取…`
                : failedRows.length
                  ? `${failedRows.length} 张图片抓不到：点「跳过」就不带图片导入，或「重试」。`
                  : readyCount
                    ? `${readyCount} 张商品图片都已就绪，导入后自动写入对应订单与转运追踪。`
                    : "导入后自动写入对应订单与转运追踪。"}
              {failedRows.length && !fetching ? (
                <button type="button" className="od-link" onClick={() => failedRows.forEach((r) => setImg(r.row, { status: "skipped" }))}>
                  全部跳过
                </button>
              ) : null}
            </span>
          ) : phase.step === "importing" ? (
            <span className="ti-foot-note">{phase.text}</span>
          ) : (
            <span />
          )}
          {phase.step === "done" || phase.step === "error" ? (
            <button type="button" className="btn-primary" onClick={onClose}>
              完成
            </button>
          ) : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy || phase.step !== "preview" || !good.length || fetching > 0 || failedRows.length > 0}
                onClick={() => void confirm()}
              >
                {busy ? "导入中…" : `确认导入 ${good.length} 个商品`}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
