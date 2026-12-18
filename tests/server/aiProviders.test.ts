/**
 * v2.59.0 AI 模型设置补充服务商：通义千问 / Kimi / 智谱预设、「＋ 添加提供方」、拉取模型列表、
 * 数据发往、本月按服务商用量（本机假服务，编造的 Key 和模型名）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { aiCalls, auditLogs } from "../../server/db/schema.ts";
import { callModel } from "../../server/services/ai/providers.ts";
import { aiSettingsPath, readAiSettings } from "../../server/services/ai/aiSettings.ts";
import { call } from "./googleFake.ts";

const KIMI_KEY = "sk-demo-kimi-0000k1m1";
const CUSTOM_KEY = "sk-demo-custom-0000c0de";

describe("AI 模型设置补充服务商", () => {
  let db: AppDb;
  let client: PGlite;
  let dir: string;
  let server: Server;
  let base = "";
  const saved = { ...process.env };
  const seen: { method: string; url: string; auth: string | undefined }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ai-providers-"));
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    delete process.env.AI_SETTINGS_PATH;
    delete process.env.SECRET_KEY_PATH;
    delete process.env.ANTHROPIC_API_KEY;
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push({ method: req.method || "", url: req.url || "", auth: req.headers.authorization });
        const okKey = req.headers.authorization === `Bearer ${KIMI_KEY}` || req.headers.authorization === `Bearer ${CUSTOM_KEY}`;
        const json = (v: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
        if (req.url === "/v1/models" && req.method === "GET") {
          if (!okKey) return void res.writeHead(401).end("{}");
          return void json({ data: [{ id: "demo-k2" }, { id: "models/demo-k1" }, { id: "demo-k2" }, { id: 7 }] });
        }
        if (req.url === "/nolist/models") return void res.writeHead(404).end("not found");
        if (req.url === "/api/tags") return void json({ models: [{ name: "demo-local:8b" }, { model: "demo-local:3b" }] });
        if (req.url?.endsWith("/chat/completions") && req.method === "POST") {
          if (!okKey) return void res.writeHead(401).end("{}");
          return void json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
        }
        res.writeHead(404).end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    process.env = saved;
    await new Promise<void>((r) => server.close(() => r()));
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("预设：通义千问 / Kimi / 智谱出现在设置里，地址预填、没有模型、未配置", async () => {
    const r = await call(db, "GET", "/api/ai/settings");
    for (const id of ["qwen", "kimi", "zhipu"]) {
      expect(r.json.providers[id]).toMatchObject({ configured: false, models: [] });
      expect(r.json.providers[id].baseUrl).toMatch(/^https:\/\//);
    }
    expect(r.json.providers.custom).toEqual([]);
    expect(r.json.customMax).toBe(5);
    expect(r.json.budget.byProvider).toEqual([]);
  });

  it("Kimi：填 Key → 拉取模型列表（去重、去 models/ 前缀、排序）→ 存模型后能选、能调", async () => {
    let r = await call(db, "PUT", "/api/ai/providers/kimi", { key: KIMI_KEY, baseUrl: `${base}/v1` });
    expect(r.json.providers.kimi).toMatchObject({ configured: true, keyTail: "••••k1m1", models: [] });
    // 有 Key 没模型：还不能选
    expect(r.json.features.find((f: { id: string }) => f.id === "explain").options.some((o: { provider: string }) => o.provider === "kimi")).toBe(false);
    const list = await call(db, "POST", "/api/ai/providers/kimi/models", {});
    expect(list.status).toBe(200);
    expect(list.json.models).toEqual(["demo-k1", "demo-k2"]);
    expect(seen.at(-1)).toMatchObject({ method: "GET", url: "/v1/models", auth: `Bearer ${KIMI_KEY}` });
    r = await call(db, "PUT", "/api/ai/providers/kimi", { models: [{ name: "demo-k1", tools: true, inCny: 1, outCny: 2 }] });
    const opt = r.json.features.find((f: { id: string }) => f.id === "chat").options.find((o: { ref: string }) => o.ref === "kimi:demo-k1");
    expect(opt).toMatchObject({ label: "Kimi · demo-k1", disabledReason: null });
    expect(await callModel("kimi:demo-k1", { messages: [{ role: "user", content: "hi" }], maxTokens: 8 })).toEqual({ text: "OK", inputTokens: 5, outputTokens: 1 });
    expect(seen.at(-1)).toMatchObject({ url: "/v1/chat/completions", auth: `Bearer ${KIMI_KEY}` });
  });

  it("拉取模型列表：表单里刚填的地址 / Key；没开放列表、Key 不对、没填都说清楚；Ollama 用 /api/tags", async () => {
    expect((await call(db, "POST", "/api/ai/providers/new/models", { baseUrl: `${base}/v1` })).json.message).toBe("先填 Base URL 和 API Key");
    const fresh = await call(db, "POST", "/api/ai/providers/new/models", { baseUrl: `${base}/v1`, key: CUSTOM_KEY });
    expect(fresh.json.models).toEqual(["demo-k1", "demo-k2"]);
    expect((await call(db, "POST", "/api/ai/providers/new/models", { baseUrl: `${base}/nolist`, key: CUSTOM_KEY })).json.message).toBe("这家没有开放模型列表，请照官网手动填写模型名");
    expect((await call(db, "POST", "/api/ai/providers/new/models", { baseUrl: `${base}/v1`, key: "sk-demo-wrong-00000000" })).json.message).toBe("Key 不对或没有权限");
    expect((await call(db, "POST", "/api/ai/providers/zhipu/models", {})).json.message).toBe("先填 API Key");
    expect((await call(db, "POST", "/api/ai/providers/anthropic/models", {})).status).toBe(400);
    expect((await call(db, "POST", "/api/ai/providers/nope/models", {})).status).toBe(404);
    const tags = await call(db, "POST", "/api/ai/providers/ollama/models", { baseUrl: base });
    expect(tags.json.models).toEqual(["demo-local:3b", "demo-local:8b"]);
  });

  it("＋ 添加提供方：Key 加密保存只回尾号；能调；改名 / 数据发往；校验；最多 5 个；删掉后用到它的功能改回默认", async () => {
    const bad = await call(db, "POST", "/api/ai/providers", { name: "Demo 内网", baseUrl: "ftp://x" });
    expect(bad.status).toBe(400);
    expect((await call(db, "POST", "/api/ai/providers", { name: "  ", baseUrl: `${base}/v1` })).json.message).toBe("请填写名称");
    const r = await call(db, "POST", "/api/ai/providers", {
      name: "Demo 内网",
      baseUrl: `${base}/v1/`,
      region: "cn",
      key: CUSTOM_KEY,
      models: [{ name: "demo/local-1", tools: true }],
    });
    expect(r.status).toBe(200);
    const id = r.json.created as string;
    expect(id).toMatch(/^custom-[a-z0-9]{6}$/);
    expect(r.json.providers.custom[0]).toMatchObject({ id, name: "Demo 内网", region: "cn", configured: true, keyTail: "••••c0de", baseUrl: `${base}/v1` });
    expect(readFileSync(aiSettingsPath(), "utf8")).not.toContain(CUSTOM_KEY);
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "ai.provider"));
    expect(JSON.stringify(audits)).not.toContain(CUSTOM_KEY);
    expect((await call(db, "POST", "/api/ai/providers", { name: "Demo 内网", baseUrl: `${base}/v1` })).status).toBe(409);

    expect(await callModel(`${id}:demo/local-1`, { messages: [{ role: "user", content: "hi" }] })).toMatchObject({ text: "OK" });
    expect(seen.at(-1)).toMatchObject({ url: "/v1/chat/completions", auth: `Bearer ${CUSTOM_KEY}` });

    const upd = await call(db, "PUT", `/api/ai/providers/${id}`, { name: "Demo 机房", region: "local" });
    expect(upd.json.providers.custom[0]).toMatchObject({ name: "Demo 机房", region: "local", keyTail: "••••c0de" });
    expect((await call(db, "PUT", `/api/ai/providers/${id}`, { region: "mars" })).status).toBe(400);
    expect((await call(db, "PUT", `/api/ai/providers/${id}`, { baseUrl: "" })).json.message).toBe("请填写 Base URL");

    await call(db, "PUT", "/api/ai/settings", { routes: { chat: { model: `${id}:demo/local-1`, fallback: "kimi:demo-k1" }, explain: { model: "kimi:demo-k1", fallback: `${id}:demo/local-1` } } });
    for (let i = 0; i < 4; i++) {
      expect((await call(db, "POST", "/api/ai/providers", { name: `Demo ${i}`, baseUrl: `${base}/v1` })).status).toBe(200);
    }
    expect((await call(db, "POST", "/api/ai/providers", { name: "Demo 6", baseUrl: `${base}/v1` })).json.message).toBe("最多加 5 个提供方");

    const del = await call(db, "DELETE", `/api/ai/providers/${id}`);
    expect(del.json.providers.custom.map((c: { id: string }) => c.id)).not.toContain(id);
    expect(readAiSettings().routes.chat).toEqual({ model: null, fallback: "kimi:demo-k1" });
    expect(readAiSettings().routes.explain).toEqual({ model: "kimi:demo-k1", fallback: null });
    expect((await call(db, "PUT", `/api/ai/providers/${id}`, { name: "x" })).status).toBe(404);
  });

  it("本月按服务商用量：名字、调用、费用；本地模型标免费；删掉的提供方照样列", async () => {
    const row = (model: string, costCny: number) => ({ source: "drawer", summary: "demo", status: "ok", model, costCny });
    await db.insert(aiCalls).values([row("kimi:demo-k1", 1.5), row("kimi:demo-k1", 0.5), row("ollama:demo-local:8b", 0), row("custom-zzzz99:demo", 0.25)]);
    const r = await call(db, "GET", "/api/ai/settings");
    const by = r.json.budget.byProvider as { provider: string; name: string; calls: number; costCny: number; free: boolean }[];
    const kimi = by.find((x) => x.provider === "kimi")!;
    expect(kimi).toMatchObject({ name: "Kimi", costCny: 2, free: false });
    expect(kimi.calls).toBeGreaterThanOrEqual(2);
    expect(by.find((x) => x.provider === "ollama")).toMatchObject({ name: "本地模型", free: true });
    expect(by.find((x) => x.provider === "custom-zzzz99")?.name).toBe("已删除的提供方");
    expect(by[0]!.provider).toBe("kimi");
  });
});
