import { currentActor } from "../identity.ts";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import { lockOrder, orderGone } from "./orders/lock.ts";
import { auditLogs, packageLegs, packages, reviewItems, sourceRecords, tasks } from "../db/schema.ts";

export type TaskType =
  | "customs"
  | "payment"
  | "pickup"
  | "review"
  | "reminder"
  | "manual";

export type TaskStatus = "open" | "done" | "ignored";

export type CreateTaskInput = {
  type: TaskType | string;
  title: string;
  objectType?: string;
  objectId?: string;
  /** 说的是哪封信：待办旁边能「看原信」 */
  sourceRecordId?: string;
  dueAt?: string | null;
  /** v3.1 工作 / 货物；不填按挂的对象判断（shared/domain/taskKind.ts） */
  kind?: "work" | "goods";
  source?: string;
  actor?: string;
};

/** 从信上标「要处理」来的待办，source 写这个。标题是信的标题，只留在看板里，不发到 Google 日历，也不发给 AI。 */
export const MAIL_TASK = "mail";

const TYPE_RANK: Record<string, number> = {
  payment: 0,
  customs: 1,
  pickup: 2,
  review: 3,
  reminder: 4,
  manual: 5,
};

function typeRank(type: string) {
  return TYPE_RANK[type] ?? 9;
}

/** Spec sort: overdue → due soon → payment/customs → review → rest. */
export function sortTasks<T extends { type: string; dueAt: Date | null; createdAt: Date }>(
  rows: T[],
  now = new Date(),
): T[] {
  const soonMs = 48 * 3600e3;
  return [...rows].sort((a, b) => {
    const aDue = a.dueAt ? a.dueAt.getTime() : null;
    const bDue = b.dueAt ? b.dueAt.getTime() : null;
    const aOver = aDue !== null && aDue < now.getTime() ? 0 : 1;
    const bOver = bDue !== null && bDue < now.getTime() ? 0 : 1;
    if (aOver !== bOver) return aOver - bOver;

    const aSoon =
      aDue !== null && aDue >= now.getTime() && aDue - now.getTime() <= soonMs
        ? 0
        : 1;
    const bSoon =
      bDue !== null && bDue >= now.getTime() && bDue - now.getTime() <= soonMs
        ? 0
        : 1;
    if (aSoon !== bSoon) return aSoon - bSoon;

    const tr = typeRank(a.type) - typeRank(b.type);
    if (tr !== 0) return tr;

    if (aDue !== null && bDue !== null && aDue !== bDue) return aDue - bDue;
    if (aDue !== null && bDue === null) return -1;
    if (aDue === null && bDue !== null) return 1;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

async function attachReviewPreviews<
  T extends { objectType: string | null; objectId: string | null },
>(db: AppDb, rows: T[]) {
  const ids = [
    ...new Set(
      rows
        .filter((r) => r.objectType === "review_item" && r.objectId)
        .map((r) => r.objectId as string),
    ),
  ];
  if (!ids.length) {
    return rows.map((r) => ({ ...r, review: null }));
  }

  const reviews = await db
    .select()
    .from(reviewItems)
    .where(inArray(reviewItems.id, ids));
  const sourceIds = [
    ...new Set(
      reviews
        .map((r) => r.sourceRecordId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const sources = sourceIds.length
    ? await db
        .select({
          id: sourceRecords.id,
          subject: sourceRecords.subject,
          source: sourceRecords.source,
          receivedAt: sourceRecords.receivedAt,
          externalId: sourceRecords.externalId,
        })
        .from(sourceRecords)
        .where(inArray(sourceRecords.id, sourceIds))
    : [];
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const reviewById = new Map(
    reviews.map((r) => {
      const src = r.sourceRecordId
        ? sourceById.get(r.sourceRecordId)
        : undefined;
      return [
        r.id,
        {
          ...r,
          sourceMail: src
            ? {
                subject: src.subject,
                source: src.source,
                receivedAt: src.receivedAt,
                externalId: src.externalId,
              }
            : null,
        },
      ] as const;
    }),
  );

  return rows.map((r) => ({
    ...r,
    review:
      r.objectType === "review_item" && r.objectId
        ? reviewById.get(r.objectId) || null
        : null,
  }));
}

async function readTaskRows(db: AppDb, status: string | undefined, includeClosed: boolean | undefined) {
  const rows = status
    ? await db.select().from(tasks).where(eq(tasks.status, status))
    : includeClosed
      ? await db.select().from(tasks)
      : await db.select().from(tasks).where(eq(tasks.status, "open"));
  return attachReviewPreviews(db, rows);
}

type TaskRows = Awaited<ReturnType<typeof readTaskRows>>;
/**
 * v2.17.1：读出来的待办（带核实预览）按写入计数缓存；排序每次现做，因为「已过期 / 快到期」
 * 排在前面要看当前时间。885 条：查库 + 传行约 40–50 ms，排序约 1 ms。
 */
const taskRowCache = new WeakMap<object, Map<string, { epoch: number; value: Promise<TaskRows> }>>();

export async function listTasks(
  db: AppDb,
  filters?: { status?: string; includeClosed?: boolean },
) {
  const status = filters?.status;
  const epoch = writeEpoch(db);
  if (epoch === null) return sortTasks(await readTaskRows(db, status, filters?.includeClosed));
  const key = `${status ?? ""}|${filters?.includeClosed ? 1 : 0}`;
  let map = taskRowCache.get(db);
  if (!map) taskRowCache.set(db, (map = new Map()));
  let hit = map.get(key);
  if (!hit || hit.epoch !== epoch) {
    const entry = { epoch, value: readTaskRows(db, status, filters?.includeClosed) };
    map.set(key, entry);
    entry.value.then(
      () => {
        // 读的时候有人写过：这份不算最新，不留
        if (writeEpoch(db) !== epoch && map!.get(key) === entry) map!.delete(key);
      },
      () => {
        if (map!.get(key) === entry) map!.delete(key);
      },
    );
    hit = entry;
  }
  return sortTasks([...(await hit.value)]);
}

export async function createTask(db: AppDb, input: CreateTaskInput) {
  const title = input.title.trim();
  if (!title) {
    return { ok: false as const, message: "title 必填" };
  }
  // 待办没有外键：对着已经合掉的单记，会挂在一张找不到的单上
  if (input.objectType === "order" && UUID.test(input.objectId ?? "")) {
    return db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      const gone = (await lockOrder(tx, input.objectId!)) ? null : await orderGone(tx, input.objectId!);
      return gone?.conflict ? { ok: false as const, message: gone.message } : insertTask(tx, title, input);
    });
  }
  return insertTask(db, title, input);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function insertTask(db: AppDb, title: string, input: CreateTaskInput) {
  const type = (input.type || "manual").trim() || "manual";
  const [row] = await db
    .insert(tasks)
    .values({
      type,
      title,
      objectType: input.objectType,
      objectId: input.objectId,
      sourceRecordId: input.sourceRecordId,
      kind: input.kind,
      dueAt: input.dueAt ? new Date(input.dueAt) : undefined,
      status: "open",
      source: input.source || "manual",
    })
    .returning();

  await db.insert(auditLogs).values({
    actor: input.actor || currentActor(),
    action: "task.create",
    objectType: "task",
    objectId: row!.id,
    summary: `创建待办：${title}`,
    diff: { input },
  });

  return { ok: true as const, task: row };
}

export async function completeTask(
  db: AppDb,
  id: string,
  opts?: { actor?: string },
) {
  const [existing] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!existing) return { ok: false as const, message: "待办不存在" };
  if (existing.status !== "open") {
    return { ok: true as const, task: existing, already: true as const };
  }
  const [row] = await db
    .update(tasks)
    .set({ status: "done", completedAt: new Date() })
    .where(eq(tasks.id, id))
    .returning();

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "task.complete",
    objectType: "task",
    objectId: id,
    summary: `完成待办：${existing.title}`,
  });

  return { ok: true as const, task: row };
}

export async function ignoreTask(
  db: AppDb,
  id: string,
  opts?: { actor?: string },
) {
  const [existing] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!existing) return { ok: false as const, message: "待办不存在" };
  if (existing.status !== "open") {
    return { ok: true as const, task: existing, already: true as const };
  }
  const [row] = await db
    .update(tasks)
    .set({ status: "ignored", completedAt: new Date() })
    .where(and(eq(tasks.id, id), ne(tasks.status, "ignored")))
    .returning();

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "task.ignore",
    objectType: "task",
    objectId: id,
    summary: `忽略待办：${existing.title}`,
  });

  return { ok: true as const, task: row ?? existing };
}

/**
 * 新建待办时填的「关联单号」（v2.10.0）：找包裹（主单号或任一段单号，不分大小写、
 * 忽略空格）。找不到 null。
 */
export async function findPackageByTracking(db: AppDb, trackingNo: string): Promise<string | null> {
  const key = trackingNo.replace(/\s+/g, "").toUpperCase();
  if (!key) return null;
  const [p] = await db
    .select({ id: packages.id })
    .from(packages)
    .where(sql`upper(replace(${packages.trackingNo}, ' ', '')) = ${key}`)
    .limit(1);
  if (p) return p.id;
  const [l] = await db
    .select({ id: packageLegs.packageId })
    .from(packageLegs)
    .where(sql`upper(replace(${packageLegs.trackingNo}, ' ', '')) = ${key}`)
    .limit(1);
  return l?.id ?? null;
}

/** 已完成的待办取消勾选 = 恢复成待完成（v2.10.0）。忽略的不能恢复。 */
export async function reopenTask(db: AppDb, id: string, opts?: { actor?: string }) {
  const [existing] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!existing) return { ok: false as const, status: 404, message: "待办不存在" };
  if (existing.status === "open") return { ok: true as const, task: existing, already: true as const };
  if (existing.status !== "done") return { ok: false as const, status: 409, message: "忽略的待办不能恢复" };
  const [row] = await db
    .update(tasks)
    .set({ status: "open", completedAt: null })
    .where(eq(tasks.id, id))
    .returning();
  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "task.reopen",
    objectType: "task",
    objectId: id,
    summary: `恢复待办：${existing.title}`,
  });
  return { ok: true as const, task: row };
}

/** 改成工作待办 / 货物待办。 */
export async function setTaskKind(db: AppDb, id: string, kind: "work" | "goods", opts?: { actor?: string }) {
  const [row] = await db.update(tasks).set({ kind }).where(eq(tasks.id, id)).returning();
  if (!row) return { ok: false as const, message: "待办不存在" };
  await db.insert(auditLogs).values({ actor: opts?.actor || currentActor(), action: "task.set_kind", objectType: "task", objectId: id, summary: `待办改成${kind === "work" ? "工作" : "货物"}：${row.title}`, diff: { kind } });
  return { ok: true as const, task: row };
}

export async function updateTaskDue(
  db: AppDb,
  id: string,
  dueAt: string | null,
  opts?: { actor?: string },
) {
  const [existing] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!existing) return { ok: false as const, message: "待办不存在" };
  const [row] = await db
    .update(tasks)
    .set({ dueAt: dueAt ? new Date(dueAt) : null })
    .where(eq(tasks.id, id))
    .returning();

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "task.set_due",
    objectType: "task",
    objectId: id,
    summary: `设置截止：${dueAt || "清空"}`,
    diff: { dueAt },
  });

  return { ok: true as const, task: row };
}
