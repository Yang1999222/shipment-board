/**
 * 同步到 Google 日历（v2.7.0）。
 *
 * 事项和日历页完全一样：服务端用同一份订单 / 待办 / 核实数据，调同一个
 * buildCalendarIndex（src/lib/calendarItems.ts）。
 *
 * - 在用户的 Google 账号里新建一个「物流进度」日历，只往这个日历里写
 *   （授权范围 calendar.app.created：看不到、也改不了用户别的日历）。
 * - 每个事项对应一个日程，日程 id 由事项 key 算出来（同一事项永远是同一个 id，
 *   中途失败重来也不会重复）。只发变了的（对应表里记着上次发出内容的哈希）。
 * - 只同步「要做 / 要等」的事：预计送达、已签收、需跟进、待办、核实、费用；
 *   每个包裹的「最新物流」只在签收时同步（5000 单时这一类有 1500 条，写进个人日历太吵，
 *   也会碰到 Google 的写入频率限制）。
 * - 范围：今天前 7 天到后 60 天。事项没了（待办完成、包裹签收）或这类事项不再同步
 *   → 删掉日程；只是移出范围 → 保留在 Google 里，不再管它。
 * - 双向：只有「待办」可以在 Google 里改时间，改了就回写待办的截止时间；在 Google 里
 *   删掉的待办日程不再重建。其他事项以看板为准，在 Google 里改了下次同步会改回来。
 * - 一次最多写 MAX_WRITES 个，每个之间隔 GOOGLE_WRITE_GAP_MS（默认 150 ms，Google 对单个
 *   用户每秒的写入有上限）；Google 回「太快了」（403 rateLimitExceeded / 429）就停下，
 *   剩下的一分钟后接着写。
 */
import { createHash } from "node:crypto";
import type { AppDb } from "../../db/client.ts";
import { onWrite } from "../../db/writeEpoch.ts";
import { boardOrderListJson } from "../orders/listSnapshot.ts";
import { listTasks, MAIL_TASK, updateTaskDue } from "../tasks.ts";
import { listReviewItems } from "../reviewItems.ts";
import { listTaskLinks, type TaskLink } from "../taskLinks.ts";
import { apiOrderToShipments } from "../../../src/lib/serverOrders.ts";
import { withArrivalKind } from "../../../src/lib/arrivalKind.ts";
import { inboundDays } from "../inboundDay.ts";
import { listPackageRoutes } from "../packageRoute.ts";
import { withStaleWatch } from "../../../src/lib/staleWatch.ts";
import { buildCalendarIndex, type CalItem, type CalKind } from "../../../src/lib/calendarItems.ts";
import type { ApiOrder } from "../../../src/lib/ordersApi.ts";
import type { ApiTask } from "../../../src/lib/tasksApi.ts";
import type { ApiReviewItem } from "../../../src/lib/reviewApi.ts";
import { GoogleError, googleJson } from "./googleApi.ts";
import {
  readCalendarState,
  readGoogleFile,
  updateGoogleFile,
  writeCalendarState,
  type CalendarState,
} from "./googleStore.ts";

export const CALENDAR_NAME = "物流进度";
const PAST_DAYS = 7;
const AHEAD_DAYS = 60;
const MAX_WRITES = 250;
const DAY_MS = 86_400_000;

/** Google 日历自带的事件颜色编号。 */
const COLOR: Record<CalKind, string> = { eta: "2", follow: "6", task: "7", review: "3", fee: "8" };

export type SyncResult = {
  ok: boolean;
  created: number;
  updated: number;
  deleted: number;
  /** 双向：从 Google 改回看板的待办数 */
  pulled: number;
  /** 这次没写完、稍后继续的数量 */
  pending: number;
  message?: string;
};

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
/** Google 日程 id 只能用 a–v 和 0–9：十六进制正好在里面。 */
export const eventIdFor = (key: string) => `wl${sha1(`wuliu:${key}`)}`;

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/** 待办关联的文档（v2.8.0）：云端硬盘文件作日程附件，其他链接写进说明。 */
export type LinkLite = Pick<TaskLink, "url" | "fileId" | "title" | "mimeType">;

export function eventBodyFor(item: CalItem, links: LinkLite[] = []) {
  const allDay = item.minute < 0;
  const start = allDay ? { date: item.day } : { dateTime: `${item.day}T${item.time}:00+08:00`, timeZone: "Asia/Shanghai" };
  const end = allDay
    ? { date: nextDay(item.day) }
    : {
        dateTime: new Date(Date.parse(`${item.day}T${item.time}:00+08:00`) + 30 * 60_000).toISOString(),
        timeZone: "Asia/Shanghai",
      };
  const summary = item.title.startsWith(item.tag) ? item.title : `${item.tag} · ${item.title}`;
  const lines = [
    item.refName ? `商品：${item.refName}` : "",
    item.refNo ? `单号：${item.refNo}` : "",
    item.time && allDay && item.time !== "全天" ? item.time : "",
    ...links.filter((l) => !l.fileId).map((l) => `相关链接：${l.title} ${l.url}`),
    "",
    "来自「物流进度」看板，自动同步。",
  ].filter((l, i, a) => l || (i > 0 && a[i - 1]));
  return {
    summary: summary.slice(0, 200),
    description: lines.join("\n"),
    start,
    end,
    colorId: COLOR[item.kind],
    transparency: "transparent",
    status: "confirmed",
    reminders: item.kind === "task" ? { useDefault: true } : { useDefault: false },
    ...(links.some((l) => l.fileId)
      ? {
          attachments: links
            .filter((l) => l.fileId)
            .slice(0, 25)
            .map((l) => ({ fileUrl: l.url, title: l.title, ...(l.mimeType ? { mimeType: l.mimeType } : {}) })),
        }
      : {}),
    extendedProperties: {
      private: { wuliuKey: item.key, wuliuKind: item.kind, ...(item.taskId ? { wuliuTaskId: item.taskId } : {}) },
    },
  };
}

const startOf = (b: { start: { date?: string; dateTime?: string } }) =>
  b.start.date ?? (b.start.dateTime ? new Date(b.start.dateTime).toISOString() : "");

/** 看板里现在所有的日历事项（和日历页同一套算法）。 */
export async function boardCalendarItems(db: AppDb, nowMs = Date.now()): Promise<CalItem[]> {
  return (await boardCalendar(db, nowMs)).items;
}

async function boardCalendar(db: AppDb, nowMs: number): Promise<{ items: CalItem[]; links: Map<string, LinkLite[]> }> {
  const [ordersJson, taskRows, reviewRows] = await Promise.all([
    boardOrderListJson(db),
    // Google Tasks 拉来的，Google 日历自己会显示，不再写一份
    listTasks(db, { status: "open" }).then((rows) => rows.filter((t) => t.source !== "google_tasks" && t.source !== MAIL_TASK)),
    listReviewItems(db, { status: "open" }),
  ]);
  const orders = (JSON.parse(ordersJson) as { orders: ApiOrder[] }).orders;
  const tasks = JSON.parse(JSON.stringify(taskRows)) as ApiTask[];
  const reviewItems = JSON.parse(JSON.stringify(reviewRows)) as ApiReviewItem[];
  const shipments = withStaleWatch(withArrivalKind(orders.flatMap(apiOrderToShipments), { routes: await listPackageRoutes(db), warehoused: Object.fromEntries(await inboundDays(db)) }), nowMs);
  const index = buildCalendarIndex({ shipments, tasks, reviewItems, orders, nowMs });
  const links = new Map<string, LinkLite[]>();
  for (const l of await listTaskLinks(db, tasks.map((t) => t.id))) {
    const list = links.get(l.taskId);
    if (list) list.push(l);
    else links.set(l.taskId, [l]);
  }
  return { items: [...index.byDay.values()].flat(), links };
}

function inWindow(day: string, nowMs: number) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return t >= nowMs - PAST_DAYS * DAY_MS && t <= nowMs + AHEAD_DAYS * DAY_MS;
}

async function ensureCalendar(state: CalendarState): Promise<string> {
  const f = readGoogleFile();
  if (f.calendarId) {
    const { status } = await googleJson(`/calendar/v3/calendars/${encodeURIComponent(f.calendarId)}`);
    if (status === 200) {
      if (state.calendarId !== f.calendarId) {
        state.calendarId = f.calendarId;
        state.events = {};
      }
      return f.calendarId;
    }
    if (status !== 404 && status !== 410) throw new GoogleError(`读取「${CALENDAR_NAME}」日历失败（${status}）`, "http", status);
  }
  // 没有，或用户在 Google 里删掉了：新建一个。
  const { status, json } = await googleJson<{ id?: string }>("/calendar/v3/calendars", {
    method: "POST",
    body: { summary: CALENDAR_NAME, description: "物流进度看板自动同步的预计送达、需跟进、待办等事项。", timeZone: "Asia/Shanghai" },
  });
  if (status !== 200 || !json.id) throw new GoogleError(`在 Google 日历里新建「${CALENDAR_NAME}」失败（${status}）`, "http", status);
  updateGoogleFile((g) => {
    g.calendarId = json.id!;
  });
  state.calendarId = json.id;
  state.events = {};
  return json.id;
}

type GEvent = {
  id?: string;
  status?: string;
  start?: { date?: string; dateTime?: string };
  extendedProperties?: { private?: Record<string, string> };
};

/** 双向：Google 里改过时间 / 删掉的待办。 */
async function pullTaskChanges(db: AppDb, calendarId: string, state: CalendarState, since: string): Promise<number> {
  let pulled = 0;
  let pageToken: string | undefined;
  const updatedMin = new Date(Date.parse(since) - 60_000).toISOString();
  for (let page = 0; page < 20; page++) {
    const { status, json } = await googleJson<{ items?: GEvent[]; nextPageToken?: string }>(
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        query: {
          updatedMin,
          showDeleted: "true",
          maxResults: "250",
          privateExtendedProperty: "wuliuKind=task",
          ...(pageToken ? { pageToken } : {}),
        },
      },
    );
    if (status !== 200) throw new GoogleError(`读取 Google 日历里的改动失败（${status}）`, "http", status);
    for (const ev of json.items || []) {
      const p = ev.extendedProperties?.private || {};
      const rec = p.wuliuKey && Object.hasOwn(state.events, p.wuliuKey) ? state.events[p.wuliuKey] : undefined;
      if (!rec || !p.wuliuTaskId) continue;
      if (ev.status === "cancelled") {
        rec.userDeleted = true;
        continue;
      }
      const start =
        ev.start?.date ??
        (ev.start?.dateTime && Number.isFinite(Date.parse(ev.start.dateTime))
          ? new Date(ev.start.dateTime).toISOString()
          : "");
      if (!start || start === rec.start) continue;
      // 全天 → 当天 0 点（上海）；有时间 → 那个时间。
      const due = ev.start?.date ? `${ev.start.date}T00:00:00+08:00` : start;
      const dueMs = Date.parse(due);
      if (!Number.isFinite(dueMs)) continue;
      const r = await updateTaskDue(db, p.wuliuTaskId, new Date(dueMs).toISOString(), { actor: "Google 日历" });
      rec.start = start;
      if (r.ok) pulled += 1;
    }
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return pulled;
}

/** 「最新物流」只有签收才进日历。 */
export function syncable(item: CalItem) {
  return !(item.key.startsWith("ev:") && item.tag !== "已签收");
}

const writeGap = () => Math.max(0, Number(process.env.GOOGLE_WRITE_GAP_MS ?? 150) || 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RateLimited extends Error {}

function checkRate(status: number, json: unknown) {
  const reason = JSON.stringify(json);
  if (status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test(reason))) {
    throw new RateLimited("Google 说写得太快了");
  }
}

async function pushOne(calendarId: string, id: string, body: object, known: boolean) {
  const base = `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  const query = { supportsAttachments: "true" };
  if (known) {
    const r = await googleJson(`${base}/${id}`, { method: "PUT", body, query });
    checkRate(r.status, r.json);
    if (r.status === 200) return "updated" as const;
    if (r.status !== 404 && r.status !== 410) throw new GoogleError(`更新日程失败（${r.status}）`, "http", r.status);
  }
  const r = await googleJson(base, { method: "POST", body: { id, ...body }, query });
  checkRate(r.status, r.json);
  if (r.status === 200) return "created" as const;
  if (r.status === 409) {
    // 以前建过（或被删过，id 仍被占用）：改成现在的内容，顺便恢复。
    const u = await googleJson(`${base}/${id}`, { method: "PUT", body, query });
    checkRate(u.status, u.json);
    if (u.status === 200) return "updated" as const;
    throw new GoogleError(`更新日程失败（${u.status}）`, "http", u.status);
  }
  throw new GoogleError(`新建日程失败（${r.status}）`, "http", r.status);
}

let running: Promise<SyncResult> | null = null;

export function calendarSyncRunning() {
  return running !== null;
}

export function runCalendarSync(db: AppDb, opts: { nowMs?: number } = {}): Promise<SyncResult> {
  if (running) return running;
  running = doSync(db, opts.nowMs ?? Date.now()).finally(() => {
    running = null;
  });
  return running;
}

async function doSync(db: AppDb, nowMs: number): Promise<SyncResult> {
  const result: SyncResult = { ok: false, created: 0, updated: 0, deleted: 0, pulled: 0, pending: 0 };
  const f = readGoogleFile();
  const state = readCalendarState();
  try {
    if (!f.tokens) throw new GoogleError("还没连接 Google 账号", "not_connected");
    if (f.expired) throw new GoogleError("Google 授权已过期，同步已暂停", "expired");
    const calendarId = await ensureCalendar(state);

    if (f.calendar.direction === "two_way" && f.lastSyncAt) {
      result.pulled = await pullTaskChanges(db, calendarId, state, f.lastSyncAt);
    }

    const { items, links } = await boardCalendar(db, nowMs);
    const kinds = new Set(f.calendar.kinds);
    const existing = new Set(items.filter(syncable).map((i) => i.key));
    const wanted = items.filter((i) => kinds.has(i.kind) && syncable(i) && inWindow(i.day, nowMs));
    const wantedKeys = new Set(wanted.map((i) => i.key));
    let writes = 0;
    let limited = false;
    const pace = async () => {
      if (writes > 0 && writeGap()) await sleep(writeGap());
    };

    for (const item of wanted) {
      const rec = Object.hasOwn(state.events, item.key) ? state.events[item.key] : undefined;
      if (rec?.userDeleted && f.calendar.direction === "two_way") continue;
      const body = eventBodyFor(item, item.taskId ? links.get(item.taskId) : undefined);
      const hash = sha1(JSON.stringify(body));
      if (rec && rec.hash === hash) continue;
      if (writes >= MAX_WRITES || limited) {
        result.pending += 1;
        continue;
      }
      const id = rec?.id || eventIdFor(item.key);
      await pace();
      let done: "created" | "updated";
      try {
        done = await pushOne(calendarId, id, body, Boolean(rec));
      } catch (err) {
        if (!(err instanceof RateLimited)) throw err;
        limited = true;
        result.pending += 1;
        continue;
      }
      writes += 1;
      result[done] += 1;
      state.events[item.key] = { id, hash, start: startOf(body) };
    }

    for (const [key, rec] of Object.entries(state.events)) {
      if (wantedKeys.has(key)) continue;
      const kind = key.split(":")[0] as string;
      // 事项没了、不再同步这一类、或者不再属于要同步的（物流更新还没签收）→ 删；只是移出范围 → 不管。
      const gone = !existing.has(key) || !kinds.has(kindOfKey(kind));
      if (gone && !rec.userDeleted) {
        if (writes >= MAX_WRITES || limited) {
          result.pending += 1;
          continue;
        }
        await pace();
        const r = await googleJson(`/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${rec.id}`, {
          method: "DELETE",
        });
        if (r.status === 429 || (r.status === 403 && /rateLimit/.test(JSON.stringify(r.json)))) {
          limited = true;
          result.pending += 1;
          continue;
        }
        writes += 1;
        if (r.status !== 204 && r.status !== 200 && r.status !== 404 && r.status !== 410) {
          throw new GoogleError(`删除日程失败（${r.status}）`, "http", r.status);
        }
        result.deleted += 1;
      }
      // 删掉的、移出范围的，都不再管。
      delete state.events[key];
    }

    result.ok = true;
    updateGoogleFile((g) => {
      g.lastSyncAt = new Date(nowMs).toISOString();
      g.lastError = null;
    });
    return result;
  } catch (err) {
    result.message = err instanceof Error ? err.message : String(err);
    if (!(err instanceof GoogleError && (err.code === "not_connected"))) {
      updateGoogleFile((g) => {
        g.lastError = result.message!;
      });
    }
    return result;
  } finally {
    // 写过的都记下：中途失败下次也不会重复发。
    writeCalendarState(state);
  }
}

/** 事项 key 的前缀 → 类别（eta: / ev: 都是「预计到达 / 签收」）。 */
function kindOfKey(prefix: string): CalKind {
  switch (prefix) {
    case "eta":
    case "ev":
      return "eta";
    case "follow":
      return "follow";
    case "task":
      return "task";
    case "review":
      return "review";
    default:
      return "fee";
  }
}

// ── 自动同步 ──────────────────────────────────────────────────────────────

const AFTER_WRITE_MS = 60_000;
const BACKLOG_MS = 60_000;

/** 连上且开着时：每 GOOGLE_SYNC_MINUTES（默认 15）分钟一次，数据改动后一分钟一次。 */
export function startCalendarSyncScheduler(db: AppDb): { stop: () => void } {
  const minutes = Number(process.env.GOOGLE_SYNC_MINUTES ?? 15);
  if (!Number.isFinite(minutes) || minutes <= 0) return { stop() {} };
  let timer: NodeJS.Timeout | null = null;
  let dueAt = 0;
  const active = () => {
    const f = readGoogleFile();
    return Boolean(f.tokens && !f.expired && f.calendar.enabled);
  };
  /** Only ever moves the next run earlier: a stream of writes cannot postpone it forever. */
  const schedule = (ms: number, onlyEarlier = false) => {
    const at = Date.now() + ms;
    if (timer && onlyEarlier && dueAt <= at) return;
    if (timer) clearTimeout(timer);
    dueAt = at;
    timer = setTimeout(tick, ms);
    timer.unref?.();
  };
  const tick = async () => {
    timer = null;
    let next = minutes * 60_000;
    if (active()) {
      const r = await runCalendarSync(db).catch(() => null);
      if (r?.pending) next = BACKLOG_MS;
    }
    if (!timer) schedule(next);
  };
  schedule(minutes * 60_000);
  const stopWrites = onWrite(db, () => {
    if (active()) schedule(AFTER_WRITE_MS, true);
  });
  return {
    stop() {
      stopWrites();
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
