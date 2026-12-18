/**
 * v2.60.0 AI 分析页：「购买与物流汇总」统计（分组、金额、趋势、要跟进的）和分析模式（只读、日志来源、结构化结果）。
 * 编造的订单和单号。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { aiCalls, events, orderPackages, orders, packageForwarding, packages } from "../../server/db/schema.ts";
import { setAiTransportForTests, type AiRequest } from "../../server/services/ai/providers.ts";
import { purchaseSummary } from "../../server/services/ai/analysis.ts";
import { call } from "./googleFake.ts";

const DAY = 86_400_000;

describe("AI 分析页", () => {
  let db: AppDb;
  let client: PGlite;
  let dir: string;
  let stale: string;
  const now = Date.now();
  const saved = { ...process.env };
  const seen: AiRequest[] = [];

  const order = async (o: { platform: string; daysAgo: number; amount?: string; currency?: string; fxRate?: string; status?: string }, pkg?: { trackingNo: string; carrier: string; stage: string; forwarder?: string; lastDaysAgo?: number }) => {
    const [row] = await db
      .insert(orders)
      .values({ platform: o.platform, orderedAt: new Date(now - o.daysAgo * DAY), amount: o.amount, currency: o.currency, fxRate: o.fxRate, status: o.status ?? "已下单" })
      .returning();
    if (!pkg) return null;
    const [p] = await db.insert(packages).values({ trackingNo: pkg.trackingNo, carrier: pkg.carrier, stage: pkg.stage }).returning();
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
    if (pkg.forwarder) await db.insert(packageForwarding).values({ packageId: p!.id, forwarder: pkg.forwarder });
    if (pkg.lastDaysAgo !== undefined) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: new Date(now - pkg.lastDaysAgo * DAY), summary: "运输中" });
    return p!.id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ai-analysis-"));
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    delete process.env.AI_SETTINGS_PATH;
    delete process.env.SECRET_KEY_PATH;
    delete process.env.ANTHROPIC_API_KEY;
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    stale = (await order({ platform: "Demo Shop US", daysAgo: 3, amount: "1000", currency: "CNY" }, { trackingNo: "DEMO-US-6083", carrier: "DemoExpress", stage: "in_transit", forwarder: "myus", lastDaysAgo: 5 }))!;
    await order({ platform: "Demo Shop US", daysAgo: 10, amount: "100", currency: "USD", fxRate: "7" }, { trackingNo: "DEMO-US-2215", carrier: "DemoExpress", stage: "delivered", forwarder: "myus", lastDaysAgo: 6 });
    await order({ platform: "Demo Shop JP", daysAgo: 20, amount: "200", currency: "CNY" }, { trackingNo: "1234567890", carrier: "DemoPost", stage: "in_transit", lastDaysAgo: 1 });
    await order({ platform: "Demo Shop JP", daysAgo: 5, amount: "999", currency: "CNY", status: "已取消" });
    await order({ platform: "Demo Shop JP", daysAgo: 40, amount: "50", currency: "CNY" });
    await order({ platform: "Demo Shop JP", daysAgo: 2 });
  });
  afterEach(() => setAiTransportForTests(null));
  afterAll(async () => {
    process.env = saved;
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("按转运商：单数、包裹数、金额（下单日汇率 / 锁定汇率）；不算取消的和窗口外的；没金额的算未计入；按周趋势；停更要跟进", async () => {
    const r = await purchaseSummary(db, { days: 30, groupBy: "forwarder", allowAmount: true, nowMs: now });
    expect(r.data.rows).toEqual([
      { label: "MyUS", orders: 2, packages: 2, cny: 1700 },
      { label: "其他", orders: 2, packages: 1, cny: 200 },
    ]);
    expect(r.data.total).toEqual({ orders: 4, packages: 3, cny: 1900, uncounted: 1 });
    expect(r.data.trend.unit).toBe("week");
    expect(r.data.trend.buckets.map((b) => b.label)).toEqual(["第 1 周", "第 2 周", "第 3 周", "第 4 周", "第 5 周"]);
    expect(r.data.trend.buckets.map((b) => [b.orders, b.cny])).toEqual([
      [0, 0],
      [0, 0],
      [1, 200],
      [1, 700],
      [2, 1000],
    ]);
    expect(r.attention).toEqual([{ packageId: stale, quietHours: expect.any(Number) }]);
    expect(r.attention[0]!.quietHours).toBeGreaterThanOrEqual(119);
  });

  it("按平台 / 承运商；不允许金额时只有单数；90 天按月", async () => {
    const p = await purchaseSummary(db, { days: 30, groupBy: "platform", allowAmount: false, nowMs: now });
    expect(p.data.rows).toEqual([
      { label: "Demo Shop JP", orders: 2, packages: 1, cny: null },
      { label: "Demo Shop US", orders: 2, packages: 2, cny: null },
    ]);
    expect(p.data.total.cny).toBeNull();
    expect(p.data.amounts).toBe(false);
    expect(p.data.trend.buckets.every((b) => b.cny === null)).toBe(true);
    const c = await purchaseSummary(db, { days: 30, groupBy: "carrier", allowAmount: true, nowMs: now });
    expect(c.data.rows.map((x) => x.label)).toEqual(["DemoExpress", "DemoPost", "未填承运商"]);
    const m = await purchaseSummary(db, { days: 90, groupBy: "nope", allowAmount: true, nowMs: now });
    expect(m.data.groupBy).toBe("forwarder");
    expect(m.data.trend.unit).toBe("month");
    expect(m.data.total.orders).toBe(5);
    expect(m.data.trend.buckets.reduce((s, b) => s + b.orders, 0)).toBe(5);
  });

  it("分析模式：只读工具 + 统计；回答带结构化结果和要跟进的单号；写操作被拒；日志来源「AI 分析」", async () => {
    await call(db, "PUT", "/api/ai/providers/anthropic", { key: "sk-demo-anthropic-0000An01" });
    await call(db, "PUT", "/api/ai/settings", { privacy: { hideRecipient: true, cityOnly: true, allowProductName: true, allowAmount: true } });
    let step = 0;
    setAiTransportForTests((_ref, req) => {
      seen.push(structuredClone(req));
      step++;
      if (step === 1) return Promise.resolve({ text: "", inputTokens: 900, outputTokens: 40, toolCalls: [{ id: "t1", name: "purchase_summary", input: { days: 30 } }], raw: [] } as never);
      if (step === 2) return Promise.resolve({ text: "", inputTokens: 900, outputTokens: 40, toolCalls: [{ id: "t2", name: "propose_create_task", input: { title: "x", dueAt: "", trackingNo: "" } }], raw: [] } as never);
      return Promise.resolve({ text: "近 30 天主要在 MyUS（2 单）。DEMO-US-6083 已 5 天没新轨迹，需要跟进。", inputTokens: 1200, outputTokens: 100 } as never);
    });
    const r = await call(db, "POST", "/api/ai/chat", { question: "最近 30 天买了什么", mode: "analysis" });
    expect(r.status).toBe(200);
    const tools = seen[0]!.tools!.map((t) => t.name);
    expect(tools).toContain("purchase_summary");
    expect(tools).not.toContain("propose_create_task");
    expect(seen[0]!.system).toContain("AI 分析页");
    expect(JSON.parse(seen[1]!.messages.at(-1)!.content as string)).toMatchObject({ total: { orders: 4, cny: 1900 }, needFollowUp: [{ trackingNo: "DEMO-US-6083" }] });
    expect(seen[2]!.messages.at(-1)!.content).toContain("只读");
    expect(r.json.actions).toEqual([]);
    expect(r.json.analysis).toMatchObject({ days: 30, groupBy: "forwarder", amounts: true, total: { orders: 4 } });
    expect(r.json.refs.map((x: { trackingNo: string }) => x.trackingNo)).toEqual(["DEMO-US-6083"]);
    expect(r.json.sources).toEqual(["订单表", "运单与轨迹", "汇率账单"]);
    expect(r.json.calls[0]).toMatchObject({ name: "purchase_summary", label: "购买与物流汇总", rows: 4 });
    const logs = await db.select().from(aiCalls).where(eq(aiCalls.source, "analysis"));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.summary).toBe("分析 · 购买与物流汇总、生成确认卡");
    // 抽屉照旧：有写操作工具、没有统计
    seen.length = 0;
    setAiTransportForTests((_ref, req) => {
      seen.push(structuredClone(req));
      return Promise.resolve({ text: "好", inputTokens: 10, outputTokens: 1 } as never);
    });
    const d = await call(db, "POST", "/api/ai/chat", { question: "你好" });
    expect(d.json.analysis).toBeNull();
    expect(seen[0]!.tools!.map((t) => t.name)).toContain("propose_create_task");
    expect(seen[0]!.tools!.map((t) => t.name)).not.toContain("purchase_summary");
  });
});
