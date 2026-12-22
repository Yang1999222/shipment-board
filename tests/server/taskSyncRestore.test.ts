/** 恢复到旧备份以后再同步：以外面为准，旧状态不能写出去；也不会重复拉。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { tasks } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { taskSyncPath, updateTaskSync } from "../../server/services/taskSync/store.ts";
import { syncTasks } from "../../server/services/taskSync/sync.ts";
import { completeTask, ignoreTask, reopenTask, updateTaskDue } from "../../server/services/tasks.ts";
import { feishuTask, startFakes } from "./taskSyncFake.ts";

let fakes: Awaited<ReturnType<typeof startFakes>>;
let dir: string;
const open: PGlite[] = [];

async function freshDb(): Promise<AppDb> {
  const m = await createMemoryDb();
  open.push(m.client);
  await applyMigrations(m.db);
  return m.db;
}
/** 整份导出再导进空库 = 恢复到那一刻；数据文件夹里的 task-sync.json 不跟着退。 */
const backup = async (db: AppDb) => JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
const restore = async (dump: any) => {
  const db = await freshDb();
  await importLedgerBackup(db, dump);
  return db;
};
const connect = () =>
  updateTaskSync((f) => Object.assign(f.feishu, { app: { id: "cli_demo12345", secret: "demo-secret-123" }, tokens: { access: "at-1", refresh: "rt-1", expiresAt: Date.now() + 3_600_000 } }));
const one = async (db: AppDb, title = "DEMO") => (await db.select().from(tasks).where(eq(tasks.title, title)))[0]!;
const outside = (id = "g1") => fakes.f.feishu.tasks.get(id);
const writes = () => fakes.f.calls.filter((c) => c.startsWith("PATCH")).length;
const DONE = () => String(Date.now());
const day = (d: string) => ({ timestamp: String(Date.parse(`${d}T00:00:00Z`)), is_all_day: true });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "task-restore-"));
  fakes = await startFakes();
  vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
  vi.stubEnv("SECRET_KEY_PATH", join(dir, "secret.key"));
  vi.stubEnv("FEISHU_TOKEN_URL", `${fakes.base}/oauth/v3/token`);
  vi.stubEnv("FEISHU_API_BASE", fakes.base);
  fakes.f.feishu.tasks.set("g1", feishuTask("g1", "DEMO", { due: day("2026-12-25") }));
  connect();
}, 60_000);
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const c of open.splice(0)) await c.close();
  await fakes.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("恢复到旧备份", () => {
  it("备份时「改回未完成」还没写出去，后来外面又完成了：外面保持完成", async () => {
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await completeTask(db, (await one(db)).id);
    await syncTasks(db, "feishu");
    await reopenTask(db, (await one(db)).id);
    const dump = await backup(db);
    await syncTasks(db, "feishu");
    outside().completed_at = DONE();
    await syncTasks(db, "feishu");

    const old = await restore(dump);
    const n = writes();
    expect(await syncTasks(old, "feishu")).toMatchObject({ ok: true, added: 0, pushed: 0 });
    expect(writes()).toBe(n);
    expect(Number(outside().completed_at)).toBeGreaterThan(0);
    expect(await one(old)).toMatchObject({ status: "done" });
  });

  it("备份时「完成」和改过的截止还没写出去，后来都改了主意：外面不被改掉", async () => {
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await completeTask(db, (await one(db)).id);
    await updateTaskDue(db, (await one(db)).id, "2026-12-30T15:59:00.000Z");
    const dump = await backup(db);
    await syncTasks(db, "feishu");
    Object.assign(outside(), { completed_at: "0", due: day("2027-01-05") });
    await syncTasks(db, "feishu");

    const old = await restore(dump);
    const n = writes();
    expect(await syncTasks(old, "feishu")).toMatchObject({ ok: true, added: 0, pushed: 0 });
    expect(writes()).toBe(n);
    expect(outside()).toMatchObject({ completed_at: "0", due: day("2027-01-05") });
    expect(await one(old)).toMatchObject({ status: "open", dueAt: new Date("2027-01-05T15:59:00Z") });
    // 只有恢复后的第一次这样，之后照常写出去；再换回新的那份也不会写旧状态
    await completeTask(old, (await one(old)).id);
    expect(await syncTasks(old, "feishu")).toMatchObject({ pushed: 1 });
    const back = await restore(await backup(db));
    outside().completed_at = DONE();
    expect(await syncTasks(back, "feishu")).toMatchObject({ pushed: 0 });
    expect(await one(back)).toMatchObject({ status: "done" });
  });

  it("备份之后外面新增、完成、删掉的：不重复、对得上", async () => {
    fakes.f.feishu.tasks.set("g2", feishuTask("g2", "DEMO 会删"));
    const db = await freshDb();
    await syncTasks(db, "feishu");
    const dump = await backup(db);
    outside().completed_at = DONE();
    fakes.f.feishu.tasks.delete("g2");
    fakes.f.feishu.tasks.set("g3", feishuTask("g3", "DEMO 新的"));
    await syncTasks(db, "feishu");

    const old = await restore(dump);
    expect(await syncTasks(old, "feishu")).toMatchObject({ ok: true, added: 1, pushed: 0 });
    expect((await old.select().from(tasks).orderBy(tasks.title)).map((t) => [t.title, t.status])).toEqual([["DEMO", "done"], ["DEMO 会删", "ignored"], ["DEMO 新的", "open"]]);
    expect(await syncTasks(old, "feishu")).toMatchObject({ added: 0, pulled: 0, pushed: 0 });
  });

  it("换了电脑、设置文件没了，重新连接：旧状态不写出去，也不重复拉", async () => {
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await completeTask(db, (await one(db)).id);
    const dump = await backup(db);
    rmSync(taskSyncPath());
    connect();
    const old = await restore(dump);
    expect(await syncTasks(old, "feishu")).toMatchObject({ ok: true, added: 0, pushed: 0 });
    expect(outside().completed_at).toBe("0");
    expect(await one(old)).toMatchObject({ status: "open" });
  });

  it("旧版导出的台账没有对应表：导入后按链接认回来，不重复拉", async () => {
    fakes.f.feishu.tasks.set("g2", feishuTask("g2", "DEMO 忽略的"));
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await ignoreTask(db, (await one(db, "DEMO 忽略的")).id);
    const { taskExternals: _none, ...dump } = await backup(db);
    outside().summary = "DEMO 改了名";
    const old = await restore(dump);
    expect(await syncTasks(old, "feishu")).toMatchObject({ ok: true, added: 0, pulled: 2, pushed: 0 });
    expect((await old.select().from(tasks)).map((t) => [t.title, t.status]).sort()).toEqual([["DEMO 忽略的", "ignored"], ["DEMO 改了名", "open"]]);
    await completeTask(old, (await one(old, "DEMO 改了名")).id);
    expect(await syncTasks(old, "feishu")).toMatchObject({ added: 0, pushed: 1 });
  });

  it("升级：已经有 0028、0040、没有 0030 的库补上对应表，待办都在；只有 0030 的也补上序号", async () => {
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await db.execute(sql`ALTER TABLE task_externals DROP COLUMN mark`);
    await db.execute(sql`DELETE FROM schema_migrations WHERE id = '0031_task_externals_mark'`);
    expect(await applyMigrations(db)).toEqual(["0031_task_externals_mark"]);
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, added: 0 });
    await db.execute(sql`DROP TABLE task_externals`);
    await db.execute(sql`DELETE FROM schema_migrations WHERE id IN ('0030_task_externals', '0031_task_externals_mark')`);
    expect(await applyMigrations(db)).toEqual(["0030_task_externals", "0031_task_externals_mark"]);
    expect(await applyMigrations(db)).toEqual([]);
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, added: 0, pulled: 1 });
    expect(await db.select().from(tasks)).toHaveLength(1);
  });

  it("没恢复过的：停掉期间在看板上改的，重新打开后照常写出去", async () => {
    const db = await freshDb();
    await syncTasks(db, "feishu");
    await completeTask(db, (await one(db)).id);
    // 断开再连上：对应关系还在
    updateTaskSync((f) => (f.feishu.tokens = null));
    connect();
    expect(await syncTasks(db, "feishu")).toMatchObject({ ok: true, pushed: 1 });
    expect(Number(outside().completed_at)).toBeGreaterThan(0);
  });
});
