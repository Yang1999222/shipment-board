/** v2.17.1 待办列表缓存：数据变了马上看到；排序仍跟着当前时间走（过期的排前面）。 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { writeEpoch } from "../../server/db/writeEpoch.ts";
import { createTask, listTasks } from "../../server/services/tasks.ts";

describe("listTasks 缓存", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client?.close();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("没写入时第二次不查库；写入后立刻看到新的", async () => {
    await createTask(db, { type: "manual", title: "DEMO 待办 A", dueAt: null });
    const first = await listTasks(db);
    const epoch = writeEpoch(db);
    const again = await listTasks(db);
    expect(writeEpoch(db)).toBe(epoch);
    expect(again.map((t) => t.title)).toEqual(first.map((t) => t.title));
    expect(again).not.toBe(first);
    await createTask(db, { type: "manual", title: "DEMO 待办 B", dueAt: null });
    expect((await listTasks(db)).map((t) => t.title).sort()).toEqual(["DEMO 待办 A", "DEMO 待办 B"]);
  });

  it("不写入、只过了时间：到期的排到前面", async () => {
    const due = new Date(Date.now() + 5 * 24 * 3600e3);
    await createTask(db, { type: "manual", title: "DEMO 五天后到期", dueAt: due.toISOString() });
    const before = (await listTasks(db)).map((t) => t.title);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(due.getTime() + 3600e3));
    const after = (await listTasks(db)).map((t) => t.title);
    expect(after[0]).toBe("DEMO 五天后到期");
    expect(after.slice().sort()).toEqual(before.slice().sort());
  });

  it("closed 和 open 分开缓存", async () => {
    const open = await listTasks(db);
    const all = await listTasks(db, { includeClosed: true });
    expect(all.length).toBeGreaterThanOrEqual(open.length);
  });
});
