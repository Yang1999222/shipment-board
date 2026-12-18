/**
 * v2.54.0 运单 AI 解读：资料脱敏、生成与缓存、轨迹变化提示、格式不对、建议待办（创建 / 撤销 / 忽略）、
 * Gemini 只填 Key 就能用（本机假服务真走 HTTP）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { aiCalls, events, orderItems, orderPackages, orders, packages, tasks } from "../../server/db/schema.ts";
import { setAiTransportForTests, type AiRequest } from "../../server/services/ai/providers.ts";
import { explainContext, explainPrompt } from "../../server/services/ai/explain.ts";
import { DEFAULT_PRIVACY } from "../../src/lib/aiCatalog.ts";
import { updateAiSettings } from "../../server/services/ai/aiSettings.ts";
import { call } from "./googleFake.ts";

const GOOD = JSON.stringify({
  status: { text: "包裹在 Demo 口岸清关中。", refs: ["事件 3"] },
  judgement: { text: "偏慢。", refs: ["渠道统计"] },
  next: { text: "放行后派送。", refs: ["预计送达"] },
  advice: { text: "再等 24 小时，联系客服 demo@example.com。", refs: ["事件 3"] },
  task: { suggest: true, title: "联系 Demo 转运客服", dueAt: "2026-12-15 18:00" },
});

describe("运单 AI 解读", () => {
  let db: AppDb;
  let client: PGlite;
  let dir: string;
  let pkgId: string;
  const saved = { ...process.env };
  const seen: { ref: string; req: AiRequest }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ai-explain-"));
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    delete process.env.AI_SETTINGS_PATH;
    delete process.env.SECRET_KEY_PATH;
    delete process.env.ANTHROPIC_API_KEY;
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const [o] = await db.insert(orders).values({ platform: "demo", amount: "123.45", currency: "USD" }).returning();
    const [p] = await db.insert(packages).values({ carrier: "DemoExpress", trackingNo: "1234567890", stage: "in_transit" }).returning();
    pkgId = p!.id;
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: pkgId });
    await db.insert(orderItems).values({ orderId: o!.id, name: "Acme Fitness Band" });
    await db.insert(events).values([
      { objectType: "package", objectId: pkgId, occurredAt: new Date("2026-12-05T01:12:00Z"), summary: "揽收" },
      { objectType: "package", objectId: pkgId, occurredAt: new Date("2026-12-09T06:15:00Z"), summary: "已交航" },
      { objectType: "package", objectId: pkgId, occurredAt: new Date("2026-12-11T00:40:00Z"), summary: "进口清关处理中", rawText: "清关中 · Demo 口岸 · 联系 13800001111" },
    ]);
  });
  afterEach(() => setAiTransportForTests(null));
  afterAll(async () => {
    process.env = saved;
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("资料：事件编号、按隐私设置去掉金额、电话打码；允许金额时才发", async () => {
    const ctx = (await explainContext(db, pkgId))!;
    const text = explainPrompt(ctx, DEFAULT_PRIVACY, Date.parse("2026-12-14T02:00:00Z"));
    expect(text).toContain("事件 1 · 12-05 09:12 · 揽收");
    expect(text).toContain("事件 3 · 12-11 08:40 · 进口清关处理中");
    expect(text).toContain("商品：Acme Fitness Band");
    expect(text).not.toContain("123.45");
    expect(text).not.toContain("13800001111");
    expect(text).toContain("[电话]");
    expect(explainPrompt(ctx, { ...DEFAULT_PRIVACY, allowAmount: true, allowProductName: false })).toContain("金额：USD 123.45");
    expect(explainPrompt(ctx, { ...DEFAULT_PRIVACY, allowProductName: false })).not.toContain("Acme");
  });

  it("没配模型：不调用，说明原因", async () => {
    const r = await call(db, "POST", `/api/ai/explain/${pkgId}`, {});
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("not_configured");
    const g = await call(db, "GET", `/api/ai/explain/${pkgId}`);
    expect(g.json).toMatchObject({ explanation: null, eventCount: 3, model: null });
  });

  it("生成：用「轨迹解读」的模型、要 JSON、存下来；再读不重新调用", async () => {
    await call(db, "PUT", "/api/ai/providers/anthropic", { key: "sk-demo-anthropic-0000Ex01" });
    setAiTransportForTests((ref, req) => {
      seen.push({ ref, req });
      return Promise.resolve({ text: GOOD, inputTokens: 2000, outputTokens: 400 });
    });
    const r = await call(db, "POST", `/api/ai/explain/${pkgId}`, {});
    expect(r.status).toBe(200);
    expect(seen.at(-1)!.ref).toBe("anthropic:claude-opus-5-5");
    expect(seen.at(-1)!.req.jsonSchema).toBeTruthy();
    expect(r.json.explanation).toMatchObject({ model: "anthropic:claude-opus-5-5", eventCount: 3, taskState: null });
    expect(r.json.explanation.content.status.refs).toEqual(["事件 3"]);
    expect(r.json.stale).toBe(false);
    const n = seen.length;
    const g = await call(db, "GET", `/api/ai/explain/${pkgId}`);
    expect(g.json.explanation.content.advice.text).toContain("再等 24 小时");
    expect(seen.length).toBe(n);
    const [log] = await db.select().from(aiCalls).where(eq(aiCalls.feature, "explain"));
    expect(log).toMatchObject({ source: "detail", objectRef: "1234567890", objectLabel: "Acme Fitness Band", status: "ok" });
  });

  it("有新轨迹：提示可以重新解读", async () => {
    await db.insert(events).values({ objectType: "package", objectId: pkgId, occurredAt: new Date("2026-12-14T03:00:00Z"), summary: "清关放行" });
    const g = await call(db, "GET", `/api/ai/explain/${pkgId}`);
    expect(g.json).toMatchObject({ stale: true, eventCount: 4 });
  });

  it("回复格式不对：502 bad_reply，日志记失败，旧结果保留", async () => {
    setAiTransportForTests(() => Promise.resolve({ text: "我觉得还行", inputTokens: 10, outputTokens: 5 }));
    const r = await call(db, "POST", `/api/ai/explain/${pkgId}`, {});
    expect(r.status).toBe(502);
    expect(r.json.code).toBe("bad_reply");
    const failed = await db.select().from(aiCalls).where(eq(aiCalls.status, "failed"));
    expect(failed.some((l) => l.error === "AI 回复格式不对")).toBe(true);
    const g = await call(db, "GET", `/api/ai/explain/${pkgId}`);
    expect(g.json.explanation.eventCount).toBe(3);
  });

  it("创建建议的待办 → 写操作日志 → 撤销删掉待办，可以再建", async () => {
    const r = await call(db, "POST", `/api/ai/explain/${pkgId}/task`, { title: "联系 Demo 转运客服", dueAt: "2026-12-15T10:00:00.000Z" });
    expect(r.status).toBe(200);
    expect(r.json.explanation.taskState).toBe("created");
    expect(r.json.taskLogId).toBe(r.json.logId);
    const [t] = await db.select().from(tasks).where(eq(tasks.id, r.json.taskId));
    expect(t).toMatchObject({ title: "联系 Demo 转运客服", objectType: "package", objectId: pkgId, source: "ai", status: "open" });
    const again = await call(db, "POST", `/api/ai/explain/${pkgId}/task`, { title: "再来一个", dueAt: null });
    expect(again.status).toBe(400);
    const logs = await call(db, "GET", "/api/ai/logs?filter=write");
    expect(logs.json.rows[0]).toMatchObject({ kind: "write", status: "executed", canUndo: true, beforeText: "待办 0 项", afterText: "待办 1 项" });
    const u = await call(db, "POST", `/api/ai/logs/${r.json.logId}/undo`, {});
    expect(u.status).toBe(200);
    expect(await db.select().from(tasks).where(eq(tasks.id, r.json.taskId))).toHaveLength(0);
    const twice = await call(db, "POST", `/api/ai/logs/${r.json.logId}/undo`, {});
    expect(twice.status).toBe(400);
    const g = await call(db, "GET", `/api/ai/explain/${pkgId}`);
    expect(g.json.explanation.taskState).toBeNull();
    const logs2 = await call(db, "GET", "/api/ai/logs?filter=undone");
    expect(logs2.json.rows[0]).toMatchObject({ status: "undone", canUndo: false });
  });

  it("忽略建议；只读记录不能撤销；超过 7 天不能撤销", async () => {
    const d = await call(db, "POST", `/api/ai/explain/${pkgId}/dismiss`, {});
    expect(d.json.explanation.taskState).toBe("dismissed");
    const [read] = await db.select().from(aiCalls).where(eq(aiCalls.kind, "read")).limit(1);
    expect((await call(db, "POST", `/api/ai/logs/${read!.id}/undo`, {})).status).toBe(400);
    const [old] = await db
      .insert(aiCalls)
      .values({ at: new Date(Date.now() - 8 * 86_400_000), source: "detail", kind: "write", summary: "旧的", status: "executed", undo: { kind: "task.create", taskId: pkgId } })
      .returning();
    const r = await call(db, "POST", `/api/ai/logs/${old!.id}/undo`, {});
    expect(r.status).toBe(400);
    expect(r.json.message).toContain("超过 7 天");
  });

  it("换用备用模型：直接用备用，记下从哪个模型换来", async () => {
    await call(db, "PUT", "/api/ai/settings", { routes: { explain: { model: "anthropic:claude-opus-5-5", fallback: "anthropic:claude-sonnet-5-5" } } });
    setAiTransportForTests((ref) => {
      seen.push({ ref, req: {} as AiRequest });
      return Promise.resolve({ text: GOOD, inputTokens: 10, outputTokens: 5 });
    });
    const r = await call(db, "POST", `/api/ai/explain/${pkgId}`, { useFallback: true });
    expect(seen.at(-1)!.ref).toBe("anthropic:claude-sonnet-5-5");
    expect(r.json.explanation).toMatchObject({ model: "anthropic:claude-sonnet-5-5", fallbackFrom: "anthropic:claude-opus-5-5", eventCount: 4 });
  });

  it("不存在的包裹 404；不是 UUID 404", async () => {
    expect((await call(db, "POST", `/api/ai/explain/00000000-0000-4000-8000-000000000000`, {})).status).toBe(404);
    expect((await call(db, "GET", `/api/ai/explain/abc`)).status).toBe(404);
  });

  describe("Gemini（本机假服务）", () => {
    let server: Server;
    let base: string;
    const got: { auth?: string; body?: Record<string, unknown>; path?: string }[] = [];
    beforeAll(async () => {
      server = createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          got.push({ auth: req.headers.authorization, body: JSON.parse(raw || "{}"), path: req.url });
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ choices: [{ message: { content: GOOD } }], usage: { prompt_tokens: 800, completion_tokens: 200 } }));
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta/openai`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("只填 Key：地址和模型预填，Key 不回传", async () => {
      const r = await call(db, "PUT", "/api/ai/providers/gemini", { key: "demo-gemini-key-0000Gm42" });
      expect(r.json.providers.gemini).toMatchObject({
        configured: true,
        keyTail: "••••Gm42",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        models: [
          { name: "gemini-3.8-flash", tools: true },
          { name: "gemini-3.5-flash-lite", tools: true },
        ],
      });
      expect(JSON.stringify(r.json)).not.toContain("demo-gemini-key-0000Gm42");
      const explain = r.json.features.find((f: { id: string }) => f.id === "explain");
      expect(explain.options.some((o: { ref: string; label: string; disabledReason: string | null }) => o.ref === "gemini:gemini-3.8-flash" && o.label === "Gemini · gemini-3.8-flash" && !o.disabledReason)).toBe(true);
    });

    it("解读走 Gemini：POST {base}/chat/completions，带 Bearer，按自填价格记费用", async () => {
      updateAiSettings((cur) => ({
        ...cur,
        gemini: { ...cur.gemini, baseUrl: base, models: [{ name: "gemini-3.8-flash", tools: true, inCny: 2, outCny: 10 }] },
      }));
      await call(db, "PUT", "/api/ai/settings", { routes: { explain: { model: "gemini:gemini-3.8-flash", fallback: null } } });
      const r = await call(db, "POST", `/api/ai/explain/${pkgId}`, {});
      expect(r.status).toBe(200);
      expect(r.json.explanation.model).toBe("gemini:gemini-3.8-flash");
      expect(got.at(-1)).toMatchObject({ auth: "Bearer demo-gemini-key-0000Gm42", path: "/v1beta/openai/chat/completions" });
      expect(got.at(-1)!.body!.model).toBe("gemini-3.8-flash");
      expect(got.at(-1)!.body!.response_format).toBeUndefined();
      const [log] = await db.select().from(aiCalls).where(eq(aiCalls.model, "gemini:gemini-3.8-flash"));
      expect(log).toMatchObject({ inputTokens: 800, outputTokens: 200, priced: true });
      expect(log!.costCny).toBeCloseTo(0.0036, 6);
    });
  });
});
