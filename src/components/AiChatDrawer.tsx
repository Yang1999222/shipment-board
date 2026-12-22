/**
 * v2.55.0 AI 对话抽屉（Stitch「主界面 · AI 对话抽屉」）：Ctrl+J（⌘J）开关，顶栏「AI 助手」按钮也能开。
 *
 * - v2.56.0 按 Stitch v1.7.1 定稿：右侧 480px、浅灰遮罩（点遮罩或 Esc 关闭）；顶部换模型、新对话、历史；
 *   回答前面是可展开的「已查询」条（查了什么、几次、多久），包裹列成表格卡（阶段、停更、预计送达），
 *   3 票以上画按阶段的横向条形图，末尾出处角标；回答下面复制 / 重新生成 / 有用 / 没用；
 *   底部快捷提问、「@ 引用运单」、本月用量。
 * - 只读查询直接答；写操作（创建待办）出确认卡，点「创建待办」才做，7 天内可撤销。
 * - 没配模型 / 预算 / 备用模型接管 / 出错，用 AiStatusNotice；出错时你的问题留在对话里，点「重试」再问。
 * - v2.66.0 会话和「AI 助手」页共用（`lib/aiSessions.ts`，存在这个浏览器）；逻辑在 `lib/useAiConversation.ts`，
 *   消息显示在 `AiChatParts.tsx`。「历史」列的就是会话列表。
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AI_SETTINGS_KEY, cny, fetchAiSettings } from "../lib/aiApi.ts";
import { modelLabel } from "../lib/aiCatalog.ts";
import { CHAT_SUGGESTIONS, CONTEXT_SUGGESTIONS, isChatShortcut, onOpenAiChat, QUICK_PROMPTS } from "../lib/aiChat.ts";
import type { ChatSession } from "../lib/aiSessions.ts";
import { mdTime } from "../lib/detailTimes.ts";
import { useAiConversation } from "../lib/useAiConversation.ts";
import { AiMessageList, PickPanel, type ChatPick } from "./AiChatParts.tsx";
import { AiStatusNotice, type AiNotice } from "./AiStatusNotice.tsx";

export type { ChatPick };

export function AiChatDrawer({
  onOpenShipment,
  onOpenSettingsSection,
  onNotify,
  pickList = [],
}: {
  /** 点回答里的单号：按包裹打开运单详情 */
  onOpenShipment?: (packageId: string) => void;
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
  /** v2.56.0 「@ 引用运单」可选的包裹（看板里有服务端包裹的） */
  pickList?: ChatPick[];
}) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const c = useAiConversation({ onNotify });
  const store = c.session;
  const [panel, setPanel] = useState<null | "history" | "pick">(null);
  const [draft, setDraft] = useState("");
  const [fallbackSeen, setFallbackSeen] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: fetchAiSettings, staleTime: 30_000, enabled: open });

  const close = () => {
    setOpen(false);
    setPanel(null);
  };

  // Ctrl+J / ⌘J 开关
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isChatShortcut(e)) {
        e.preventDefault();
        setOpen((v) => !v);
        setPanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { setContext } = c;
  useEffect(
    () =>
      onOpenAiChat((d) => {
        setOpen(true);
        if (d.packageId && d.trackingNo) setContext({ packageId: d.packageId, trackingNo: d.trackingNo });
        if (d.prompt) setDraft(d.prompt);
      }),
    [setContext],
  );

  const unconfigured = settings.data?.status === "unconfigured";
  useEffect(() => {
    // 输入框不能用（还没接入模型）时，焦点放在「关闭」上；设置读回来后再放一次
    if (open) requestAnimationFrame(() => (inputRef.current && !inputRef.current.disabled ? inputRef.current : closeRef.current)?.focus());
  }, [open, unconfigured]);

  // 消息变多（问了、答了）就滚到底
  const count = store.messages.length + (c.pending ? 1 : 0) + (c.error ? 1 : 0);
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, [open, count, store.id]);

  const submit = (text?: string) => {
    if (c.send(text ?? draft)) {
      setDraft("");
      setPanel(null);
    }
  };

  /** 新对话：当前这段留在会话列表（「历史」）里 */
  const reset = () => {
    c.newChat();
    setDraft("");
    setPanel(null);
    inputRef.current?.focus();
  };

  const restore = (s: ChatSession) => {
    c.openSession(s.id);
    setPanel(null);
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  /** Esc 先关弹层再关抽屉；Tab 在抽屉里转（有遮罩，焦点不跑到后面的页面） */
  const onDrawerKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    // 点出处打开的库存、卖出抽屉盖在上面时，按键归它
    if ((e.target as HTMLElement).closest(".od-layer")) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      if (panel) setPanel(null);
      else close();
      return;
    }
    if (e.key !== "Tab" || !drawerRef.current) return;
    const items = [...drawerRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex='0']")];
    if (!items.length) return;
    const first = items[0]!;
    const last = items.at(-1)!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  const view = settings.data;
  const chatFeature = view?.features.find((f) => f.id === "chat");
  const usableModels = (chatFeature?.options ?? []).filter((o) => !o.disabledReason);
  const chosen = store.model && usableModels.some((o) => o.ref === store.model) ? store.model : null;
  const model = chosen ?? chatFeature?.model ?? null;
  let notice: AiNotice | null = null;
  if (view?.status === "unconfigured") notice = { kind: "unconfigured" };
  else if (view?.status === "budget_exhausted" && model && !model.startsWith("ollama:")) {
    notice = { kind: "budget_exhausted", spent: view.budget.costCny, limit: view.budget.monthlyCny, resumeLabel: view.budget.resumeLabel };
  } else if (view?.status === "budget_warn") notice = { kind: "budget_warn", spent: view.budget.costCny, limit: view.budget.monthlyCny };

  const lastAssistant = [...store.messages].reverse().find((m) => m.role === "assistant");
  const showFallback = lastAssistant?.role === "assistant" && lastAssistant.fallbackFrom && fallbackSeen !== lastAssistant.id;
  const quick = store.context ? CONTEXT_SUGGESTIONS : QUICK_PROMPTS;
  const disabled = unconfigured;

  return (
    <>
      <div className="ai-chat-backdrop" aria-hidden="true" onClick={() => close()} />
      <aside ref={drawerRef} className="ai-chat" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onDrawerKey}>
        <header className="ai-chat-head">
          <h2 id={titleId}>
            <span aria-hidden="true">✦ </span>AI 助手 <kbd>Ctrl+J</kbd>
          </h2>
          <div className="ai-chat-head-actions">
            {usableModels.length > 1 ? (
              <select
                className="ai-chat-model"
                aria-label="切换 AI 模型"
                value={model ?? ""}
                disabled={c.busy}
                onChange={(e) => c.setModel(e.target.value === chatFeature?.model ? null : e.target.value)}
              >
                {usableModels.map((o) => (
                  <option key={o.ref} value={o.ref}>
                    {modelLabel(o.ref)}
                    {o.ref === chatFeature?.model ? "（设置里选的）" : ""}
                  </option>
                ))}
              </select>
            ) : null}
            <button type="button" className="btn-ghost btn-sm" onClick={reset} disabled={c.busy || !store.messages.length}>
              新对话
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              aria-expanded={panel === "history"}
              onClick={() => setPanel((p) => (p === "history" ? null : "history"))}
              disabled={c.busy}
            >
              历史
            </button>
            <button ref={closeRef} type="button" className="btn-ghost btn-sm" aria-label="关闭 AI 助手" onClick={() => close()}>
              ✕
            </button>
          </div>
          <p className="field-hint ai-chat-head-meta">{model ? `${modelLabel(model)} · 只读查询 · 已脱敏` : "按「设置 · AI 模型」里「对话助手」选的模型"}</p>
          {panel === "history" ? (
            <HistoryPanel
              list={c.sessions.filter((s) => s.id !== store.id && s.messages.length)}
              onPick={restore}
              onRemove={(id) => c.removeSession(id)}
              onClose={() => setPanel(null)}
            />
          ) : null}
        </header>

        {store.context ? (
          <p className="ai-chat-context">
            追问 AI · <code>{store.context.trackingNo}</code>
            <button type="button" className="ai-link" onClick={() => c.setContext(null)}>
              不再关联
            </button>
          </p>
        ) : null}

        {notice ? (
          <div className="ai-chat-notice">
            <AiStatusNotice notice={notice} onOpenSettings={onOpenSettingsSection ? () => onOpenSettingsSection("ai") : undefined} />
          </div>
        ) : null}

        {showFallback && lastAssistant?.role === "assistant" ? (
          <div className="ai-chat-notice">
            <AiStatusNotice
              notice={{ kind: "fallback", from: modelLabel(lastAssistant.fallbackFrom), to: modelLabel(lastAssistant.model) }}
              onSwitchBack={() => setFallbackSeen(lastAssistant.id)}
            />
          </div>
        ) : null}

        <div className="ai-chat-list" ref={listRef} aria-live="polite">
          {store.messages.length === 0 && !disabled ? (
            <div className="ai-chat-empty">
              <p>可以问包裹到哪了、哪些停更了、还有什么待办、今年花了多少。AI 会先查看板里的数据再回答。</p>
              <div className="ai-chat-suggest">
                {(store.context ? CONTEXT_SUGGESTIONS : CHAT_SUGGESTIONS).map((s) => (
                  <button key={s} type="button" className="ai-chip" onClick={() => submit(s)}>
                    {s}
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

        <footer className="ai-chat-foot-area">
          {!disabled && store.messages.length > 0 ? (
            <div className="ai-chat-suggest" aria-label="快捷提问">
              {quick.map((s) => (
                <button key={s} type="button" className="ai-chip" disabled={c.busy} onClick={() => submit(s)}>
                  {s}
                </button>
              ))}
            </div>
          ) : null}
          {panel === "pick" ? (
            <PickPanel
              list={pickList}
              onPick={(p) => {
                c.setContext({ packageId: p.packageId, trackingNo: p.trackingNo });
                setPanel(null);
                inputRef.current?.focus();
              }}
              onClose={() => setPanel(null)}
            />
          ) : null}
          <form
            className="ai-chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <textarea
              ref={inputRef}
              rows={2}
              value={draft}
              maxLength={2000}
              placeholder={disabled ? "先到「设置 · AI 模型」接入一个模型" : store.context ? `问问 ${store.context.trackingNo}…` : "问问你的包裹、订单和账单…"}
              aria-label="向 AI 助手提问"
              title="Enter 发送，Shift+Enter 换行"
              disabled={disabled}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onInputKey}
            />
            <div className="ai-chat-input-row">
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-expanded={panel === "pick"}
                disabled={disabled}
                onClick={() => setPanel((p) => (p === "pick" ? null : "pick"))}
              >
                @ 引用运单
              </button>
              <button type="submit" className="btn-primary btn-sm" aria-label="发送消息" disabled={disabled || c.busy || !draft.trim()}>
                发送
              </button>
            </div>
          </form>
          <p className="ai-chat-foot field-hint">
            {view ? `本月已用 ${cny(view.budget.costCny)} / ${view.budget.monthlyCny} · ` : ""}AI 可能出错，请以原始数据为准 · 对话存在这个浏览器，「AI 助手」页可以看全部
          </p>
        </footer>
      </aside>
    </>
  );
}

function HistoryPanel({
  list,
  onPick,
  onRemove,
  onClose,
}: {
  list: ChatSession[];
  onPick: (s: ChatSession) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="ai-chat-pop ai-chat-history" role="dialog" aria-label="历史对话">
      <div className="ai-chat-pop-head">
        <strong>历史对话</strong>
        <button type="button" className="ai-link" onClick={onClose}>
          收起
        </button>
      </div>
      {list.length === 0 ? (
        <p className="field-hint">还没有。点「新对话」时，当前这段会留在这里（存在这个浏览器，最多 30 段；「AI 助手」页可以搜索、改名）。</p>
      ) : (
        <ul>
          {list.slice(0, 10).map((a) => (
            <li key={a.id}>
              <button type="button" className="ai-chat-pop-item" onClick={() => onPick(a)}>
                <span>{a.title}</span>
                <span className="field-hint tabular-nums">
                  {mdTime(a.at)} · {a.messages.length} 条
                </span>
              </button>
              <button type="button" className="ai-icon-btn" aria-label={`删除「${a.title}」`} onClick={() => onRemove(a.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
