/**
 * v2.37.0 给一单打标签（订单详情抽屉、运单详情页）。
 * 点「＋ 标签」展开：点标签就加上 / 去掉，马上保存；也能直接新建一个并打上。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ORDER_TAG_MAX, TAGS_KEY, TAG_NAME_MAX, createTag, setOrderTags, useTags, type BoardTag } from "../lib/tagsApi.ts";
import { TagChip, TagDot } from "./TagChips.tsx";

export function OrderTagPicker({
  orderId,
  tagIds,
  onChanged,
}: {
  orderId: string;
  tagIds: string[] | undefined;
  /** 保存后刷新订单列表（列表里的标签跟着变） */
  onChanged?: () => void | Promise<void>;
}) {
  const qc = useQueryClient();
  const all = useTags();
  const [ids, setIds] = useState<string[]>(tagIds || []);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [draft, setDraft] = useState("");
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  // 列表刷新带来新的 tagIds 时跟上（自己刚保存的也会走到这里，结果一样）
  const key = `${orderId}|${(tagIds || []).join(",")}`;
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setIds(tagIds || []);
  }

  const tags: BoardTag[] = all.data || [];
  const byId = new Map(tags.map((t) => [t.id, t]));
  const current = ids.map((id) => byId.get(id)).filter((t): t is BoardTag => Boolean(t));

  async function save(next: string[]) {
    if (busy) return;
    setBusy(true);
    setMsg("");
    const before = ids;
    setIds(next);
    const r = await setOrderTags(orderId, next);
    if (!r.ok) {
      setIds(before);
      setMsg(r.message);
    } else {
      setIds(r.tagIds);
      void qc.invalidateQueries({ queryKey: TAGS_KEY });
      await onChanged?.();
    }
    setBusy(false);
  }

  function toggle(id: string) {
    if (ids.includes(id)) void save(ids.filter((x) => x !== id));
    else if (ids.length >= ORDER_TAG_MAX) setMsg(`一单最多 ${ORDER_TAG_MAX} 个标签`);
    else void save([...ids, id]);
  }

  async function addNew() {
    const name = draft.trim();
    if (!name || busy) return;
    const same = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (same) {
      setDraft("");
      if (!ids.includes(same.id)) toggle(same.id);
      return;
    }
    if (ids.length >= ORDER_TAG_MAX) {
      setMsg(`一单最多 ${ORDER_TAG_MAX} 个标签`);
      return;
    }
    setBusy(true);
    setMsg("");
    const r = await createTag(name);
    setBusy(false);
    if (!r.ok) {
      setMsg(r.message);
      return;
    }
    setDraft("");
    await qc.invalidateQueries({ queryKey: TAGS_KEY });
    await save([...ids, r.tag.id]);
  }

  return (
    <div className="otp" data-open={open ? "1" : undefined}>
      <div className="otp-line">
        <span className="otp-label">标签</span>
        {current.length ? (
          current.map((t) => (
            <span key={t.id} className="otp-current">
              <TagChip tag={t} />
              <button type="button" className="otp-x" aria-label={`去掉标签 ${t.name}`} disabled={busy} onClick={() => toggle(t.id)}>
                ×
              </button>
            </span>
          ))
        ) : (
          <span className="otp-none">还没有</span>
        )}
        <button
          ref={toggleRef}
          type="button"
          className="otp-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "完成" : "＋ 标签"}
        </button>
      </div>
      {open ? (
        <div
          id={panelId}
          className="otp-panel"
          role="group"
          aria-label="选择标签"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
              toggleRef.current?.focus();
            }
          }}
        >
          {all.isLoading ? <p className="field-hint">读取标签…</p> : null}
          {tags.length ? (
            <div className="otp-options">
              {tags.map((t) => (
                <button key={t.id} type="button" className="otp-option" aria-pressed={ids.includes(t.id)} disabled={busy} onClick={() => toggle(t.id)}>
                  <TagDot color={t.color} />
                  {t.name}
                </button>
              ))}
            </div>
          ) : !all.isLoading ? (
            <p className="field-hint">还没有标签。在下面输入名字直接新建，或到「设置 · 标签与分类」统一管理。</p>
          ) : null}
          <form
            className="otp-new"
            onSubmit={(e) => {
              e.preventDefault();
              void addNew();
            }}
          >
            <input
              value={draft}
              maxLength={TAG_NAME_MAX}
              placeholder="新标签名，回车添加"
              aria-label="新标签名"
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="btn-ghost btn-sm" disabled={busy || !draft.trim()}>
              新建并打上
            </button>
          </form>
        </div>
      ) : null}
      {msg ? (
        <p className="form-msg form-msg-warn" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
