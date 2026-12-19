/**
 * v2.60.0 AI 分析页（Stitch「AI 分析页」）：只读统计的结构化结果、会话记录、导出。
 *
 * 只在你提问时运行（不主动汇报）。表格和柱状图按服务端算出来的数字画，不靠模型写表格；
 * 会话记录只存在这个浏览器（localStorage），服务端日志只记摘要。
 */
import type { ChatMessage } from "./aiChat.ts";

/** 分析页空白时的建议问题 */
export const ANALYSIS_SUGGESTIONS = [
  "最近 30 天买了什么，按转运商汇总",
  "最近 90 天每个月花了多少？",
  "按平台看最近 60 天的单数和金额",
  "哪些包裹停更了、需要跟进？",
];

export type AnalysisGroupBy = "forwarder" | "platform" | "carrier";

export const GROUP_LABEL: Record<AnalysisGroupBy, string> = { forwarder: "转运商", platform: "平台", carrier: "承运商" };

export type AnalysisRow = { label: string; orders: number; packages: number; cny: number | null };

export type AnalysisData = {
  days: number;
  groupBy: AnalysisGroupBy;
  /** 隐私设置不允许发金额时 false：页面也不显示金额 */
  amounts: boolean;
  rows: AnalysisRow[];
  total: { orders: number; packages: number; cny: number | null; uncounted: number };
  trend: { unit: "week" | "month"; buckets: { label: string; range: string; orders: number; cny: number | null }[] };
};

/** 千分位、不带小数：4,862 */
export const cnyInt = (n: number) => Math.round(n).toLocaleString("en-US");

/** 柱状图：每根柱子的高度比例（0–1）；按金额，没有金额按单数 */
export function trendBars(d: AnalysisData): { label: string; range: string; value: number; ratio: number; text: string }[] {
  const byCny = d.amounts && d.trend.buckets.some((b) => (b.cny ?? 0) > 0);
  const vals = d.trend.buckets.map((b) => (byCny ? (b.cny ?? 0) : b.orders));
  const max = Math.max(1, ...vals);
  return d.trend.buckets.map((b, i) => ({
    label: b.label,
    range: b.range,
    value: vals[i]!,
    ratio: vals[i]! / max,
    text: byCny ? cnyInt(vals[i]!) : `${vals[i]} 单`,
  }));
}

/** 占比：「60.3%」 */
export function share(part: number, total: number): string {
  if (!total) return "0%";
  return `${(Math.round((part / total) * 1000) / 10).toFixed(1)}%`;
}

// ── 会话 ────────────────────────────────────────────────────────────────

export type AnalysisSession = {
  id: string;
  title: string;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  /** 每条回答（按消息 id）的统计结果 */
  data: Record<string, AnalysisData>;
};

export const SESSIONS_KEY = "wuliu-ai-analysis";
export const SESSIONS_MAX = 30;

export function loadSessions(): AnalysisSession[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSIONS_KEY) || "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((s): s is AnalysisSession => Boolean(s && typeof s === "object" && typeof (s as AnalysisSession).id === "string" && Array.isArray((s as AnalysisSession).messages)))
      .map((s) => ({ ...s, data: s.data && typeof s.data === "object" ? s.data : {} }))
      .slice(0, SESSIONS_MAX);
  } catch {
    return [];
  }
}

export function saveSessions(list: AnalysisSession[]) {
  const sorted = [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, SESSIONS_MAX);
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sorted));
  } catch {
    // 存不下就删掉最旧的一半再试
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(sorted.slice(0, Math.ceil(sorted.length / 2))));
    } catch {
      /* 放弃 */
    }
  }
  return sorted;
}

/** 会话标题：第一个问题的前 24 个字 */
export function titleOf(question: string): string {
  const t = question.replace(/\s+/g, " ").trim();
  return t.length > 24 ? `${t.slice(0, 24)}…` : t || "新对话";
}

/** 左栏分组：今天 / 本周（7 天内）/ 更早（上海时间） */
export function groupSessions(list: AnalysisSession[], q = "", nowMs = Date.now()): { label: string; items: AnalysisSession[] }[] {
  const day = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
  const today = day(nowMs);
  const needle = q.trim().toLowerCase();
  const hit = (s: AnalysisSession) =>
    !needle || s.title.toLowerCase().includes(needle) || s.messages.some((m) => m.content.toLowerCase().includes(needle));
  const groups: { label: string; items: AnalysisSession[] }[] = [
    { label: "今天", items: [] },
    { label: "本周", items: [] },
    { label: "更早", items: [] },
  ];
  for (const s of [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))) {
    if (!hit(s)) continue;
    const t = Date.parse(s.updatedAt);
    if (day(t) === today) groups[0]!.items.push(s);
    else if (nowMs - t < 7 * 86_400_000) groups[1]!.items.push(s);
    else groups[2]!.items.push(s);
  }
  return groups.filter((g) => g.items.length);
}

/** 回答文字里的完整单号后面加出处角标 [n]（n = 右栏引用的序号） */
export function citeSegments(text: string, trackingNos: string[]): ({ text: string } | { text: string; cite: number })[] {
  const nos = trackingNos.map((t, i) => ({ t, n: i + 1 })).filter((x) => x.t).sort((a, b) => b.t.length - a.t.length);
  if (!nos.length) return [{ text }];
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${nos.map((x) => esc(x.t)).join("|")})(?![A-Za-z0-9-])`, "g");
  const out: ({ text: string } | { text: string; cite: number })[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const end = m.index! + m[0].length;
    out.push({ text: text.slice(last, end) });
    out.push({ text: "", cite: nos.find((x) => x.t === m[0])!.n });
    last = end;
  }
  out.push({ text: text.slice(last) });
  return out.filter((s) => "cite" in s || s.text);
}

function escMdInline(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 导出一个会话为 Markdown（问题、回答、表格、引用单号） */
export function sessionMarkdown(s: AnalysisSession): string {
  const lines = [`# ${escMdInline(s.title)}`, "", `导出于 ${new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ")}（北京时间）· 只读分析`, ""];
  for (const m of s.messages) {
    if (m.role === "user") {
      lines.push(`## 问：${escMdInline(m.content)}`, "");
      continue;
    }
    const d = s.data[m.id];
    if (d) {
      const money = d.amounts;
      lines.push(`| ${escMdInline(GROUP_LABEL[d.groupBy])} | 单数 | 包裹 |${money ? " 金额 CNY |" : ""}`, `| --- | --- | --- |${money ? " --- |" : ""}`);
      for (const r of d.rows) lines.push(`| ${escMdInline(r.label)} | ${r.orders} | ${r.packages} |${money ? ` ${r.cny === null ? "—" : cnyInt(r.cny)} |` : ""}`);
      lines.push(`| 合计 | ${d.total.orders} | ${d.total.packages} |${money ? ` ${d.total.cny === null ? "—" : cnyInt(d.total.cny)} |` : ""}`, "");
    }
    lines.push(m.content, "");
    if (m.refs.length) lines.push(`引用运单：${m.refs.map((r, i) => `[${i + 1}] ${escMdInline(r.trackingNo)}`).join("、")}`, "");
  }
  return lines.join("\n");
}

// ── 固定到看板 ──────────────────────────────────────────────────────────

/** 主界面「AI 分析 · 已固定」：一次回答的快照（不会自动重新生成） */
export type PinnedAnalysis = { id: string; sessionId: string; title: string; text: string; data: AnalysisData | null; at: string };

export const PINS_KEY = "wuliu-ai-analysis-pins";
export const PINS_MAX = 6;
export const PINS_EVENT = "wuliu:ai-pins";

export function loadPins(): PinnedAnalysis[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PINS_KEY) || "[]") as unknown;
    return Array.isArray(raw) ? (raw as PinnedAnalysis[]).filter((p) => p && typeof p.id === "string").slice(0, PINS_MAX) : [];
  } catch {
    return [];
  }
}

export function savePins(list: PinnedAnalysis[]) {
  const next = list.slice(0, PINS_MAX);
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(next));
  } catch {
    /* 存不下就算了 */
  }
  window.dispatchEvent(new Event(PINS_EVENT));
  return next;
}

/** 固定（同一条回答再点 = 取消固定）；最多 6 条，挤掉最旧的 */
export function togglePin(list: PinnedAnalysis[], pin: PinnedAnalysis): PinnedAnalysis[] {
  if (list.some((p) => p.id === pin.id)) return list.filter((p) => p.id !== pin.id);
  return [pin, ...list].slice(0, PINS_MAX);
}
