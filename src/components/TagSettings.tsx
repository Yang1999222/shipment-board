/**
 * v2.37.0 设置 · 标签与分类：新建、改名、换颜色、调顺序、删除标签。
 * 顺序就是运单上标签的显示顺序，也是筛选里的顺序。
 * v2.44.0 这些标签就是「转运标签」（怎么运）：常用 6 个一键添加，每个标签可以设关键词自动识别。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SHIPPING_PRESETS } from "../domain/shippingTags.ts";
import {
  TAGS_KEY,
  TAG_COLORS,
  TAG_NAME_MAX,
  addShippingPresets,
  autoApplyTags,
  createTag,
  deleteTag,
  reorderTags,
  updateTag,
  useTags,
  type BoardTag,
} from "../lib/tagsApi.ts";
import { TagChip, TagDot } from "./TagChips.tsx";

export function ColorPicker({ value, onChange, label, disabled }: { value: string; onChange: (c: string) => void; label: string; disabled?: boolean }) {
  return (
    <div className="tagset-colors" role="radiogroup" aria-label={label}>
      {TAG_COLORS.map((c) => (
        <button
          key={c.key}
          type="button"
          role="radio"
          aria-checked={value === c.key}
          aria-label={c.label}
          title={c.label}
          className="tagset-swatch"
          data-color={c.key}
          disabled={disabled}
          onClick={() => onChange(c.key)}
        />
      ))}
    </div>
  );
}

export function TagSettings({ onChanged, onNotify }: { onChanged?: () => void | Promise<void>; onNotify?: (text: string, tone?: "ok" | "error") => void }) {
  const qc = useQueryClient();
  const q = useTags();
  const tags = q.data || [];
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  /** 结果写在底部提示条里：这一页很长，写在固定的一处常常在屏幕外 */
  const say = (text: string, warn = false) => (onNotify ? onNotify(text, warn ? "error" : "ok") : setMsg({ text, warn }));
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  // v2.44.0 编辑中的关键词和自动识别
  const [editWords, setEditWords] = useState("");
  const [editAuto, setEditAuto] = useState(false);
  const missingPresets = SHIPPING_PRESETS.filter((p) => !tags.some((t) => t.preset === p.key));
  const anyRules = tags.some((t) => t.auto && t.keywords?.length);

  async function saveRules(t: BoardTag) {
    await run(
      () => updateTag(t.id, { keywords: editWords, auto: editAuto }),
      (r) => (r.tagged ? `规则已保存，按关键词新打上 ${r.tagged} 单` : "规则已保存"),
      true,
    );
  }

  const refresh = async (ordersToo = false) => {
    await qc.invalidateQueries({ queryKey: TAGS_KEY });
    if (ordersToo) await onChanged?.();
  };

  async function run<T extends { ok: boolean; message?: string }>(job: () => Promise<T>, ok: (r: Extract<T, { ok: true }>) => string, ordersToo = false) {
    if (busy) return null;
    setBusy(true);
    setMsg(null);
    const r = await job();
    if (r.ok) {
      await refresh(ordersToo);
      say(ok(r as Extract<T, { ok: true }>));
    } else say(r.message || "没有保存", true);
    setBusy(false);
    return r.ok ? r : null;
  }

  async function add() {
    const n = name.trim();
    if (!n) return;
    const r = await run(() => createTag(n, color || undefined), () => `已新建标签「${n}」`);
    if (r) {
      setName("");
      setColor("");
    }
  }

  async function rename(t: BoardTag) {
    const n = editName.trim();
    if (!n || n === t.name) {
      setEditing(null);
      return;
    }
    const r = await run(() => updateTag(t.id, { name: n }), () => `已改名为「${n}」`);
    if (r) setEditing(null);
  }

  async function move(index: number, dir: -1 | 1) {
    const j = index + dir;
    if (j < 0 || j >= tags.length) return;
    const ids = tags.map((t) => t.id);
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    // 先在页面上换过来，保存失败再刷新回去
    qc.setQueryData<BoardTag[]>(TAGS_KEY, (prev) => (prev ? ids.map((id) => prev.find((t) => t.id === id)!).filter(Boolean) : prev));
    await run(() => reorderTags(ids), () => "顺序已保存", true);
  }

  return (
    <div className="tagset">
      <p className="field-hint">
        转运标签说明「这票怎么运」，比如「带电」「易碎」「液体」，一票可以有好几个。可以手动在订单详情里打，也可以给标签设关键词：商品名里有这些词就自动打上（新订单、每天同步时都会识别；自动打的被你去掉后不会再打回来）。清单和我的转运可以按标签筛选，搜索框也能搜标签名。
      </p>

      <div className="tagset-tools">
        {missingPresets.length ? (
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            title={missingPresets.map((p) => `${p.icon} ${p.name}：${p.hint}`).join("\n")}
            onClick={() =>
              void run(
                () => addShippingPresets(),
                (r) =>
                  [
                    r.added ? `新建 ${r.added} 个` : "",
                    r.linked ? `已有同名的 ${r.linked} 个挂上图标和关键词` : "",
                    r.tagged ? `按关键词打上 ${r.tagged} 单` : "",
                  ]
                    .filter(Boolean)
                    .join("，") || "常用转运标签都已经有了",
                true,
              )
            }
          >
            添加常用转运标签（{missingPresets.map((p) => p.name).join("、")}）
          </button>
        ) : null}
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busy || !anyRules}
          title={anyRules ? "按各标签的关键词，把所有订单再识别一遍" : "先给标签设关键词并开启自动识别"}
          onClick={() =>
            void run(
              () => autoApplyTags(),
              (r) => (r.tagged ? `识别完成：给 ${r.orders} 单打上 ${r.tagged} 个标签` : "识别完成：没有需要新打的"),
              true,
            )
          }
        >
          按关键词识别全部订单
        </button>
      </div>

      <form
        className="tagset-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          value={name}
          maxLength={TAG_NAME_MAX}
          placeholder="新标签名"
          aria-label="新标签名"
          onChange={(e) => setName(e.target.value)}
        />
        <ColorPicker value={color} onChange={setColor} label="新标签颜色（不选就自动配色）" disabled={busy} />
        <button type="submit" className="btn-secondary btn-sm" disabled={busy || !name.trim()}>
          添加标签
        </button>
      </form>

      {msg ? (
        <p className={msg.warn ? "form-msg form-msg-warn" : "form-msg"} role="status">
          {msg.text}
        </p>
      ) : null}

      {q.isLoading ? <p className="field-hint">读取中…</p> : null}
      {q.isError ? <p className="form-msg form-msg-warn">读不到标签：{String((q.error as Error)?.message || q.error)}</p> : null}
      {!q.isLoading && !tags.length && !q.isError ? <p className="tagset-empty">还没有标签。</p> : null}

      {tags.length ? (
        <ul className="tagset-list" aria-label="标签列表">
          {tags.map((t, i) => (
            <li key={t.id} className="tagset-row">
              <div className="tagset-main">
                <TagDot color={t.color} />
                {editing === t.id ? (
                  <form
                    className="tagset-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void rename(t);
                    }}
                  >
                    <input
                      autoFocus
                      value={editName}
                      maxLength={TAG_NAME_MAX}
                      aria-label={`「${t.name}」的新名字`}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditing(null);
                      }}
                    />
                    <button type="submit" className="btn-secondary btn-sm" disabled={busy}>
                      保存
                    </button>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(null)}>
                      取消
                    </button>
                  </form>
                ) : (
                  <>
                    <TagChip tag={t} size="md" />
                    <span className="tagset-count">{t.count ? `${t.count} 单` : "未使用"}</span>
                    {t.auto && t.keywords?.length ? (
                      <span className="tagset-rule" title={t.keywords.join("、")}>
                        自动识别：{t.keywords.slice(0, 4).join("、")}
                        {t.keywords.length > 4 ? ` 等 ${t.keywords.length} 个` : ""}
                      </span>
                    ) : null}
                  </>
                )}
              </div>
              {editing === t.id ? (
                <ColorPicker
                  value={t.color}
                  label={`「${t.name}」的颜色`}
                  disabled={busy}
                  onChange={(c) => void run(() => updateTag(t.id, { color: c }), () => "颜色已保存")}
                />
              ) : null}
              {editing === t.id ? (
                <form
                  className="tagset-rules"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveRules(t);
                  }}
                >
                  <label className="tagset-rules-words">
                    关键词（商品名里有就算，用逗号或顿号隔开）
                    <input
                      value={editWords}
                      placeholder="例如：电池、充电宝、battery"
                      onChange={(e) => setEditWords(e.target.value)}
                    />
                  </label>
                  <label className="tagset-rules-auto">
                    <input type="checkbox" checked={editAuto} onChange={(e) => setEditAuto(e.target.checked)} />
                    自动识别
                  </label>
                  <button type="submit" className="btn-secondary btn-sm" disabled={busy}>
                    保存规则
                  </button>
                </form>
              ) : null}
              {confirmDel === t.id ? (
                <div className="tagset-confirm" role="alert">
                  <span>
                    删除「{t.name}」？{t.count ? `会从 ${t.count} 单上去掉，` : ""}运单本身不受影响。
                  </span>
                  <button
                    type="button"
                    className="btn-danger-ghost btn-sm"
                    disabled={busy}
                    onClick={async () => {
                      const r = await run(() => deleteTag(t.id), (x) => `已删除「${t.name}」${x.removedFrom ? `，从 ${x.removedFrom} 单上去掉` : ""}`, true);
                      if (r) setConfirmDel(null);
                    }}
                  >
                    确认删除
                  </button>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirmDel(null)}>
                    取消
                  </button>
                </div>
              ) : (
                <div className="tagset-actions">
                  <button type="button" className="tagset-icon" aria-label={`上移「${t.name}」`} title="上移" disabled={busy || i === 0} onClick={() => void move(i, -1)}>
                    ↑
                  </button>
                  <button
                    type="button"
                    className="tagset-icon"
                    aria-label={`下移「${t.name}」`}
                    title="下移"
                    disabled={busy || i === tags.length - 1}
                    onClick={() => void move(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setEditing(editing === t.id ? null : t.id);
                      setEditName(t.name);
                      setEditWords((t.keywords || []).join("、"));
                      setEditAuto(Boolean(t.auto));
                      setConfirmDel(null);
                    }}
                  >
                    {editing === t.id ? "收起" : "编辑"}
                  </button>
                  <button
                    type="button"
                    className="btn-danger-ghost btn-sm"
                    onClick={() => {
                      setConfirmDel(t.id);
                      setEditing(null);
                    }}
                  >
                    删除
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
