/**
 * v2.66.0「AI 助手」独立页面（Stitch v1.7.1「AI 助手」，ai_19.md）：侧栏置顶入口，三栏。
 *
 * - 左栏：会话列表（今天 / 昨天 / 本周 / 更早），「＋ 新对话」、搜索、改名、删除。
 * - 中栏：会话标题、换模型、「在抽屉中打开」；消息和抽屉一样（已查询条、运单表、条形图、出处、
 *   确认卡、复制 / 重新生成 / 有用 / 没用）；底部快捷提问、「@ 引用运单」、输入框。
 * - 右栏：这段对话引用的运单和出处、当前模型、本月用量与预算。
 *
 * 和对话抽屉（Ctrl+J）共用会话：`lib/aiSessions.ts` + `lib/useAiConversation.ts`。
 * 只在你提问时调用 AI；只读查询直接答，写操作（创建待办）先出确认卡。
 * v3 P5 顶上切换「对话 | 生意建议」：后者是小结、选品、压货、定价（AiStockAdvice），不用接 AI 也能看。
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { AiMessageList, PickPanel, type ChatPick } from "../components/AiChatParts.tsx";
import { AiStatusNotice, type AiNotice } from "../components/AiStatusNotice.tsx";
import { AiStockAdvice } from "../components/AiStockAdvice.tsx";
import { AI_SETTINGS_KEY, cny, fetchAiSettings } from "../lib/aiApi.ts";
import { modelLabel } from "../lib/aiCatalog.ts";
import { CHAT_SUGGESTIONS, CONTEXT_SUGGESTIONS, QUICK_PROMPTS, openAiChat } from "../lib/aiChat.ts";
import { groupChatSessions, sessionRefs, sessionSummary, type ChatSession } from "../lib/aiSessions.ts";
import { mdTime } from "../lib/detailTimes.ts";
import { useAiConversation } from "../lib/useAiConversation.ts";

export function AiAssistantPage({
  onOpenShipment,
  onOpenSettingsSection,
  onOpenHome,
  onNotify,
  pickList = [],
}: {
  onOpenShipment?: (packageId: string) => void;
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
  /** 「在抽屉中打开」：回主界面再打开对话抽屉 */
  onOpenHome?: () => void;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
  pickList?: ChatPick[];
}) {
  const c = useAiConversation({ onNotify });
  const s = c.session;
  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: fetchAiSettings, staleTime: 30_000 });
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState<"chat" | "advice">("chat");
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const count = s.messages.length + (c.pending ? 1 : 0) + (c.error ? 1 : 0);
  const scrolledFor = useRef("");
  useEffect(() => {
    // 从别的页面回来不滚：可能正往上翻看旧的
    const key = `${count}|${s.id}|${tab}`;
    if (scrolledFor.current === key) return;
    scrolledFor.current = key;
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, [count, s.id, tab]);

  const groups = useMemo(() => groupChatSessions(c.sessions, q), [c.sessions, q]);
  const used = useMemo(() => sessionRefs(s), [s]);

  const view = settings.data;
  const chatFeature = view?.features.find((f) => f.id === "chat");
  const usableModels = (chatFeature?.options ?? []).filter((o) => !o.disabledReason);
  const chosen = s.model && usableModels.some((o) => o.ref === s.model) ? s.model : null;
  const model = chosen ?? chatFeature?.model ?? null;
  let notice: AiNotice | null = null;
  if (view?.status === "unconfigured") notice = { kind: "unconfigured" };
  else if (view?.status === "budget_exhausted" && model && !model.startsWith("ollama:")) {
    notice = { kind: "budget_exhausted", spent: view.budget.costCny, limit: view.budget.monthlyCny, resumeLabel: view.budget.resumeLabel };
  } else if (view?.status === "budget_warn") notice = { kind: "budget_warn", spent: view.budget.costCny, limit: view.budget.monthlyCny };
  const disabled = view?.status === "unconfigured";

  const submit = (text?: string) => {
    if (c.send(text ?? draft)) {
      setDraft("");
      setPicking(false);
    }
  };

  const startNew = () => {
    c.newChat();
    setDraft("");
    setPicking(false);
    inputRef.current?.focus();
  };

  const remove = (x: ChatSession) => {
    if (!window.confirm(`删除会话「${x.title}」？删除后找不回来（服务端日志只记摘要）。`)) return;
    c.removeSession(x.id);
  };

  const budget = view?.budget;
  const pct = budget && budget.monthlyCny > 0 ? Math.min(100, Math.round((budget.costCny / budget.monthlyCny) * 100)) : null;

  const tabs = (
    <div className="wh-seg aib-tabs" role="group" aria-label="AI 助手看什么">
      <button type="button" aria-pressed={tab === "chat"} onClick={() => setTab("chat")}>对话</button>
      <button type="button" aria-pressed={tab === "advice"} onClick={() => setTab("advice")}>生意建议</button>
    </div>
  );
  if (tab === "advice") {
    return (
      <>
        {tabs}
        <AiStockAdvice notify={(text, tone) => onNotify?.(text, tone ?? "ok")} onOpenPackage={onOpenShipment} />
      </>
    );
  }

  return (
    <>
    {tabs}
    <section className="aia aiw" aria-label="AI 助手">
      <aside className="aia-side" aria-label="会话列表">
        <button type="button" className="btn-primary aia-new" onClick={startNew} disabled={c.busy}>
          ＋ 新对话
        </button>
        <input className="aia-search" type="search" aria-label="搜索会话" placeholder="搜索会话" value={q} onChange={(e) => setQ(e.target.value)} />
        <nav className="aia-sessions">
          {groups.length ? (
            groups.map((g) => (
              <div key={g.label} className="aia-session-group">
                <p className="aia-session-label">{g.label}</p>
                <ul role="list">
                  {g.items.map((x) => (
                    <li key={x.id} className="aia-session aiw-session" data-active={x.id === s.id || undefined}>
                      {renaming === x.id ? (
                        <RenameBox
                          title={x.title}
                          onDone={(t) => {
                            if (t !== null) c.renameSession(x.id, t);
                            setRenaming(null);
                          }}
                        />
                      ) : (
                        <button type="button" className="aia-session-open aiw-session-open" aria-current={x.id === s.id ? "true" : undefined} onClick={() => c.openSession(x.id)}>
                          <span className="aiw-session-title">{x.title}</span>
                          <span className="aiw-session-sub">
                            <span>{sessionSummary(x)}</span>
                            <time className="tabular-nums">{mdTime(x.at)}</time>
                          </span>
                        </button>
                      )}
                      {renaming === x.id ? null : (
                        <span className="aiw-session-acts">
                          <button type="button" className="aia-session-del" aria-label={`重命名会话 ${x.title}`} title="重命名" onClick={() => setRenaming(x.id)}>
                            ✎
                          </button>
                          <button type="button" className="aia-session-del" aria-label={`删除会话 ${x.title}`} title="删除" onClick={() => remove(x)}>
                            ×
                          </button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <p className="field-hint aia-side-empty">
              {q ? "没有符合的会话" : "还没有会话。问一个问题就会记在这里（存在这个浏览器，最多 30 个；和 Ctrl+J 对话抽屉共用）。"}
            </p>
          )}
        </nav>
      </aside>

      <div className="aia-main">
        <header className="aia-head">
          <h2>{s.messages.length ? s.title : "新对话"}</h2>
          <span className="ai-tag">只读查询 · 改动先确认</span>
          <div className="aia-head-actions">
            <select
              aria-label="模型"
              value={model ?? ""}
              disabled={c.busy || !usableModels.length}
              onChange={(e) => c.setModel(e.target.value === chatFeature?.model ? null : e.target.value)}
            >
              {!usableModels.length ? <option value="">没有可用的模型</option> : null}
              {usableModels.map((o) => (
                <option key={o.ref} value={o.ref}>
                  {modelLabel(o.ref)}
                  {o.ref === chatFeature?.model ? "（设置里选的）" : ""}
                </option>
              ))}
            </select>
            {onOpenSettingsSection ? (
              <button type="button" className="btn-ghost btn-sm" onClick={() => onOpenSettingsSection("ai")} title="设置 · AI 模型">
                管理模型
              </button>
            ) : null}
            {onOpenHome ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                title="回主界面，在对话抽屉里接着聊这段（Ctrl+J）"
                onClick={() => {
                  onOpenHome();
                  openAiChat();
                }}
              >
                在抽屉中打开
              </button>
            ) : null}
          </div>
        </header>

        {s.context ? (
          <p className="ai-chat-context">
            追问 AI · <code>{s.context.trackingNo}</code>
            <button type="button" className="ai-link" onClick={() => c.setContext(null)}>
              不再关联
            </button>
          </p>
        ) : null}

        {notice ? (
          <AiStatusNotice notice={notice} onOpenSettings={onOpenSettingsSection ? () => onOpenSettingsSection("ai") : undefined} />
        ) : null}

        <div className="aia-thread aiw-thread" ref={listRef} aria-live="polite">
          {s.messages.length === 0 && !disabled && !c.pending ? (
            <div className="aia-empty">
              <p>可以问包裹到哪了、哪些停更了、今年花了多少，也可以问哪个品牌赚得最多、哪些货压太久、某件货该卖多少钱。AI 会先用只读工具查看板里的数据再回答；要建待办会先请你确认。</p>
              <div className="aia-suggest">
                {(s.context ? CONTEXT_SUGGESTIONS : CHAT_SUGGESTIONS).map((x) => (
                  <button key={x} type="button" className="ai-chip" onClick={() => submit(x)}>
                    {x}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <AiMessageList
            c={c}
            disabled={disabled}
            onOpenShipment={onOpenShipment}
            onOpenLogs={onOpenSettingsSection ? () => onOpenSettingsSection("ailog") : undefined}
          />
        </div>

        <div className="aiw-compose-area">
          {!disabled && s.messages.length > 0 ? (
            <div className="ai-chat-suggest" aria-label="快捷提问">
              {(s.context ? CONTEXT_SUGGESTIONS : QUICK_PROMPTS).map((x) => (
                <button key={x} type="button" className="ai-chip" disabled={c.busy} onClick={() => submit(x)}>
                  {x}
                </button>
              ))}
            </div>
          ) : null}
          {picking ? (
            <PickPanel
              list={pickList}
              onPick={(p) => {
                c.setContext({ packageId: p.packageId, trackingNo: p.trackingNo });
                setPicking(false);
                inputRef.current?.focus();
              }}
              onClose={() => setPicking(false)}
            />
          ) : null}
          <form
            className="aia-compose aiw-compose"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <textarea
              ref={inputRef}
              aria-label="向 AI 助手提问"
              rows={3}
              maxLength={2000}
              placeholder={disabled ? "先到「设置 · AI 模型」接入一个模型" : s.context ? `问问 ${s.context.trackingNo}…（Enter 发送，Shift+Enter 换行）` : "问问你的包裹、订单和账单…（Enter 发送，Shift+Enter 换行）"}
              value={draft}
              disabled={disabled}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="aiw-compose-row">
              <button type="button" className="btn-ghost btn-sm" aria-expanded={picking} disabled={disabled} onClick={() => setPicking((v) => !v)}>
                @ 引用运单
              </button>
              <button type="submit" className="btn-primary" disabled={disabled || c.busy || !draft.trim()}>
                {c.pending ? "查询中…" : "发送"}
              </button>
            </div>
          </form>
          <p className="aia-disclaimer">AI 只读看板的数据，改动会先请你确认 · AI 可能出错，请以原始数据为准</p>
        </div>
      </div>

      <aside className="aia-refs aiw-refs" aria-label="引用与用量">
        <header>
          <h3>本次引用的运单</h3>
          <span className="tabular-nums">{used.refs.length} 票</span>
        </header>
        {used.refs.length ? (
          <ol className="aia-ref-list">
            {used.refs.map((r) => (
              <li key={r.packageId}>
                <button type="button" className="aia-ref" onClick={() => onOpenShipment?.(r.packageId)} title="打开运单详情">
                  <code>{r.trackingNo}</code>
                  <span className="aia-ref-label">{r.label}</span>
                  {r.staleHours ? (
                    <span className="ai-tag" data-tone="warn">
                      停更 {r.staleHours} 小时
                    </span>
                  ) : (
                    <span className="ai-tag">{r.stage}</span>
                  )}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="field-hint">回答里提到的运单会列在这里，点一下打开运单详情。</p>
        )}

        {used.sources.length ? (
          <>
            <h3 className="aiw-refs-h">已读取</h3>
            <p className="ai-chat-sources">
              {used.sources.map((x) => (
                <span key={x} className="ai-ref-tag">
                  [{x}]
                </span>
              ))}
            </p>
          </>
        ) : null}

        <h3 className="aiw-refs-h">当前模型</h3>
        <p className="aiw-model">{model ? modelLabel(model) : "未选模型"}</p>

        <h3 className="aiw-refs-h">本月用量</h3>
        {budget ? (
          <button
            type="button"
            className="aiw-usage"
            onClick={() => onOpenSettingsSection?.("ailog")}
            title="看 AI 操作日志"
            disabled={!onOpenSettingsSection}
          >
            <span className="tabular-nums">
              {cny(budget.costCny)}
              {budget.monthlyCny > 0 ? ` / ${budget.monthlyCny}` : " · 未设预算"}
            </span>
            {pct !== null ? (
              <span className="aiw-usage-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} data-tone={pct >= 100 ? "over" : pct >= 80 ? "warn" : undefined} />
              </span>
            ) : null}
            <small>AI 操作日志 ›</small>
          </button>
        ) : (
          <p className="field-hint">读取中…</p>
        )}
      </aside>
    </section>
    </>
  );
}

/** 会话改名：Enter 保存，Esc 取消，清空 = 恢复成第一句问题 */
function RenameBox({ title, onDone }: { title: string; onDone: (t: string | null) => void }) {
  const [v, setV] = useState(title);
  return (
    <input
      className="aiw-rename"
      aria-label="会话名称"
      autoFocus
      value={v}
      maxLength={40}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onDone(v);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone(null);
        }
      }}
    />
  );
}
