/**
 * v2.54.0 运单详情 · AI 解读（Stitch「运单详情 · AI 解读」）。
 *
 * - 不自动调模型（要花钱）：点「生成 AI 解读」才调；结果存在服务端，再打开直接显示。
 * - 四段：现状 / 判断 / 下一步 / 建议，每段带依据标签（事件 N / 预计送达 / 渠道统计），
 *   点「事件 N」在下面显示来源，并在时间线上标出那一条。
 * - 建议的待办：点「创建待办」才建（可以先改内容和时间），记进 AI 操作日志，7 天内能撤销。
 * - 出错、没配模型、预算用完都用 AiStatusNotice。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  AI_LOGS_KEY,
  AI_SETTINGS_KEY,
  AiExplainError,
  acceptExplainTask,
  aiExplainKey,
  dismissExplainTask,
  fetchAiSettings,
  fetchExplanation,
  generateExplanation,
  undoAiLog,
  type ExplainState,
} from "../lib/aiApi.ts";
import { modelLabel } from "../lib/aiCatalog.ts";
import { openAiChat } from "../lib/aiChat.ts";
import { EXPLAIN_SECTIONS, stripInlineRefs, type NumberedEvent } from "../lib/aiExplain.ts";
import { mdTime } from "../lib/detailTimes.ts";
import { boardKeys } from "../queries/boardData.ts";
import { AiStatusNotice, type AiNotice } from "./AiStatusNotice.tsx";

/** 北京时间 ISO ↔ <input type="datetime-local"> */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16);
}
function fromLocalInput(v: string): string | null {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - 8 * 3_600_000).toISOString();
}

export function AiExplainCard({
  packageId,
  trackingNo,
  events,
  onCite,
  onOpenSettings,
  onOpenLogs,
  onNotify,
}: {
  packageId: string;
  trackingNo: string | null;
  /** 和时间线同一套编号（事件 1 = 最早） */
  events: NumberedEvent[];
  /** 点了「事件 N」：时间线上标出那一条（null = 取消） */
  onCite?: (eventKey: string | null) => void;
  onOpenSettings?: () => void;
  onOpenLogs?: () => void;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const key = aiExplainKey(packageId);
  const state = useQuery({ queryKey: key, queryFn: () => fetchExplanation(packageId), staleTime: 30_000 });
  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: fetchAiSettings, staleTime: 30_000 });
  const [error, setError] = useState<AiExplainError | null>(null);
  const [source, setSource] = useState<{ section: string; ref: string } | null>(null);
  const [editing, setEditing] = useState<{ title: string; due: string } | null>(null);
  const [fallbackDismissed, setFallbackDismissed] = useState<string | null>(null);

  const apply = (next: ExplainState) => {
    qc.setQueryData(key, next);
    void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
    void qc.invalidateQueries({ queryKey: AI_SETTINGS_KEY });
  };

  const gen = useMutation({
    mutationFn: (opts: { useFallback?: boolean }) => generateExplanation(packageId, opts),
    onMutate: () => {
      setError(null);
      setSource(null);
      onCite?.(null);
    },
    onSuccess: apply,
    onError: (e) => {
      setError(e instanceof AiExplainError ? e : new AiExplainError(String((e as Error)?.message || e), "provider_error", null));
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      void qc.invalidateQueries({ queryKey: AI_SETTINGS_KEY });
    },
  });

  const accept = useMutation({
    mutationFn: (input: { title: string; dueAt: string | null }) => acceptExplainTask(packageId, input),
    onSuccess: (next) => {
      apply(next);
      setEditing(null);
      void qc.invalidateQueries({ queryKey: boardKeys.tasks });
      onNotify?.("已创建待办（7 天内可在这里或 AI 操作日志里撤销）", "ok");
    },
    onError: (e) => onNotify?.((e as Error).message, "error"),
  });
  const dismiss = useMutation({
    mutationFn: () => dismissExplainTask(packageId),
    onSuccess: apply,
    onError: (e) => onNotify?.((e as Error).message, "error"),
  });
  const undo = useMutation({
    mutationFn: (logId: string) => undoAiLog(logId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      void qc.invalidateQueries({ queryKey: boardKeys.tasks });
      onNotify?.("已撤销，待办已删除", "ok");
    },
    onError: (e) => onNotify?.((e as Error).message, "error"),
  });

  const data = state.data;
  const ex = data?.explanation ?? null;
  const view = settings.data;
  const busy = gen.isPending;

  let notice: AiNotice | null = null;
  if (error) {
    notice = {
      kind: "error",
      message: error.message,
      canFallback: Boolean(data?.fallback) && error.code !== "not_configured" && error.code !== "budget_exhausted",
    };
  } else if (view?.status === "unconfigured") notice = { kind: "unconfigured" };
  else if (view?.status === "budget_exhausted" && data?.model && !data.model.startsWith("ollama:")) {
    notice = { kind: "budget_exhausted", spent: view.budget.costCny, limit: view.budget.monthlyCny, resumeLabel: view.budget.resumeLabel };
  }

  const evByN = new Map(events.map((e) => [`事件 ${e.n}`, e]));
  const sourceText = (ref: string): string => {
    const e = evByN.get(ref);
    if (e) return `${ref} · ${mdTime(e.at)} ${e.title}`;
    if (ref === "预计送达") return "预计送达 · 看下面「预计送达」卡片";
    if (ref === "渠道统计") return "渠道统计 · 同承运商已签收包裹的运输天数（预计送达卡片用的同一份数据）";
    return ref;
  };
  const cite = (section: string, ref: string) => {
    const same = source?.section === section && source.ref === ref;
    setSource(same ? null : { section, ref });
    const e = evByN.get(ref);
    onCite?.(same || !e ? null : e.key);
  };

  const showFallback = ex?.fallbackFrom && fallbackDismissed !== ex.createdAt;
  const task = ex?.content.task ?? null;

  return (
    <section className="ai-explain" aria-labelledby={`ai-explain-${packageId}`} aria-busy={busy}>
      <header className="ai-explain-head">
        <div>
          <h3 id={`ai-explain-${packageId}`}>
            <span className="ai-explain-spark" aria-hidden="true">
              ✦
            </span>
            AI 解读
          </h3>
          <p className="field-hint tabular-nums">
            {ex
              ? `${modelLabel(ex.model)} · 基于 ${ex.eventCount} 条轨迹 · ${mdTime(ex.createdAt)} 生成`
              : data?.model
                ? `将使用 ${modelLabel(data.model)} · 发送前按隐私设置脱敏`
                : "按「设置 · AI 模型」里「轨迹解读」选的模型"}
          </p>
        </div>
        <div className="ai-explain-head-actions">
          {ex ? (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => gen.mutate({})} title="按最新轨迹重新解读（会再调用一次模型）">
              {busy ? "解读中…" : "重新解读"}
            </button>
          ) : null}
          {trackingNo ? (
            <button type="button" className="btn-ghost btn-sm" onClick={() => openAiChat({ packageId, trackingNo })} title="在 AI 助手里继续问这票（Ctrl+J）">
              追问 AI
            </button>
          ) : null}
        </div>
      </header>

      {notice ? (
        <AiStatusNotice
          notice={notice}
          onOpenSettings={onOpenSettings}
          onOpenLogs={onOpenLogs}
          onRetry={error ? () => gen.mutate({}) : undefined}
          onUseFallback={() => gen.mutate({ useFallback: true })}
        />
      ) : null}

      {showFallback && ex ? (
        <AiStatusNotice
          notice={{ kind: "fallback", from: modelLabel(ex.fallbackFrom), to: modelLabel(ex.model) }}
          onSwitchBack={() => {
            setFallbackDismissed(ex.createdAt);
            gen.mutate({});
          }}
        />
      ) : null}

      {state.isLoading ? <p className="field-hint">读取中…</p> : null}

      {!ex && !state.isLoading ? (
        <div className="ai-explain-empty">
          <p>
            让 AI 读一遍这票的 {data?.eventCount ?? events.length} 条轨迹，说清楚现在在哪、快慢正常不正常、接下来会怎样、你该做什么。
          </p>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={busy || view?.status === "unconfigured" || !data?.model || (data?.eventCount ?? events.length) === 0}
            onClick={() => gen.mutate({})}
          >
            {busy ? "解读中…" : "生成 AI 解读"}
          </button>
          {(data?.eventCount ?? events.length) === 0 ? <p className="field-hint">还没有轨迹，暂时没什么可解读的。</p> : null}
        </div>
      ) : null}

      {ex ? (
        <>
          <p className="ai-explain-warn">AI 生成内容可能有误，以轨迹原文为准</p>
          {data?.stale ? (
            <p className="ai-explain-stale" role="note">
              生成之后轨迹有变化（现在 {data.eventCount} 条），可以点「重新解读」。
            </p>
          ) : null}
          <dl className="ai-explain-sections" data-busy={busy || undefined}>
            {EXPLAIN_SECTIONS.map((s) => {
              const sec = ex.content[s.id];
              return (
                <div key={s.id} className="ai-explain-section">
                  <dt>{s.label}</dt>
                  <dd>
                    <span>{stripInlineRefs(sec.text)}</span>
                    {sec.refs.map((ref) => (
                      <button
                        key={ref}
                        type="button"
                        className="ai-ref"
                        aria-pressed={source?.section === s.id && source.ref === ref}
                        title={sourceText(ref)}
                        onClick={() => cite(s.id, ref)}
                      >
                        [{ref}]
                      </button>
                    ))}
                    {source?.section === s.id ? <p className="ai-explain-source">来源：{sourceText(source.ref)}</p> : null}
                  </dd>
                </div>
              );
            })}
          </dl>

          {task && ex.taskState === null ? (
            <div className="ai-explain-task">
              {editing ? (
                <form
                  className="ai-explain-task-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    accept.mutate({ title: editing.title, dueAt: fromLocalInput(editing.due) });
                  }}
                >
                  <label>
                    <span>待办</span>
                    <input value={editing.title} maxLength={120} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                  </label>
                  <label>
                    <span>时间（北京时间）</span>
                    <input type="datetime-local" value={editing.due} onChange={(e) => setEditing({ ...editing, due: e.target.value })} />
                  </label>
                  <div className="ai-explain-task-actions">
                    <button type="submit" className="btn-primary btn-sm" disabled={accept.isPending || !editing.title.trim()}>
                      创建待办
                    </button>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(null)}>
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p>
                    <span aria-hidden="true">☑ </span>
                    建议创建待办：{task.dueAt ? <strong className="tabular-nums">{mdTime(task.dueAt)} </strong> : null}
                    {task.title}
                    {trackingNo ? (
                      <>
                        {" "}
                        · 关联 <code>{trackingNo}</code>
                      </>
                    ) : null}
                  </p>
                  <div className="ai-explain-task-actions">
                    <button type="button" className="btn-primary btn-sm" disabled={accept.isPending} onClick={() => accept.mutate({ title: task.title, dueAt: task.dueAt })}>
                      创建待办
                    </button>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing({ title: task.title, due: toLocalInput(task.dueAt) })}>
                      改一下
                    </button>
                    <button type="button" className="btn-ghost btn-sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
                      忽略
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}
          {task && ex.taskState === "created" ? (
            <p className="ai-explain-task-done">
              ✓ 已创建待办「{task.title}」
              {data?.taskLogId ? (
                <button type="button" className="ai-link" disabled={undo.isPending} onClick={() => undo.mutate(data.taskLogId!)}>
                  撤销
                </button>
              ) : null}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
