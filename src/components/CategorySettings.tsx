/**
 * v2.47.0 设置 · 标签与分类 · 货物分类（Stitch v1.7.1 `78.md` 第四节）。
 * 左：两级树（顶上固定「未分类 · N 票 · 批量分类」），拖动或上下移调顺序；右：选中分类的名字、颜色（一级）、
 * 关键词和自动归类（二级）、合并到…、删除（里面有单时先选移到哪）。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { UNSOLD_DAYS_MAX } from "../../shared/domain/brand.ts";
import { CATEGORY_CHILD_MAX, moveId, planPresets } from "../domain/categories.ts";
import {
  CATEGORIES_KEY,
  CATEGORY_NAME_MAX,
  CATEGORY_TOP_MAX,
  addCategoryPresets,
  autoApplyCategories,
  categoryPath,
  categoryTree,
  createCategory,
  deleteCategory,
  fetchPresetPreview,
  mergeCategory,
  reorderCategories,
  updateCategory,
  useCategories,
  type BoardCategory,
  type PresetPreview,
} from "../lib/categoriesApi.ts";
import { CategoryPresetPreview } from "./CategoryPresetPreview.tsx";
import { CategoryChip, TagDot } from "./TagChips.tsx";
import { ColorPicker } from "./TagSettings.tsx";

type Result = { ok: boolean; message?: string };

export function CategorySettings({ onChanged, onOpenUncategorized, onNotify }: { onChanged?: () => void | Promise<void>; onOpenUncategorized?: () => void; onNotify?: (text: string, tone?: "ok" | "error") => void }) {
  const qc = useQueryClient();
  const q = useCategories();
  const list = q.data?.categories || [];
  const tree = categoryTree(list);
  const tops = tree.map((t) => t.node);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // v2.49.0 拖拽排序：只在同一层里换位置（一级和一级、同一个一级下面的二级）
  const [drag, setDrag] = useState<{ id: string; parentId: string | null } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  /** 结果写在底部提示条里：这一页很长，写在固定的一处常常在屏幕外 */
  const say = (text: string, warn = false) => (onNotify ? onNotify(text, warn ? "error" : "ok") : setMsg({ text, warn }));
  const [newTop, setNewTop] = useState("");
  const [newChild, setNewChild] = useState("");
  const [form, setForm] = useState<{ id: string; name: string; words: string; auto: boolean; days: string } | null>(null);
  const [mergeInto, setMergeInto] = useState("");
  const [delOpen, setDelOpen] = useState(false);
  const [moveTo, setMoveTo] = useState("__none");

  const cur = sel ? list.find((c) => c.id === sel) || null : null;
  const f = cur && form?.id === cur.id ? form : cur ? { id: cur.id, name: cur.name, words: cur.keywords.join("、"), auto: cur.auto, days: cur.unsoldDays == null ? "" : String(cur.unsoldDays) } : null;
  // 预设里有、这里还没有的（分类，和同名分类缺的关键词）；补不补由用户点
  const gap = planPresets(list, true);
  const canAdd = q.data && (gap.added > 0 || gap.keywords > 0);
  const [preview, setPreview] = useState<PresetPreview | null>(null);
  const anyRules = list.some((c) => c.parentId && c.auto && c.keywords.length);
  const leaves = tree.flatMap(({ node, children }) => children.map((c) => ({ c, top: node })));

  async function run<T extends Result>(job: () => Promise<T>, ok: (r: Extract<T, { ok: true }>) => string, ordersToo = false): Promise<T | null> {
    if (busy) return null;
    setBusy(true);
    setMsg(null);
    const r = await job();
    if (r.ok) {
      await qc.invalidateQueries({ queryKey: CATEGORIES_KEY });
      if (ordersToo) await onChanged?.();
      say(ok(r as Extract<T, { ok: true }>));
    } else say(r.message || "没有保存", true);
    setBusy(false);
    return r.ok ? r : null;
  }

  const pick = (id: string) => {
    setSel(id);
    setForm(null);
    setMergeInto("");
    setDelOpen(false);
    setMoveTo("__none");
    setNewChild("");
  };

  async function move(siblings: BoardCategory[], i: number, dir: -1 | 1, parentId: string | null) {
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    const ids = siblings.map((s) => s.id);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await run(() => reorderCategories(parentId, ids), () => "顺序已保存");
  }

  async function dropOn(siblings: BoardCategory[], target: BoardCategory, parentId: string | null) {
    const from = drag;
    setDrag(null);
    setOver(null);
    if (!from || from.parentId !== parentId) return;
    const ids = moveId(
      siblings.map((s) => s.id),
      from.id,
      target.id,
    );
    if (ids) await run(() => reorderCategories(parentId, ids), () => "顺序已保存");
  }

  const sameLayer = (parentId: string | null) => drag !== null && drag.parentId === parentId;

  const row = (c: BoardCategory, color: string, siblings: BoardCategory[], i: number, parentId: string | null) => (
    <div
      className="catset-row"
      data-depth={parentId ? 1 : 0}
      data-selected={sel === c.id ? "true" : undefined}
      data-dragging={drag?.id === c.id ? "true" : undefined}
      data-drag-over={over === c.id && drag?.id !== c.id ? "true" : undefined}
      draggable={!busy && siblings.length > 1}
      title={siblings.length > 1 ? "按住拖动可以调顺序" : undefined}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", c.id);
        setDrag({ id: c.id, parentId });
      }}
      onDragEnd={() => {
        setDrag(null);
        setOver(null);
      }}
      onDragOver={(e) => {
        if (!sameLayer(parentId)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        if (over !== c.id) setOver(c.id);
      }}
      onDrop={(e) => {
        if (!sameLayer(parentId)) return;
        e.preventDefault();
        e.stopPropagation();
        void dropOn(siblings, c, parentId);
      }}
    >
      {siblings.length > 1 ? (
        <span className="catset-grip" aria-hidden="true">
          ⠿
        </span>
      ) : null}
      <button type="button" className="catset-pick" aria-pressed={sel === c.id} onClick={() => pick(c.id)}>
        {parentId ? <span className="catset-branch" aria-hidden="true" /> : <TagDot color={color} />}
        <span className="catset-name">{c.name}</span>
        {c.auto && c.keywords.length ? (
          <span className="catset-auto" title={`自动归类：${c.keywords.join("、")}`}>
            自动
          </span>
        ) : null}
        <span className="catset-n">{c.count}</span>
      </button>
      <span className="catset-move">
        <button type="button" className="tagset-icon" aria-label={`上移「${c.name}」`} title="上移" disabled={busy || i === 0} onClick={() => void move(siblings, i, -1, parentId)}>
          ↑
        </button>
        <button
          type="button"
          className="tagset-icon"
          aria-label={`下移「${c.name}」`}
          title="下移"
          disabled={busy || i === siblings.length - 1}
          onClick={() => void move(siblings, i, 1, parentId)}
        >
          ↓
        </button>
      </span>
    </div>
  );

  const isTop = cur ? !cur.parentId : false;
  const kids = cur && isTop ? tree.find((t) => t.node.id === cur.id)?.children || [] : [];
  const mergeTargets = cur ? (isTop ? tops.filter((t) => t.id !== cur.id) : leaves.map((l) => l.c).filter((c) => c.id !== cur.id)) : [];

  return (
    <div className="catset">
      <p className="field-hint">
        货物分类说明「这票是什么」，两层：一级（最多 {CATEGORY_TOP_MAX} 个，各有颜色）下面分二级，二级跟一级的颜色。每单只归一个二级分类；
        给二级设关键词后，商品名命中就自动归进去（新订单、每天同步时都会归；你手动改过的不会被改回去）。清单能按分类筛选，也能勾选几票一起归类。
      </p>

      <div className="tagset-tools">
        {canAdd && !preview ? (
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            title="先看会加什么，确认了才加"
            onClick={() => {
              setBusy(true);
              setMsg(null);
              void fetchPresetPreview(true).then((r) => {
                setBusy(false);
                if (r.ok) setPreview(r);
                else say(r.message, true);
              });
            }}
          >
            {list.length ? "补上常用分类和关键词…" : "添加常用分类…"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busy || !anyRules}
          title={anyRules ? "把还没归类的订单按关键词再归一遍（手动设过的不动）" : "先给二级分类设关键词"}
          onClick={() => void run(() => autoApplyCategories(), (r) => (r.classified ? `归类完成：${r.classified} 单` : "归类完成：没有能新归进去的"), true)}
        >
          按关键词归类未分类的单
        </button>
      </div>

      {preview ? (
        <CategoryPresetPreview
          preview={preview}
          busy={busy}
          onCancel={() => setPreview(null)}
          onConfirm={() =>
            void run(
              () => addCategoryPresets(true),
              (r) =>
                [
                  r.added ? `新建 ${r.added} 个分类` : "",
                  r.keywords ? `补了 ${r.keywords} 个关键词` : "",
                  r.skipped ? `一级满了，${r.skipped} 个没加` : "",
                  r.classified ? `归类 ${r.classified} 单` : "没有新归上的单",
                ]
                  .filter(Boolean)
                  .join("，"),
              true,
            ).then((r) => r && setPreview(null))
          }
        />
      ) : null}

      {msg ? (
        <p className={msg.warn ? "form-msg form-msg-warn" : "form-msg"} role="status">
          {msg.text}
        </p>
      ) : null}
      {q.isError ? <p className="form-msg form-msg-warn">读不到货物分类：{String((q.error as Error)?.message || q.error)}</p> : null}

      <div className="catset-split">
        <div className="catset-tree">
          <div className="catset-none" data-tone={q.data?.uncategorized ? "amber" : undefined}>
            <span>
              待分类 · <strong>{q.data?.uncategorized ?? 0}</strong> 单
            </span>
            {onOpenUncategorized && q.data?.uncategorized ? (
              <button type="button" className="tm-link" onClick={onOpenUncategorized} title="到清单里筛出待分类的，勾选后「归类到…」">
                批量分类 ›
              </button>
            ) : null}
          </div>
          {tree.length ? (
            <ul className="catset-list" aria-label="货物分类">
              {tree.map(({ node, children }, i) => (
                <li key={node.id}>
                  {row(node, node.color, tops, i, null)}
                  {children.length ? (
                    <ul>
                      {children.map((c, k) => (
                        <li key={c.id}>{row(c, node.color, children, k, node.id)}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : !q.isLoading ? (
            <p className="tagset-empty">还没有分类。可以先「添加常用分类…」再改。</p>
          ) : null}
          <form
            className="catset-add"
            onSubmit={(e) => {
              e.preventDefault();
              const n = newTop.trim();
              if (n) void run(() => createCategory({ name: n }), () => `已新建一级分类「${n}」`).then((r) => r && setNewTop(""));
            }}
          >
            <input
              value={newTop}
              maxLength={CATEGORY_NAME_MAX}
              placeholder={tops.length >= CATEGORY_TOP_MAX ? `一级最多 ${CATEGORY_TOP_MAX} 个` : "新一级分类名"}
              aria-label="新一级分类名"
              disabled={tops.length >= CATEGORY_TOP_MAX}
              onChange={(e) => setNewTop(e.target.value)}
            />
            <button type="submit" className="btn-secondary btn-sm" disabled={busy || !newTop.trim() || tops.length >= CATEGORY_TOP_MAX}>
              添加一级
            </button>
          </form>
        </div>

        <div className="catset-detail" aria-live="polite">
          {!cur || !f ? (
            <p className="field-hint">在左边选一个分类来改名、{tops.length ? "换颜色、设关键词、合并或删除" : "设置"}。</p>
          ) : (
            <>
              <header className="catset-detail-head">
                <CategoryChip category={{ name: cur.name, path: categoryPath(list, cur.id), color: cur.color }} size="md" />
                <span className="catset-path">{categoryPath(list, cur.id)}</span>
                <span className="catset-n">{cur.count} 单</span>
              </header>

              <form
                className="catset-field"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = f.name.trim();
                  if (n && n !== cur.name) void run(() => updateCategory(cur.id, { name: n }), () => `已改名为「${n}」`);
                }}
              >
                <label>
                  名字
                  <input value={f.name} maxLength={CATEGORY_NAME_MAX} onChange={(e) => setForm({ ...f, name: e.target.value })} />
                </label>
                <button type="submit" className="btn-secondary btn-sm" disabled={busy || !f.name.trim() || f.name.trim() === cur.name}>
                  改名
                </button>
              </form>

              {isTop ? (
                <div className="catset-field">
                  <span className="catset-k">颜色（下面的二级跟着变）</span>
                  <ColorPicker value={cur.color} label={`「${cur.name}」的颜色`} disabled={busy} onChange={(c) => void run(() => updateCategory(cur.id, { color: c }), () => "颜色已保存")} />
                </div>
              ) : (
                <form
                  className="catset-field catset-rules"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(
                      () => updateCategory(cur.id, { keywords: f.words, auto: f.auto }),
                      (r) => (r.classified ? `规则已保存，新归进来 ${r.classified} 单` : "规则已保存"),
                      true,
                    );
                  }}
                >
                  <label>
                    关键词（商品名里有就归进来，用逗号或顿号隔开）
                    <textarea rows={2} value={f.words} placeholder="例如：耳机、音箱、earbuds" onChange={(e) => setForm({ ...f, words: e.target.value })} />
                  </label>
                  <label className="tagset-rules-auto">
                    <input type="checkbox" checked={f.auto} onChange={(e) => setForm({ ...f, auto: e.target.checked })} />
                    自动归类
                  </label>
                  <button type="submit" className="btn-secondary btn-sm" disabled={busy}>
                    保存规则
                  </button>
                </form>
              )}

              <form
                className="catset-field"
                onSubmit={(e) => {
                  e.preventDefault();
                  const days = f.days.trim();
                  void run(() => updateCategory(cur.id, { unsoldDays: days || null }), () => (days ? `压货天数已设为 ${days} 天` : "压货天数改回用上一级的")).then((r) => {
                    if (r) void qc.invalidateQueries({ queryKey: ["trade"] });
                  });
                }}
              >
                <label>
                  压货天数（留空 = 用{isTop ? "默认的" : "一级分类的"}；品牌单独设过的以品牌为准）
                  <input type="number" min={1} max={UNSOLD_DAYS_MAX} inputMode="numeric" value={f.days} placeholder="没单独设" onChange={(e) => setForm({ ...f, days: e.target.value })} />
                </label>
                <button type="submit" className="btn-secondary btn-sm" disabled={busy || f.days.trim() === (cur.unsoldDays == null ? "" : String(cur.unsoldDays))}>
                  保存天数
                </button>
              </form>

              {isTop ? (
                <form
                  className="catset-field"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const n = newChild.trim();
                    if (n) void run(() => createCategory({ name: n, parentId: cur.id }), () => `已在「${cur.name}」下新建「${n}」`).then((r) => r && setNewChild(""));
                  }}
                >
                  <label>
                    在「{cur.name}」下加二级
                    <input
                      value={newChild}
                      maxLength={CATEGORY_NAME_MAX}
                      placeholder={kids.length >= CATEGORY_CHILD_MAX ? `最多 ${CATEGORY_CHILD_MAX} 个` : "二级分类名"}
                      disabled={kids.length >= CATEGORY_CHILD_MAX}
                      onChange={(e) => setNewChild(e.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn-secondary btn-sm" disabled={busy || !newChild.trim()}>
                    添加二级
                  </button>
                </form>
              ) : null}

              {mergeTargets.length ? (
                <div className="catset-field">
                  <label>
                    合并到…
                    <select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)}>
                      <option value="">选一个{isTop ? "一级" : "二级"}分类</option>
                      {mergeTargets.map((t) => (
                        <option key={t.id} value={t.id}>
                          {categoryPath(list, t.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy || !mergeInto}
                    title={isTop ? "下面的二级挪过去，同名的二级合成一个" : "单和关键词都并过去，然后删掉这个分类"}
                    onClick={() =>
                      void run(
                        () => mergeCategory(cur.id, mergeInto),
                        (r) => `已把「${cur.name}」合并到「${list.find((x) => x.id === mergeInto)?.name || ""}」（${r.moved} 单）`,
                        true,
                      ).then((r) => r && setSel(mergeInto))
                    }
                  >
                    合并
                  </button>
                </div>
              ) : null}

              <div className="catset-danger">
                {isTop && kids.length ? (
                  <p className="field-hint">下面还有 {kids.length} 个二级分类：先删掉它们或合并到别的一级，才能删「{cur.name}」。</p>
                ) : !delOpen ? (
                  <button type="button" className="btn-danger-ghost btn-sm" onClick={() => setDelOpen(true)}>
                    删除「{cur.name}」
                  </button>
                ) : (
                  <div className="tagset-confirm" role="alert">
                    {cur.count ? (
                      <label>
                        里面的 {cur.count} 单移到
                        <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                          <option value="__none">未分类</option>
                          {leaves
                            .filter((l) => l.c.id !== cur.id)
                            .map((l) => (
                              <option key={l.c.id} value={l.c.id}>
                                {l.top.name} › {l.c.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    ) : (
                      <span>删除「{cur.name}」？没有订单归在这里。</span>
                    )}
                    <button
                      type="button"
                      className="btn-danger-ghost btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => deleteCategory(cur.id, cur.count ? (moveTo === "__none" ? null : moveTo) : undefined),
                          () => `已删除「${cur.name}」`,
                          true,
                        ).then((r) => r && setSel(null))
                      }
                    >
                      确认删除
                    </button>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setDelOpen(false)}>
                      取消
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
