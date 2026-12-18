/**
 * v2.53.0 设置 · AI 操作日志（Stitch「设置 · AI 操作日志」）：近 N 天统计、按类型 / 天数 /
 * 关键词筛、分页、导出 CSV。只记操作摘要，不存对话原文，保存 90 天。
 * 写操作（经你确认后执行，如 v2.54.0 AI 解读里的「创建待办」）7 天内可以在这里撤销。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AI_LOGS_KEY, aiLogCsvUrl, cny, fetchAiLogs, undoAiLog, type AiLogFilter, type AiLogRow } from "../lib/aiApi.ts";
import { boardKeys } from "../queries/boardData.ts";
import { modelShort } from "../lib/aiCatalog.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";

const FILTERS: { id: AiLogFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "write", label: "写操作" },
  { id: "read", label: "只读查询" },
  { id: "undone", label: "已撤销" },
];

const STATUS: Record<AiLogRow["status"], { label: string; tone: string }> = {
  ok: { label: "只读", tone: "idle" },
  executed: { label: "已执行", tone: "ok" },
  undone: { label: "已撤销", tone: "off" },
  failed: { label: "失败", tone: "error" },
};

export function AiLogSettings() {
  const [filter, setFilter] = useState<AiLogFilter>("all");
  const [days, setDays] = useState(7);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const params = { filter, days, q, page };
  const logs = useQuery({ queryKey: [...AI_LOGS_KEY, params], queryFn: () => fetchAiLogs(params), staleTime: 5_000, placeholderData: (prev) => prev });
  const data = logs.data;
  const s = data?.summary;

  return (
    <div className="ai-log">
      <p className="ai-shield">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6l8-3z" />
        </svg>
        AI 只读查询；写操作都经你确认后才执行，7 天内可撤销
      </p>

      <p className="ai-log-summary tabular-nums" aria-live="polite">
        {s ? (
          <>
            近 {s.days} 天 · 查询 <strong>{s.reads}</strong> 次 · 写操作 <strong>{s.writes}</strong> 次 · 已撤销 <strong>{s.undone}</strong> 次 · 费用{" "}
            <strong>{cny(s.costCny)}</strong>
            <span className="ai-sep">仅统计摘要记录</span>
          </>
        ) : (
          "加载中…"
        )}
      </p>

      <div className="trash-tools">
        <div className="trash-filter" role="group" aria-label="按类型筛选">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => {
                setFilter(f.id);
                setPage(1);
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <select
          aria-label="时间范围"
          className="ai-days"
          value={days}
          onChange={(e) => {
            setDays(Number(e.target.value));
            setPage(1);
          }}
        >
          <option value={7}>近 7 天</option>
          <option value={30}>近 30 天</option>
          <option value={90}>近 90 天</option>
        </select>
        <input
          type="search"
          className="trash-search"
          aria-label="搜索日志"
          placeholder="搜索操作、运单号、模型…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>

      {logs.isError ? <p className="form-msg form-msg-error">{(logs.error as Error).message}</p> : null}

      <div className="ai-log-scroll">
        <table className="ai-log-table">
          <thead>
            <tr>
              <th scope="col">时间</th>
              <th scope="col">来源</th>
              <th scope="col">操作</th>
              <th scope="col">对象</th>
              <th scope="col">模型</th>
              <th scope="col">状态</th>
              <th scope="col">
                <span className="visually-hidden">详情</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data && data.rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="ai-log-empty">
                  {filter === "all" && !q ? "还没有 AI 调用记录。接入模型后点「测试连接」，这里就会有第一条。" : "没有符合条件的记录"}
                </td>
              </tr>
            ) : null}
            {data?.rows.map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, tone: "idle" };
              const expanded = open === r.id;
              return (
                <LogRows key={r.id} r={r} st={st} expanded={expanded} onToggle={() => setOpen(expanded ? null : r.id)} />
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="ai-log-foot">
        <span className="field-hint tabular-nums">
          {data ? `共 ${data.total} 条 · 第 ${data.page} / ${data.pages} 页` : ""}
        </span>
        <div className="ai-log-pager">
          <button type="button" className="btn-ghost btn-sm" disabled={!data || page <= 1} onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <button type="button" className="btn-ghost btn-sm" disabled={!data || page >= data.pages} onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </div>
      </div>
      <div className="ai-log-foot">
        <span className="field-hint">日志保存 {data?.keepDays ?? 90} 天，只记录操作摘要，不保存对话原文</span>
        <a className="btn-ghost btn-sm" href={aiLogCsvUrl({ filter, days, q })} download>
          导出 CSV
        </a>
      </div>
    </div>
  );
}

function LogRows({
  r,
  st,
  expanded,
  onToggle,
}: {
  r: AiLogRow;
  st: { label: string; tone: string };
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr data-status={r.status}>
        <td className="tabular-nums ai-nowrap">{shanghaiMinute(Date.parse(r.at)).slice(5)}</td>
        <td className="ai-nowrap">{r.sourceLabel}</td>
        <td>
          {r.summary}
          {r.fallbackFrom ? <span className="ai-tag">备用模型</span> : null}
          {r.feedback ? <span className="ai-tag">{r.feedback === "up" ? "有用" : "没用"}</span> : null}
        </td>
        <td>
          {r.objectRef ? <code>{r.objectRef}</code> : null} {r.objectLabel ?? (r.objectRef ? "" : "—")}
        </td>
        <td className="ai-nowrap">{r.modelShort}</td>
        <td>
          <span className="ai-state" data-tone={st.tone}>
            {st.label}
          </span>
        </td>
        <td>
          <button type="button" className="btn-ghost btn-sm" aria-expanded={expanded} onClick={onToggle}>
            查看
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="ai-log-detail">
          <td colSpan={7}>
            <dl>
              {r.beforeText || r.afterText ? (
                <div>
                  <dt>改动</dt>
                  <dd>
                    修改前「{r.beforeText ?? "—"}」 → 修改后「{r.afterText ?? "—"}」
                  </dd>
                </div>
              ) : null}
              {r.fallbackFrom ? (
                <div>
                  <dt>备用模型</dt>
                  <dd>
                    {modelShort(r.fallbackFrom)} 出错，改由 {r.modelShort} 回答{r.error ? `（${r.error}）` : ""}
                  </dd>
                </div>
              ) : r.error ? (
                <div>
                  <dt>错误</dt>
                  <dd className="ai-error-text">{r.error}</dd>
                </div>
              ) : null}
              <div>
                <dt>用量</dt>
                <dd className="tabular-nums">
                  输入 {r.inputTokens.toLocaleString("en-US")} · 输出 {r.outputTokens.toLocaleString("en-US")} token · {(r.durationMs / 1000).toFixed(1)} 秒 ·{" "}
                  {r.priced ? cny(r.costCny) : "未填价格"}
                </dd>
              </div>
              {r.actor ? (
                <div>
                  <dt>操作人</dt>
                  <dd>{r.actor}</dd>
                </div>
              ) : null}
            </dl>
            {r.canUndo ? <UndoButton logId={r.id} /> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** v2.54.0 撤销写操作（7 天内） */
function UndoButton({ logId }: { logId: string }) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => undoAiLog(logId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      void qc.invalidateQueries({ queryKey: ["ai-explain"] });
      void qc.invalidateQueries({ queryKey: boardKeys.tasks });
    },
  });
  return (
    <p className="ai-log-undo">
      <button type="button" className="btn-ghost btn-sm danger" disabled={m.isPending} onClick={() => m.mutate()}>
        撤销这次操作
      </button>
      {m.error ? <span className="ai-error-text">{(m.error as Error).message}</span> : null}
    </p>
  );
}
