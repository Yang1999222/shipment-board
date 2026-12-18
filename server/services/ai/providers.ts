/**
 * v2.53.0 调三家模型服务商：Claude 走官方 @anthropic-ai/sdk；OpenAI 兼容接口按
 * `/chat/completions` 调；本地 Ollama 按 `/api/chat` 调。出错统一成 AiCallError，
 * 由 run.ts 决定换备用模型还是报错。
 *
 * Key 只在这里解开用，不进日志、不回给页面。
 */
import Anthropic from "@anthropic-ai/sdk";
import { isCompatProvider, parseModelRef, type AiProviderId, type CompatProviderId } from "../../../src/lib/aiCatalog.ts";
import { compatBaseUrl, compatName, ollamaUrl, providerKey, readAiSettings } from "./aiSettings.ts";

/**
 * v2.55.0 工具调用（对话抽屉）：assistant 消息带 toolCalls 和服务商原样的 raw（同一轮里原样回传，
 * Claude 的思考块、DeepSeek 的 reasoning_content、Gemini 的 thought signature 都在里面）；
 * 工具结果是 role "tool" 的消息。
 */
export type AiToolCall = { id: string; name: string; input: Record<string, unknown> };
export type AiTool = { name: string; description: string; parameters: Record<string, unknown> };

export type AiMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: AiToolCall[]; raw?: unknown }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type AiRequest = {
  system?: string;
  messages: AiMessage[];
  maxTokens?: number;
  /** Claude 的思考深度；简单任务用 low */
  effort?: "low" | "medium" | "high";
  /** 毫秒 */
  timeoutMs?: number;
  /**
   * v2.54.0 要模型只回 JSON：Claude 用结构化输出（按这个 schema 保证格式），DeepSeek 用
   * JSON 模式，Ollama 用 format: "json"，其他兼容接口靠提示词。
   */
  jsonSchema?: Record<string, unknown>;
  /** v2.55.0 可用的工具（模型自己决定调不调） */
  tools?: AiTool[];
};

export type AiReply = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** 模型要调用的工具（没有就是答完了） */
  toolCalls?: AiToolCall[];
  /** 服务商原样的 assistant 消息（下一次请求原样带回） */
  raw?: unknown;
};

export type AiErrorKind =
  | "not_configured"
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "timeout"
  | "network"
  | "refusal"
  | "bad_request"
  | "server"
  | "other";

/** 这些错误换备用模型可能就好了（限流、繁忙、超时、拒答、服务商内部错误）。 */
export const FALLBACK_KINDS: AiErrorKind[] = ["rate_limit", "overloaded", "timeout", "network", "refusal", "server"];

/** 自动重试次数（Claude SDK 和兼容接口都按这个数）。 */
export const AI_RETRIES = 2;

export class AiCallError extends Error {
  kind: AiErrorKind;
  status: number | null;
  retried: number;
  constructor(kind: AiErrorKind, message: string, status: number | null = null, retried = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retried = retried;
  }
}

/** 页面上显示的一句话，如「服务商繁忙（529）· 已自动重试 2 次」。 */
export function describeAiError(e: AiCallError): string {
  const code = e.status ? `（${e.status}）` : "";
  const retried = e.retried ? ` · 已自动重试 ${e.retried} 次` : "";
  switch (e.kind) {
    case "not_configured":
      return e.message;
    case "auth":
      return `Key 无效或没有权限${code}`;
    case "rate_limit":
      return `请求太频繁，被服务商限流${code}${retried}`;
    case "overloaded":
      return `服务商繁忙${code}${retried}`;
    case "timeout":
      return `服务商响应超时${retried}`;
    case "network":
      return `连不上服务商：${e.message}${retried}`;
    case "refusal":
      return "模型拒绝回答这个请求";
    case "bad_request":
      return `请求被服务商拒绝${code}：${e.message}`;
    case "server":
      return `服务商内部错误${code}${retried}`;
    default:
      return e.message || "未知错误";
  }
}

type Transport = (ref: string, req: AiRequest) => Promise<AiReply>;
let testTransport: Transport | null = null;

/** 测试用：替换真实调用。传 null 恢复。 */
export function setAiTransportForTests(fn: Transport | null) {
  testTransport = fn;
}

export async function callModel(ref: string, req: AiRequest): Promise<AiReply> {
  if (testTransport) return testTransport(ref, req);
  const p = parseModelRef(ref);
  if (!p) throw new AiCallError("bad_request", `不认识的模型：${ref}`);
  if (p.provider === "anthropic") return callClaude(p.model, req);
  if (isCompatProvider(p.provider)) return callOpenAiCompatible(p.provider, p.model, req);
  return callOllama(p.model, req);
}

// ── Claude ─────────────────────────────────────────────────────────────

async function callClaude(model: string, req: AiRequest): Promise<AiReply> {
  const { key } = providerKey("anthropic");
  if (!key) throw new AiCallError("not_configured", "还没填 Claude 的 API Key");
  const client = new Anthropic({ apiKey: key, maxRetries: AI_RETRIES, timeout: req.timeoutMs ?? 120_000 });
  try {
    const msg = await client.messages.create({
      model,
      max_tokens: req.maxTokens ?? 16_000,
      ...(req.system ? { system: req.system } : {}),
      ...(req.effort || req.jsonSchema
        ? {
            output_config: {
              ...(req.effort ? { effort: req.effort } : {}),
              ...(req.jsonSchema ? { format: { type: "json_schema" as const, schema: req.jsonSchema } } : {}),
            },
          }
        : {}),
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters as Anthropic.Tool.InputSchema,
            })),
          }
        : {}),
      messages: claudeMessages(req.messages),
    });
    if (msg.stop_reason === "refusal") throw new AiCallError("refusal", "模型拒绝回答这个请求");
    const text = msg.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    const toolCalls = msg.content
      .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> }));
    return {
      text,
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
      ...(toolCalls.length ? { toolCalls, raw: msg.content } : {}),
    };
  } catch (err) {
    throw claudeError(err);
  }
}

/** 通用消息 → Claude：连续的工具结果合成一条 user 消息；带 raw 的 assistant 原样回传。 */
function claudeMessages(list: AiMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const m of list) {
    if (m.role === "tool") {
      const block: Anthropic.ToolResultBlockParam = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content };
      const last = out.at(-1);
      if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) {
        (last.content as Anthropic.ToolResultBlockParam[]).push(block);
      } else out.push({ role: "user", content: [block] });
    } else if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.raw ? (m.raw as Anthropic.ContentBlockParam[]) : m.content });
    } else out.push({ role: "user", content: m.content });
  }
  return out;
}

function claudeError(err: unknown): AiCallError {
  if (err instanceof AiCallError) return err;
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiCallError("timeout", "超时", null, AI_RETRIES);
  if (err instanceof Anthropic.APIConnectionError) return new AiCallError("network", "网络连接失败", null, AI_RETRIES);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiCallError("auth", "Key 无效", err.status ?? null);
  }
  if (err instanceof Anthropic.RateLimitError) return new AiCallError("rate_limit", "限流", 429, AI_RETRIES);
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
    return new AiCallError("bad_request", shortMessage(err), err.status ?? null);
  }
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === "number" ? err.status : null;
    if (status === 529 || status === 503) return new AiCallError("overloaded", "繁忙", status, AI_RETRIES);
    if (status && status >= 500) return new AiCallError("server", "服务商出错", status, AI_RETRIES);
    return new AiCallError("other", shortMessage(err), status);
  }
  return new AiCallError("other", err instanceof Error ? err.message : String(err));
}

function shortMessage(err: unknown) {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/\s+/g, " ").slice(0, 200);
}

// ── HTTP（兼容接口 / Ollama）──────────────────────────────────────────────

function statusError(status: number, body: string, retried: number): AiCallError {
  if (status === 401 || status === 403) return new AiCallError("auth", "Key 无效", status);
  if (status === 429) return new AiCallError("rate_limit", "限流", status, retried);
  if (status === 529 || status === 503) return new AiCallError("overloaded", "繁忙", status, retried);
  if (status >= 500) return new AiCallError("server", "服务商出错", status, retried);
  return new AiCallError("bad_request", body.replace(/\s+/g, " ").slice(0, 200) || `HTTP ${status}`, status);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST JSON；限流 / 5xx / 网络错误自动重试 AI_RETRIES 次。 */
async function postJson(url: string, body: unknown, headers: Record<string, string>, timeoutMs: number): Promise<unknown> {
  let last: AiCallError | null = null;
  for (let attempt = 0; attempt <= AI_RETRIES; attempt++) {
    if (attempt) await sleep(800 * attempt);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.ok) {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new AiCallError("bad_request", "服务商返回的不是 JSON");
        }
      }
      last = statusError(res.status, text, attempt);
      if (!["rate_limit", "overloaded", "server"].includes(last.kind)) throw last;
    } catch (err) {
      if (err instanceof AiCallError) {
        if (!["rate_limit", "overloaded", "server"].includes(err.kind)) throw err;
        last = err;
        continue;
      }
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      last = new AiCallError(timeout ? "timeout" : "network", timeout ? "超时" : shortMessage(err), null, attempt);
    }
  }
  throw last ?? new AiCallError("other", "请求失败");
}

/** 通用消息 → OpenAI 格式（ollama: Ollama 的写法，工具结果带 tool_name、参数是对象）。 */
function chatMessages(req: AiRequest, ollama = false) {
  const out: Record<string, unknown>[] = req.system ? [{ role: "system", content: req.system }] : [];
  for (const m of req.messages) {
    if (m.role === "tool") {
      out.push(ollama ? { role: "tool", content: m.content, tool_name: m.name } : { role: "tool", tool_call_id: m.toolCallId, content: m.content });
    } else if (m.role === "assistant" && m.raw) out.push(m.raw as Record<string, unknown>);
    else out.push({ role: m.role, content: m.content });
  }
  return out;
}

function chatTools(req: AiRequest) {
  return req.tools?.length
    ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
    : {};
}

type ChatToolCall = { id?: string; type?: string; function?: { name?: string; arguments?: unknown } };

/** 回复里的 tool_calls → 通用写法；没有 id 的（Ollama、个别兼容接口）补一个并写回 raw。 */
function readToolCalls(message: { tool_calls?: ChatToolCall[] } | undefined): AiToolCall[] {
  const calls = Array.isArray(message?.tool_calls) ? message!.tool_calls! : [];
  return calls
    .map((c, i) => {
      if (!c.id) c.id = `call_${Date.now().toString(36)}_${i}`;
      const a = c.function?.arguments;
      let input: Record<string, unknown> = {};
      if (typeof a === "string") {
        try {
          const v = JSON.parse(a || "{}") as unknown;
          if (v && typeof v === "object" && !Array.isArray(v)) input = v as Record<string, unknown>;
        } catch {
          input = {};
        }
      } else if (a && typeof a === "object") input = a as Record<string, unknown>;
      return { id: c.id, name: String(c.function?.name || ""), input };
    })
    .filter((c) => c.name);
}

async function callOpenAiCompatible(provider: CompatProviderId, model: string, req: AiRequest): Promise<AiReply> {
  const base = compatBaseUrl(provider);
  const { key } = providerKey(provider);
  if (!base || !key) {
    throw new AiCallError("not_configured", !base ? `还没填「${compatName(readAiSettings(), provider)}」的 Base URL` : `还没填「${compatName(readAiSettings(), provider)}」的 API Key`);
  }
  const url = `${base}/chat/completions`;
  const data = (await postJson(
    url,
    {
      model,
      messages: chatMessages(req),
      ...chatTools(req),
      max_tokens: req.maxTokens ?? 4096,
      // DeepSeek 支持 JSON 模式；别家兼容接口不一定认这个字段，不发
      ...(req.jsonSchema && provider === "deepseek" ? { response_format: { type: "json_object" } } : {}),
    },
    { authorization: `Bearer ${key}` },
    req.timeoutMs ?? 120_000,
  )) as {
    choices?: { message?: { content?: string | null; tool_calls?: ChatToolCall[] } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const message = data.choices?.[0]?.message;
  const toolCalls = readToolCalls(message);
  return {
    text: String(message?.content ?? ""),
    inputTokens: Number(data.usage?.prompt_tokens) || 0,
    outputTokens: Number(data.usage?.completion_tokens) || 0,
    ...(toolCalls.length ? { toolCalls, raw: { ...message, role: "assistant", content: message?.content ?? "" } } : {}),
  };
}

async function callOllama(model: string, req: AiRequest): Promise<AiReply> {
  const url = `${ollamaUrl()}/api/chat`;
  const data = (await postJson(
    url,
    {
      model,
      messages: chatMessages(req, true),
      ...chatTools(req),
      stream: false,
      ...(req.jsonSchema ? { format: "json" } : {}),
      options: { num_predict: req.maxTokens ?? 4096 },
    },
    {},
    req.timeoutMs ?? 180_000,
  )) as { message?: { content?: string; tool_calls?: ChatToolCall[] }; prompt_eval_count?: number; eval_count?: number };
  const toolCalls = readToolCalls(data.message);
  return {
    text: String(data.message?.content ?? ""),
    inputTokens: Number(data.prompt_eval_count) || 0,
    outputTokens: Number(data.eval_count) || 0,
    ...(toolCalls.length ? { toolCalls, raw: { ...data.message, role: "assistant" } } : {}),
  };
}

// ── v2.59.0 拉取模型列表 ───────────────────────────────────────────────

/**
 * 问服务商有哪些模型：兼容接口 GET {base}/models（OpenAI 格式 data[].id），Ollama GET /api/tags。
 * override：表单里刚填、还没保存的地址 / Key（不存）。只回模型名，不改设置。
 */
export async function fetchModelList(
  provider: AiProviderId,
  override: { baseUrl?: string | null; key?: string | null } = {},
  timeoutMs = 15_000,
): Promise<{ ok: true; models: string[] } | { ok: false; message: string }> {
  let url: string;
  const headers: Record<string, string> = {};
  if (provider === "ollama") {
    url = `${(override.baseUrl || ollamaUrl()).replace(/\/+$/, "")}/api/tags`;
  } else if (isCompatProvider(provider)) {
    const base = (override.baseUrl || compatBaseUrl(provider) || "").replace(/\/+$/, "");
    const key = override.key || providerKey(provider).key;
    if (!base) return { ok: false, message: "先填 Base URL" };
    if (!key) return { ok: false, message: "先填 API Key" };
    url = `${base}/models`;
    headers.authorization = `Bearer ${key}`;
  } else {
    return { ok: false, message: "Claude 的模型是固定的，不用拉取" };
  }
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404 || res.status === 405) return { ok: false, message: "这家没有开放模型列表，请照官网手动填写模型名" };
    if (res.status === 401 || res.status === 403) return { ok: false, message: "Key 不对或没有权限" };
    if (!res.ok) return { ok: false, message: `服务商返回 HTTP ${res.status}` };
    const data = (await res.json().catch(() => null)) as { data?: { id?: unknown }[]; models?: { name?: unknown; model?: unknown }[] } | null;
    const raw = provider === "ollama" ? (data?.models ?? []).map((m) => m.name ?? m.model) : (data?.data ?? []).map((m) => m.id);
    const names = [
      ...new Set(
        raw
          .filter((x): x is string => typeof x === "string")
          // Gemini 的写法是 models/gemini-…
          .map((x) => x.trim().replace(/^models\//, ""))
          // eslint-disable-next-line no-control-regex
          .filter((x) => x && x.length <= 120 && !/[\u0000-\u001f\u007f]/.test(x)),
      ),
    ]
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 200);
    if (!names.length) return { ok: false, message: "服务商没有返回模型，请照官网手动填写模型名" };
    return { ok: true, models: names };
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, message: timeout ? "超时：连不上服务商" : `连不上服务商：${shortMessage(err)}` };
  }
}
