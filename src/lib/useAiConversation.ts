/**
 * v2.66.0 AI 对话的逻辑（对话抽屉和「AI 助手」页共用）：读写共用的会话、提问、重试、
 * 重新生成、确认卡、有用 / 没用、复制。从 v2.56.0 的 AiChatDrawer 里搬出来，行为不变：
 * 只读查询直接答；写操作（创建待办）出确认卡，点了才做。
 *
 * 回答写回提问时的那个会话：问完之前切到别的会话，回答也不会跑错地方。
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, useSyncExternalStore } from "react";
import { AI_LOGS_KEY, AI_SETTINGS_KEY, undoAiLog } from "./aiApi.ts";
import {
  AiChatError,
  askAi,
  cancelChatAction,
  confirmChatAction,
  historyOf,
  sendChatFeedback,
  type ActionState,
  type ChatAction,
  type ChatContext,
  type ChatMessage,
} from "./aiChat.ts";
import {
  CURRENT_KEY,
  SESSIONS_EVENT,
  SESSIONS_KEY,
  dropCache,
  loadSessions,
  readCurrentId,
  removeSession,
  renameSession,
  uid,
  updateSession,
  writeCurrentId,
  type ChatSession,
} from "./aiSessions.ts";
import { boardKeys } from "../queries/boardData.ts";

export type AssistantMsg = Extract<ChatMessage, { role: "assistant" }>;

function subscribe(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === SESSIONS_KEY || e.key === CURRENT_KEY || e.key === null) {
      dropCache();
      cb();
    }
  };
  window.addEventListener(SESSIONS_EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SESSIONS_EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** 全部会话 + 当前会话 id（抽屉和页面看到的是同一个） */
export function useChatSessions(): { sessions: ChatSession[]; currentId: string | null } {
  const sessions = useSyncExternalStore(subscribe, loadSessions, loadSessions);
  const currentId = useSyncExternalStore(subscribe, readCurrentId, () => null);
  return { sessions, currentId };
}

const EMPTY: Omit<ChatSession, "id"> = { title: "新对话", at: "", messages: [], context: null, model: null };

export function useAiConversation({ onNotify }: { onNotify?: (text: string, tone?: "ok" | "error") => void } = {}) {
  const qc = useQueryClient();
  const { sessions, currentId } = useChatSessions();
  const session: ChatSession = sessions.find((s) => s.id === currentId) ?? { id: currentId ?? "", ...EMPTY };
  const [error, setError] = useState<{ err: AiChatError; question: string; sessionId: string } | null>(null);
  /** 哪个会话正在等回答 */
  const [pendingFor, setPendingFor] = useState<string | null>(null);

  /** 当前会话的 id；还没有就建一个 */
  const ensureId = useCallback((): string => {
    const id = readCurrentId();
    if (id) return id;
    const fresh = uid();
    writeCurrentId(fresh);
    return fresh;
  }, []);

  const update = useCallback((id: string, fn: (s: ChatSession) => ChatSession) => updateSession(id, fn), []);

  const ask = useMutation({
    mutationFn: (v: { sessionId: string; question: string; useFallback?: boolean; prior: ChatMessage[]; context: ChatContext | null; model: string | null }) =>
      askAi({
        question: v.question,
        history: historyOf(v.prior),
        packageId: v.context?.packageId ?? null,
        useFallback: v.useFallback,
        model: v.model,
      }),
    onMutate: (v) => setPendingFor(v.sessionId),
    onSuccess: (r, v) => {
      setError(null);
      update(v.sessionId, (s) => ({
        ...s,
        messages: [
          ...s.messages,
          {
            id: uid(),
            role: "assistant",
            content: r.reply,
            at: new Date().toISOString(),
            model: r.model,
            fallbackFrom: r.fallbackFrom,
            refs: r.refs,
            actions: r.actions,
            actionState: Object.fromEntries(r.actions.map((a) => [a.id, { status: "pending" } as ActionState])),
            tools: r.tools,
            calls: r.calls,
            durationMs: r.durationMs,
            sources: r.sources,
            breakdown: r.breakdown,
            ...(r.tables?.length ? { tables: r.tables } : {}),
            ...(r.cites?.length ? { cites: r.cites } : {}),
            logId: r.logId,
            feedback: null,
          },
        ],
      }));
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      void qc.invalidateQueries({ queryKey: AI_SETTINGS_KEY });
    },
    onError: (e, v) => {
      setError({
        err: e instanceof AiChatError ? e : new AiChatError(String((e as Error)?.message || e), "provider_error", null),
        question: v.question,
        sessionId: v.sessionId,
      });
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      void qc.invalidateQueries({ queryKey: AI_SETTINGS_KEY });
    },
    onSettled: () => setPendingFor(null),
  });

  const busy = ask.isPending;

  /** 发一句；返回是否发出去了 */
  const send = (text: string): boolean => {
    const q = text.trim();
    if (!q || busy) return false;
    const id = ensureId();
    const cur = loadSessions().find((s) => s.id === id);
    const prior = cur?.messages ?? [];
    update(id, (s) => ({ ...s, messages: [...s.messages, { id: uid(), role: "user", content: q, at: new Date().toISOString() }] }));
    setError(null);
    ask.mutate({ sessionId: id, question: q, prior, context: cur?.context ?? null, model: cur?.model ?? null });
    return true;
  };

  /** 重试：问题已经在对话里，不再加一遍 */
  const retry = (useFallback?: boolean) => {
    if (!error || busy) return;
    const cur = loadSessions().find((s) => s.id === error.sessionId);
    const msgs = cur?.messages ?? [];
    const last = msgs.at(-1);
    const prior = last?.role === "user" && last.content === error.question ? msgs.slice(0, -1) : msgs;
    ask.mutate({ sessionId: error.sessionId, question: error.question, prior, useFallback, context: cur?.context ?? null, model: cur?.model ?? null });
  };

  /** 重新生成最后一条回答：去掉它，用前面那个问题再问一次 */
  const regenerate = (msgId: string) => {
    if (busy || !session.id) return;
    const i = session.messages.findIndex((m) => m.id === msgId);
    const q = session.messages[i - 1];
    if (i < 1 || q?.role !== "user") return;
    update(session.id, (s) => ({ ...s, messages: s.messages.slice(0, i) }));
    setError(null);
    ask.mutate({ sessionId: session.id, question: q.content, prior: session.messages.slice(0, i - 1), context: session.context, model: session.model });
  };

  const patchMsg = (sessionId: string, msgId: string, fn: (m: AssistantMsg) => AssistantMsg) =>
    update(sessionId, (s) => ({ ...s, messages: s.messages.map((m) => (m.id === msgId && m.role === "assistant" ? fn(m) : m)) }));

  const setAction = (sessionId: string, msgId: string, actionId: string, st: ActionState) =>
    patchMsg(sessionId, msgId, (m) => ({ ...m, actionState: { ...m.actionState, [actionId]: st } }));

  const confirm = async (msgId: string, a: ChatAction) => {
    const sid = session.id;
    try {
      const r = await confirmChatAction(a.id);
      setAction(sid, msgId, a.id, { status: "created", logId: r.logId });
      void qc.invalidateQueries({ queryKey: boardKeys.tasks });
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      onNotify?.("已创建待办（7 天内可撤销）", "ok");
    } catch (e) {
      setAction(sid, msgId, a.id, { status: "pending", error: (e as Error).message });
    }
  };
  const cancel = (msgId: string, a: ChatAction) => {
    void cancelChatAction(a.id);
    setAction(session.id, msgId, a.id, { status: "cancelled" });
  };
  const undo = async (msgId: string, a: ChatAction, logId: string) => {
    const sid = session.id;
    try {
      await undoAiLog(logId);
      setAction(sid, msgId, a.id, { status: "undone" });
      void qc.invalidateQueries({ queryKey: boardKeys.tasks });
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
      onNotify?.("已撤销，待办已删除", "ok");
    } catch (e) {
      onNotify?.((e as Error).message, "error");
    }
  };

  const feedback = async (m: AssistantMsg, v: "up" | "down") => {
    if (!m.logId) return;
    const sid = session.id;
    const next = m.feedback === v ? null : v;
    patchMsg(sid, m.id, (x) => ({ ...x, feedback: next }));
    try {
      await sendChatFeedback(m.logId, next);
      void qc.invalidateQueries({ queryKey: AI_LOGS_KEY });
    } catch (e) {
      patchMsg(sid, m.id, (x) => ({ ...x, feedback: m.feedback ?? null }));
      onNotify?.((e as Error).message, "error");
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.("已复制回答", "ok");
    } catch {
      onNotify?.("复制失败：浏览器不让写剪贴板", "error");
    }
  };

  /** 新对话：换一个空会话（之前的留在会话列表里） */
  const newChat = () => {
    writeCurrentId(uid());
    setError(null);
  };

  const openSession = (id: string) => {
    writeCurrentId(id);
    setError(null);
  };

  const setContext = useCallback((ctx: ChatContext | null) => update(ensureId(), (s) => ({ ...s, context: ctx })), [ensureId, update]);
  const setModel = useCallback((model: string | null) => update(ensureId(), (s) => ({ ...s, model })), [ensureId, update]);

  return {
    notify: onNotify,
    sessions,
    session,
    busy,
    /** 当前会话正在等回答 */
    pending: busy && pendingFor === session.id,
    error: error && error.sessionId === session.id ? error : null,
    send,
    retry,
    regenerate,
    confirm,
    cancel,
    undo,
    feedback,
    copy,
    newChat,
    openSession,
    removeSession,
    renameSession,
    setContext,
    setModel,
  };
}

export type AiConversation = ReturnType<typeof useAiConversation>;
