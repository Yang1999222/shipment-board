import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  completeTask,
  createTask,
  ignoreTask,
  listTasks,
  sortTasks,
  updateTaskDue,
} from "../../server/services/tasks.ts";

describe("tasks service", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("sorts overdue before due-soon before type rank", () => {
    const now = new Date("2026-11-25T12:00:00.000Z");
    const sorted = sortTasks(
      [
        {
          type: "manual",
          dueAt: new Date("2026-11-28T12:00:00.000Z"),
          createdAt: new Date("2026-11-20T00:00:00.000Z"),
          id: "later",
        },
        {
          type: "payment",
          dueAt: new Date("2026-11-25T20:00:00.000Z"),
          createdAt: new Date("2026-11-21T00:00:00.000Z"),
          id: "soon-pay",
        },
        {
          type: "pickup",
          dueAt: new Date("2026-11-24T12:00:00.000Z"),
          createdAt: new Date("2026-11-22T00:00:00.000Z"),
          id: "overdue",
        },
      ],
      now,
    );
    expect(sorted.map((t) => t.id)).toEqual(["overdue", "soon-pay", "later"]);
  });

  it("creates, lists, completes and ignores tasks", async () => {
    const created = await createTask(db, {
      type: "pickup",
      title: "取件：顺丰柜",
      dueAt: "2026-11-25T10:00:00.000Z",
    });
    expect(created.ok).toBe(true);

    const listed = await listTasks(db);
    expect(listed.some((t) => t.id === created.task!.id)).toBe(true);

    const due = await updateTaskDue(db, created.task!.id, "2026-11-26T08:00:00.000Z");
    expect(due.ok).toBe(true);
    expect(due.task?.dueAt?.toISOString()).toBe("2026-11-26T08:00:00.000Z");

    const done = await completeTask(db, created.task!.id);
    expect(done.ok).toBe(true);
    expect(done.task?.status).toBe("done");

    const openOnly = await listTasks(db);
    expect(openOnly.some((t) => t.id === created.task!.id)).toBe(false);

    const other = await createTask(db, {
      type: "review",
      title: "核实拆单候选",
    });
    const ignored = await ignoreTask(db, other.task!.id);
    expect(ignored.ok).toBe(true);
    expect(ignored.task?.status).toBe("ignored");
  });
});
