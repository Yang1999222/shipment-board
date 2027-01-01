/**
 * 日历页的事项（v2.3.0，设计稿「日历 · 月视图 / 列表视图」）。
 *
 * 数据都来自页面已经加载的东西，不另调接口：
 * - 预计到达 / 签收：包裹或订单的预计送达日；每票最新一条物流事件记在事件当天。
 * - 需跟进：物流动态检测里的停更 / 无轨迹 / 缺单号，记在今天。
 * - 待办：未完成的待办记在截止日；已过截止日的挪到今天并标「逾期」；没截止日的记在创建日。
 * - 核实：待核实的项记在进队列那天。
 * - 费用：订单金额记在下单日。
 *
 * 算法：一遍扫描把所有事项按「上海日期」装进 Map<日期, 事项[]>，每天内部排好序。
 * 月历每格、列表每组都是直接查表，换月 / 切筛选不再扫全部数据。
 */
import type { Shipment } from "../types.ts";
import type { ApiOrder } from "./ordersApi.ts";
import type { ApiTask } from "./tasksApi.ts";
import type { ApiReviewItem } from "./reviewApi.ts";
import { trackWatchKindLabel, trackWatchReportFor } from "./trackWatchBoard.ts";
import { isShipmentDone } from "./shipmentDone.ts";
import { buildReviewCard } from "./reviewCard.ts";
import { orderTitle, trimAmount } from "./orderPick.ts";

export type CalKind = "eta" | "follow" | "task" | "review" | "fee";

export const CAL_KINDS: { kind: CalKind; label: string }[] = [
  { kind: "eta", label: "预计到达 / 签收" },
  { kind: "follow", label: "需跟进" },
  { kind: "task", label: "待办" },
  { kind: "review", label: "核实" },
  { kind: "fee", label: "费用" },
];

/** Order inside one day: what needs action first. */
const KIND_RANK: Record<CalKind, number> = { follow: 0, task: 1, review: 2, eta: 3, fee: 4 };

export type CalItem = {
  key: string;
  kind: CalKind;
  /** YYYY-MM-DD (Asia/Shanghai) */
  day: string;
  /** "全天" / "10:30" / "预计全天" */
  time: string;
  /** Chip in the list's 类型 column: 预计送达 / 物流 / 停更 / 待办 / 逾期 / 核实 / 费用 */
  tag: string;
  /** Row text (list view, day panel) */
  title: string;
  /** Short text for a month cell */
  cell: string;
  /** Linked shipment shown next to the item */
  refName?: string;
  refNo?: string;
  pageId?: string;
  taskId?: string;
  reviewId?: string;
  orderId?: string;
  /** dashed chip: a forecast, not a fact */
  forecast?: boolean;
  /** minutes since midnight, for ordering inside a day (all-day = -1) */
  minute: number;
};

export type CalIndex = {
  byDay: Map<string, CalItem[]>;
  today: string;
};

const SHANGHAI_MS = 8 * 60 * 60 * 1000;

/** ms → "YYYY-MM-DDTHH:mm" in Asia/Shanghai (fixed UTC+8, no DST since 1991). */
function shanghaiStamp(ms: number): string {
  return new Date(ms + SHANGHAI_MS).toISOString().slice(0, 16);
}

export function shanghaiDayOf(ms: number): string {
  return shanghaiStamp(ms).slice(0, 10);
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function tail(no: string | null | undefined): string {
  const t = (no || "").trim();
  return t.length > 4 ? t.slice(-4) : t;
}

function clip(text: string, n: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function minuteOf(stamp: string): number {
  return Number(stamp.slice(11, 13)) * 60 + Number(stamp.slice(14, 16));
}

type CalInput = Parameters<typeof buildCalendarIndex>[0];
let lastIndex: { input: CalInput; index: CalIndex; at: number } | null = null;
/** 需跟进 (48 h without updates) moves with the clock: rebuild at least this often. */
const INDEX_TTL_MS = 10 * 60_000;

/**
 * buildCalendarIndex, remembered across visits (v2.6.1): the page's useMemo is
 * lost when you leave 日历, so every visit rebuilt ~18k items (5000 orders,
 * ~0.15 s on a slow PC). Same four arrays on the same day, within 10 minutes
 * → same index.
 */
export function calendarIndexFor(input: Omit<CalInput, "nowMs">): CalIndex {
  const nowMs = Date.now();
  const prev = lastIndex;
  if (
    prev &&
    prev.input.shipments === input.shipments &&
    prev.input.tasks === input.tasks &&
    prev.input.reviewItems === input.reviewItems &&
    prev.input.orders === input.orders &&
    prev.index.today === shanghaiDayOf(nowMs) &&
    nowMs - prev.at < INDEX_TTL_MS
  ) {
    return prev.index;
  }
  const index = buildCalendarIndex({ ...input, nowMs });
  lastIndex = { input, index, at: nowMs };
  return index;
}

export function buildCalendarIndex(input: {
  shipments: Shipment[];
  tasks: ApiTask[];
  reviewItems: ApiReviewItem[];
  orders: ApiOrder[];
  nowMs?: number;
}): CalIndex {
  const nowMs = input.nowMs ?? Date.now();
  const today = shanghaiDayOf(nowMs);
  const byDay = new Map<string, CalItem[]>();
  const put = (item: CalItem) => {
    const list = byDay.get(item.day);
    if (list) list.push(item);
    else byDay.set(item.day, [item]);
  };

  // 预计到达 + 最新物流事件（每票一次）
  for (const s of input.shipments) {
    const id = s.pageId || s.id;
    const ref = { refName: s.item || s.name, refNo: s.trackingNo || s.orderId, pageId: id };
    const eta = /^\d{4}-\d{2}-\d{2}/.test(s.eta || "") ? s.eta.slice(0, 10) : "";
    if (eta && !isShipmentDone(s)) {
      const name = s.etaAt === "warehouse" ? "预计到仓" : "预计送达";
      put({
        key: `eta:${id}`,
        kind: "eta",
        day: eta,
        time: "预计全天",
        tag: name,
        // 天数每天都变，写进来会让 Google 日历天天重发，只写过没过
        title: `${eta < today ? `${name.replace("预计", "原定")}，这天过了还没到` : name}${s.status ? ` · 现在：${s.status}` : ""}`,
        cell: `${eta < today ? name.replace("预计", "原定") : name} · ${tail(ref.refNo) || clip(ref.refName, 6)}`,
        forecast: true,
        minute: -1,
        ...ref,
      });
    }
    const at = parseMs(s.eventAt);
    const latest = (s.latest || "").trim();
    if (at !== null && latest && latest !== "—") {
      const stamp = shanghaiStamp(at);
      put({
        key: `ev:${id}`,
        kind: "eta",
        day: stamp.slice(0, 10),
        time: stamp.slice(11, 16),
        tag: isShipmentDone(s) && /签收|妥投|delivered/i.test(latest + s.status) ? "已签收" : "物流",
        title: clip(latest, 80),
        cell: `${clip(latest, 8)} · ${tail(ref.refNo) || clip(ref.refName, 4)}`,
        minute: minuteOf(stamp),
        ...ref,
      });
    }
  }

  // 需跟进：物流动态检测的结果，记在今天
  for (const w of trackWatchReportFor(input.shipments, nowMs).items) {
    const label = trackWatchKindLabel(w.kind);
    put({
      key: `follow:${w.pageId}`,
      kind: "follow",
      day: today,
      time: "全天",
      tag: label,
      title: clip(w.reason || label, 80),
      cell: `${label} · ${tail(w.trackingNo) || clip(w.name, 6)}`,
      refName: w.name,
      refNo: w.trackingNo,
      pageId: w.pageId,
      minute: -1,
    });
  }

  // 待办
  for (const t of input.tasks) {
    if (t.status !== "open") continue;
    const due = parseMs(t.dueAt);
    const created = parseMs(t.createdAt);
    let day: string;
    let time = "全天";
    let tag = "待办";
    let minute = -1;
    if (due !== null) {
      const stamp = shanghaiStamp(due);
      day = stamp.slice(0, 10);
      if (stamp.slice(11, 16) !== "00:00") {
        time = stamp.slice(11, 16);
        minute = minuteOf(stamp);
      }
      if (day < today) {
        const late = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
        tag = "逾期";
        time = `逾期 ${late} 天`;
        day = today;
        minute = -1;
      }
    } else if (created !== null) {
      day = shanghaiDayOf(created);
    } else {
      continue;
    }
    put({
      key: `task:${t.id}`,
      kind: "task",
      day,
      time,
      tag,
      title: clip(t.title, 80),
      cell: clip(t.title, 12),
      taskId: t.id,
      minute,
    });
  }

  // 核实
  for (const r of input.reviewItems) {
    if (r.status !== "open") continue;
    const at = parseMs(r.createdAt);
    if (at === null) continue;
    const card = buildReviewCard(r, { nowMs });
    const stamp = shanghaiStamp(at);
    put({
      key: `review:${r.id}`,
      kind: "review",
      day: stamp.slice(0, 10),
      time: stamp.slice(11, 16),
      tag: "核实",
      title: clip(card.title || "待核实", 80),
      cell: `${clip(card.product || card.title || "待核实", 6)}${card.trackingNo ? ` · ${tail(card.trackingNo)}` : ""}`,
      refName: card.product || undefined,
      refNo: card.trackingNo || card.orderNo || undefined,
      reviewId: r.id,
      minute: minuteOf(stamp),
    });
  }

  // 费用：订单金额记在下单日，没有下单日期的记在录入那天
  for (const o of input.orders) {
    if (o.amount == null || o.amount === "" || /取消/.test(o.status || "")) continue;
    const at = parseMs(o.orderedAt || o.createdAt);
    if (at === null) continue;
    const cur = (o.currency || "").toUpperCase();
    const amount = `${cur ? `${cur} ` : ""}${trimAmount(o.amount)}`;
    const cny = o.amountCny && o.amountCny.rateSource !== "same" ? ` · ≈ ¥${o.amountCny.cny}` : "";
    const name = orderTitle(o);
    put({
      key: `fee:${o.id}`,
      kind: "fee",
      day: shanghaiDayOf(at),
      time: "全天",
      tag: "费用",
      title: `${clip(name, 40)} · ${amount}${cny}${o.orderedAt ? "" : " · 录入那天"}`,
      cell: `${amount} · ${tail(o.orderNo) || clip(name, 4)}`,
      refName: name,
      refNo: o.orderNo || undefined,
      orderId: o.id,
      minute: -1,
    });
  }

  for (const list of byDay.values()) {
    list.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.minute - b.minute || (a.key < b.key ? -1 : 1));
  }
  return { byDay, today };
}

export function itemsOn(index: CalIndex, day: string, kinds: ReadonlySet<CalKind>): CalItem[] {
  const list = index.byDay.get(day);
  if (!list) return [];
  return kinds.size === CAL_KINDS.length ? list : list.filter((i) => kinds.has(i.kind));
}

// ── month grid ─────────────────────────────────────────────────────────────

export type CalCell = { day: string; date: number; inMonth: boolean; weekend: boolean };

/** "2026-12" → weeks (Monday first) covering the whole month: 4–6 rows of 7. */
export function monthGrid(month: string): CalCell[][] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = Date.UTC(y, m - 1, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const weeks: CalCell[][] = [];
  for (let i = 0; i < total; i++) {
    const d = new Date(first + (i - lead) * 86_400_000);
    const day = d.toISOString().slice(0, 10);
    const cell = { day, date: d.getUTCDate(), inMonth: day.slice(0, 7) === month, weekend: i % 7 >= 5 };
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1]!.push(cell);
  }
  return weeks;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** 列表里「收起已过去的」只用在本月：翻到以前的月份就是来看过去的，整月直接列出来。 */
export const foldsPast = (month: string, today: string): boolean => month === today.slice(0, 7);

/** Days of `month` that have items, ascending. */
export function daysInMonthWithItems(index: CalIndex, month: string): string[] {
  const out: string[] = [];
  const [y, m] = month.split("-").map(Number) as [number, number];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= n; d++) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    if (index.byDay.has(day)) out.push(day);
  }
  return out;
}

/** Item counts per kind for one month (the filter chips). */
export function monthCounts(index: CalIndex, month: string): Record<CalKind, number> {
  const counts: Record<CalKind, number> = { eta: 0, follow: 0, task: 0, review: 0, fee: 0 };
  for (const day of daysInMonthWithItems(index, month)) {
    for (const item of index.byDay.get(day)!) counts[item.kind] += 1;
  }
  return counts;
}

// ── week view (v2.61.0) ────────────────────────────────────────────────────

/** "2026-12-08" + n days → "YYYY-MM-DD" */
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** 这一天所在那周的周一（和月视图一样周一开头）。 */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = 周日
  return shiftDay(day, -((dow + 6) % 7));
}

/** 周一开始的 7 天。 */
export function weekDays(start: string): CalCell[] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = shiftDay(start, i);
    return { day, date: Number(day.slice(8)), inMonth: true, weekend: i >= 5 };
  });
}

/** 一周各类事项的数量（筛选按钮上的数字）。 */
export function weekCounts(index: CalIndex, start: string): Record<CalKind, number> {
  const counts: Record<CalKind, number> = { eta: 0, follow: 0, task: 0, review: 0, fee: 0 };
  for (const c of weekDays(start)) for (const item of index.byDay.get(c.day) || []) counts[item.kind] += 1;
  return counts;
}

/** "12 月 14 日 – 20 日"；跨月 "11 月 30 日 – 12 月 6 日"；不是今年的前面加年份。 */
export function weekLabel(start: string, today: string): string {
  const end = shiftDay(start, 6);
  const md = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
  const tail = end.slice(0, 7) === start.slice(0, 7) ? `${Number(end.slice(8))} 日` : md(end);
  const year = start.slice(0, 4) !== today.slice(0, 4) || end.slice(0, 4) !== today.slice(0, 4) ? `${start.slice(0, 4)} 年 ` : "";
  return `${year}${md(start)} – ${end.slice(0, 4) !== start.slice(0, 4) ? `${end.slice(0, 4)} 年 ` : ""}${tail}`;
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];

/** "2026-12-08" → "12 月 8 日 周二" */
export function dayHeading(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 周${WEEKDAY[d.getUTCDay()]}`;
}
