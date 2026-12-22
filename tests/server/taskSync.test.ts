/* eslint-disable @typescript-eslint/no-explicit-any */
/** 待办对接：三家的待办拉进看板，两边改动互相同步，断了能接着做，密钥只写不读。 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, taskExternals, taskLinks, tasks } from "../../server/db/schema.ts";
import { runAs } from "../../server/identity.ts";
import { authorizeBoardRequest } from "../../server/auth.ts";
import { resetRateLimits } from "../../server/rateLimit.ts";
import { updateGoogleFile } from "../../server/services/google/googleStore.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { GOOGLE_TASKS_SCOPE } from "../../server/services/taskSync/googleTasks.ts";
import { notionDatabaseIdFrom } from "../../server/services/taskSync/notion.ts";
import { readTaskSync, taskSyncPath, updateTaskSync } from "../../server/services/taskSync/store.ts";
import { providersToPush, startTaskSyncScheduler, syncTasks } from "../../server/services/taskSync/sync.ts";
import { fromBoardDue, toBoardDue } from "../../server/services/taskSync/types.ts";
import { completeTask, createTask, ignoreTask, reopenTask, updateTaskDue } from "../../server/services/tasks.ts";
import { call } from "./googleFake.ts";
import { feishuTask, notionPage, startFakes } from "./taskSyncFake.ts";

let fakes: Awaited<ReturnType<typeof startFakes>>;
let db: AppDb;
let client: PGlite;
let dir: string;
const DB_ID = "0123456789abcdef0123456789abcdef";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "task-sync-"));
});
beforeEach(async () => {
  fakes = await startFakes();
  vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
  vi.stubEnv("SECRET_KEY_PATH", join(dir, "secret.key"));
  vi.stubEnv("FEISHU_TOKEN_URL", `${fakes.base}/oauth/v3/token`);
  vi.stubEnv("FEISHU_API_BASE", fakes.base);
  vi.stubEnv("NOTION_API_BASE", fakes.base);
  vi.stubEnv("GOOGLE_TASKS_BASE", fakes.base);
  resetRateLimits();
  rmSync(taskSyncPath(), { force: true });
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(async () => {
  vi.unstubAllEnvs();
  await client.close();
  await fakes.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const all = () => db.select().from(tasks).orderBy(tasks.title);
const byTitle = async (title: string) => (await db.select().from(tasks).where(eq(tasks.title, title)))[0]!;
const put = (path: string, body: object) => call(db, "PUT", `/api/task-sync/${path}`, body);
const post = (path: string, body: object = {}) => call(db, "POST", `/api/task-sync/${path}`, body);
const wait = async (ok: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20));
  expect(await ok()).toBe(true);
};

async function connectFeishu() {
  expect((await put("feishu/app", { appId: "cli_demo12345", appSecret: "demo-secret-123" })).status).toBe(200);
  const { json } = await post("feishu/connect");
  const url = new URL(json.url);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "cli_demo12345", response_type: "code", scope: "task:task:write offline_access", redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/api\/task-sync\/feishu\/callback$/) });
  return url.searchParams.get("state")!;
}
/** 直接给授权，跳过网页那几步 */
const grantFeishu = () =>
  updateTaskSync((f) => Object.assign(f.feishu, { app: { id: "cli_demo12345", secret: "demo-secret-123" }, tokens: { access: "at-1", refresh: "rt-1", expiresAt: Date.now() + 3_600_000 } }));

describe("飞书", () => {
  it("网页授权：state 只能用一次；连上就拉；密钥和令牌不返回、不落明文", async () => {
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO 对账"));
    const state = await connectFeishu();
    const cb = `/api/task-sync/feishu/callback?code=good-code&state=${state}`;
    expect((await call(db, "GET", cb)).text).toContain("已连接飞书");
    expect((await call(db, "GET", cb)).status).toBe(400);
    await wait(async () => (await all()).length === 1);
    expect(await all()).toMatchObject([{ title: "DEMO 对账", source: "feishu", kind: "work", status: "open" }]);
    const st = await call(db, "GET", "/api/task-sync/status");
    expect(st.json.status.providers[0]).toMatchObject({ provider: "feishu", configured: true, connected: true, expired: false });
    for (const text of [st.text, readFileSync(taskSyncPath(), "utf8")]) expect(text).not.toMatch(/demo-secret|at-\d|rt-\d/);
    expect((await db.select().from(taskLinks))[0]).toMatchObject({ title: "在飞书里打开", url: "https://applink.feishu.cn/client/todo/g1" });
  });

  it("没给长期授权、密钥不对、取消授权：说清怎么办", async () => {
    fakes.f.feishu.noOffline = true;
    expect((await call(db, "GET", `/api/task-sync/feishu/callback?code=good-code&state=${await connectFeishu()}`)).text).toContain("offline_access");
    expect((await call(db, "GET", "/api/task-sync/feishu/callback?error=access_denied&state=x")).text).toContain("取消了授权");
    const state = await connectFeishu();
    updateTaskSync((f) => (f.feishu.app = { id: "cli_demo12345", secret: "wrong-secret" }));
    expect((await call(db, "GET", `/api/task-sync/feishu/callback?code=good-code&state=${state}`)).text).toContain("App Secret 不对");
    expect(readTaskSync().feishu.tokens).toBeNull();
  });

  it("翻页拉全；截止分日期和时间；没变化再同步一次什么都不写", async () => {
    grantFeishu();
    const day = String(Date.parse("2026-12-25T00:00:00Z"));
    const at = String(Date.parse("2026-12-26T06:30:00Z"));
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO 1 日期", { due: { timestamp: day, is_all_day: true } }));
    fakes.f.feishu.tasks.set("g2", feishuTask("g2", "DEMO 2 时间", { due: { timestamp: at, is_all_day: false } }));
    fakes.f.feishu.tasks.set("g3", feishuTask("g3", "DEMO 3 没截止"));
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, added: 3, pulled: 0, pushed: 0 });
    expect((await all()).map((t) => t.dueAt?.toISOString() ?? null)).toEqual(["2026-12-25T15:59:00.000Z", "2026-12-26T06:30:00.000Z", null]);
    const logs = (await db.select().from(auditLogs)).length;
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, added: 0, pulled: 0, pushed: 0 });
    expect((await db.select().from(auditLogs)).length).toBe(logs);
    expect(fakes.f.calls.filter((c) => c.startsWith("PATCH"))).toEqual([]);
  });

  it("看板上完成、恢复、改截止，写回飞书；自己建的不往外发", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO 付款"));
    await syncTasks(db, "feishu");
    await createTask(db, { type: "manual", title: "DEMO 看板自己的" });
    const t = await byTitle("DEMO 付款");
    expect(await providersToPush(db)).toEqual([]);

    await completeTask(db, t.id);
    expect(await providersToPush(db)).toEqual(["feishu"]);
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, pushed: 1 });
    expect(Number(fakes.f.feishu.tasks.get("g1").completed_at)).toBeGreaterThan(0);

    await reopenTask(db, t.id);
    await updateTaskDue(db, t.id, "2026-12-30T15:59:00.000Z");
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, pushed: 1 });
    expect(fakes.f.feishu.tasks.get("g1")).toMatchObject({ completed_at: "0", due: { timestamp: String(Date.parse("2026-12-30T00:00:00Z")), is_all_day: true } });
    await updateTaskDue(db, t.id, null);
    await syncTasks(db, "feishu");
    expect(fakes.f.feishu.tasks.get("g1").due).toBeUndefined();
    expect(fakes.f.feishu.tasks.size).toBe(1);
    expect(await syncTasks(db, "feishu")).toMatchObject({ pulled: 0, pushed: 0 });
  });

  it("飞书那边完成、改标题和截止、恢复、删掉、又出现：看板跟着变；忽略的不动", async () => {
    grantFeishu();
    for (const [id, title] of [["g1", "DEMO A"], ["g2", "DEMO B"], ["g3", "DEMO C"]] as const) fakes.f.feishu.tasks.set(id, feishuTask(id, title));
    await syncTasks(db, "feishu");
    await ignoreTask(db, (await byTitle("DEMO C")).id);
    const a = fakes.f.feishu.tasks.get("g1");
    const b = fakes.f.feishu.tasks.get("g2");
    Object.assign(a, { completed_at: String(Date.now()) });
    fakes.f.feishu.tasks.delete("g2");
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, pulled: 2, pushed: 0 });
    expect((await all()).map((t) => t.status)).toEqual(["done", "ignored", "ignored"]);
    expect(fakes.f.feishu.tasks.get("g3").completed_at).toBe("0");

    Object.assign(a, { completed_at: "0", summary: "DEMO A 改名", due: { timestamp: String(Date.parse("2026-12-28T00:00:00Z")), is_all_day: true } });
    fakes.f.feishu.tasks.set("g2", b);
    await syncTasks(db, "feishu");
    expect(await all()).toMatchObject([{ title: "DEMO A 改名", status: "open", dueAt: new Date("2026-12-28T15:59:00Z") }, { title: "DEMO B", status: "open" }, { title: "DEMO C", status: "ignored" }]);
    expect((await all()).length).toBe(3);
  });

  it("令牌过期自动续，用过的 refresh token 不再用；续不上就停下，提示重新连接，看板的待办不动", async () => {
    grantFeishu();
    updateTaskSync((f) => (f.feishu.tokens!.expiresAt = 0));
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO"));
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, added: 1 });
    expect(readTaskSync().feishu.tokens).toMatchObject({ refresh: "rt-2" });
    fakes.f.feishu.access = "换掉了";
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true });
    expect(readTaskSync().feishu.tokens).toMatchObject({ refresh: "rt-3" });

    updateTaskSync((f) => (f.feishu.tokens!.expiresAt = 0));
    fakes.f.feishu.failRefresh = 20037;
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: false, message: expect.stringContaining("重新连接") });
    expect(readTaskSync().feishu.expired).toBe(true);
    expect(await all()).toMatchObject([{ status: "open" }]);
  });

  it("读列表出错：整轮不动，不会当成都删掉了；太频繁也停下", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO"));
    await syncTasks(db, "feishu");
    for (const [status, text] of [[500, "读取任务失败"], [429, "太频繁"]] as const) {
      fakes.f.feishu.down = status;
      expect(await syncTasks(db, "feishu")).toMatchObject({ ok: false, message: expect.stringContaining(text) });
    }
    expect(await all()).toMatchObject([{ status: "open" }]);
    expect(readTaskSync().feishu.lastError).toContain("太频繁");
    fakes.f.feishu.down = 0;
    await syncTasks(db, "feishu");
    expect(readTaskSync().feishu.lastError).toBeNull();
  });

  it("一条没有编辑权限：说清是哪条，别的照样写回", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO 只读"));
    fakes.f.feishu.tasks.set("g2", feishuTask("g2", "DEMO 能改"));
    fakes.f.feishu.readOnly.add("g1");
    await syncTasks(db, "feishu");
    for (const t of await all()) await completeTask(db, t.id);
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: false, pushed: 1, pending: 1, message: expect.stringContaining("「DEMO 只读」没写回去") });
    expect(Number(fakes.f.feishu.tasks.get("g2").completed_at)).toBeGreaterThan(0);
    // 看板上仍是完成，不会被改回去
    await syncTasks(db, "feishu");
    expect((await all()).map((t) => t.status)).toEqual(["done", "done"]);
  });

  it("定时：看板上勾完成，10 秒后自己写出去；停了的不动", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO"));
    await syncTasks(db, "feishu");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const s = startTaskSyncScheduler(db);
    try {
      await completeTask(db, (await all())[0]!.id);
      vi.advanceTimersByTime(10_001);
    } finally {
      vi.useRealTimers();
    }
    await wait(() => Number(fakes.f.feishu.tasks.get("g1").completed_at) > 0);
    s.stop();
  });
});

describe("Notion", () => {
  const link = `https://www.notion.so/demo/DEMO-${DB_ID}?v=1`;
  it("填令牌和链接就连上；状态栏、截止栏自己认；两边同步", async () => {
    fakes.f.notion.pages.set("p1", notionPage("p1", "DEMO 写文案", { 状态: { status: { name: "进行中" } }, 截止: { date: { start: "2026-12-25" } }, 创建日: { date: { start: "2026-01-01" } } }));
    fakes.f.notion.pages.set("p2", notionPage("p2", "DEMO 早完成了", { 状态: { status: { name: "不做了" } } }));
    const r = await put("notion", { token: "ntn_demo_token", database: link });
    expect(r.json).toMatchObject({ ok: true, fields: { done: "状态", due: "截止" } });
    expect(r.text).not.toContain("ntn_demo");
    await wait(async () => (await all()).length === 1);
    const t = await byTitle("DEMO 写文案");
    expect(t).toMatchObject({ source: "notion", dueAt: new Date("2026-12-25T15:59:00Z") });
    await syncTasks(db, "notion");

    await completeTask(db, t.id);
    await updateTaskDue(db, t.id, "2026-12-27T02:00:00.000Z");
    expect(await syncTasks(db, "notion")).toMatchObject({ ok: true, pushed: 1 });
    expect(fakes.f.notion.pages.get("p1").properties).toMatchObject({ 状态: { status: { name: "完成" } }, 截止: { date: { start: "2026-12-27T02:00:00.000Z" } }, 创建日: { date: { start: "2026-01-01" } } });
    await reopenTask(db, t.id);
    await syncTasks(db, "notion");
    expect(fakes.f.notion.pages.get("p1").properties.状态.status.name).toBe("没开始");
    fakes.f.notion.pages.get("p1").in_trash = true;
    await syncTasks(db, "notion");
    expect((await all())[0]).toMatchObject({ status: "ignored" });
  });

  it("用勾选框当完成；没有日期栏时看板改的截止只留在看板", async () => {
    Object.assign(fakes.f.notion, { kind: "checkbox", hasDate: false });
    fakes.f.notion.pages.set("p1", notionPage("p1", "DEMO", { 搞定: { checkbox: false } }));
    await put("notion", { token: "ntn_demo_token", database: DB_ID });
    await wait(async () => (await all()).length === 1);
    const t = (await all())[0]!;
    await updateTaskDue(db, t.id, "2026-12-27T02:00:00.000Z");
    await completeTask(db, t.id);
    await syncTasks(db, "notion");
    expect(fakes.f.notion.pages.get("p1").properties.搞定).toEqual({ checkbox: true });
    expect((await all())[0]).toMatchObject({ status: "done", dueAt: new Date("2026-12-27T02:00:00Z") });
    expect(await syncTasks(db, "notion")).toMatchObject({ pulled: 0, pushed: 0 });
  });

  it("日期是一段的：结束那天算截止，改截止只挪结束那天，开始那天留着", async () => {
    const put1 = (id: string, date: object) => fakes.f.notion.pages.set(id, notionPage(id, `DEMO ${id}`, { 状态: { status: { name: "进行中" } }, 截止: { date } }));
    put1("days", { start: "2026-12-20", end: "2026-12-25" });
    put1("clock", { start: "2026-12-20T09:00:00.000+08:00", end: "2026-12-20T18:00:00.000+08:00" });
    put1("early", { start: "2026-12-20", end: "2026-12-25" });
    put1("mixed", { start: "2026-12-20T09:00:00.000+08:00", end: "2026-12-22T18:00:00.000+08:00" });
    await put("notion", { token: "ntn_demo_token", database: link });
    await wait(async () => (await all()).length === 4);
    const due = async (id: string) => (await byTitle(`DEMO ${id}`)).dueAt;
    expect(await due("days")).toEqual(new Date("2026-12-25T15:59:00Z"));
    expect(await due("clock")).toEqual(new Date("2026-12-20T10:00:00Z"));

    await completeTask(db, (await byTitle("DEMO days")).id); // 只勾完成：日期一个字不动
    await syncTasks(db, "notion");
    expect(fakes.f.notion.pages.get("days").properties.截止.date).toEqual({ start: "2026-12-20", end: "2026-12-25" });
    await reopenTask(db, (await byTitle("DEMO days")).id);

    for (const [id, to] of [["days", "2026-12-28T15:59:00.000Z"], ["clock", "2026-12-21T10:00:00.000Z"], ["early", "2026-12-18T15:59:00.000Z"], ["mixed", "2026-12-24T15:59:00.000Z"]] as const)
      await updateTaskDue(db, (await byTitle(`DEMO ${id}`)).id, to);
    expect(await syncTasks(db, "notion")).toMatchObject({ ok: true, pushed: 4 });
    const date = (id: string) => fakes.f.notion.pages.get(id).properties.截止.date;
    expect(date("days")).toEqual({ start: "2026-12-20", end: "2026-12-28" });
    expect(date("clock")).toEqual({ start: "2026-12-20T09:00:00.000+08:00", end: "2026-12-21T10:00:00.000Z" });
    expect(date("early")).toEqual({ start: "2026-12-18" });
    expect(date("mixed")).toEqual({ start: "2026-12-20", end: "2026-12-24" });
    expect(await syncTasks(db, "notion")).toMatchObject({ pulled: 0, pushed: 0 });
    expect(await due("days")).toEqual(new Date("2026-12-28T15:59:00Z"));
  });

  it("用「单选」当状态的数据库也认；没关系的勾选框和单选不会认错", async () => {
    Object.assign(fakes.f.notion, { kind: "select" });
    fakes.f.notion.pages.set("p1", notionPage("p1", "DEMO 单选", { 重要: { checkbox: false }, 进度: { select: { name: "在做" } } }));
    fakes.f.notion.pages.set("p2", notionPage("p2", "DEMO 没选", { 重要: { checkbox: true }, 进度: { select: null } }));
    fakes.f.notion.pages.set("p3", notionPage("p3", "DEMO 完成了", { 重要: { checkbox: false }, 进度: { select: { name: "已完成" } } }));
    expect((await put("notion", { token: "ntn_demo_token", database: link })).json).toMatchObject({ ok: true, fields: { done: "进度" } });
    await wait(async () => (await all()).length === 2);
    const id = (await byTitle("DEMO 单选")).id;
    await completeTask(db, id);
    await syncTasks(db, "notion");
    expect(fakes.f.notion.pages.get("p1").properties).toMatchObject({ 进度: { select: { name: "已完成" } }, 重要: { checkbox: false } });
    await reopenTask(db, id);
    await syncTasks(db, "notion");
    expect(fakes.f.notion.pages.get("p1").properties.进度).toEqual({ select: { name: "待办" } });
  });

  it("令牌不对、没共享、链接不对：不保存，说清怎么办", async () => {
    expect((await put("notion", { token: "ntn_wrong_token", database: link })).json.message).toContain("令牌不对");
    fakes.f.notion.shared = false;
    expect((await put("notion", { token: "ntn_demo_token", database: link })).json.message).toContain("连接");
    expect((await put("notion", { token: "ntn_demo_token", database: "https://example.com/0123456789abcdef0123456789abcdef" })).json.message).toContain("链接不对");
    expect(readTaskSync().notion.token).toBeNull();
    expect(notionDatabaseIdFrom("01234567-89ab-cdef-0123-456789abcdef")).toBe(DB_ID);
  });
});

describe("Google Tasks", () => {
  it("只存日期：看板填了几点也不会被改掉；完成写回", async () => {
    updateGoogleFile((f) => {
      f.client = { clientId: "demo.apps.googleusercontent.com", clientSecret: "demo-secret" };
      f.account = { email: "ops@example.com", scopes: [], connectedAt: new Date().toISOString() };
      f.tokens = { refreshToken: "google-rt", accessToken: "google-at", expiresAt: Date.now() + 3_600_000 };
    });
    expect(await syncTasks(db, "google_tasks")).toMatchObject({ ok: false, message: expect.stringContaining("重新连接一次 Google") });
    updateGoogleFile((f) => f.account!.scopes.push(GOOGLE_TASKS_SCOPE));
    const list = fakes.f.google.lists.get("list-a")!;
    list.set("t1", { id: "t1", title: "DEMO 寄样品", status: "needsAction", due: "2026-12-25T00:00:00.000Z", webViewLink: "https://tasks.google.com/task/t1" });
    list.set("t2", { id: "t2", title: "", status: "needsAction" });
    expect(await syncTasks(db, "google_tasks")).toMatchObject({ ok: true, added: 1 });
    const t = await byTitle("DEMO 寄样品");
    await updateTaskDue(db, t.id, "2026-12-26T06:00:00.000Z");
    await syncTasks(db, "google_tasks");
    expect(list.get("t1").due).toBe("2026-12-26T00:00:00.000Z");
    expect(await syncTasks(db, "google_tasks")).toMatchObject({ pulled: 0, pushed: 0 });
    expect((await byTitle("DEMO 寄样品")).dueAt).toEqual(new Date("2026-12-26T06:00:00Z"));
    await completeTask(db, t.id);
    await syncTasks(db, "google_tasks");
    expect(list.get("t1").status).toBe("completed");
  });
});

describe("设置和数据", () => {
  it("断开：令牌清掉；可以把拉来的一起移走，自己建的和外面的都不动", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO 飞书的"));
    await syncTasks(db, "feishu");
    await createTask(db, { type: "manual", title: "DEMO 自己的" });
    expect((await post("feishu/disconnect", {})).json).toMatchObject({ ok: true, removed: 0 });
    expect(readTaskSync().feishu).toMatchObject({ tokens: null, app: { id: "cli_demo12345" } });
    expect(await all()).toHaveLength(2);
    expect((await post("feishu/disconnect", { removeTasks: true })).json).toMatchObject({ removed: 1 });
    expect((await all()).map((t) => t.title)).toEqual(["DEMO 自己的"]);
    expect(await db.select().from(taskExternals)).toEqual([]);
    expect(fakes.f.feishu.tasks.get("g1").completed_at).toBe("0");
  });

  it("只有管理员能看能改；飞书跳回来不用登录；设置文件坏了当没填过", async () => {
    await runAs({ kind: "member", id: "m1", name: "DEMO", role: "member" } as never, async () => {
      for (const [m, p] of [["GET", "status"], ["PUT", "notion"], ["POST", "feishu/sync"], ["POST", "feishu/connect"], ["PUT", "feishu/enabled"], ["POST", "feishu/disconnect"]] as const)
        expect((await call(db, m, `/api/task-sync/${p}`, {})).status, p).toBe(403);
    });
    vi.stubEnv("BOARD_API_TOKEN", "demo-password-long");
    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as never;
    expect(authorizeBoardRequest(req, "/api/task-sync/feishu/callback").ok).toBe(true);
    expect(authorizeBoardRequest(req, "/api/task-sync/status").ok).toBe(false);
    writeFileSync(taskSyncPath(), "{坏了");
    expect((await call(db, "GET", "/api/task-sync/status")).json.status.providers).toHaveLength(3);
    expect((await put("nobody/enabled", { enabled: true })).status).toBe(404);
  });

  it("台账导出带上对应表，导进新库后再同步不会重复", async () => {
    grantFeishu();
    fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO", { due: { timestamp: String(Date.parse("2026-12-25T00:00:00Z")), is_all_day: true } }));
    await syncTasks(db, "feishu");
    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    expect(await syncTasks(mem.db, "feishu")).toMatchObject({ ok: true, added: 0, pulled: 0, pushed: 0 });
    await mem.client.close();
  });

  it("截止换算：只填日期是当天 23:59，来回不变", () => {
    for (const due of ["2026-12-25", "2026-12-25T01:02:03.000Z", null]) expect(fromBoardDue(toBoardDue(due))).toBe(due);
  });
});
