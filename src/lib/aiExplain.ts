/**
 * v2.54.0 运单 AI 解读：服务端和页面共用的纯函数。
 *
 * - 事件编号：和详情页时间线同一个去重规则（发生时间 + 标题），按发生时间从旧到新编号，
 *   「事件 1」是最早的一条。页面用 `eventKey` 把引用对到时间线上那一行。
 * - 解析模型的回复：只认约定的 JSON；引用只留「事件 N」（N 在范围内）、「预计送达」「渠道统计」。
 */

export type ExplainEventInput = {
  occurredAt?: string | Date | null;
  summary?: string | null;
  rawText?: string | null;
  eventType?: string | null;
};

export type NumberedEvent = { n: number; key: string; at: string; title: string; raw: string | null };

export function eventTitle(e: ExplainEventInput): string {
  return String(e.summary || e.rawText || e.eventType || "物流事件").trim();
}

export function eventIso(v: string | Date | null | undefined): string {
  if (!v) return "";
  return typeof v === "string" ? v : v.toISOString();
}

/** 时间线那一行的键（和 DetailStitchBody 一致）。 */
export function eventKey(e: ExplainEventInput): string {
  return `${eventIso(e.occurredAt)}|${eventTitle(e)}`;
}

/** 去重后按时间从旧到新编号。时间相同的保持原顺序。 */
export function numberEvents(list: ExplainEventInput[]): NumberedEvent[] {
  const seen = new Set<string>();
  const rows: { key: string; at: string; title: string; raw: string | null; i: number }[] = [];
  list.forEach((e, i) => {
    const key = eventKey(e);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, at: eventIso(e.occurredAt), title: eventTitle(e), raw: e.rawText ? String(e.rawText) : null, i });
  });
  rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || a.i - b.i);
  return rows.map((r, idx) => ({ n: idx + 1, key: r.key, at: r.at, title: r.title, raw: r.raw }));
}

export const EXPLAIN_SECTIONS = [
  { id: "status", label: "现状" },
  { id: "judgement", label: "判断" },
  { id: "next", label: "下一步" },
  { id: "advice", label: "建议" },
] as const;

export type ExplainSectionId = (typeof EXPLAIN_SECTIONS)[number]["id"];

export type ExplainSection = { text: string; refs: string[] };

export type ExplainTask = { title: string; dueAt: string | null };

export type ExplainContent = Record<ExplainSectionId, ExplainSection> & { task: ExplainTask | null };

/** 给 Claude 结构化输出用的 JSON Schema（其他服务商按提示词输出同样的结构）。 */
export const EXPLAIN_SCHEMA: Record<string, unknown> = (() => {
  const section = {
    type: "object",
    properties: { text: { type: "string" }, refs: { type: "array", items: { type: "string" } } },
    required: ["text", "refs"],
    additionalProperties: false,
  };
  return {
    type: "object",
    properties: {
      status: section,
      judgement: section,
      next: section,
      advice: section,
      task: {
        type: "object",
        properties: { suggest: { type: "boolean" }, title: { type: "string" }, dueAt: { type: "string" } },
        required: ["suggest", "title", "dueAt"],
        additionalProperties: false,
      },
    },
    required: ["status", "judgement", "next", "advice", "task"],
    additionalProperties: false,
  };
})();

/** 从回复里取出 JSON（容忍 ```json 包裹、前后多余的话）。 */
export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/(?:(?<!\s)\s+)?```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** 引用统一写法：「事件7」「[事件 7]」→「事件 7」。 */
export function normalizeRef(raw: string, eventCount: number): string | null {
  const s = String(raw).replace(/[[\]【】]/g, "").trim();
  const m = s.match(/^事件\s*(\d+)$/);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= eventCount ? `事件 ${n}` : null;
  }
  if (s === "预计送达" || s === "渠道统计") return s;
  return null;
}

/** 「YYYY-MM-DD HH:mm」（上海时间）→ ISO；不对就 null。 */
export function shanghaiToIso(v: string): string | null {
  const m = String(v || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - 8 * 3_600_000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** 校验模型的回复；不合格返回 null（调用方报「AI 回复格式不对」）。 */
export function parseExplain(text: string, eventCount: number): ExplainContent | null {
  const raw = extractJson(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return null;
  const out = {} as ExplainContent;
  for (const s of EXPLAIN_SECTIONS) {
    const v = raw[s.id] as { text?: unknown; refs?: unknown } | string | undefined;
    const body = typeof v === "string" ? v : typeof v?.text === "string" ? v.text : "";
    if (!body.trim()) return null;
    const refs = typeof v === "object" && Array.isArray(v?.refs) ? v.refs : [];
    const clean = [...new Set(refs.map((r) => normalizeRef(String(r), eventCount)).filter((r): r is string => Boolean(r)))];
    out[s.id] = { text: body.trim().slice(0, 600), refs: clean };
  }
  const t = raw.task as { suggest?: unknown; title?: unknown; dueAt?: unknown } | null | undefined;
  const title = typeof t?.title === "string" ? t.title.trim().slice(0, 120) : "";
  out.task = t && t.suggest !== false && title ? { title, dueAt: typeof t.dueAt === "string" ? shanghaiToIso(t.dueAt) : null } : null;
  return out;
}

/** 文字里写着的「[事件 7]」之类的也去掉（引用另外显示成标签）。 */
export function stripInlineRefs(text: string): string {
  return text.replace(/(?:(?<!\s)\s+)?[[【](?:事件\s*\d+|预计送达|渠道统计)[\]】]/g, "").trim();
}
