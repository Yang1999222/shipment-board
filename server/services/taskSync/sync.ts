/**
 * 待办对接：把飞书、Notion、Google Tasks 里没完成的待办拉进看板（算「工作」待办），两边的改动互相同步。
 *
 * task_externals 记着上次两边一致时的样子，和它比才知道是谁改的：
 * - 完成 / 恢复：谁改了就同步给另一边。
 * - 截止：外面改了听外面的；只有看板改了才写出去。
 * - 标题：以外面为准（看板里不能改标题）。
 * - 看板上点「忽略」：只在看板收起，不动外面。
 * - 外面删了、不再分给我了：看板上收起，再出现时恢复。
 * - 看板里自己建的待办不往外发。
 *
 * 恢复过旧备份的（数据库里的序号比设置文件里的小）：那份里「看板改了还没写出去」的早就过时了，
 * 第一次同步整轮以外面为准，不往外写。换了电脑、设置文件没了也一样。
 * 旧版导出的台账没有 task_externals：导入后按原文链接认回来，不重复拉。
 *
 * 先读外面，再写看板（一个事务），最后写外面；每写成一条就记一条，断了下次接着做，不会重复。
 * 列待办那一步出错就整轮不动，免得把「读不到」当成「删掉了」。
 */
import { and, count, eq, inArray, isNull, ne } from "drizzle-orm";
import { TASK_PROVIDER_LABEL, TASK_PROVIDERS, type TaskProvider, type TaskProviderStatus, type TaskSyncResult } from "../../../shared/contracts/taskSync.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, taskExternals, taskLinks, tasks } from "../../db/schema.ts";
import { onWrite } from "../../db/writeEpoch.ts";
import { googleClient, readGoogleFile } from "../google/googleStore.ts";
import { isWriteFrozen } from "../writeFreeze.ts";
import { feishuConnector } from "./feishu.ts";
import { googleTasksConnector, hasGoogleTasksAccess } from "./googleTasks.ts";
import { notionConnector } from "./notion.ts";
import { noteSync, readTaskSync, updateTaskSync } from "./store.ts";
import { fromBoardDue, TaskSyncError, toBoardDue, type RemoteTask, type TaskConnector } from "./types.ts";

/** 一家最多管这么多条没完成的；一轮最多单独查、写这么多条。 */
const MAX_OPEN = 500;
const MAX_CALLS = 100;

type Task = typeof tasks.$inferSelect;
type Link = typeof taskExternals.$inferSelect;
type Pair = { task: Task; link: Link };

const connectorOf = (p: TaskProvider): TaskConnector => (p === "feishu" ? feishuConnector : p === "notion" ? notionConnector() : googleTasksConnector);

const isConnected = (p: TaskProvider) => {
  const f = readTaskSync();
  if (p === "feishu") return Boolean(f.feishu.app && f.feishu.tokens && !f.feishu.expired);
  if (p === "notion") return Boolean(f.notion.token && f.notion.databaseId);
  return hasGoogleTasksAccess();
};
const isActive = (p: TaskProvider) => readTaskSync()[p].enabled && isConnected(p);

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const doneOnBoard = (t: Task) => t.status === "done";
/** 看板这边和上次一致时不一样的地方。忽略的不往外写。 */
function boardChange({ task, link }: Pair) {
  if (task.status === "ignored") return { done: false, due: false };
  return { done: doneOnBoard(task) !== link.done, due: !sameTime(task.dueAt, link.boardDueAt) };
}

const readPairs = (db: AppDb, provider: TaskProvider): Promise<Pair[]> =>
  db.select({ task: tasks, link: taskExternals }).from(taskExternals).innerJoin(tasks, eq(tasks.id, taskExternals.taskId)).where(eq(taskExternals.provider, provider));

const running = new Map<TaskProvider, Promise<TaskSyncResult>>();

/** 同步一家。正在同步时等同一次的结果。 */
export function syncTasks(db: AppDb, provider: TaskProvider): Promise<TaskSyncResult> {
  let p = running.get(provider);
  if (!p) {
    p = run(db, provider).finally(() => running.delete(provider));
    running.set(provider, p);
  }
  return p;
}

async function run(db: AppDb, provider: TaskProvider): Promise<TaskSyncResult> {
  const result: TaskSyncResult = { ok: false, added: 0, pulled: 0, pushed: 0, pending: 0 };
  const label = TASK_PROVIDER_LABEL[provider];
  let mark = 0;
  let changed = false;
  /** 有变动才记，没变动不写库。先写库再写文件：断在中间时库里的大，不会被当成恢复过。 */
  const saveMark = async () => {
    if (!changed) return;
    changed = false;
    mark++;
    await db.update(taskExternals).set({ mark }).where(eq(taskExternals.provider, provider));
    updateTaskSync((f) => {
      f[provider].mark = mark;
    });
  };
  try {
    const c = connectorOf(provider);
    const { tasks: open, more } = await c.listOpen(MAX_OPEN);
    const pairs = await readPairs(db, provider);
    const seen = new Map(open.map((t) => [t.id, t]));
    const inDb = Math.max(0, ...pairs.map((p) => p.link.mark));
    const inFile = readTaskSync()[provider].mark;
    const restored = pairs.length > 0 && (inFile === null || inDb < inFile);
    mark = Math.max(inDb, inFile ?? 0);

    // 上次还没完成、这次不在「没完成」里的：单独看一眼，是完成了还是没了
    const lost = new Set<string>();
    let calls = 0;
    for (const { task, link } of pairs) {
      if (seen.has(link.externalId) || link.gone) continue;
      if (link.done && !boardChange({ task, link }).done) continue;
      if (calls >= MAX_CALLS) {
        result.pending++;
        continue;
      }
      calls++;
      const t = await c.get({ id: link.externalId, container: link.container });
      if (t) seen.set(t.id, t);
      else lost.add(link.externalId);
    }

    const applied = await applyToBoard(db, provider, pairs, seen, lost, restored);
    result.added = applied.added;
    result.pulled = applied.pulled;
    // 恢复过、又没看完的：先不记，下次还按恢复过的来
    changed = restored ? result.pending === 0 : applied.any;

    // 再写外面：重新读一遍，这中间看板上可能又改了
    let problem: string | null = null;
    for (const pair of restored ? [] : await readPairs(db, provider)) {
      const { task, link } = pair;
      const change = boardChange(pair);
      if (link.gone || !seen.has(link.externalId) || (!change.done && !change.due)) continue;
      if (calls >= MAX_CALLS) {
        result.pending++;
        continue;
      }
      calls++;
      const save = (set: Partial<Link>) => {
        changed = true;
        return db.update(taskExternals).set(set).where(eq(taskExternals.taskId, task.id));
      };
      try {
        if (change.done) {
          await c.setDone({ id: link.externalId, container: link.container }, doneOnBoard(task));
          await save({ done: doneOnBoard(task) });
        }
        if (change.due) {
          const kept = await c.setDue({ id: link.externalId, container: link.container }, fromBoardDue(task.dueAt));
          await save({ boardDueAt: task.dueAt, ...(kept === undefined ? {} : { remoteDue: kept }) });
        }
        result.pushed++;
      } catch (err) {
        if (!(err instanceof TaskSyncError) || err.stop) throw err;
        // 这一条写不进去（没有编辑权限之类），别的照样写，下次再试
        problem = `「${task.title.slice(0, 40)}」没写回去：${err.message}`;
        result.pending++;
      }
    }

    await saveMark();
    if (result.added || result.pulled || result.pushed) {
      await db.insert(auditLogs).values({
        actor: "system",
        action: "task.sync",
        objectType: "task",
        summary: `待办对接 · ${label}：新增 ${result.added}，更新 ${result.pulled}，写回 ${result.pushed}${restored ? "（恢复过备份，这次以外面为准）" : ""}`,
        diff: { provider, ...result },
      });
    }
    result.ok = !problem;
    const note = problem ?? (more ? `没完成的超过 ${MAX_OPEN} 条，只拉了前 ${MAX_OPEN} 条` : null);
    if (note) result.message = note;
    noteSync(provider, problem);
  } catch (err) {
    if (!(err instanceof TaskSyncError)) console.error(`[待办对接] ${label}同步出错`, err);
    result.message = err instanceof TaskSyncError ? err.message : `${label}同步出错，详情在日志里`;
    noteSync(provider, result.message);
    await saveMark().catch((e) => console.error(`[待办对接] ${label}的同步序号没记上`, e));
  }
  return result;
}

/** 按外面的样子改看板。只改真的变了的，没变化就不写库。 */
async function applyToBoard(db: AppDb, provider: TaskProvider, pairs: Pair[], seen: Map<string, RemoteTask>, lost: Set<string>, restored: boolean) {
  const known = new Map(pairs.map((p) => [p.link.externalId, p]));
  const fresh = [...seen.values()].filter((t) => !known.has(t.id) && !t.done);
  const updates: { pair: Pair; task: Partial<Task>; link: Partial<Link> }[] = [];
  for (const pair of pairs) {
    const { task, link } = pair;
    const remote = seen.get(link.externalId);
    const t: Partial<Task> = {};
    const l: Partial<Link> = {};
    if (!remote) {
      if (!lost.has(link.externalId)) continue;
      l.gone = true;
      if (task.status === "open") Object.assign(t, { status: "ignored", completedAt: new Date() });
    } else {
      // 恢复过旧备份：看板上没写出去的改动不算数
      const stale = restored ? boardChange(pair) : { done: false, due: false };
      if (link.gone) {
        l.gone = false;
        if (task.status === "ignored" && !remote.done) Object.assign(t, { status: "open", completedAt: null });
      }
      if (remote.done !== link.done || stale.done) {
        l.done = remote.done;
        if (remote.done && task.status === "open") Object.assign(t, { status: "done", completedAt: new Date() });
        if (!remote.done && task.status === "done") Object.assign(t, { status: "open", completedAt: null });
      }
      if (remote.due !== link.remoteDue || stale.due) {
        l.remoteDue = remote.due;
        l.boardDueAt = toBoardDue(remote.due);
        if (!sameTime(task.dueAt, l.boardDueAt)) t.dueAt = l.boardDueAt;
      }
      if (remote.title !== task.title) t.title = remote.title;
    }
    if (Object.keys(t).length || Object.keys(l).length) updates.push({ pair, task: t, link: l });
  }
  if (!fresh.length && !updates.length) return { added: 0, pulled: 0, any: false };

  const orphans = fresh.length ? await orphansByUrl(db, provider) : new Map<string, Task>();
  let adopted = 0;
  await db.transaction(async (tx) => {
    for (const { pair, task, link } of updates) {
      if (Object.keys(task).length) await tx.update(tasks).set(task).where(eq(tasks.id, pair.task.id));
      if (Object.keys(link).length) await tx.update(taskExternals).set(link).where(eq(taskExternals.taskId, pair.task.id));
    }
    for (const r of fresh) {
      const dueAt = toBoardDue(r.due);
      const old = r.url ? orphans.get(r.url) : undefined;
      if (old) {
        orphans.delete(r.url!);
        adopted++;
        // 看板上点过「忽略」的照旧收着
        const open = old.status === "ignored" ? {} : { status: "open" as const, completedAt: null };
        await tx.update(tasks).set({ title: r.title, dueAt, ...open }).where(eq(tasks.id, old.id));
        await tx.insert(taskExternals).values({ taskId: old.id, provider, externalId: r.id, container: r.container, remoteDue: r.due, boardDueAt: dueAt });
        continue;
      }
      const [row] = await tx.insert(tasks).values({ type: "manual", title: r.title, dueAt, source: provider, kind: "work" }).returning({ id: tasks.id });
      await tx.insert(taskExternals).values({ taskId: row!.id, provider, externalId: r.id, container: r.container, remoteDue: r.due, boardDueAt: dueAt });
      if (r.url) await tx.insert(taskLinks).values({ taskId: row!.id, url: r.url, title: `在${TASK_PROVIDER_LABEL[provider]}里打开` });
    }
  });
  return { added: fresh.length - adopted, pulled: updates.filter((u) => Object.keys(u.task).length).length + adopted, any: true };
}

/** 这一家拉来的、但对应关系丢了的待办，按原文链接找。 */
async function orphansByUrl(db: AppDb, provider: TaskProvider): Promise<Map<string, Task>> {
  const rows = await db
    .select({ task: tasks, url: taskLinks.url })
    .from(tasks)
    .innerJoin(taskLinks, eq(taskLinks.taskId, tasks.id))
    .leftJoin(taskExternals, eq(taskExternals.taskId, tasks.id))
    .where(and(eq(tasks.source, provider), isNull(taskExternals.taskId)));
  return new Map(rows.map((r) => [r.url, r.task]));
}

/** 断开后把拉来的待办移走（外面的不动）。返回移走几条。 */
export async function removePulledTasks(db: AppDb, provider: TaskProvider): Promise<number> {
  const ids = (await db.select({ id: taskExternals.taskId }).from(taskExternals).where(eq(taskExternals.provider, provider))).map((r) => r.id);
  if (ids.length) await db.delete(tasks).where(inArray(tasks.id, ids));
  return ids.length;
}

export async function providerStatuses(db: AppDb): Promise<TaskProviderStatus[]> {
  const f = readTaskSync();
  const google = readGoogleFile();
  const counts = await db.select({ provider: taskExternals.provider, n: count() }).from(taskExternals).innerJoin(tasks, eq(tasks.id, taskExternals.taskId)).where(eq(tasks.status, "open")).groupBy(taskExternals.provider);
  const open = new Map(counts.map((c) => [c.provider, c.n]));
  return TASK_PROVIDERS.map((provider) => ({
    provider,
    configured: provider === "feishu" ? Boolean(f.feishu.app) : provider === "notion" ? Boolean(f.notion.token) : Boolean(googleClient()),
    connected: isConnected(provider),
    expired: provider === "feishu" ? f.feishu.expired : provider === "google_tasks" && google.expired,
    enabled: f[provider].enabled,
    detail: provider === "notion" ? f.notion.databaseName : provider === "google_tasks" ? (google.account?.email ?? null) : null,
    lastSyncAt: f[provider].lastSyncAt,
    lastError: f[provider].lastError,
    syncing: running.has(provider),
    openTasks: open.get(provider) ?? 0,
  }));
}

/** 看板上改过、还没写出去的有哪几家。 */
export async function providersToPush(db: AppDb): Promise<TaskProvider[]> {
  const rows = await db.select({ task: tasks, link: taskExternals }).from(taskExternals).innerJoin(tasks, eq(tasks.id, taskExternals.taskId)).where(and(eq(taskExternals.gone, false), ne(tasks.status, "ignored")));
  const need = new Set(rows.filter((r) => Object.values(boardChange(r)).some(Boolean)).map((r) => r.link.provider));
  return TASK_PROVIDERS.filter((p) => need.has(p));
}

const AFTER_WRITE_MS = 10_000;

/** 连上且开着的：每 TASK_SYNC_MINUTES（默认 10）分钟一次；看板上勾完成、改截止后 10 秒写出去。 */
export function startTaskSyncScheduler(db: AppDb): { stop(): void } {
  const minutes = Number(process.env.TASK_SYNC_MINUTES ?? 10);
  if (!Number.isFinite(minutes) || minutes <= 0) return { stop() {} };
  const sync = async (list: readonly TaskProvider[]) => {
    if (isWriteFrozen()) return;
    for (const p of list) if (isActive(p)) await syncTasks(db, p);
  };
  const quiet = (p: Promise<unknown>) => void p.catch((err) => console.error("[待办对接] 自动同步出错", err));
  const every = setInterval(() => quiet(sync(TASK_PROVIDERS)), minutes * 60_000);
  every.unref?.();
  let soon: NodeJS.Timeout | null = null;
  const stopWrites = onWrite(db, () => {
    soon ??= setTimeout(() => {
      soon = null;
      // 刚写失败的不马上重试，等下一轮定时的
      if (TASK_PROVIDERS.some(isActive)) quiet(providersToPush(db).then((list) => sync(list.filter((p) => !readTaskSync()[p].lastError))));
    }, AFTER_WRITE_MS);
    soon.unref?.();
  });
  return {
    stop() {
      stopWrites();
      clearInterval(every);
      if (soon) clearTimeout(soon);
    },
  };
}
