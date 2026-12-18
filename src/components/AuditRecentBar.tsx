import { useQuery } from "@tanstack/react-query";
import { fetchRecentAudits } from "../lib/auditApi.ts";
import { boardKeys } from "../queries/boardData.ts";

function formatClock(iso?: string | null) {
  if (!iso) return "";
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

export function AuditRecentBar({ apiOnline }: { apiOnline: boolean }) {
  const { data: rows = [] } = useQuery({
    queryKey: boardKeys.audit,
    queryFn: () => fetchRecentAudits(8),
    enabled: apiOnline,
    // Re-read whenever 录入与运维 is opened; the list is tiny.
    staleTime: 0,
  });

  if (!apiOnline || !rows.length) return null;

  return (
    <section className="audit-bar" aria-label="最近操作审计">
      <p>
        最近操作（审计）：共展示 {rows.length} 条
      </p>
      <ul className="audit-bar-list">
        {rows.map((row) => (
          <li key={row.id}>
            <span className="field-hint">{formatClock(row.createdAt)}</span>
            {" · "}
            {row.actorName ? (
              <>
                <b>{row.actorName}</b>
                {" · "}
              </>
            ) : null}
            <code>{row.action}</code>
            {" · "}
            {row.summary}
          </li>
        ))}
      </ul>
    </section>
  );
}
