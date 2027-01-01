import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { TrashIcon } from "./DeleteShipmentsDialog.tsx";
import {
  TRASH_KEY,
  TRASH_WARN_DAYS,
  fetchTrash,
  formatDeletedAt,
  matchTrash,
  purgeTrash,
  type TrashEntry,
} from "../lib/trashApi.ts";
import { useNow } from "../lib/useNow.ts";

type Filter = "all" | "expiring";

/**
 * v2.31.0 设置 · 最近删除（Stitch「设置 · 最近删除」）：删掉的运单保留 30 天，
 * 可恢复或永久删除；剩 ≤7 天标黄。恢复走 App 的 restoreDeleted（提示条在页面底部）。
 */
export function TrashSettings({
  onRestore,
  onNotify,
}: {
  onRestore: (ids: string[]) => Promise<boolean>;
  onNotify: (text: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: TRASH_KEY, queryFn: fetchTrash, staleTime: 5_000 });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ ids: string[] | "all"; titles: string[] } | null>(null);
  const items = useMemo(() => q.data?.items ?? [], [q.data]);
  const days = q.data?.days ?? 30;
  const expiring = items.filter((e) => e.daysLeft <= TRASH_WARN_DAYS);
  const shown = (filter === "expiring" ? expiring : items).filter((e) => matchTrash(e, search));
  const pickedShown = shown.filter((e) => picked.has(e.id));
  const allPicked = shown.length > 0 && pickedShown.length === shown.length;
  const now = useNow();

  const refresh = () => qc.invalidateQueries({ queryKey: TRASH_KEY });
  const pick = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function restore(ids: string[]) {
    if (busy || !ids.length) return;
    setBusy(true);
    await onRestore(ids);
    setPicked(new Set());
    await refresh();
    setBusy(false);
  }

  async function purge(ids: string[] | "all") {
    setBusy(true);
    try {
      const r = await purgeTrash(ids);
      onNotify(`已永久删除 ${r.purged} 个运单`);
      setPicked(new Set());
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setConfirm(null);
      await refresh();
      setBusy(false);
    }
  }

  const askPurge = (list: TrashEntry[] | "all") =>
    setConfirm(list === "all" ? { ids: "all", titles: [] } : { ids: list.map((e) => e.id), titles: list.map((e) => e.title) });

  return (
    <div className="trash">

      <div className="trash-main">
        <header className="trash-head">
          <div>
            <h4>最近删除</h4>
            <p>删除的运单在此保留 {days} 天，到期后永久清除</p>
          </div>
          <button type="button" className="btn-danger-ghost btn-sm" disabled={busy || !items.length} onClick={() => askPurge("all")}>
            <TrashIcon /> 清空全部
          </button>
        </header>

        <div className="trash-tools">
          <input
            type="search"
            className="trash-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索商品名、单号"
            aria-label="搜索最近删除"
          />
          <div className="trash-filter" role="group" aria-label="筛选">
            <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              全部 <span>{items.length}</span>
            </button>
            <button type="button" aria-pressed={filter === "expiring"} onClick={() => setFilter("expiring")}>
              {TRASH_WARN_DAYS} 天内到期 <span>{expiring.length}</span>
            </button>
          </div>
        </div>

        {pickedShown.length ? (
          <div className="fwd-selbar trash-selbar" role="region" aria-label="已选">
            <span className="fwd-selbar-n">
              已选 <b>{pickedShown.length}</b> 项
            </span>
            <span className="fwd-selbar-actions">
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void restore(pickedShown.map((e) => e.id))}>
                ↺ 恢复
              </button>
              <button type="button" className="btn-danger-ghost btn-sm" disabled={busy} onClick={() => askPurge(pickedShown)}>
                永久删除
              </button>
            </span>
          </div>
        ) : null}

        {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
        <div className="fwd-table-wrap trash-table-wrap">
          <table className="fwd-table trash-table">
            <thead>
              <tr>
                <th className="fwd-pick">
                  <label className="pick-hit">
                    <input
                      type="checkbox"
                      aria-label="全选"
                      checked={allPicked}
                      disabled={!shown.length}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setPicked(on ? new Set(shown.map((x) => x.id)) : new Set());
                      }}
                    />
                  </label>
                </th>
                <th>商品</th>
                <th>单号</th>
                <th>删除前状态</th>
                <th>删除时间</th>
                <th>剩余天数</th>
                <th className="fwd-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => {
                const warn = e.daysLeft <= TRASH_WARN_DAYS;
                return (
                  <tr key={e.id} data-picked={picked.has(e.id) || undefined}>
                    <td className="fwd-pick">
                      <label className="pick-hit"><input type="checkbox" aria-label={`选择 ${e.title}`} checked={picked.has(e.id)} onChange={(x) => pick(e.id, x.target.checked)} /></label>
                    </td>
                    <td className="fwd-c-item">
                      <div className="fwd-item">
                        <span className="fwd-thumb" aria-hidden="true">
                          {[...e.title][0]}
                        </span>
                        <span className="fwd-cell2">
                          <strong title={e.title}>{e.title}</strong>
                          <small>{e.platform || "—"}</small>
                        </span>
                      </div>
                    </td>
                    <td data-label="单号">{e.trackingNo ? <code className="trash-no">{e.trackingNo}</code> : <span className="field-hint">没有单号</span>}</td>
                    <td data-label="删除前状态">
                      <span className="fwd-chip" data-tone="neutral">
                        {e.stageBefore || "—"}
                      </span>
                    </td>
                    <td data-label="删除时间" className="fwd-when">
                      {formatDeletedAt(e.deletedAt, now)}
                    </td>
                    <td data-label="剩余天数">
                      <span className="trash-days" data-warn={warn || undefined}>
                        {e.daysLeft > 0 ? `剩 ${e.daysLeft} 天` : "今天清除"}
                      </span>
                    </td>
                    <td className="fwd-act">
                      <span className="fwd-act-row">
                        <button type="button" className="fwd-link" disabled={busy} onClick={() => void restore([e.id])}>
                          ↺ 恢复
                        </button>
                        <button type="button" className="fwd-link trash-purge" disabled={busy} onClick={() => askPurge([e])}>
                          永久删除
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!shown.length ? (
                <tr>
                  <td colSpan={7} className="fwd-empty">
                    {q.isLoading
                      ? "读取中…"
                      : items.length
                        ? "没有符合条件的运单。"
                        : `最近没有删除过运单。删掉的运单会在这里保留 ${days} 天。`}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <aside className="trash-rules" aria-label="最近删除规则">
        <h4>
          <span aria-hidden="true">ⓘ</span> 最近删除规则
        </h4>
        <ul>
          <li>恢复后运单回到原列表并重新同步轨迹，日历和待办事项一并恢复；</li>
          <li>关联账单若当时选择同时删除，也一并恢复；</li>
          <li>「永久删除」和「清空全部」需二次确认，且不可撤销；</li>
          <li>剩余天数 ≤{TRASH_WARN_DAYS} 天时标黄提醒。</li>
        </ul>
      </aside>

      {confirm ? (
        <ConfirmDialog
          title={confirm.ids === "all" ? `清空全部 ${items.length} 个运单？` : `永久删除 ${confirm.titles.length} 个运单？`}
          confirmLabel={busy ? "删除中…" : confirm.ids === "all" ? "清空全部" : "永久删除"}
          tone="danger"
          onCancel={() => (busy ? undefined : setConfirm(null))}
          onConfirm={() => void purge(confirm.ids)}
        >
          {confirm.ids === "all" ? null : <p>{confirm.titles.slice(0, 3).join("、") + (confirm.titles.length > 3 ? ` 等 ${confirm.titles.length} 个` : "")}</p>}
          <p>永久删除后无法恢复，也不能撤销。删除时选了保留账单的，账单里那一笔仍然保留。</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
