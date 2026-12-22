/**
 * v3（R1.8）已撤下入口：Notion 不再使用。文件先留着，下一个大版本连同服务端代码和表一起删。
 */
import { useQuery } from "@tanstack/react-query";
import { listImportBatchesProvenance } from "../lib/importBatchesApi.ts";
import { boardKeys } from "../queries/boardData.ts";

function formatClock(iso?: string | null) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function shortId(id: string) {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

/**
 * T13: show recorded cutover / import batch so a new browser or port
 * can still see which migration was released.
 */
export function ImportCutoverBar({ apiOnline }: { apiOnline: boolean }) {
  const { data, isSuccess } = useQuery({
    queryKey: boardKeys.importBatches,
    queryFn: () => listImportBatchesProvenance(8),
    enabled: apiOnline,
    staleTime: 0,
  });
  const latest = data?.latestReleased ?? null;
  const recent = data?.batches.slice(0, 5) ?? [];
  const loaded = isSuccess;

  if (!apiOnline || !loaded) return null;

  return (
    <section className="audit-bar" aria-label="导入切换记录">
      <p>
        迁移批次记录（T13）
        {latest?.releasedAt ? (
          <>
            ：最近放行{" "}
            <code title={latest.id}>{shortId(latest.id)}</code>
            {" · "}
            {latest.sourceKind}
            {" · "}
            {formatClock(latest.releasedAt)}
            {latest.releasedBy ? ` · ${latest.releasedBy}` : ""}
          </>
        ) : (
          "：尚无 releasedAt 放行记录（可在试导入面板走正式切换）"
        )}
      </p>
      {recent.length ? (
        <ul className="audit-bar-list">
          {recent.map((b) => (
            <li key={b.id}>
              <code title={b.id}>{shortId(b.id)}</code>
              {" · "}
              {b.sourceKind}
              {" · "}
              {b.status}
              {b.releasedAt
                ? ` · 已放行 ${formatClock(b.releasedAt)}`
                : b.reconciledAt
                  ? ` · 已对账 ${formatClock(b.reconciledAt)}`
                  : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
