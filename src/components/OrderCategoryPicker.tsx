/**
 * v2.47.0 订单的货物分类（订单详情抽屉、运单详情）：一行「分类 [分类块] [下拉]」。
 * 每单只归 1 个二级分类；选「未分类」= 手动设成未分类，以后不再按关键词自动归。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CATEGORIES_KEY, categoryPath, categoryTree, setOrderCategory, useCategories } from "../lib/categoriesApi.ts";
import { CategoryChip } from "./TagChips.tsx";

export function OrderCategoryPicker({
  orderId,
  categoryId,
  onChanged,
}: {
  orderId: string;
  categoryId: string | null | undefined;
  onChanged?: () => void | Promise<void>;
}) {
  const qc = useQueryClient();
  const all = useCategories();
  const list = all.data?.categories || [];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // 保存后列表刷新前先显示刚选的
  const [local, setLocal] = useState<{ base: string; value: string } | null>(null);
  const base = categoryId || "";
  const value = local && local.base === base ? local.value : base;
  if (!list.some((c) => c.parentId)) return null;
  const cur = value ? list.find((c) => c.id === value) : null;
  const top = cur?.parentId ? list.find((c) => c.id === cur.parentId) : null;

  async function change(next: string) {
    setBusy(true);
    setMsg("");
    const r = await setOrderCategory(orderId, next || null);
    setBusy(false);
    if (!r.ok) {
      setMsg(r.message);
      return;
    }
    setLocal({ base, value: next });
    await qc.invalidateQueries({ queryKey: CATEGORIES_KEY });
    await onChanged?.();
  }

  return (
    <div className="ocp">
      <span className="otp-label">分类</span>
      {cur ? <CategoryChip category={{ name: cur.name, path: categoryPath(list, cur.id), color: top?.color || cur.color }} /> : <span className="otp-none">未分类</span>}
      <select className="ocp-select" aria-label="货物分类" value={value} disabled={busy} onChange={(e) => void change(e.target.value)}>
        <option value="">未分类</option>
        {categoryTree(list).map(({ node, children }) =>
          children.length ? (
            <optgroup key={node.id} label={node.name}>
              {children.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          ) : null,
        )}
      </select>
      {msg ? (
        <span className="form-msg form-msg-warn" role="alert">
          {msg}
        </span>
      ) : null}
    </div>
  );
}
