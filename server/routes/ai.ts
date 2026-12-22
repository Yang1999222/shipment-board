/**
 * v2.53.0 设置 · AI 模型 / AI 操作日志 的接口。
 *
 * Key 只写不读：保存时加密（aiSettings.ts），接口只回「填没填」和尾号；操作记录（audit_logs）
 * 只记字段名，不记值。
 */
import { and, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import { isIP } from "node:net";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { currentActor, currentIdentity } from "../identity.ts";
import { checkRateLimit } from "../rateLimit.ts";
import type { AppDb } from "../db/client.ts";
import { aiCalls, auditLogs } from "../db/schema.ts";
import {
  AI_FEATURES,
  AI_PROVIDERS,
  AI_REGIONS,
  AI_SOURCE_LABEL,
  CLAUDE_MODELS,
  CUSTOM_PROVIDER_MAX,
  PRESET_PROVIDERS,
  anyReady,
  isCompatProvider,
  isCustomProvider,
  isPresetProvider,
  type AiRegion,
  type CustomProviderId,
  modelOptions,
  modelShort,
  nextMonthLabel,
  parseModelRef,
  type AiFeatureId,
  type AiProviderId,
  type AiSource,
} from "../../src/lib/aiCatalog.ts";
import {
  availability,
  compatBaseUrl,
  compatName,
  compatRow,
  withCompatRow,
  cleanModels,
  cleanPrivacy,
  cleanSummary,
  providersPublic,
  readAiSettings,
  routeFor,
  sealKey,
  updateAiSettings,
  type StoredAi,
} from "../services/ai/aiSettings.ts";
import { AI_LOG_DAYS, budgetNow, logSummary, runAi } from "../services/ai/run.ts";
import { fetchModelList, sameOrigin } from "../services/ai/providers.ts";
import { isMetadataOrLinkLocalAddress } from "../services/remoteImage.ts";
import { randomBytes } from "node:crypto";
import { cancelAction, confirmAction, runChat } from "../services/ai/chat.ts";
import { createSuggestedTask, dismissSuggestedTask, generateExplanation, getExplanation, undoAiWrite, UNDO_DAYS } from "../services/ai/explain.ts";

function adminOnly(res: Parameters<Route["handle"]>[0]["res"]): boolean {
  if (currentIdentity().role === "admin") return false;
  send(res, 403, { ok: false, code: "admin_only", message: "只有管理员能执行此操作" });
  return true;
}

function aiRateLimited(res: Parameters<Route["handle"]>[0]["res"]): boolean {
  const r = checkRateLimit("ai_call", currentActor());
  if (r.ok) return false;
  res.setHeader("Retry-After", String(r.retryAfterSec));
  send(res, 429, { ok: false, code: "rate_limited", message: r.message });
  return true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PROVIDER_IDS: string[] = AI_PROVIDERS.map((p) => p.id);

/** 内置的，或者设置里有的自己加的提供方 */
function providerExists(id: string, s: StoredAi = readAiSettings()): id is AiProviderId {
  return PROVIDER_IDS.includes(id) || (isCustomProvider(id) && s.custom.some((c) => c.id === id));
}

/** 页面上显示的名字（用量、日志、操作记录） */
function providerName(id: string, s: StoredAi = readAiSettings()): string {
  if (id === "anthropic") return "Claude";
  if (id === "ollama") return "本地模型";
  if (isCompatProvider(id) && (!isCustomProvider(id) || s.custom.some((c) => c.id === id))) return compatName(s, id);
  if (isCustomProvider(id)) return "已删除的提供方";
  return AI_PROVIDERS.find((p) => p.id === id)?.name ?? id;
}

function cleanName(v: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) return { ok: false, message: "请填写名称" };
  if (t.length > 40 || badText(t)) return { ok: false, message: "名称最多 40 个字" };
  return { ok: true, value: t };
}

async function audit(db: AppDb, action: string, summary: string, diff: Record<string, unknown>) {
  try {
    await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "ai", objectId: null, summary, diff });
  } catch (err) {
    console.error("[api] ai audit failed", err);
  }
}

/** 页面要的全部：服务商（不含 Key）、各功能的模型、隐私、预算与本月用量、总体状态。 */
export async function aiSettingsPayload(db: AppDb) {
  const s = readAiSettings();
  const av = availability(s);
  const budget = await budgetNow(db, s);
  const ready = anyReady(av);
  return {
    ok: true as const,
    providers: providersPublic(s),
    features: AI_FEATURES.map((f) => {
      const r = routeFor(f.id, s);
      return {
        id: f.id,
        label: f.label,
        needsTools: f.needsTools,
        sensitive: f.sensitive,
        model: r.model,
        fallback: r.fallback,
        chosen: Boolean(s.routes[f.id]?.model),
        options: modelOptions(av, f.id),
      };
    }),
    privacy: s.privacy,
    summary: s.summary,
    budget: {
      ...budget,
      byProvider: budget.byProvider.map((r) => ({ ...r, name: providerName(r.provider, s), free: r.provider === "ollama" })),
      resumeLabel: nextMonthLabel(),
    },
    customMax: CUSTOM_PROVIDER_MAX,
    status: !ready ? ("unconfigured" as const) : budget.state === "exhausted" ? ("budget_exhausted" as const) : budget.state === "warn" ? ("budget_warn" as const) : ("ok" as const),
  };
}

function badText(v: string) {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(v);
}

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "instance-data"]);

function cleanUrl(v: unknown): { ok: true; value: string | null } | { ok: false; message: string } {
  if (v === null || v === "") return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, message: "Base URL 必须是文字" };
  const t = v.trim();
  try {
    const u = new URL(t);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "Base URL 要以 http:// 或 https:// 开头" };
    if (u.username || u.password) return { ok: false, message: "Base URL 里不要带账号密码，Key 单独填" };
    if (u.search || u.hash) return { ok: false, message: "Base URL 里不要带查询参数或 # 片段" };
    const bare = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (METADATA_HOSTS.has(bare) || (isIP(bare) && isMetadataOrLinkLocalAddress(bare))) {
      return { ok: false, message: "Base URL 不能指向云元数据、链路本地、未指定或组播地址" };
    }
  } catch {
    return { ok: false, message: "Base URL 格式不对" };
  }
  return { ok: true, value: t.replace(/\/+$/, "").slice(0, 300) };
}

/** Key：没填 = null（不改）；格式不对 = false */
function cleanKey(v: unknown): string | null | false {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || badText(v.trim()) || v.trim().length > 300) return false;
  return v.trim() || null;
}

function modelOk(ref: unknown): ref is string | null {
  return ref === null || (typeof ref === "string" && Boolean(parseModelRef(ref)));
}

/** 测试连接用哪个模型：Claude 用最便宜的 Haiku；其余用列表里第一个。 */
function testModelFor(id: AiProviderId, s: StoredAi, asked: unknown): string | null {
  if (typeof asked === "string" && parseModelRef(asked)?.provider === id) return asked;
  if (id === "anthropic") return `anthropic:${CLAUDE_MODELS[CLAUDE_MODELS.length - 1]!.id}`;
  const first = id === "ollama" ? s.ollama.models[0] : compatRow(s, id)?.models[0];
  return first ? `${id}:${first.name}` : null;
}

type LogFilter = "all" | "write" | "read" | "undone";

function logWhere(url: URL) {
  const filter = (url.searchParams.get("filter") || "all") as LogFilter;
  const days = [7, 30, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 7;
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const conds = [gte(aiCalls.at, new Date(Date.now() - days * 86_400_000))];
  if (filter === "write") conds.push(eq(aiCalls.kind, "write"));
  if (filter === "read") conds.push(eq(aiCalls.kind, "read"));
  if (filter === "undone") conds.push(eq(aiCalls.status, "undone"));
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(aiCalls.summary, like), ilike(aiCalls.objectRef, like), ilike(aiCalls.objectLabel, like), ilike(aiCalls.model, like))!);
  }
  return { where: and(...conds), days, filter, q };
}

function logView(r: typeof aiCalls.$inferSelect) {
  return {
    id: r.id,
    at: r.at.toISOString(),
    source: r.source,
    sourceLabel: AI_SOURCE_LABEL[r.source as AiSource] ?? r.source,
    feature: r.feature,
    kind: r.kind,
    summary: r.summary,
    objectRef: r.objectRef,
    objectLabel: r.objectLabel,
    model: r.model,
    modelShort: modelShort(r.model),
    fallbackFrom: r.fallbackFrom,
    status: r.status,
    error: r.error,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costCny: r.costCny,
    priced: r.priced,
    durationMs: r.durationMs,
    actor: r.actor,
    beforeText: r.beforeText,
    afterText: r.afterText,
    undoneAt: r.undoneAt ? r.undoneAt.toISOString() : null,
    feedback: r.feedback === "up" || r.feedback === "down" ? r.feedback : null,
    // v2.54.0 写操作 7 天内可撤销
    canUndo: r.kind === "write" && r.status === "executed" && Date.now() - r.at.getTime() <= UNDO_DAYS * 86_400_000,
  };
}

const STATUS_LABEL: Record<string, string> = { ok: "只读", executed: "已执行", undone: "已撤销", failed: "失败" };

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  // 防表格公式注入
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const aiRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/ai/settings",
    handle: async ({ res, db }) => send(res, 200, await aiSettingsPayload(db)),
  },
  {
    // { routes?: { feature: { model, fallback } }, privacy?: {...}, budget?: { monthlyCny }, summary?: { daily, weekly } }
    method: "PUT",
    pattern: "/api/ai/settings",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      const routes = body.routes && typeof body.routes === "object" ? (body.routes as Record<string, unknown>) : null;
      if (routes) {
        for (const [k, v] of Object.entries(routes)) {
          if (!AI_FEATURES.some((f) => f.id === k)) return send(res, 400, { ok: false, message: `没有这个功能：${k}` });
          const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
          if (!modelOk(r.model ?? null) || !modelOk(r.fallback ?? null)) return send(res, 400, { ok: false, message: "模型格式不对" });
        }
      }
      let monthly: number | null = null;
      if (body.budget !== undefined) {
        const b = (body.budget && typeof body.budget === "object" ? body.budget : {}) as Record<string, unknown>;
        const n = Number(b.monthlyCny);
        if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return send(res, 400, { ok: false, message: "月度上限要填 0 到 1000000 的数字（0 = 不设上限）" });
        monthly = Math.round(n * 100) / 100;
      }
      updateAiSettings((cur) => {
        const next = { ...cur, routes: { ...cur.routes } };
        if (routes) {
          for (const [k, v] of Object.entries(routes)) {
            const r = v as { model?: string | null; fallback?: string | null };
            next.routes[k as AiFeatureId] = { model: r.model ?? null, fallback: r.fallback ?? null };
          }
        }
        if (body.privacy !== undefined) next.privacy = cleanPrivacy(body.privacy, cur.privacy);
        if (body.summary !== undefined) next.summary = cleanSummary(body.summary, cur.summary);
        if (monthly !== null) next.budget = { ...cur.budget, monthlyCny: monthly };
        return next;
      });
      await audit(db, "ai.settings", "修改 AI 模型设置", {
        routes: routes ? Object.keys(routes) : [],
        privacy: body.privacy !== undefined,
        budget: monthly,
        summary: body.summary !== undefined,
      });
      send(res, 200, await aiSettingsPayload(db));
    },
  },
  {
    // v2.59.0「＋ 添加提供方」：{ name, baseUrl, region?, key?, models? }，任何 OpenAI 兼容接口
    method: "POST",
    pattern: "/api/ai/providers",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      const cur = readAiSettings();
      if (cur.custom.length >= CUSTOM_PROVIDER_MAX) return send(res, 400, { ok: false, message: `最多加 ${CUSTOM_PROVIDER_MAX} 个提供方` });
      const name = cleanName(body.name);
      if (!name.ok) return send(res, 400, { ok: false, message: name.message });
      if (cur.custom.some((c) => c.name === name.value)) return send(res, 409, { ok: false, message: "已经有同名的提供方了" });
      const u = cleanUrl(body.baseUrl);
      if (!u.ok) return send(res, 400, { ok: false, message: u.message });
      if (!u.value) return send(res, 400, { ok: false, message: "请填写 Base URL" });
      const key = cleanKey(body.key);
      if (key === false) return send(res, 400, { ok: false, message: "Key 格式不对" });
      const region: AiRegion = AI_REGIONS.includes(body.region as AiRegion) ? (body.region as AiRegion) : "unknown";
      const id = `custom-${randomBytes(4).toString("hex").slice(0, 6)}` as CustomProviderId;
      updateAiSettings((s) => ({
        ...s,
        custom: [
          ...s.custom,
          {
            id,
            name: name.value,
            region,
            baseUrl: u.value,
            key: key ? sealKey(key) : null,
            models: body.models !== undefined ? cleanModels(body.models) : [],
            verifiedAt: null,
            lastError: null,
          },
        ],
      }));
      await audit(db, "ai.provider", `添加提供方「${name.value}」`, { provider: id, set: ["name", "baseUrl", "region", key ? "key" : null, body.models !== undefined ? "models" : null].filter(Boolean) });
      send(res, 200, { ...(await aiSettingsPayload(db)), created: id });
    },
  },
  {
    // { key?: "…", baseUrl?: "…", models?: [{ name, tools, inCny, outCny }], name?, region?（自己加的） }；key 空 = 不改
    method: "PUT",
    pattern: /^\/api\/ai\/providers\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      if (adminOnly(res)) return;
      const id = match[1]!;
      if (!providerExists(id)) return send(res, 404, { ok: false, message: `没有这个服务商：${id}` });
      const body = (await readBody(req)) as Record<string, unknown>;
      const key = cleanKey(body.key);
      if (key === false) return send(res, 400, { ok: false, message: "Key 格式不对" });
      if (key && id === "ollama") return send(res, 400, { ok: false, message: "本地模型不需要 Key" });
      let baseUrl: string | null | undefined;
      if (body.baseUrl !== undefined) {
        if (id === "anthropic") return send(res, 400, { ok: false, message: "Claude 不用填 Base URL" });
        const u = cleanUrl(body.baseUrl);
        if (!u.ok) return send(res, 400, { ok: false, message: u.message });
        if (isCustomProvider(id) && !u.value) return send(res, 400, { ok: false, message: "请填写 Base URL" });
        baseUrl = u.value;
        if (isCompatProvider(id) && !key) {
          const cur = readAiSettings();
          const row = compatRow(cur, id);
          if (row?.key) {
            const prevBase = compatBaseUrl(id, cur);
            const nextEff = baseUrl || (isPresetProvider(id) ? PRESET_PROVIDERS[id].baseUrl : null);
            if (!sameOrigin(prevBase, nextEff)) {
              return send(res, 400, { ok: false, code: "key_required_on_url_change", message: "修改 Base URL 地址时请重新填写 API Key" });
            }
          }
        }
      }
      const models = body.models !== undefined ? cleanModels(body.models) : undefined;
      if (models !== undefined && id === "anthropic") return send(res, 400, { ok: false, message: "Claude 的模型是固定的" });
      let name: string | undefined;
      let region: AiRegion | undefined;
      if (isCustomProvider(id)) {
        if (body.name !== undefined) {
          const n = cleanName(body.name);
          if (!n.ok) return send(res, 400, { ok: false, message: n.message });
          if (readAiSettings().custom.some((c) => c.id !== id && c.name === n.value)) return send(res, 409, { ok: false, message: "已经有同名的提供方了" });
          name = n.value;
        }
        if (body.region !== undefined) {
          if (!AI_REGIONS.includes(body.region as AiRegion)) return send(res, 400, { ok: false, message: "数据发往只能选 境内 / 境外 / 仅本机 / 未标注" });
          region = body.region as AiRegion;
        }
      }
      updateAiSettings((cur) => {
        if (id === "anthropic") {
          return { ...cur, anthropic: { ...cur.anthropic, ...(key ? { key: sealKey(key), verifiedAt: null, lastError: null } : {}) } };
        }
        if (id === "ollama") {
          return {
            ...cur,
            ollama: {
              ...cur.ollama,
              ...(baseUrl !== undefined ? { baseUrl, verifiedAt: null } : {}),
              ...(models !== undefined ? { models } : {}),
            },
          };
        }
        const row = compatRow(cur, id)!;
        const next = withCompatRow(cur, id, {
          ...row,
          ...(key ? { key: sealKey(key), verifiedAt: null, lastError: null } : {}),
          ...(baseUrl !== undefined ? { baseUrl, verifiedAt: null } : {}),
          ...(models !== undefined ? { models } : {}),
        });
        if (isCustomProvider(id) && (name || region)) {
          next.custom = next.custom.map((c) => (c.id === id ? { ...c, ...(name ? { name } : {}), ...(region ? { region } : {}) } : c));
        }
        return next;
      });
      await audit(db, "ai.provider", `保存「${providerName(id)}」设置`, {
        provider: id,
        // 只记字段名
        set: [key ? "key" : null, baseUrl !== undefined ? "baseUrl" : null, models !== undefined ? "models" : null, name ? "name" : null, region ? "region" : null].filter(Boolean),
      });
      send(res, 200, await aiSettingsPayload(db));
    },
  },
  {
    // 内置的：清掉 Key（Ollama 清设置）；自己加的：整个删掉，用到它的功能改回默认
    method: "DELETE",
    pattern: /^\/api\/ai\/providers\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      if (adminOnly(res)) return;
      const id = match[1]!;
      if (!providerExists(id)) return send(res, 404, { ok: false, message: `没有这个服务商：${id}` });
      const name = providerName(id);
      updateAiSettings((cur) => {
        if (id === "anthropic") return { ...cur, anthropic: { key: null, verifiedAt: null, lastError: null } };
        if (id === "ollama") return { ...cur, ollama: { baseUrl: null, models: [], verifiedAt: null, lastError: null } };
        if (isCustomProvider(id)) {
          const routes = { ...cur.routes };
          for (const [k, r] of Object.entries(routes)) {
            if (!r) continue;
            const hit = (ref: string | null) => (ref && ref.startsWith(`${id}:`) ? null : ref);
            routes[k as AiFeatureId] = { model: hit(r.model), fallback: hit(r.fallback) };
          }
          return { ...cur, routes, custom: cur.custom.filter((c) => c.id !== id) };
        }
        return withCompatRow(cur, id, { ...compatRow(cur, id)!, key: null, verifiedAt: null, lastError: null });
      });
      await audit(db, "ai.provider", isCustomProvider(id) ? `删除提供方「${name}」` : `清除「${name}」的设置`, { provider: id, cleared: "all" });
      send(res, 200, await aiSettingsPayload(db));
    },
  },
  {
    // v2.59.0 拉取模型列表：{ baseUrl?, key? }（表单里刚填、还没保存的；不存）→ { models: string[] }
    method: "POST",
    pattern: /^\/api\/ai\/providers\/([^/]+)\/models$/,
    handle: async ({ req, res, match }) => {
      if (adminOnly(res)) return;
      if (aiRateLimited(res)) return;
      const id = match[1]!;
      const isNew = id === "new";
      if (!isNew && !providerExists(id)) return send(res, 404, { ok: false, message: `没有这个服务商：${id}` });
      const body = (await readBody(req)) as Record<string, unknown>;
      const key = cleanKey(body.key);
      if (key === false) return send(res, 400, { ok: false, message: "Key 格式不对" });
      let baseUrl: string | null = null;
      if (body.baseUrl !== undefined && body.baseUrl !== null && body.baseUrl !== "") {
        const u = cleanUrl(body.baseUrl);
        if (!u.ok) return send(res, 400, { ok: false, message: u.message });
        baseUrl = u.value;
      }
      if (isNew && (!baseUrl || !key)) return send(res, 400, { ok: false, message: "先填 Base URL 和 API Key" });
      // 新加还没保存的提供方按兼容接口问（不用任何已保存的 Key）
      const r = await fetchModelList(isNew ? ("custom-new0" as CustomProviderId) : id, { baseUrl, key: key || null });
      send(res, r.ok ? 200 : 400, r);
    },
  },
  {
    // 测试连接：发一句很短的话，记进 AI 操作日志
    method: "POST",
    pattern: /^\/api\/ai\/providers\/([^/]+)\/test$/,
    handle: async ({ req, res, db, match }) => {
      if (adminOnly(res)) return;
      if (aiRateLimited(res)) return;
      const id = match[1]!;
      if (!providerExists(id)) return send(res, 404, { ok: false, message: `没有这个服务商：${id}` });
      const body = (await readBody(req)) as Record<string, unknown>;
      const s = readAiSettings();
      const model = testModelFor(id, s, body.model);
      if (!model) return send(res, 400, { ok: false, message: "先填一个模型名" });
      const r = await runAi(db, {
        feature: null,
        source: "settings",
        summary: `测试连接：${providerName(id, s)}`,
        model,
        fallback: null,
        req: { system: "这是连接测试。", messages: [{ role: "user", content: "请只回复：OK" }], maxTokens: 256, effort: "low", timeoutMs: 30_000 },
      });
      const at = new Date().toISOString();
      updateAiSettings((cur) => {
        const stamp = <T extends { verifiedAt: string | null; lastError: string | null }>(row: T): T => ({ ...row, verifiedAt: r.ok ? at : row.verifiedAt, lastError: r.ok ? null : r.message });
        if (id === "anthropic") return { ...cur, anthropic: stamp(cur.anthropic) };
        if (id === "ollama") return { ...cur, ollama: stamp(cur.ollama) };
        const row = compatRow(cur, id);
        return row ? withCompatRow(cur, id, stamp(row)) : cur;
      });
      send(res, 200, {
        ...(await aiSettingsPayload(db)),
        test: r.ok ? { ok: true, model, message: `连接正常（${modelShort(model)}）` } : { ok: false, model, message: r.message },
      });
    },
  },
  {
    method: "GET",
    pattern: "/api/ai/logs",
    handle: async ({ res, db, url }) => {
      const { where, days } = logWhere(url);
      const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
      const size = 10;
      const [cnt] = await db.select({ n: sql<number>`count(*)::int` }).from(aiCalls).where(where);
      const rows = await db.select().from(aiCalls).where(where).orderBy(desc(aiCalls.at)).limit(size).offset((page - 1) * size);
      const total = Number(cnt?.n ?? 0);
      send(res, 200, {
        ok: true,
        rows: rows.map(logView),
        total,
        page,
        pages: Math.max(1, Math.ceil(total / size)),
        summary: { days, ...(await logSummary(db, days)) },
        keepDays: AI_LOG_DAYS,
      });
    },
  },
  {
    method: "GET",
    pattern: "/api/ai/logs.csv",
    handle: async ({ res, db, url }) => {
      if (adminOnly(res)) return;
      const { where } = logWhere(url);
      const rows = await db.select().from(aiCalls).where(where).orderBy(desc(aiCalls.at)).limit(5000);
      const head = ["时间", "来源", "操作", "对象", "模型", "备用自", "状态", "输入 token", "输出 token", "费用 CNY", "错误"];
      const lines = [head.join(",")];
      for (const r of rows) {
        const v = logView(r);
        lines.push(
          [v.at, v.sourceLabel, v.summary, [v.objectRef, v.objectLabel].filter(Boolean).join(" "), v.modelShort, v.fallbackFrom ? modelShort(v.fallbackFrom) : "", STATUS_LABEL[v.status] ?? v.status, v.inputTokens, v.outputTokens, v.costCny.toFixed(4), v.error ?? ""]
            .map(csvCell)
            .join(","),
        );
      }
      res.statusCode = 200;
      res.setHeader("content-type", "text/csv; charset=utf-8");
      res.setHeader("content-disposition", `attachment; filename="ai-log.csv"`);
      res.end(`﻿${lines.join("\n")}\n`);
    },
  },
  {
    // v2.55.0 对话抽屉：{ question, history?: [{ role, content }], packageId?, useFallback?, model? }
    method: "POST",
    pattern: "/api/ai/chat",
    handle: async ({ req, res, db }) => {
      if (aiRateLimited(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (!question) return send(res, 400, { ok: false, message: "问题不能为空" });
      if (question.length > 2000) return send(res, 400, { ok: false, message: "问题太长了（最多 2000 字）" });
      const history = (Array.isArray(body.history) ? body.history : [])
        .filter(
          (m): m is { role: "user" | "assistant"; content: string } =>
            Boolean(m) && typeof m === "object" && ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") && typeof (m as { content?: unknown }).content === "string",
        )
        .map((m) => ({ role: m.role, content: m.content }));
      const packageId = typeof body.packageId === "string" && UUID.test(body.packageId) ? body.packageId : null;
      const model = typeof body.model === "string" && body.model.length <= 120 ? body.model : null;
      const mode = body.mode === "analysis" ? "analysis" : "drawer";
      const r = await runChat(db, { question, history, packageId, useFallback: body.useFallback === true, model, mode });
      if (!r.ok) {
        const status = r.code === "provider_error" ? 502 : 409;
        return send(res, status, r);
      }
      send(res, 200, r);
    },
  },
  {
    // 确认卡「确认」：执行 AI 提议的写操作
    method: "POST",
    pattern: /^\/api\/ai\/chat\/actions\/([^/]+)\/confirm$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "确认卡不存在" });
      const r = await confirmAction(db, id);
      if (!r.ok) return send(res, r.code === "forbidden" ? 403 : 400, r);
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/ai\/chat\/actions\/([^/]+)\/cancel$/,
    handle: async ({ res, match }) => {
      const id = match[1]!;
      if (UUID.test(id)) cancelAction(id);
      send(res, 200, { ok: true });
    },
  },
  {
    // v2.56.0 回答下面的「有用 / 没用」：{ value: "up" | "down" | null }
    method: "POST",
    pattern: /^\/api\/ai\/logs\/([^/]+)\/feedback$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "日志不存在" });
      const body = (await readBody(req)) as Record<string, unknown>;
      const value = body.value === "up" || body.value === "down" ? body.value : null;
      const done = await db.update(aiCalls).set({ feedback: value }).where(eq(aiCalls.id, id)).returning({ id: aiCalls.id });
      if (!done.length) return send(res, 404, { ok: false, message: "日志不存在" });
      send(res, 200, { ok: true, feedback: value });
    },
  },
  {
    // v2.54.0 撤销 AI 的写操作（7 天内）
    method: "POST",
    pattern: /^\/api\/ai\/logs\/([^/]+)\/undo$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "记录不存在" });
      const r = await undoAiWrite(db, id);
      if (!r.ok) return send(res, 400, r);
      await audit(db, "ai.undo", "撤销 AI 操作", { logId: id });
      send(res, 200, { ok: true });
    },
  },
  {
    // v2.54.0 运单 AI 解读：存着的结果（不调模型）
    method: "GET",
    pattern: /^\/api\/ai\/explain\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "包裹不存在" });
      send(res, 200, { ok: true, ...(await getExplanation(db, id)), undoDays: UNDO_DAYS });
    },
  },
  {
    // 生成 / 重新生成；{ useFallback?: true } 直接用备用模型
    method: "POST",
    pattern: /^\/api\/ai\/explain\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      if (aiRateLimited(res)) return;
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "包裹不存在" });
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await generateExplanation(db, id, { useFallback: body.useFallback === true });
      if (!r.ok) {
        const status = r.code === "not_found" ? 404 : r.code === "provider_error" || r.code === "bad_reply" ? 502 : 409;
        return send(res, status, r);
      }
      send(res, 200, { ok: true, ...(await getExplanation(db, id)), undoDays: UNDO_DAYS });
    },
  },
  {
    // 采纳建议：{ title, dueAt }（可以改了再建）
    method: "POST",
    pattern: /^\/api\/ai\/explain\/([^/]+)\/task$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "包裹不存在" });
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await createSuggestedTask(db, id, {
        title: typeof body.title === "string" ? body.title : "",
        dueAt: typeof body.dueAt === "string" && body.dueAt ? body.dueAt : null,
      });
      if (!r.ok) return send(res, 400, r);
      send(res, 200, { ok: true, taskId: r.taskId, logId: r.logId, ...(await getExplanation(db, id)), undoDays: UNDO_DAYS });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/ai\/explain\/([^/]+)\/dismiss$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) return send(res, 404, { ok: false, message: "包裹不存在" });
      await dismissSuggestedTask(db, id);
      send(res, 200, { ok: true, ...(await getExplanation(db, id)), undoDays: UNDO_DAYS });
    },
  },
];
