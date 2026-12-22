/**
 * v3（R1.8）已撤下入口：Notion 不再使用。文件先留着，下一个大版本连同服务端代码和表一起删。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  applyNotionImport,
  fetchNotionImportStatus,
  fetchNotionSyncStatus,
  runNotionSync,
  stageNotionSnapshot,
  type NotionImportCounts,
  type NotionSyncStatus,
} from "../lib/notionSyncApi.ts";
import { boardKeys } from "../queries/boardData.ts";

export function NotionSyncBar({
  apiOnline,
  onImported,
}: {
  apiOnline: boolean;
  onImported?: () => void | Promise<void>;
}) {
  const qc = useQueryClient();
  const statusQuery = useQuery({
    queryKey: boardKeys.syncStatus,
    queryFn: fetchNotionSyncStatus,
    enabled: apiOnline,
    staleTime: 0,
  });
  const importQuery = useQuery({
    queryKey: boardKeys.notionImport,
    queryFn: fetchNotionImportStatus,
    enabled: apiOnline,
    staleTime: 0,
  });
  const status: NotionSyncStatus | null = apiOnline ? (statusQuery.data ?? null) : null;
  const counts: NotionImportCounts | null = apiOnline
    ? (importQuery.data?.counts ?? null)
    : null;
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");

  async function refresh() {
    await Promise.all([
      qc.refetchQueries({ queryKey: boardKeys.syncStatus, exact: true }),
      qc.refetchQueries({ queryKey: boardKeys.notionImport, exact: true }),
    ]);
  }

  async function run(mode: "all" | "retry") {
    setLoading(true);
    setMsg("");
    try {
      const result = await runNotionSync({ mode });
      if (!result.ok) {
        setMsg(result.message || "同步失败（可稍后重试，不阻塞本地）");
        await refresh();
        return;
      }
      setMsg(
        `镜像完成：同步 ${result.synced ?? 0}，跳过 ${result.skipped ?? 0}，失败 ${result.failed ?? 0}`,
      );
      await refresh();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function stageSnapshot() {
    setLoading(true);
    setMsg("");
    try {
      const result = await stageNotionSnapshot();
      if (!result.ok) {
        setMsg(result.message || "暂存失败");
        return;
      }
      setMsg(
        `已暂存快照：新增 ${result.staged ?? 0}，更新 ${result.updated ?? 0}（共 ${result.total ?? 0}）`,
      );
      await refresh();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function applyStaged() {
    setLoading(true);
    setMsg("");
    try {
      const result = await applyNotionImport();
      if (!result.ok) {
        setMsg(result.message || "应用失败");
        return;
      }
      setMsg(
        `已应用：新建 ${result.created ?? 0}，更新 ${result.updated ?? 0}，核实 ${result.reviewed ?? 0}，跳过 ${result.skipped ?? 0}，忽略 ${result.ignored ?? 0}`,
      );
      await refresh();
      await onImported?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  if (!apiOnline) return null;

  const failedCount =
    status?.mirrors?.filter((m) => m.status === "failed").length || 0;
  const stagedCount = counts?.staged || 0;

  return (
    <section className="section mail-section" aria-labelledby="notion-sync-heading">
      <div className="section-label">
        <h2 id="notion-sync-heading">Notion 镜像与导入</h2>
        <p>
          {status?.configured
            ? "PG → 购物物流订单（单向）"
            : "未配置 NOTION_TOKEN（本地不受影响）"}
          {counts
            ? ` · 暂存 ${counts.staged} / 已应用 ${counts.applied}`
            : ""}
        </p>
      </div>
      <div className="mail-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={loading || !status?.configured}
          onClick={() => void run("all")}
        >
          {loading ? "处理中…" : "推送全部订单"}
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={loading || !status?.configured || failedCount === 0}
          onClick={() => void run("retry")}
        >
          重试失败（{failedCount}）
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={loading}
          onClick={() => void stageSnapshot()}
        >
          导入快照到暂存
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={loading || stagedCount === 0}
          onClick={() => void applyStaged()}
        >
          应用暂存建单（{stagedCount}）
        </button>
        <span className="field-hint">
          快照导入不需要 token；缺键进核实，不发明合并键
        </span>
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
