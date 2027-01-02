/**
 * v2.25.0 全局搜索：顶栏搜索框边打字边出结果，分三组——运单、订单 / 清单、日历事项。
 * 只在已经读到页面里的数据里找（不再请求服务端），每次按键是几次 includes。
 *
 * 排序（运单）：单号完全一样 > 单号开头 / 结尾 > 商品名开头 > 商品名包含 > 其他字段包含
 * > 拼音 / 首字母对上（v2.30.0，商品名、平台、承运商、备注）> 几个词分开都对上（v2.36.0）
 * > 打错字也算相近（v2.36.0，只在前面几档不够一屏时才找，标「相近」）；同档里最近有物流的在前。
 * 全角 / 半角、大小写不分（v2.36.0）。
 */
import type { Shipment } from "../types.ts";
import type { CalIndex, CalItem } from "./calendarItems.ts";
import { allWordsMatch, normNumber, normText, queryWords, typoBudget, typoMatches, typoNumberMatches } from "./fuzzyMatch.ts";
import { tagText } from "./shipmentTags.ts";
import { pinyinMatches } from "./pinyinMatch.ts";
import { dayInYear } from "./shanghaiTime.ts";

export const SHOW_SHIPMENTS = 6;
export const SHOW_ORDERS = 3;
export const SHOW_CALENDAR = 4;
/** 「第 i / n 条匹配」最多数到这么多 */
export const MAX_MATCHES = 50;
/** 日历只看今天前后这些天 */
const CAL_BACK_DAYS = 30;
const CAL_AHEAD_DAYS = 90;

/** rank 7 = 打错字也算的「相近」结果（v2.36.0） */
export const RANK_TYPO = 7;
export type ShipmentHit = { kind: "shipment"; key: string; pageId: string; shipment: Shipment; rank: number };
export type OrderHit = { kind: "order"; key: string; orderNo: string; title: string; packages: number; platform: string; typo?: boolean };
export type CalendarHit = { kind: "calendar"; key: string; day: string; item: CalItem };
export type SearchHit = ShipmentHit | OrderHit | CalendarHit;

export type SearchResult = {
  query: string;
  shipments: ShipmentHit[];
  /** 全部匹配的运单（按排序，最多 MAX_MATCHES），给运单详情的「第 i / n 条」用 */
  matchIds: string[];
  shipmentTotal: number;
  orders: OrderHit[];
  calendar: CalendarHit[];
};

export const EMPTY_RESULT: SearchResult = { query: "", shipments: [], matchIds: [], shipmentTotal: 0, orders: [], calendar: [] };

const norm = normText;
const keyOf = (s: Shipment) => s.pageId || s.id;

function rankShipment(s: Shipment, q: string, multi: boolean): number {
  const no = normNumber(s.trackingNo);
  const qn = normNumber(q);
  if (no && no === qn) return 0;
  if (no && qn.length >= 3 && (no.startsWith(qn) || no.endsWith(qn))) return 1;
  const name = norm(s.name);
  if (name.startsWith(q)) return 2;
  if (name.includes(q) || norm(s.item).includes(q)) return 3;
  const rest = [s.orderId, s.carrier, s.platform, s.remark, s.note, s.latest, tagText(s)].map(norm);
  if (no.includes(qn) || rest.some((x) => x.includes(q))) return 4;
  if (pinyinMatches([s.name, s.item, s.platform, s.carrier, s.remark, tagText(s)], q)) return 5;
  if (multi && allWordsMatch([s.name, s.item, s.trackingNo, s.orderId, s.carrier, s.platform, s.remark, s.note, s.latest, tagText(s)], q)) return 6;
  return -1;
}

function typoShipment(s: Shipment, q: string): boolean {
  return typoNumberMatches([s.trackingNo, s.orderId], q) || typoMatches([s.name, s.item, s.platform, s.carrier, s.remark, tagText(s)], q);
}

const eventMs = (s: Shipment) => {
  const t = Date.parse(s.eventAt || "");
  return Number.isFinite(t) ? t : 0;
};

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function globalSearch(query: string, shipments: Shipment[], calendar?: CalIndex | null): SearchResult {
  const q = normText(query).trim();
  if (!q) return EMPTY_RESULT;

  const multi = queryWords(q).length > 0;
  const ranked: ShipmentHit[] = [];
  const missed: Shipment[] = [];
  for (const s of shipments) {
    const rank = rankShipment(s, q, multi);
    if (rank >= 0) ranked.push({ kind: "shipment", key: `s:${keyOf(s)}`, pageId: keyOf(s), shipment: s, rank });
    else missed.push(s);
  }
  // 容错：对上的不够一屏才找「差一点」的
  const typoOk = typoBudget(q) > 0;
  if (typoOk && ranked.length < SHOW_SHIPMENTS) {
    for (const s of missed) {
      if (typoShipment(s, q)) ranked.push({ kind: "shipment", key: `s:${keyOf(s)}`, pageId: keyOf(s), shipment: s, rank: RANK_TYPO });
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || eventMs(b.shipment) - eventMs(a.shipment));

  // 订单：订单号 / 平台 / 商品名里找到的；一个订单多个包裹只算一条
  const orders = new Map<string, OrderHit>();
  for (const s of shipments) {
    const no = (s.orderId || "").trim();
    if (!no) continue;
    const prev = orders.get(no);
    if (prev) {
      prev.packages++;
      continue;
    }
    if (
      norm(no).includes(q) ||
      (normNumber(q).length >= 4 && normNumber(no).includes(normNumber(q))) ||
      norm(s.name).includes(q) ||
      norm(s.platform).includes(q) ||
      pinyinMatches([s.name, s.platform], q) ||
      (multi && allWordsMatch([no, s.name, s.item, s.platform], q))
    ) {
      orders.set(no, { kind: "order", key: `o:${no}`, orderNo: no, title: s.name || s.item, packages: 1, platform: s.platform });
    }
  }
  if (typoOk && !orders.size) {
    const seenNo = new Set<string>();
    for (const s of shipments) {
      const no = (s.orderId || "").trim();
      if (!no || seenNo.has(no)) continue;
      seenNo.add(no);
      if (typoNumberMatches([no], q) || typoMatches([s.name], q)) {
        orders.set(no, { kind: "order", key: `o:${no}`, orderNo: no, title: s.name || s.item, packages: 1, platform: s.platform, typo: true });
      }
    }
  }
  // 包裹数要把没匹配上的同单包裹也算上
  const orderHits = [...orders.values()];
  for (const o of orderHits) o.packages = shipments.filter((s) => (s.orderId || "").trim() === o.orderNo).length;
  orderHits.sort((a, b) => Number(!norm(a.orderNo).includes(q)) - Number(!norm(b.orderNo).includes(q)));

  const cal: CalendarHit[] = [];
  if (calendar) {
    const from = addDays(calendar.today, -CAL_BACK_DAYS);
    const to = addDays(calendar.today, CAL_AHEAD_DAYS);
    const seen = new Set<string>();
    for (const [day, items] of calendar.byDay) {
      if (day < from || day > to) continue;
      for (const it of items) {
        if (seen.has(it.key)) continue;
        if (
          [it.title, it.refName, it.refNo].some((x) => norm(x).includes(q)) ||
          pinyinMatches([it.title, it.refName], q) ||
          (multi && allWordsMatch([it.title, it.refName, it.refNo], q))
        ) {
          seen.add(it.key);
          cal.push({ kind: "calendar", key: `c:${it.key}`, day, item: it });
        }
      }
    }
    // 今天和以后的在前（越近越前），过去的放后面
    const today = calendar.today;
    cal.sort((a, b) => {
      const fa = a.day >= today ? 0 : 1;
      const fb = b.day >= today ? 0 : 1;
      if (fa !== fb) return fa - fb;
      return fa === 0 ? a.day.localeCompare(b.day) : b.day.localeCompare(a.day);
    });
  }

  return {
    query: query.trim(),
    shipments: ranked.slice(0, SHOW_SHIPMENTS),
    matchIds: ranked.slice(0, MAX_MATCHES).map((h) => h.pageId),
    shipmentTotal: ranked.length,
    orders: orderHits.slice(0, SHOW_ORDERS),
    calendar: cal.slice(0, SHOW_CALENDAR),
  };
}

/** 下拉里能用 ↑↓ 走到的顺序。 */
export function flatHits(r: SearchResult): SearchHit[] {
  return [...r.shipments, ...r.orders, ...r.calendar];
}

/**
 * 把文字切成「普通 / 命中」几段，用来加粗命中的部分（不分大小写、全角半角，全部出现处）。
 * v2.36.0 搜索词有几个词时，每个词都加粗。
 */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const q = normText(query).trim();
  if (!text || !q) return [{ text, hit: false }];
  const words = queryWords(q);
  const needles = words.length ? words : [q];
  // NFKC 可能改变长度（少见的合字）：长度变了就按原文小写找，不做全角换算
  const folded = normText(text);
  const lower = folded.length === text.length ? folded : text.toLowerCase();
  const hit = new Array<boolean>(text.length).fill(false);
  for (const w of needles) {
    let i = 0;
    for (;;) {
      const j = lower.indexOf(w, i);
      if (j < 0) break;
      for (let k = j; k < j + w.length; k++) hit[k] = true;
      i = j + w.length;
    }
  }
  const out: { text: string; hit: boolean }[] = [];
  let start = 0;
  for (let k = 1; k <= text.length; k++) {
    if (k === text.length || hit[k] !== hit[start]) {
      out.push({ text: text.slice(start, k), hit: hit[start]! });
      start = k;
    }
  }
  return out.length ? out : [{ text, hit: false }];
}

/** 「第 i / n 条」用：当前运单在匹配里的位置和前后两条。 */
export function matchNav(ids: string[], current: string): { index: number; total: number; prev: string | null; next: string | null } {
  const i = ids.indexOf(current);
  return {
    index: i,
    total: ids.length,
    prev: i > 0 ? ids[i - 1]! : null,
    next: i >= 0 && i < ids.length - 1 ? ids[i + 1]! : null,
  };
}

/** 「12-14」这种短日期，不是今年的带上年份 */
export const shortDay = (day: string) => dayInYear(day);

// ---- 运单详情「来自搜索」：搜索框和返回条之间传话 ----
export const SEARCH_OPEN_EVENT = "board-search-open";
export type SearchOpenDetail = { query: string; activeKey?: string };

/** 让顶栏搜索框重新打开（带着原来的关键词，选中刚才那一条）。 */
export function requestSearchOpen(detail: SearchOpenDetail) {
  window.dispatchEvent(new CustomEvent<SearchOpenDetail>(SEARCH_OPEN_EVENT, { detail }));
}
