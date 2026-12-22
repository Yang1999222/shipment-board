/**
 * v2.55.0 AI 对话抽屉（Ctrl+J）：接口、打开抽屉的全局事件、本标签页的对话记录、回答的简单排版。
 *
 * 对话记录 v2.66.0 起存在这个浏览器（aiSessions.ts，和「AI 助手」页共用）；服务端日志只记摘要。
 */
import { boardFetch } from "./boardFetch.ts";
import type { AnalysisData } from "./aiAnalysis.ts";
import type { AiCite, ResultTable } from "../../shared/contracts/aiStock.ts";

export type ChatRef = {
  packageId: string;
  trackingNo: string;
  label: string;
  stage: string;
  /** v2.56.0 预计送达「MM-DD」（旧记录没有） */
  eta?: string | null;
  /** v2.56.0 未签收且超过 48 小时没新轨迹的小时数 */
  staleHours?: number | null;
};
export type ToolTrace = { name: string; label: string; args: string; rows: number | null; ms: number };
export type Breakdown = { label: string; count: number }[];
export type ChatAction = {
  id: string;
  kind: "create_task";
  title: string;
  dueAt: string | null;
  packageId: string | null;
  trackingNo: string | null;
};

export type ChatReply = {
  ok: true;
  reply: string;
  model: string;
  fallbackFrom: string | null;
  fallbackReason: string | null;
  refs: ChatRef[];
  actions: ChatAction[];
  tools: { name: string; label: string }[];
  calls: ToolTrace[];
  durationMs: number;
  sources: string[];
  breakdown: Breakdown;
  costCny: number;
  logId: string | null;
  /** v2.60.0 分析页：统计结果（画表格和柱状图）；抽屉里是 null */
  analysis?: AnalysisData | null;
  /** v3 P5 查进销存的表格，和「卖出 1」「件 2」各是哪一笔 */
  tables?: ResultTable[];
  cites?: AiCite[];
};

export type ActionState = { status: "pending" | "created" | "cancelled" | "undone"; logId?: string; error?: string };

export type ChatMessage =
  | { id: string; role: "user"; content: string; at: string }
  | {
      id: string;
      role: "assistant";
      content: string;
      at: string;
      model: string;
      fallbackFrom: string | null;
      refs: ChatRef[];
      actions: ChatAction[];
      actionState: Record<string, ActionState>;
      tools: { name: string; label: string }[];
      /** v2.56.0（旧记录没有这些） */
      calls?: ToolTrace[];
      durationMs?: number;
      sources?: string[];
      breakdown?: Breakdown;
      tables?: ResultTable[];
      cites?: AiCite[];
      logId?: string | null;
      feedback?: "up" | "down" | null;
    };

export class AiChatError extends Error {
  readonly code: string;
  readonly fallback: string | null;
  constructor(message: string, code: string, fallback: string | null) {
    super(message);
    this.code = code;
    this.fallback = fallback;
  }
}

const post = (body: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 发给服务端的历史：只要文字，最近 20 条 */
export function historyOf(list: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
  return list.slice(-20).map((m) => ({ role: m.role, content: m.content }));
}

export async function askAi(input: {
  question: string;
  history: { role: "user" | "assistant"; content: string }[];
  packageId?: string | null;
  useFallback?: boolean;
  /** v2.56.0 抽屉顶部换的模型 */
  model?: string | null;
  /** v2.60.0 AI 分析页（只读、多一个统计工具） */
  mode?: "drawer" | "analysis";
}): Promise<ChatReply> {
  const res = await boardFetch("/api/ai/chat", post(input));
  const data = (await res.json().catch(() => null)) as (ChatReply & { message?: string; code?: string; fallback?: string | null }) | null;
  if (!res.ok || !data?.ok) {
    throw new AiChatError(data?.message || `AI 助手请求失败（HTTP ${res.status}）`, data?.code || "provider_error", data?.fallback ?? null);
  }
  return data;
}

export async function confirmChatAction(id: string): Promise<{ ok: true; taskId: string; logId: string }> {
  const res = await boardFetch(`/api/ai/chat/actions/${encodeURIComponent(id)}/confirm`, post({}));
  const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; taskId?: string; logId?: string } | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `确认失败（HTTP ${res.status}）`);
  return data as { ok: true; taskId: string; logId: string };
}

/** v2.56.0 回答下面的「有用 / 没用」，记在 AI 操作日志那一行 */
export async function sendChatFeedback(logId: string, value: "up" | "down" | null): Promise<void> {
  const res = await boardFetch(`/api/ai/logs/${encodeURIComponent(logId)}/feedback`, post({ value }));
  if (!res.ok) throw new Error(`没记上（HTTP ${res.status}）`);
}

/** 「1.4 秒」；不到 0.1 秒写「<0.1 秒」 */
export const secText = (ms: number) => (ms < 100 ? "<0.1 秒" : `${(ms / 1000).toFixed(1)} 秒`);

/** 「已查询：列出包裹 · 读取轨迹 · 2 次查询 · 1.4 秒」 */
export function toolSummary(m: { tools: { label: string }[]; calls?: ToolTrace[]; durationMs?: number }): string {
  const parts = [m.tools.map((t) => t.label).join(" · ")];
  if (m.calls?.length) parts.push(`${m.calls.length} 次查询`);
  if (typeof m.durationMs === "number" && m.durationMs > 0) parts.push(secText(m.durationMs));
  return `已查询：${parts.filter(Boolean).join(" · ")}`;
}

/** 明细一行：list_shipments(filter="stale") → 3 条（0.6 秒） */
export function traceLine(c: ToolTrace): string {
  const rows = c.rows === null ? "" : ` → ${c.rows} 条`;
  return `${c.name}(${c.args})${rows}（${secText(c.ms)}）`;
}

export async function cancelChatAction(id: string): Promise<void> {
  await boardFetch(`/api/ai/chat/actions/${encodeURIComponent(id)}/cancel`, post({})).catch(() => {});
}

// ── 打开抽屉（运单详情「追问 AI」等处用） ────────────────────────────────

export type OpenAiChatDetail = { packageId?: string | null; trackingNo?: string | null; prompt?: string };
const OPEN_EVENT = "wuliu:ai-chat-open";

export function openAiChat(detail: OpenAiChatDetail = {}) {
  window.dispatchEvent(new CustomEvent<OpenAiChatDetail>(OPEN_EVENT, { detail }));
}

export function onOpenAiChat(fn: (d: OpenAiChatDetail) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<OpenAiChatDetail>).detail || {});
  window.addEventListener(OPEN_EVENT, h);
  return () => window.removeEventListener(OPEN_EVENT, h);
}

/** Ctrl+J / ⌘J */
export function isChatShortcut(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "j" || e.key === "J");
}

// ── 会话（v2.66.0 起在 aiSessions.ts，抽屉和 AI 助手页共用） ───────────────

/** 每个会话最多留几条消息 */
export const MAX_KEPT = 60;

export type ChatContext = { packageId: string; trackingNo: string };

// ── 回答排版（只认段落、- / 1. 列表、**粗体**、`代码`；不解析 HTML） ─────────

export type Inline = { t: "text" | "b" | "code"; v: string };
export type Block = { kind: "p"; parts: Inline[] } | { kind: "ul" | "ol"; items: Inline[][] };

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
    out.push(m[1] !== undefined ? { t: "b", v: m[1] } : { t: "code", v: m[2]! });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

/** 把正文里的「卖出 1」「件 2」换成链接的位置。「卖出 3 笔」「2 件 5 天」这种是数量，不算。 */
export function splitCites(text: string, cites: readonly AiCite[]): (string | AiCite)[] {
  if (!cites.length) return [text];
  const of = new Map(cites.map((c) => [c.label, c]));
  const out: (string | AiCite)[] = [];
  let last = 0;
  for (const m of text.matchAll(/(?<!\d\s*)(卖出|件)\s*(\d+)(?![\d.]|\s*(?:笔|件|个|单|次|天|款|元|月|年))/g)) {
    const hit = of.get(`${m[1]} ${m[2]}`);
    if (!hit) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(hit);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", parts: parseInline(para.join("\n")) });
    para = [];
  };
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)、]\s+(.*)$/);
    if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      const item = parseInline((ul ?? ol)![1]!.trim());
      const prev = blocks.at(-1);
      if (prev && prev.kind === kind) prev.items.push(item);
      else blocks.push({ kind, items: [item] });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    // 标题（### xx）当粗体段落
    const h = line.match(/^#{1,6}\s+(.*)$/);
    para.push(h ? `**${h[1]}**` : line);
  }
  flush();
  return blocks;
}

export const CHAT_SUGGESTIONS = ["哪个品牌赚得最多？", "哪些货压太久了，怎么处理？", "哪些包裹超过 3 天没更新？", "清关中的包裹有哪些？", "这 3 天有哪些预计送达？", "还有哪些待办没做？"];
/** v2.56.0 输入框上面的快捷提问（Stitch：本月花了多少 / 停更超 48 小时 / …） */
export const QUICK_PROMPTS = ["哪个品牌赚得最多？", "本月花了多少？", "哪些包裹停更超过 48 小时？", "还有哪些待办没做？"];

/** v2.56.0 「@ 引用运单」的候选：按单号 / 商品名过滤，最多 8 个 */
export function pickShipments<T extends { trackingNo: string; label: string }>(list: T[], q: string, limit = 8): T[] {
  const k = q.trim().toLowerCase();
  const hit = k ? list.filter((x) => x.trackingNo.toLowerCase().includes(k) || x.label.toLowerCase().includes(k)) : list;
  return hit.slice(0, limit);
}
export const CONTEXT_SUGGESTIONS = ["这票现在到哪了？正常吗？", "清关查验一般是什么原因？", "帮我草拟一个跟进待办"];
