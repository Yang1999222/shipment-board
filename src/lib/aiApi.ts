/**
 * v2.53.0 设置 · AI 模型 / AI 操作日志（server/routes/ai.ts）。Key 只写不读：这里永远拿不到 Key 本身。
 */
import { boardFetch } from "./boardFetch.ts";
import type { AiFeatureId, AiModelOption, AiPrivacy, AiProviderId, AiRegion, BudgetState, CustomModel, CustomProviderId, PresetProviderId } from "./aiCatalog.ts";
import type { ExplainContent } from "./aiExplain.ts";

type Check = { verifiedAt: string | null; lastError: string | null };

export type CompatProviderView = Check & { configured: boolean; unreadable: boolean; baseUrl: string | null; keyTail: string | null; models: CustomModel[] };
/** v2.59.0「＋ 添加提供方」加的 */
export type CustomProviderView = CompatProviderView & { id: CustomProviderId; name: string; region: AiRegion };

export type AiProvidersView = {
  anthropic: Check & { configured: boolean; source: "settings" | "env" | null; unreadable: boolean; keyTail: string | null };
  openai: CompatProviderView;
  ollama: Check & { configured: boolean; baseUrl: string; models: CustomModel[] };
  custom: CustomProviderView[];
} & Record<PresetProviderId, CompatProviderView>;

/** v2.59.0 本月用量按服务商分 */
export type AiUsageByProvider = { provider: string; name: string; calls: number; costCny: number; free: boolean };

export type AiFeatureView = {
  id: AiFeatureId;
  label: string;
  needsTools: boolean;
  sensitive: boolean;
  model: string | null;
  fallback: string | null;
  chosen: boolean;
  options: AiModelOption[];
};

export type AiStatus = "unconfigured" | "budget_exhausted" | "budget_warn" | "ok";

export type AiSettingsView = {
  ok: true;
  providers: AiProvidersView;
  features: AiFeatureView[];
  privacy: AiPrivacy;
  /** v3 P5 自动写小结 */
  summary: { daily: boolean; weekly: boolean };
  budget: {
    calls: number;
    costCny: number;
    monthlyCny: number;
    warnAt: number;
    state: BudgetState;
    ratio: number;
    resumeLabel: string;
    byProvider: AiUsageByProvider[];
  };
  status: AiStatus;
  /** v2.59.0 最多加几个提供方 */
  customMax: number;
  test?: { ok: boolean; model: string; message: string };
  created?: CustomProviderId;
};

export type AiLogRow = {
  id: string;
  at: string;
  source: string;
  sourceLabel: string;
  feature: string | null;
  kind: "read" | "write";
  summary: string;
  objectRef: string | null;
  objectLabel: string | null;
  model: string | null;
  modelShort: string;
  fallbackFrom: string | null;
  status: "ok" | "executed" | "undone" | "failed";
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  costCny: number;
  priced: boolean;
  durationMs: number;
  actor: string | null;
  beforeText: string | null;
  afterText: string | null;
  undoneAt: string | null;
  /** v2.56.0 回答下面点的「有用 / 没用」 */
  feedback: "up" | "down" | null;
  /** v2.54.0 写操作 7 天内可撤销 */
  canUndo: boolean;
};

export type AiLogFilter = "all" | "write" | "read" | "undone";

export type AiLogPage = {
  ok: true;
  rows: AiLogRow[];
  total: number;
  page: number;
  pages: number;
  summary: { days: number; reads: number; writes: number; undone: number; costCny: number };
  keepDays: number;
};

export const AI_SETTINGS_KEY = ["ai-settings"] as const;
export const AI_LOGS_KEY = ["ai-logs"] as const;

async function json<T>(res: Response, what: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `${what}失败（HTTP ${res.status}）`);
  return data;
}

const put = (body: unknown) => ({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function fetchAiSettings(): Promise<AiSettingsView> {
  return json(await boardFetch("/api/ai/settings"), "读取 AI 设置");
}

export async function saveAiSettings(input: {
  routes?: Partial<Record<AiFeatureId, { model: string | null; fallback: string | null }>>;
  privacy?: AiPrivacy;
  budget?: { monthlyCny: number };
  summary?: { daily: boolean; weekly: boolean };
}): Promise<AiSettingsView> {
  return json(await boardFetch("/api/ai/settings", put(input)), "保存 AI 设置");
}

export type ProviderInput = { key?: string; baseUrl?: string | null; models?: CustomModel[]; name?: string; region?: AiRegion };

export async function saveAiProvider(id: AiProviderId, input: ProviderInput): Promise<AiSettingsView> {
  return json(await boardFetch(`/api/ai/providers/${encodeURIComponent(id)}`, put(input)), "保存服务商");
}

/** v2.59.0「＋ 添加提供方」 */
export async function addAiProvider(input: ProviderInput & { name: string; baseUrl: string }): Promise<AiSettingsView> {
  return json(
    await boardFetch("/api/ai/providers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
    "添加提供方",
  );
}

/** v2.59.0 拉取模型列表；id = "new" 是还没保存的提供方（必须带地址和 Key） */
export async function fetchProviderModels(id: AiProviderId | "new", input: { baseUrl?: string | null; key?: string | null }): Promise<string[]> {
  const res = await boardFetch(`/api/ai/providers/${encodeURIComponent(id)}/models`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await json<{ ok: boolean; models?: string[]; message?: string }>(res, "拉取模型列表");
  return data.models ?? [];
}

export async function clearAiProvider(id: AiProviderId): Promise<AiSettingsView> {
  return json(await boardFetch(`/api/ai/providers/${encodeURIComponent(id)}`, { method: "DELETE" }), "清除服务商");
}

export async function testAiProvider(id: AiProviderId, model?: string): Promise<AiSettingsView> {
  return json(
    await boardFetch(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(model ? { model } : {}),
    }),
    "测试连接",
  );
}

export function aiLogQuery(p: { filter: AiLogFilter; days: number; q: string; page?: number }) {
  const sp = new URLSearchParams({ filter: p.filter, days: String(p.days) });
  if (p.q.trim()) sp.set("q", p.q.trim());
  if (p.page) sp.set("page", String(p.page));
  return sp.toString();
}

export async function fetchAiLogs(p: { filter: AiLogFilter; days: number; q: string; page: number }): Promise<AiLogPage> {
  return json(await boardFetch(`/api/ai/logs?${aiLogQuery(p)}`), "读取 AI 操作日志");
}

export function aiLogCsvUrl(p: { filter: AiLogFilter; days: number; q: string }) {
  return `/api/ai/logs.csv?${aiLogQuery(p)}`;
}

/** 人民币金额：两位小数。 */
export function cny(n: number) {
  return `CNY ${n.toFixed(2)}`;
}

// ── v2.54.0 运单 AI 解读 ─────────────────────────────────────────────────

export type ExplanationView = {
  packageId: string;
  model: string;
  fallbackFrom: string | null;
  fallbackReason: string | null;
  eventCount: number;
  lastEventAt: string | null;
  content: ExplainContent;
  createdAt: string;
  taskState: "created" | "dismissed" | null;
  taskId: string | null;
  logId: string | null;
};

export type ExplainState = {
  ok: true;
  explanation: ExplanationView | null;
  /** 生成之后轨迹有变化 */
  stale: boolean;
  eventCount: number;
  model: string | null;
  fallback: string | null;
  taskLogId: string | null;
  undoDays: number;
};

/** 生成失败（runAi 的错误码 + bad_reply / not_found） */
export class AiExplainError extends Error {
  readonly code: string;
  readonly fallback: string | null;
  constructor(message: string, code: string, fallback: string | null) {
    super(message);
    this.code = code;
    this.fallback = fallback;
  }
}

export const aiExplainKey = (packageId: string) => ["ai-explain", packageId] as const;

const post = (body: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function fetchExplanation(packageId: string): Promise<ExplainState> {
  return json(await boardFetch(`/api/ai/explain/${encodeURIComponent(packageId)}`), "读取 AI 解读");
}

export async function generateExplanation(packageId: string, opts: { useFallback?: boolean } = {}): Promise<ExplainState> {
  const res = await boardFetch(`/api/ai/explain/${encodeURIComponent(packageId)}`, post(opts));
  const data = (await res.json().catch(() => null)) as (ExplainState & { message?: string; code?: string; fallback?: string | null }) | null;
  if (!res.ok || !data?.ok) {
    throw new AiExplainError(data?.message || `AI 解读失败（HTTP ${res.status}）`, data?.code || "provider_error", data?.fallback ?? null);
  }
  return data;
}

export async function acceptExplainTask(packageId: string, input: { title: string; dueAt: string | null }): Promise<ExplainState> {
  return json(await boardFetch(`/api/ai/explain/${encodeURIComponent(packageId)}/task`, post(input)), "创建待办");
}

export async function dismissExplainTask(packageId: string): Promise<ExplainState> {
  return json(await boardFetch(`/api/ai/explain/${encodeURIComponent(packageId)}/dismiss`, post({})), "忽略建议");
}

export async function undoAiLog(logId: string): Promise<{ ok: true }> {
  return json(await boardFetch(`/api/ai/logs/${encodeURIComponent(logId)}/undo`, post({})), "撤销");
}
