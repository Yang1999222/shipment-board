/**
 * v2.66.0 AI 助手会话（对话抽屉 Ctrl+J 和「AI 助手」页共用）。
 *
 * 会话存在这个浏览器（localStorage，最多 30 个、每个最近 60 条），刷新、关掉标签页都还在；
 * 不上传服务端，服务端日志只记摘要。以前抽屉的对话只在这个标签页（sessionStorage），
 * 第一次打开时搬过来。
 */
import { MAX_KEPT, type ChatContext, type ChatMessage } from "./aiChat.ts";
import { shanghaiMinute } from "./shanghaiTime.ts";

export type ChatSession = {
  id: string;
  /** 第一句问题（自己改过名就用改的） */
  title: string;
  /** 改过名：标题不再跟着第一句问题走 */
  renamed?: boolean;
  /** 最后一条消息的时间（没有消息时是建立时间） */
  at: string;
  messages: ChatMessage[];
  context: ChatContext | null;
  /** 这个会话换的模型；null = 按设置 */
  model: string | null;
};

export const SESSIONS_KEY = "wuliu-ai-chat-sessions";
export const CURRENT_KEY = "wuliu-ai-chat-current";
export const SESSIONS_MAX = 30;
export const SESSIONS_EVENT = "wuliu:ai-chat-sessions";

const OLD_CURRENT = "wuliu-ai-chat";
const OLD_HISTORY = "wuliu-ai-chat-history";

export const uid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `c${Date.now()}${Math.random().toString(16).slice(2)}`);

/** 标题：第一句问题，压成一行，最多 40 字 */
export function sessionTitle(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user")?.content ?? "";
  return first.replace(/\s+/g, " ").trim().slice(0, 40) || "新对话";
}

/** 最后一句（列表里的摘要），最多 60 字 */
export function sessionSummary(s: ChatSession): string {
  const last = s.messages.at(-1);
  return last ? last.content.replace(/[*`#]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) : "";
}

function clean(v: unknown): ChatSession | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<ChatSession>;
  if (typeof s.id !== "string" || !Array.isArray(s.messages)) return null;
  const messages = s.messages.slice(-MAX_KEPT);
  return {
    id: s.id,
    title: typeof s.title === "string" && s.title ? s.title : sessionTitle(messages),
    renamed: Boolean(s.renamed) || undefined,
    at: typeof s.at === "string" ? s.at : (messages.at(-1)?.at ?? new Date(0).toISOString()),
    messages,
    context: s.context ?? null,
    model: typeof s.model === "string" ? s.model : null,
  };
}

/** 最新的在前；空会话不存（当前那个除外） */
export function sortSessions(list: ChatSession[]): ChatSession[] {
  return [...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function readRaw(): ChatSession[] | null {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (raw == null) return null;
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.map(clean).filter((x): x is ChatSession => Boolean(x)) : [];
  } catch {
    return [];
  }
}

/** 以前抽屉存在这个标签页里的（当前一段 + 历史），搬进来；只在还没有新存储时做一次 */
export function migrateOld(): ChatSession[] {
  const out: ChatSession[] = [];
  try {
    const hist = JSON.parse(sessionStorage.getItem(OLD_HISTORY) || "[]") as unknown;
    if (Array.isArray(hist)) {
      for (const h of hist as { id?: string; title?: string; at?: string; messages?: ChatMessage[]; context?: ChatContext | null }[]) {
        const s = clean({ id: h.id, title: h.title, at: h.at, messages: h.messages, context: h.context ?? null, model: null });
        if (s && s.messages.length) out.push(s);
      }
    }
    const cur = JSON.parse(sessionStorage.getItem(OLD_CURRENT) || "null") as { id?: string; messages?: ChatMessage[]; context?: ChatContext | null; model?: string | null } | null;
    if (cur && Array.isArray(cur.messages) && cur.messages.length) {
      const s = clean({ id: cur.id || uid(), messages: cur.messages, context: cur.context ?? null, model: cur.model ?? null });
      if (s && !out.some((x) => x.id === s.id)) {
        out.push(s);
        try {
          localStorage.setItem(CURRENT_KEY, s.id);
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* 读不出就算了 */
  }
  return sortSessions(out).slice(0, SESSIONS_MAX);
}

let cache: ChatSession[] | null = null;

export function loadSessions(): ChatSession[] {
  if (cache) return cache;
  const stored = readRaw();
  if (stored == null) {
    cache = migrateOld();
    writeRaw(cache);
  } else {
    cache = sortSessions(stored);
  }
  return cache;
}

function writeRaw(list: ChatSession[]) {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(list));
  } catch {
    // 存不下：只留一半最近的
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(list.slice(0, Math.ceil(list.length / 2))));
    } catch {
      /* 算了 */
    }
  }
}

/** 存：空会话丢掉（当前那个留着）、最多 30 个、通知页面和抽屉 */
export function saveSessions(list: ChatSession[], keepId: string | null = readCurrentId()) {
  const next = sortSessions(list.filter((s) => s.messages.length || s.id === keepId)).slice(0, SESSIONS_MAX);
  cache = next;
  writeRaw(next);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSIONS_EVENT));
}

export function readCurrentId(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}

export function writeCurrentId(id: string | null) {
  try {
    if (id) localStorage.setItem(CURRENT_KEY, id);
    else localStorage.removeItem(CURRENT_KEY);
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSIONS_EVENT));
}

/** 别的标签页改了：丢掉缓存重读 */
export function dropCache() {
  cache = null;
}

/** 改一个会话（没有就新建）；标题跟着第一句问题，改过名的不动 */
export function updateSession(id: string, fn: (s: ChatSession) => ChatSession, nowIso = new Date().toISOString()): ChatSession {
  const list = loadSessions();
  const cur = list.find((s) => s.id === id) ?? { id, title: "新对话", at: nowIso, messages: [], context: null, model: null };
  const next0 = fn(cur);
  const messages = next0.messages.slice(-MAX_KEPT);
  const next: ChatSession = {
    ...next0,
    messages,
    title: next0.renamed ? next0.title : sessionTitle(messages),
    at: messages.at(-1)?.at ?? next0.at,
  };
  saveSessions([next, ...list.filter((s) => s.id !== id)]);
  return next;
}

export function renameSession(id: string, title: string) {
  const t = title.replace(/\s+/g, " ").trim().slice(0, 40);
  const list = loadSessions();
  saveSessions(list.map((s) => (s.id === id ? (t ? { ...s, title: t, renamed: true } : { ...s, title: sessionTitle(s.messages), renamed: undefined }) : s)));
}

export function removeSession(id: string) {
  if (readCurrentId() === id) writeCurrentId(null);
  saveSessions(loadSessions().filter((s) => s.id !== id));
}

/** 「今天 / 昨天 / 本周 / 更早」（北京时间，周一算一周开始）；q 按标题和内容搜 */
export function groupChatSessions(list: ChatSession[], q = "", nowMs = Date.now()): { label: string; items: ChatSession[] }[] {
  const needle = q.trim().toLowerCase();
  const hits = needle
    ? list.filter((s) => s.title.toLowerCase().includes(needle) || s.messages.some((m) => m.content.toLowerCase().includes(needle)))
    : list;
  const today = Date.parse(`${shanghaiMinute(nowMs).slice(0, 10)}T00:00:00+08:00`);
  const yesterday = today - 86_400_000;
  const week = today - ((new Date(nowMs + 8 * 3_600_000).getUTCDay() + 6) % 7) * 86_400_000;
  const groups: { label: string; items: ChatSession[] }[] = [
    { label: "今天", items: [] },
    { label: "昨天", items: [] },
    { label: "本周", items: [] },
    { label: "更早", items: [] },
  ];
  for (const s of sortSessions(hits)) {
    if (!s.messages.length) continue;
    const t = Date.parse(s.at);
    const g = t >= today ? 0 : t >= yesterday ? 1 : t >= week ? 2 : 3;
    groups[g]!.items.push(s);
  }
  return groups.filter((g) => g.items.length);
}

/** 这段对话引用过的运单（按包裹去重，最近的在前）和出处 */
export function sessionRefs(s: ChatSession | null): { refs: Extract<ChatMessage, { role: "assistant" }>["refs"]; sources: string[] } {
  const refs: Extract<ChatMessage, { role: "assistant" }>["refs"] = [];
  const seen = new Set<string>();
  const sources = new Set<string>();
  for (const m of [...(s?.messages ?? [])].reverse()) {
    if (m.role !== "assistant") continue;
    for (const r of m.refs) {
      if (seen.has(r.packageId)) continue;
      seen.add(r.packageId);
      refs.push(r);
    }
    for (const x of m.sources ?? []) sources.add(x);
  }
  return { refs, sources: [...sources] };
}

const ANALYSIS_SESSIONS_KEY = "wuliu-ai-analysis";
const ANALYSIS_PINS_KEY = "wuliu-ai-analysis-pins";
/** Matches PREFIX in src/lib/addOrderDraft.ts. */
const ADD_ORDER_DRAFT_PREFIX = "wuliu-add-order-draft-v1:";
/** Matches STORAGE_KEY in src/lib/sourceRecords.ts. */
const SOURCE_RECORDS_KEY = "wuliu-source-records-v1";

/** 退出登录时清理浏览器里缓存的敏感内容（AI 对话/分析/固定、新增订单草稿、粘贴原文）。 */
export function clearSensitiveClientStorage() {
  cache = null;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(SESSIONS_KEY);
      localStorage.removeItem(CURRENT_KEY);
      localStorage.removeItem(ANALYSIS_SESSIONS_KEY);
      localStorage.removeItem(ANALYSIS_PINS_KEY);
      localStorage.removeItem(SOURCE_RECORDS_KEY);
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(OLD_CURRENT);
      sessionStorage.removeItem(OLD_HISTORY);
      if (typeof sessionStorage.length === "number" && typeof sessionStorage.key === "function") {
        const draftKeys: string[] = [];
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(ADD_ORDER_DRAFT_PREFIX)) draftKeys.push(k);
        }
        for (const k of draftKeys) sessionStorage.removeItem(k);
      }
    }
  } catch {
    /* ignore */
  }
}
