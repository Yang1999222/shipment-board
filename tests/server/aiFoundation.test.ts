/**
 * v2.53.0 AI 地基：Key 只写不读且加密保存、默认模型、备用模型接管、预算暂停、
 * AI 操作日志（筛选 / CSV）、兼容接口与 Ollama 的真实 HTTP 调用（本机假服务）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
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
import { AiCallError, callModel, setAiTransportForTests, type AiRequest } from "../../server/services/ai/providers.ts";
import { runAi } from "../../server/services/ai/run.ts";
import { aiSettingsPath, readAiSettings, writeAiSettings } from "../../server/services/ai/aiSettings.ts";
import { call } from "./googleFake.ts";

const KEY = "sk-demo-anthropic-00007Q2c";
const DS_KEY = "sk-demo-deepseek-0000ab12";

describe("AI 地基", () => {
  let db: AppDb;
  let client: PGlite;
  let dir: string;
  const saved = { ...process.env };
  const calls: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ai-foundation-"));
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    delete process.env.AI_SETTINGS_PATH;
    delete process.env.SECRET_KEY_PATH;
    delete process.env.ANTHROPIC_API_KEY;
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterEach(() => setAiTransportForTests(null));
  afterAll(async () => {
    process.env = saved;
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const ok = (ref: string, req: AiRequest) => {
    calls.push(ref);
    void req;
    return Promise.resolve({ text: "OK", inputTokens: 1_000_000, outputTokens: 0 });
  };

  it("没接入任何服务商：状态是 unconfigured，调用直接说明", async () => {
    const r = await call(db, "GET", "/api/ai/settings");
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("unconfigured");
    const run = await runAi(db, { feature: "explain", source: "detail", summary: "解读", req: { messages: [{ role: "user", content: "hi" }] } });
    expect(run).toMatchObject({ ok: false, code: "not_configured" });
  });

  it("Claude Key 只写不读：文件里是密文，接口只回尾号，操作记录不含 Key", async () => {
    const r = await call(db, "PUT", "/api/ai/providers/anthropic", { key: KEY });
    expect(r.status).toBe(200);
    expect(r.json.providers.anthropic).toMatchObject({ configured: true, keyTail: "••••7Q2c", source: "settings" });
    expect(JSON.stringify(r.json)).not.toContain(KEY);
    expect(readFileSync(aiSettingsPath(), "utf8")).not.toContain(KEY);
    const audits = await db.select().from(auditLogs);
    expect(JSON.stringify(audits)).not.toContain(KEY);
    expect(r.json.status).toBe("ok");
    const explain = r.json.features.find((f: { id: string }) => f.id === "explain");
    expect(explain.model).toBe("anthropic:claude-opus-5-5");
  });

  it("测试连接用 Haiku，记进日志，标记连接时间", async () => {
    setAiTransportForTests((ref) => {
      calls.push(ref);
      return Promise.resolve({ text: "OK", inputTokens: 10, outputTokens: 2 });
    });
    const r = await call(db, "POST", "/api/ai/providers/anthropic/test", {});
    expect(r.json.test).toMatchObject({ ok: true, model: "anthropic:claude-haiku-5-5" });
    expect(r.json.providers.anthropic.verifiedAt).toBeTruthy();
    const rows = await db.select().from(aiCalls);
    expect(rows.at(-1)).toMatchObject({ source: "settings", model: "anthropic:claude-haiku-5-5", status: "ok" });
  });

  it("主模型繁忙时换备用模型，日志记下是从哪个模型换过来的", async () => {
    await call(db, "PUT", "/api/ai/settings", {
      routes: { explain: { model: "anthropic:claude-opus-5-5", fallback: "anthropic:claude-sonnet-5-5" } },
    });
    setAiTransportForTests((ref, req) => {
      if (ref.endsWith("opus-5-5")) return Promise.reject(new AiCallError("overloaded", "繁忙", 529, 2));
      return ok(ref, req);
    });
    const r = await runAi(db, { feature: "explain", source: "detail", summary: "解读 DEMO-INT-6083", objectRef: "DEMO-INT-6083", req: { messages: [{ role: "user", content: "hi" }] } });
    expect(r).toMatchObject({ ok: true, model: "anthropic:claude-sonnet-5-5", fallbackFrom: "anthropic:claude-opus-5-5" });
    if (r.ok) expect(r.fallbackReason).toBe("服务商繁忙（529） · 已自动重试 2 次");
    const [row] = await db.select().from(aiCalls).where(eq(aiCalls.id, r.ok ? r.logId : ""));
    expect(row).toMatchObject({ fallbackFrom: "anthropic:claude-opus-5-5", status: "ok" });
    expect(row!.costCny).toBeGreaterThan(0);
  });

  it("Key 不对不换备用模型，直接报错", async () => {
    setAiTransportForTests(() => Promise.reject(new AiCallError("auth", "Key 无效", 401)));
    const r = await runAi(db, { feature: "explain", source: "detail", summary: "解读", req: { messages: [{ role: "user", content: "hi" }] } });
    expect(r).toMatchObject({ ok: false, code: "provider_error", message: "Key 无效或没有权限（401）" });
  });

  it("本月费用到上限：云端模型暂停，本地模型照常", async () => {
    await call(db, "PUT", "/api/ai/settings", { budget: { monthlyCny: 1 }, routes: { explain: { model: "anthropic:claude-opus-5-5", fallback: null } } });
    const s = await call(db, "GET", "/api/ai/settings");
    expect(s.json.status).toBe("budget_exhausted");
    setAiTransportForTests(ok);
    const r = await runAi(db, { feature: "explain", source: "detail", summary: "解读", req: { messages: [{ role: "user", content: "hi" }] } });
    expect(r).toMatchObject({ ok: false, code: "budget_exhausted" });
    if (!r.ok) expect(r.message).toMatch(/^本月 AI 预算已用完 · CNY [\d.]+ \/ 1 · 已自动暂停$/);
    await call(db, "PUT", "/api/ai/providers/ollama", { models: [{ name: "demo-local", tools: false }] });
    const local = await runAi(db, { feature: null, source: "intake", summary: "识别", model: "ollama:demo-local", req: { messages: [{ role: "user", content: "hi" }] } });
    expect(local).toMatchObject({ ok: true, costCny: 0 });
    await call(db, "PUT", "/api/ai/settings", { budget: { monthlyCny: 100000 } });
  });

  it("DeepSeek：只填 Key 就能用，地址和模型预填", async () => {
    const r = await call(db, "PUT", "/api/ai/providers/deepseek", { key: DS_KEY });
    expect(r.json.providers.deepseek).toMatchObject({
      configured: true,
      keyTail: "••••ab12",
      baseUrl: "https://api.deepseek.com",
      models: [
        { name: "deepseek-v4-flash", tools: true },
        { name: "deepseek-v4-pro", tools: true },
      ],
    });
    expect(readFileSync(aiSettingsPath(), "utf8")).not.toContain(DS_KEY);
    const translate = r.json.features.find((f: { id: string }) => f.id === "translate");
    expect(translate.options.some((o: { ref: string; disabledReason: string | null }) => o.ref === "deepseek:deepseek-v4-flash" && !o.disabledReason)).toBe(true);
  });

  it("校验：Base URL 要是 http(s)、不带账号；未知功能拒绝", async () => {
    expect((await call(db, "PUT", "/api/ai/providers/openai", { baseUrl: "ftp://x" })).status).toBe(400);
    expect((await call(db, "PUT", "/api/ai/providers/openai", { baseUrl: "https://u:p@example.com/v1" })).status).toBe(400);
    expect((await call(db, "PUT", "/api/ai/providers/anthropic", { baseUrl: "https://example.com" })).status).toBe(400);
    expect((await call(db, "PUT", "/api/ai/settings", { routes: { nope: { model: null } } })).status).toBe(400);
    expect((await call(db, "PUT", "/api/ai/settings", { routes: { explain: { model: "bad" } } })).status).toBe(400);
    expect((await call(db, "PUT", "/api/ai/providers/nope", {})).status).toBe(404);
  });

  it("日志：按类型、天数、关键词筛；CSV 防公式注入", async () => {
    await db.insert(aiCalls).values({ source: "drawer", kind: "write", summary: "=HYPERLINK(\"x\")", status: "executed", model: "anthropic:claude-opus-5-5" });
    const all = await call(db, "GET", "/api/ai/logs?days=7");
    expect(all.json.total).toBeGreaterThanOrEqual(5);
    expect(all.json.summary.writes).toBe(1);
    const writes = await call(db, "GET", "/api/ai/logs?filter=write");
    expect(writes.json.rows).toHaveLength(1);
    expect(writes.json.rows[0]).toMatchObject({ sourceLabel: "对话抽屉", modelShort: "Opus 5.5" });
    const q = await call(db, "GET", "/api/ai/logs?q=DEMO-INT-6083");
    expect(q.json.rows.every((r: { objectRef: string }) => r.objectRef === "DEMO-INT-6083")).toBe(true);
    const csv = await call(db, "GET", "/api/ai/logs.csv?filter=write");
    expect(csv.text).toContain("'=HYPERLINK");
  });

  it("清除服务商：Key 删掉", async () => {
    const r = await call(db, "DELETE", "/api/ai/providers/deepseek");
    expect(r.json.providers.deepseek.configured).toBe(false);
    expect(readAiSettings().deepseek.key).toBeNull();
  });

  describe("兼容接口与 Ollama（本机假服务）", () => {
    let server: Server;
    let base = "";
    let hits = 0;
    const seen: { url: string; auth: string | undefined; body: Record<string, unknown> }[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          seen.push({ url: req.url || "", auth: req.headers.authorization, body: JSON.parse(raw || "{}") });
          if (req.url === "/v1/chat/completions") {
            hits++;
            if (hits === 1) {
              res.writeHead(429).end("slow down");
              return;
            }
            res.writeHead(200, { "content-type": "application/json" }).end(
              JSON.stringify({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 12, completion_tokens: 3 } }),
            );
            return;
          }
          if (req.url === "/api/chat") {
            res.writeHead(200, { "content-type": "application/json" }).end(
              JSON.stringify({ message: { content: "本地 OK" }, prompt_eval_count: 8, eval_count: 2 }),
            );
            return;
          }
          res.writeHead(401).end("{}");
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("兼容接口：带 Bearer Key，限流后自动重试成功", async () => {
      await call(db, "PUT", "/api/ai/providers/openai", { baseUrl: `${base}/v1/`, key: "sk-demo-openai-00001234", models: [{ name: "demo-model", tools: true, inCny: 2, outCny: 8 }] });
      const r = await callModel("openai:demo-model", { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 16 });
      expect(r).toEqual({ text: "OK", inputTokens: 12, outputTokens: 3 });
      expect(hits).toBe(2);
      const last = seen.at(-1)!;
      expect(last.auth).toBe("Bearer sk-demo-openai-00001234");
      expect(last.body).toMatchObject({ model: "demo-model", max_tokens: 16, messages: [{ role: "system", content: "s" }, { role: "user", content: "hi" }] });
    });

    it("Ollama：不需要 Key，按 /api/chat 调", async () => {
      await call(db, "PUT", "/api/ai/providers/ollama", { baseUrl: base, models: [{ name: "demo-local:8b", tools: false }] });
      const r = await callModel("ollama:demo-local:8b", { messages: [{ role: "user", content: "hi" }] });
      expect(r).toEqual({ text: "本地 OK", inputTokens: 8, outputTokens: 2 });
      expect(seen.at(-1)).toMatchObject({ url: "/api/chat", auth: undefined, body: { model: "demo-local:8b", stream: false } });
    });

    it("地址不对：401 报 Key 无效，不重试", async () => {
      const s = readAiSettings();
      writeAiSettings({ ...s, openai: { ...s.openai, baseUrl: `${base}/wrong` } });
      await expect(callModel("openai:demo-model", { messages: [{ role: "user", content: "hi" }] })).rejects.toMatchObject({ kind: "auth", status: 401 });
    });
  });
});
