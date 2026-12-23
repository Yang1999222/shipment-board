/** 加常用分类之前的预览：会加哪几类、每类大概归上几单、还剩几单。提示条和设置页共用。 */
import type { PresetPreview } from "../lib/categoriesApi.ts";
import { TagDot } from "./TagChips.tsx";

export function CategoryPresetPreview({
  preview,
  busy,
  onConfirm,
  onCancel,
}: {
  preview: PresetPreview;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const nothing = !preview.added && !preview.keywords && !preview.classified;
  return (
    <div className="catpre" role="group" aria-label="常用分类预览">
      <p className="catpre-sum">
        {nothing ? (
          "常用分类和关键词都已经有了，没有要补的。"
        ) : (
          <>
            {preview.added ? `会新建 ${preview.added} 个分类` : "不用新建分类"}
            {preview.keywords ? `，给已有的同名分类补 ${preview.keywords} 个关键词（原来的词都留着）` : ""}；大概归上 <strong>{preview.classified}</strong> 单，剩{" "}
            <strong>{preview.left}</strong> 单认不准，先空着。手动归过的不动。
          </>
        )}
        {preview.skipped ? ` 一级分类满了，有 ${preview.skipped} 个加不上。` : ""}
      </p>
      {preview.tops.length ? (
        <ul className="catpre-list">
          {preview.tops.map((t) => (
            <li key={t.name}>
              <span className="catpre-top">
                <TagDot color={t.color} />
                {t.name}
                {t.orders ? <span className="catpre-n">约 {t.orders} 单</span> : null}
              </span>
              <span className="catpre-kids">
                {t.children.map((c) => `${c.name}${c.orders ? ` ${c.orders}` : ""}${c.newKeywords ? `（补 ${c.newKeywords} 个词）` : ""}`).join("、")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="catpre-actions">
        {nothing ? null : (
          <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={onConfirm}>
            {busy ? "正在归类…" : "确认添加并归类"}
          </button>
        )}
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          {nothing ? "收起" : "先不加"}
        </button>
      </div>
    </div>
  );
}
