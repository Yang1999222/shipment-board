/**
 * v2.60.0 AI 分析页（Stitch「AI 分析页」）：工作台 › AI 分析，三栏工作区。
 *
 * - 左栏：会话历史（今天 / 本周 / 更早，可搜索、新建、删除），底部是当前模型和本月用量。
 * - 中栏：问题 → 「已查询」折叠条 → 数据表格 → 按周 / 按月趋势柱状图 → 结论（单号后面带出处角标 [n]）
 *   → 复制 / 重新生成 / 固定到看板。
 * - 右栏：引用的运单（点开运单详情）和查询时间。
 * - 只读：分析只查不改（服务端不给写操作工具）；只在你提问时运行，不主动汇报。
 *   会话只存在这个浏览器（localStorage），服务端 AI 操作日志只记摘要。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { AiStatusNotice, type AiNotice } from "../components/AiStatusNotice.tsx";
import { ToolFold } from "../components/AiChatParts.tsx";
import { AnalysisView } from "../components/AnalysisView.tsx";
import { AI_LOGS_KEY, AI_SETTINGS_KEY, cny, fetchAiSettings } from "../lib/aiApi.ts";
import { modelLabel, modelShort } from "../lib/aiCatalog.ts";
import { AiChatError, askAi, historyOf, parseBlocks, type ChatMessage, type ChatRef } from "../lib/aiChat.ts";
import {
  ANALYSIS_SUGGESTIONS,
  citeSegments,
  groupSessions,
  loadPins,
  loadSessions,
  savePins,
  saveSessions,
  sessionMarkdown,
  titleOf,
  togglePin,
  type AnalysisData,
  type AnalysisSession,
  type PinnedAnalysis,
} from "../lib/aiAnalysis.ts";

type AssistantMsg = Extract<ChatMessage, { role: "assistant" }>;


const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const nowIso = () => new Date().toISOString();
const mdHm = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(5, 16).replace("T", " ");

function emptySession(model: string | null): AnalysisSession {
  const at = nowIso();
  return { id: newId(), title: "新对话", model, createdAt: at, updatedAt: at, messages: [], data: {} };
}

export function AiAnalysisPage({
  onOpenShipment,
  onOpenSettingsSection,
  onNotify,
}: {
  onOpenShipment?: (packageId: string) => void;
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: fetchAiSettings, staleTime: 30_000 });
  const view = settings.data;
  const [sessions, setSessions] = useState<AnalysisSession[]>(() => loadSessions());
  const [activeId, setActiveId] = useState<string | null>(() => loadSessions()[0]?.id ?? null);
  const [draft, setDraft] = useState<AnalysisSession | null>(null);
  const [q, setQ] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code: string; fallback: string | null; question: string } | null>(null);
  const [focusMsg, setFocusMsg] = useState<string | null>(null);
  const [pins, setPins] = useState<PinnedAnalysis[]>(() => loadPins());
  const listRef = useRef<HTMLDivElement>(null);

  const session = draft ?? sessions.find((s) => s.id === activeId) ?? null;
  const chatOptions = useMemo(() => view?.features.find((f) => f.id === "chat")?.options.filter((o) => !o.disabledReason) ?? [], [view]);
  const routeModel = view?.features.find((f) => f.id === "chat")?.model ?? null;
  const model = session?.model && chatOptions.some((o) => o.ref === session.model) ? session.model : routeModel;

  const scrolledFor = useRef("");
  useEffect(() => {
    // 从别的页面回来不滚：可能正往上翻看旧的
    const key = `${session?.messages.length}|${busy}`;
    if (scrolledFor.current === key) return;
    scrolledFor.current = key;
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [session?.messages.length, busy]);

  function persist(next: AnalysisSession) {
    const list = saveSessions([next, ...sessions.filter((s) => s.id !== next.id)]);
    setSessions(list);
    setActiveId(next.id);
    setDraft(null);
  }

  function newChat() {
    setDraft(emptySession(routeModel));
    setActiveId(null);
    setError(null);
    setFocusMsg(null);
    setInput("");
  }

  function removeSession(id: string) {
    const list = saveSessions(sessions.filter((s) => s.id !== id));
    setSessions(list);
    if (activeId === id) {
      setActiveId(list[0]?.id ?? null);
      setDraft(null);
    }
  }

  async function ask(question: string, opts: { useFallback?: boolean; replaceFrom?: number } = {}) {
    const text = question.trim();
    if (!text || busy) return;
    const base = session ?? emptySession(routeModel);
    // 重新生成：去掉那条问题后面的回答，重新问
    const kept = opts.replaceFrom !== undefined ? base.messages.slice(0, opts.replaceFrom) : base.messages;
    const userMsg: ChatMessage = { id: newId(), role: "user", content: text, at: nowIso() };
    const pending: AnalysisSession = {
      ...base,
      title: kept.length ? base.title : titleOf(text),
      messages: [...kept, userMsg],
      updatedAt: nowIso(),
    };
    setDraft(pending);
    setActiveId(null);
    setInput("");
    setError(null);
    setBusy(true);
    try {
      const r = await askAi({ question: text, history: historyOf(kept), useFallback: opts.useFallback, model: model ?? null, mode: "analysis" });
      const reply: AssistantMsg = {
        id: newId(),
        role: "assistant",
        content: r.reply,
        at: nowIso(),
        model: r.model,
        fallbackFrom: r.fallbackFrom,
        refs: r.refs,
        actions: [],
        actionState: {},
        tools: r.tools,
        calls: r.calls,
        durationMs: r.durationMs,
        sources: r.sources,
        breakdown: r.breakdown,
        logId: r.logId,
      };
      const data = { ...pending.data };
      if (r.analysis) data[reply.id] = r.analysis;
      persist({ ...pending, messages: [...pending.messages, reply], data, updatedAt: nowIso() });
      setFocusMsg(reply.id);
    } catch (err) {
      const e = err instanceof AiChatError ? err : new AiChatError((err as Error).message, "provider_error", null);
      // 问题留在会话里，点「重试」再问
      persist({ ...pending, messages: kept, updatedAt: nowIso() });
      setError({ message: e.message, code: e.code, fallback: e.fallback, question: text });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: AI_SETTINGS_KEY });
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
    }
  }

  function regenerate(msgId: string) {
    if (!session) return;
    const i = session.messages.findIndex((m) => m.id === msgId);
    const qIdx = [...session.messages.slice(0, i)].map((m) => m.role).lastIndexOf("user");
    if (qIdx < 0) return;
    void ask(session.messages[qIdx]!.content, { replaceFrom: qIdx });
  }

  function pin(m: AssistantMsg) {
    if (!session) return;
    const q = [...session.messages.slice(0, session.messages.indexOf(m))].reverse().find((x) => x.role === "user");
    const next = savePins(togglePin(pins, { id: m.id, sessionId: session.id, title: q?.content ?? session.title, text: m.content, data: session.data[m.id] ?? null, at: m.at }));
    setPins(next);
    onNotify?.(next.some((p) => p.id === m.id) ? "已固定到主界面" : "已取消固定");
  }

  async function copy(m: AssistantMsg) {
    try {
      await navigator.clipboard.writeText(m.content);
      onNotify?.("已复制");
    } catch {
      onNotify?.("没复制上，浏览器不让读写剪贴板", "error");
    }
  }

  function exportSession() {
    if (!session?.messages.length) return;
    const blob = new Blob([sessionMarkdown(session)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const stripped = Array.from(session.title)
      .map((ch) => {
        const code = ch.charCodeAt(0);
        return code <= 0x1f || code === 0x7f ? " " : ch;
      })
      .join("");
    const safeTitle =
      stripped
        .replace(/[\\/:*?"<>|]+/g, " ")
        .replace(/\.{2,}/g, " ")
        .trim()
        .replace(/^\.+|\.+$/g, "")
        .slice(0, 40)
        .trim() || "session";
    const a = document.createElement("a");
    a.href = url;
    a.download = `AI 分析 · ${safeTitle}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setModel(ref: string) {
    const base = session ?? emptySession(routeModel);
    const next = { ...base, model: ref || null };
    if (base.messages.length) persist(next);
    else setDraft(next);
  }

  let notice: AiNotice | null = null;
  if (view?.status === "unconfigured") notice = { kind: "unconfigured" };
  else if (view?.status === "budget_exhausted" && model && !model.startsWith("ollama:")) {
    notice = { kind: "budget_exhausted", spent: view.budget.costCny, limit: view.budget.monthlyCny, resumeLabel: view.budget.resumeLabel };
  } else if (view?.status === "budget_warn") notice = { kind: "budget_warn", spent: view.budget.costCny, limit: view.budget.monthlyCny };
  const blocked = notice?.kind === "unconfigured" || notice?.kind === "budget_exhausted";

  const answers = (session?.messages.filter((m) => m.role === "assistant") ?? []) as AssistantMsg[];
  const focused = answers.find((m) => m.id === focusMsg) ?? answers.at(-1) ?? null;
  const groups = groupSessions(sessions, q);

  return (
    <section className="aia" aria-label="AI 分析">
      <aside className="aia-side" aria-label="会话历史">
        <button type="button" className="btn-primary aia-new" onClick={newChat}>
          ＋ 新建对话
        </button>
        <input className="aia-search" type="search" aria-label="搜索会话" placeholder="搜索会话" value={q} onChange={(e) => setQ(e.target.value)} />
        <nav className="aia-sessions">
          {groups.length ? (
            groups.map((g) => (
              <div key={g.label} className="aia-session-group">
                <p className="aia-session-label">{g.label}</p>
                <ul role="list">
                  {g.items.map((s) => (
                    <li key={s.id} className="aia-session" data-active={s.id === session?.id || undefined}>
                      <button
                        type="button"
                        className="aia-session-open"
                        aria-current={s.id === session?.id ? "true" : undefined}
                        onClick={() => {
                          setActiveId(s.id);
                          setDraft(null);
                          setError(null);
                          setFocusMsg(null);
                        }}
                      >
                        {s.title}
                      </button>
                      <button type="button" className="aia-session-del" aria-label={`删除会话 ${s.title}`} title="删除" onClick={() => removeSession(s.id)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <p className="field-hint aia-side-empty">{q ? "没有符合的会话" : "还没有会话。问一个问题就会记在这里（只存在这个浏览器）。"}</p>
          )}
        </nav>
        <p className="aia-side-foot tabular-nums">
          {model ? modelShort(model) : "未选模型"}
          {view ? ` · 本月已用 ${cny(view.budget.costCny)}${view.budget.monthlyCny > 0 ? ` / ${view.budget.monthlyCny}` : ""}` : ""}
        </p>
      </aside>

      <div className="aia-main">
        <header className="aia-head">
          <h2>{session?.title ?? "新对话"}</h2>
          <span className="ai-tag">只读查询</span>
          <div className="aia-head-actions">
            <select aria-label="模型" value={model ?? ""} onChange={(e) => setModel(e.target.value)} disabled={!chatOptions.length}>
              {!chatOptions.length ? <option value="">没有可用的模型</option> : null}
              {chatOptions.map((o) => (
                <option key={o.ref} value={o.ref}>
                  {o.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn-ghost btn-sm" disabled={!session?.messages.length} onClick={exportSession}>
              导出
            </button>
          </div>
        </header>

        {notice ? (
          <AiStatusNotice
            notice={notice}
            onOpenSettings={() => onOpenSettingsSection?.("ai")}
            onLearnMore={() => onOpenSettingsSection?.("ai")}
          />
        ) : null}

        <div className="aia-thread" ref={listRef}>
          {!session?.messages.length && !busy ? (
            <div className="aia-empty">
              <p>问一句，AI 用只读工具查订单、运单和账单，给出表格、趋势和结论。只在你提问时运行。</p>
              <div className="aia-suggest">
                {ANALYSIS_SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="ai-chip" disabled={blocked} onClick={() => void ask(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {session?.messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="aia-q">
                <p>{m.content}</p>
              </div>
            ) : (
              <AnswerCard
                key={m.id}
                m={m}
                data={session.data[m.id] ?? null}
                focused={focused?.id === m.id}
                pinned={pins.some((p) => p.id === m.id)}
                onCite={() => setFocusMsg(m.id)}
                onCopy={() => void copy(m)}
                onRegenerate={() => regenerate(m.id)}
                onPin={() => pin(m)}
                busy={busy}
              />
            ),
          )}
          {busy ? (
            <p className="aia-busy" role="status">
              正在查询…
            </p>
          ) : null}
          {error ? (
            <AiStatusNotice
              notice={{ kind: "error", message: error.message, canFallback: Boolean(error.fallback), saved: true }}
              onRetry={() => void ask(error.question)}
              onUseFallback={() => void ask(error.question, { useFallback: true })}
              onOpenLogs={() => onOpenSettingsSection?.("ailog")}
            />
          ) : null}
        </div>

        <form
          className="aia-compose"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
        >
          <textarea
            aria-label="问 AI"
            rows={2}
            maxLength={2000}
            placeholder={blocked ? "AI 现在用不了，看上面的提示" : "问点什么，如「最近 30 天买了什么，按转运商汇总」（Enter 发送，Shift+Enter 换行）"}
            value={input}
            disabled={blocked}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask(input);
              }
            }}
          />
          <button type="submit" className="btn-primary" disabled={blocked || busy || !input.trim()}>
            {busy ? "查询中…" : "发送"}
          </button>
        </form>
        <p className="aia-disclaimer">AI 可能出错，数字以运单原始数据为准 · 只读，不会改任何运单或账单</p>
      </div>

      <aside className="aia-refs" aria-label="引用与上下文">
        <header>
          <h3>引用与上下文</h3>
          <span className="tabular-nums">{focused?.refs.length ?? 0} 票</span>
        </header>
        {focused?.refs.length ? (
          <ol className="aia-ref-list">
            {focused.refs.map((r, i) => (
              <li key={r.packageId}>
                <button type="button" className="aia-ref" onClick={() => onOpenShipment?.(r.packageId)} title="打开运单详情">
                  <span className="aia-ref-no">[{i + 1}]</span>
                  <code>{r.trackingNo}</code>
                  <span className="aia-ref-label">{r.label}</span>
                  <RefState r={r} />
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="field-hint">回答里提到的运单会列在这里，点一下打开运单详情。</p>
        )}
        {focused ? <p className="aia-refs-foot">数据查询于 {mdHm(focused.at)}{focused.sources?.length ? ` · ${focused.sources.join("、")}` : ""}</p> : null}
      </aside>
    </section>
  );
}

function RefState({ r }: { r: ChatRef }) {
  if (r.staleHours) return <span className="ai-tag" data-tone="warn">已停滞 {r.staleHours} 小时</span>;
  return <span className="ai-tag">{r.stage}</span>;
}

function AnswerCard({
  m,
  data,
  focused,
  pinned,
  busy,
  onCite,
  onCopy,
  onRegenerate,
  onPin,
}: {
  m: AssistantMsg;
  data: AnalysisData | null;
  focused: boolean;
  pinned: boolean;
  busy: boolean;
  onCite: () => void;
  onCopy: () => void;
  onRegenerate: () => void;
  onPin: () => void;
}) {
  const nos = m.refs.map((r) => r.trackingNo);
  return (
    <article className="aia-a" data-focused={focused || undefined} aria-label="AI 回答">
      {m.tools.length ? <ToolFold m={m} /> : null}
      {m.fallbackFrom ? <p className="field-hint">本次由备用模型生成（{modelLabel(m.model)}）</p> : null}
      {data ? <AnalysisView data={data} /> : null}
      <div className="ai-chat-answer aia-conclusion">
        {parseBlocks(m.content).map((b, i) =>
          b.kind === "p" ? (
            <p key={i}>
              <Cited parts={b.parts} nos={nos} onCite={onCite} />
            </p>
          ) : b.kind === "ol" ? (
            <ol key={i}>
              {b.items.map((it, j) => (
                <li key={j}>
                  <Cited parts={it} nos={nos} onCite={onCite} />
                </li>
              ))}
            </ol>
          ) : (
            <ul key={i}>
              {b.items.map((it, j) => (
                <li key={j}>
                  <Cited parts={it} nos={nos} onCite={onCite} />
                </li>
              ))}
            </ul>
          ),
        )}
      </div>
      <div className="aia-a-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={onCopy}>
          复制
        </button>
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onRegenerate}>
          重新生成
        </button>
        <button type="button" className="btn-ghost btn-sm" aria-pressed={pinned} onClick={onPin}>
          {pinned ? "已固定 · 取消" : "固定到看板"}
        </button>
        <span className="aia-a-meta tabular-nums">{modelShort(m.model)}</span>
      </div>
    </article>
  );
}

function Cited({ parts, nos, onCite }: { parts: { t: "text" | "b" | "code"; v: string }[]; nos: string[]; onCite: () => void }) {
  return (
    <>
      {parts.map((p, i) => {
        const segs = citeSegments(p.v, nos);
        const inner = segs.map((s, j) =>
          "cite" in s ? (
            <button key={j} type="button" className="aia-cite" onClick={onCite} title={`见右侧引用 [${s.cite}]`}>
              [{s.cite}]
            </button>
          ) : (
            <span key={j}>{s.text}</span>
          ),
        );
        return p.t === "b" ? <strong key={i}>{inner}</strong> : p.t === "code" ? <code key={i}>{inner}</code> : <span key={i}>{inner}</span>;
      })}
    </>
  );
}

