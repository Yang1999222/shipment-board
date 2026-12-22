/**
 * v2.53.0 所有 AI 功能都从这里调模型：
 *  1. 没有能用的服务商 → not_configured（页面显示「还没有接入 AI 模型」）；
 *  2. 本月费用到了上限 → budget_exhausted，云端模型暂停（本地模型不受影响）；
 *  3. 主模型限流 / 繁忙 / 超时 / 拒答 → 有备用模型就换备用模型，回复里标「由备用模型生成」；
 *  4. 每次调用在 ai_calls 记一行摘要（不存对话原文），保存 90 天。
 */
import { and, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { aiCalls } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { latestRatesView } from "../fxRates.ts";
import {
  budgetState,
  callCostCny,
  monthStartShanghai,
  parseModelRef,
  type AiFeatureId,
  type AiSource,
  type BudgetState,
} from "../../../src/lib/aiCatalog.ts";
import { allCustomModels, anyProviderReady, readAiSettings, routeFor, type StoredAi } from "./aiSettings.ts";
import { AiCallError, callModel, describeAiError, FALLBACK_KINDS, type AiRequest } from "./providers.ts";

export const AI_LOG_DAYS = 90;
const DAY = 86_400_000;

export type RunAiInput = {
  feature: AiFeatureId | null;
  source: AiSource;
  /** 日志里的一句话，如「解读 DEMO-INT-6083 的轨迹」 */
  summary: string;
  objectRef?: string | null;
  objectLabel?: string | null;
  /** 指定模型（测试连接用）；不给就按功能的设置 */
  model?: string;
  /** 不给 = 按功能设置的备用模型；null = 不换 */
  fallback?: string | null;
  /** 不是人点的（定时小结）写 "system"；不给就是当前登录的人 */
  actor?: string;
  req: AiRequest;
};

export type RunAiOk = {
  ok: true;
  text: string;
  model: string;
  /** 主模型出错、改由备用模型回答时，是主模型 */
  fallbackFrom: string | null;
  fallbackReason: string | null;
  costCny: number;
  logId: string;
};

export type RunAiFail = {
  ok: false;
  code: "not_configured" | "no_model" | "budget_exhausted" | "provider_error";
  message: string;
  model: string | null;
  /** 有备用模型可以换 */
  fallback: string | null;
  logId: string | null;
};

export async function usdToCny(db: AppDb): Promise<number> {
  try {
    const v = await latestRatesView(db);
    const n = Number(v.rates.CNY);
    return Number.isFinite(n) && n > 0 ? n : 7.2;
  } catch {
    return 7.2;
  }
}

/** 本月（上海时间）调用次数和费用。 */
export async function monthUsage(db: AppDb, now = new Date()) {
  const [row] = await db
    .select({
      calls: sql<number>`count(*)::int`,
      cost: sql<number>`coalesce(sum(${aiCalls.costCny}), 0)::float8`,
    })
    .from(aiCalls)
    .where(gte(aiCalls.at, monthStartShanghai(now)));
  // v2.59.0 按服务商分：模型写成「服务商:模型名」，取冒号前面
  const by = await db
    .select({
      provider: sql<string>`split_part(${aiCalls.model}, ':', 1)`,
      calls: sql<number>`count(*)::int`,
      cost: sql<number>`coalesce(sum(${aiCalls.costCny}), 0)::float8`,
    })
    .from(aiCalls)
    .where(and(gte(aiCalls.at, monthStartShanghai(now)), isNotNull(aiCalls.model)))
    .groupBy(sql`1`)
    .orderBy(sql`3 desc`, sql`2 desc`);
  return {
    calls: Number(row?.calls ?? 0),
    costCny: Number(row?.cost ?? 0),
    byProvider: by.filter((r) => r.provider).map((r) => ({ provider: r.provider, calls: Number(r.calls), costCny: Number(r.cost) })),
  };
}

export async function budgetNow(db: AppDb, s: StoredAi = readAiSettings()) {
  const usage = await monthUsage(db);
  const b = budgetState(usage.costCny, s.budget.monthlyCny, s.budget.warnAt);
  return { ...usage, monthlyCny: s.budget.monthlyCny, warnAt: s.budget.warnAt, state: b.state as BudgetState, ratio: b.ratio };
}

type LogRow = typeof aiCalls.$inferInsert;

export async function writeLog(db: AppDb, row: LogRow): Promise<string | null> {
  try {
    const [r] = await db.insert(aiCalls).values(row).returning({ id: aiCalls.id });
    // 顺手清掉 90 天前的
    await db.delete(aiCalls).where(lt(aiCalls.at, new Date(Date.now() - AI_LOG_DAYS * DAY)));
    return r?.id ?? null;
  } catch (err) {
    console.error("[ai] log failed", err);
    return null;
  }
}

const isCloud = (ref: string) => parseModelRef(ref)?.provider !== "ollama";

export async function runAi(db: AppDb, input: RunAiInput): Promise<RunAiOk | RunAiFail> {
  const s = readAiSettings();
  const route = input.feature ? routeFor(input.feature, s) : { model: null, fallback: null };
  const model = input.model ?? route.model;
  const fallback = input.fallback === undefined ? route.fallback : input.fallback;

  if (!input.model && !anyProviderReady(s)) {
    return { ok: false, code: "not_configured", message: "还没有接入 AI 模型", model: null, fallback: null, logId: null };
  }
  if (!model) {
    return { ok: false, code: "no_model", message: "这项功能还没选模型，到「设置 · AI 模型」选一个", model: null, fallback: null, logId: null };
  }

  const budget = await budgetNow(db, s);
  const blocked = (ref: string) => budget.state === "exhausted" && isCloud(ref);
  if (blocked(model) && !(fallback && !blocked(fallback))) {
    return {
      ok: false,
      code: "budget_exhausted",
      message: `本月 AI 预算已用完 · CNY ${budget.costCny.toFixed(2)} / ${budget.monthlyCny} · 已自动暂停`,
      model,
      fallback: null,
      logId: null,
    };
  }

  const rate = await usdToCny(db);
  const custom = allCustomModels(s);
  const base: Omit<LogRow, "status"> = {
    source: input.source,
    feature: input.feature,
    kind: "read",
    summary: input.summary.slice(0, 300),
    objectRef: input.objectRef ?? null,
    objectLabel: input.objectLabel ?? null,
    actor: input.actor ?? currentActor(),
  };

  const attempt = async (ref: string) => {
    const t0 = Date.now();
    const reply = await callModel(ref, input.req);
    const cost = callCostCny(ref, reply, rate, custom);
    return { reply, cost, ms: Date.now() - t0 };
  };

  let firstError: AiCallError | null = null;
  const t0 = Date.now();
  if (!blocked(model)) {
    try {
      const r = await attempt(model);
      const logId = await writeLog(db, {
        ...base,
        model,
        status: "ok",
        inputTokens: r.reply.inputTokens,
        outputTokens: r.reply.outputTokens,
        costCny: r.cost.cny,
        priced: r.cost.priced,
        durationMs: r.ms,
      });
      return { ok: true, text: r.reply.text, model, fallbackFrom: null, fallbackReason: null, costCny: r.cost.cny, logId: logId ?? "" };
    } catch (err) {
      firstError = err instanceof AiCallError ? err : new AiCallError("other", err instanceof Error ? err.message : String(err));
    }
  }

  const canFallback =
    fallback && fallback !== model && !blocked(fallback) && (!firstError || FALLBACK_KINDS.includes(firstError.kind));
  if (canFallback) {
    const reason = firstError ? describeAiError(firstError) : "本月预算已用完";
    try {
      const r = await attempt(fallback);
      const logId = await writeLog(db, {
        ...base,
        model: fallback,
        fallbackFrom: model,
        status: "ok",
        error: reason,
        inputTokens: r.reply.inputTokens,
        outputTokens: r.reply.outputTokens,
        costCny: r.cost.cny,
        priced: r.cost.priced,
        durationMs: Date.now() - t0,
      });
      return { ok: true, text: r.reply.text, model: fallback, fallbackFrom: model, fallbackReason: reason, costCny: r.cost.cny, logId: logId ?? "" };
    } catch (err) {
      const e2 = err instanceof AiCallError ? err : new AiCallError("other", String(err));
      const message = `${describeAiError(firstError ?? e2)}；备用模型也失败：${describeAiError(e2)}`;
      const logId = await writeLog(db, { ...base, model, fallbackFrom: null, status: "failed", error: message, durationMs: Date.now() - t0 });
      return { ok: false, code: "provider_error", message, model, fallback: null, logId };
    }
  }

  const err = firstError ?? new AiCallError("other", "请求失败");
  const message = describeAiError(err);
  const logId = await writeLog(db, { ...base, model, status: "failed", error: message, durationMs: Date.now() - t0 });
  return {
    ok: false,
    code: err.kind === "not_configured" ? "not_configured" : "provider_error",
    message,
    model,
    fallback: fallback && fallback !== model ? fallback : null,
    logId,
  };
}

/** 近 N 天的统计：查询、写操作、已撤销、费用。 */
export async function logSummary(db: AppDb, days: number) {
  const since = new Date(Date.now() - days * DAY);
  const [row] = await db
    .select({
      reads: sql<number>`count(*) filter (where ${aiCalls.kind} = 'read')::int`,
      writes: sql<number>`count(*) filter (where ${aiCalls.kind} = 'write')::int`,
      undone: sql<number>`count(*) filter (where ${aiCalls.status} = 'undone')::int`,
      cost: sql<number>`coalesce(sum(${aiCalls.costCny}), 0)::float8`,
    })
    .from(aiCalls)
    .where(and(gte(aiCalls.at, since)));
  return { reads: Number(row?.reads ?? 0), writes: Number(row?.writes ?? 0), undone: Number(row?.undone ?? 0), costCny: Number(row?.cost ?? 0) };
}
