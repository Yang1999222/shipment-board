/**
 * 清单、库存顶上的一条提示：还没有分类时，一键加常用分类并自动归类。
 * 点了先给看会加什么，确认了才写；可以关掉不再出现。做完留一句结果，没归上的能直接去批量分类。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { addCategoryPresets, CATEGORIES_KEY, fetchPresetPreview, useCategories, type PresetPreview } from "../lib/categoriesApi.ts";
import { shouldOfferStarter, turnStarterOff, useStarterOff } from "../lib/categoryStarter.ts";
import { CategoryPresetPreview } from "./CategoryPresetPreview.tsx";

export function CategoryStarter({
  enabled = true,
  onChanged,
  onOpenUncategorized,
}: {
  enabled?: boolean;
  /** 归类以后刷新订单 / 库存 */
  onChanged?: () => void | Promise<void>;
  /** 打开清单并筛出未分类的 */
  onOpenUncategorized: () => void;
}) {
  const qc = useQueryClient();
  const data = useCategories(enabled).data;
  const off = useStarterOff();
  const [preview, setPreview] = useState<PresetPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ classified: number } | null>(null);

  // 预览收起后页面变短，手机上结果会被顶出屏幕：带回来
  const doneRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!done || busy) return;
    // 等列表刷新、浏览器自己调完滚动位置再带
    const t = window.setTimeout(() => doneRef.current?.scrollIntoView({ block: "nearest" }), 60);
    return () => window.clearTimeout(t);
  }, [done, busy]);

  if (done) {
    const left = data?.uncategorized ?? 0;
    return (
      <section ref={doneRef} className="catstart" aria-label="货物分类" role="status">
        <div className="catstart-row">
          <span>
            分类加好了，归上 <strong>{done.classified}</strong> 单{left ? `，还有 ${left} 单没归上` : "，全部归上了"}。
          </span>
          {left ? (
            <button type="button" className="btn-secondary btn-sm" onClick={onOpenUncategorized}>
              去批量分类
            </button>
          ) : null}
          <button type="button" className="btn-ghost btn-sm" onClick={() => setDone(null)}>
            知道了
          </button>
        </div>
      </section>
    );
  }
  if (!enabled || !shouldOfferStarter(data, off)) return null;

  async function open() {
    setBusy(true);
    setError("");
    const r = await fetchPresetPreview();
    setBusy(false);
    if (r.ok) setPreview(r);
    else setError(r.message);
  }

  async function confirm() {
    setBusy(true);
    setError("");
    const r = await addCategoryPresets();
    if (r.ok) {
      setDone({ classified: r.classified });
      setPreview(null);
      await Promise.all([qc.invalidateQueries({ queryKey: CATEGORIES_KEY }), onChanged?.()]).catch(() => undefined);
    } else setError(r.message);
    setBusy(false);
  }

  return (
    <section className="catstart" aria-label="货物分类">
      <div className="catstart-row">
        <span>还没有分类，一键加常用分类并自动归类。</span>
        {preview ? null : (
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void open()}>
            {busy ? "正在算…" : "看看会加什么"}
          </button>
        )}
        <button type="button" className="btn-ghost btn-sm" title="以后要加，去「设置 → 标签与分类」" onClick={() => turnStarterOff()}>
          不再提示
        </button>
      </div>
      {error ? (
        <p className="form-msg form-msg-warn" role="alert">
          {error}
        </p>
      ) : null}
      {preview ? <CategoryPresetPreview preview={preview} busy={busy} onConfirm={() => void confirm()} onCancel={() => setPreview(null)} /> : null}
    </section>
  );
}
