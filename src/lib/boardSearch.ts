import type { Shipment } from "../types.ts";
import { allWordsMatch, normNumber, normText, queryWords, typoBudget, typoMatches, typoNumberMatches } from "./fuzzyMatch.ts";
import { pinyinMatches } from "./pinyinMatch.ts";
import { tagText } from "./shipmentTags.ts";

/**
 * Lower-cased search text per shipment. Shipment objects are rebuilt only when
 * the order list changes, so a WeakMap keeps one string per object and each
 * keystroke is a plain `includes` instead of re-joining ten fields.
 */
const haystacks = new WeakMap<Shipment, string>();

function haystackOf(shipment: Shipment): string {
  let h = haystacks.get(shipment);
  if (h === undefined) {
    h = [
      shipment.name,
      shipment.item,
      shipment.platform,
      shipment.orderId,
      shipment.trackingNo,
      shipment.carrier,
      shipment.status,
      shipment.note,
      shipment.remark,
      shipment.latest,
      shipment.amount,
      // v2.37.0 标签名
      tagText(shipment),
    ]
      .filter(Boolean)
      .map((v) => normText(v))
      .join("\n");
    haystacks.set(shipment, h);
  }
  return h;
}

/** Case-insensitive substring match across board-visible fields. */
export function shipmentMatchesQuery(
  shipment: Shipment,
  query: string,
): boolean {
  const q = normText(query).trim();
  if (!q) return true;
  return haystackOf(shipment).includes(q);
}

export function filterShipmentsByQuery(
  shipments: Shipment[],
  query: string,
): Shipment[] {
  const q = normText(query).trim();
  if (!q) return shipments;
  return shipments.filter((s) => haystackOf(s).includes(q));
}

// ---- v2.26.0 清单搜索：单号完全一致直接打开 ----
const normNo = normNumber;

/** 运单号和搜索词完全一样（不分大小写，忽略空格和横线）的运单；搜索词太短不算。 */
export function exactTrackingMatches(shipments: Shipment[], query: string): Shipment[] {
  const q = normNo(query);
  if (q.length < 6) return [];
  return shipments.filter((s) => normNo(s.trackingNo) === q);
}

/** 单号完全一致的排到最前面，其余顺序不变。 */
export function exactFirst(list: Shipment[], query: string): Shipment[] {
  const q = normNo(query);
  if (q.length < 6) return list;
  const head: Shipment[] = [];
  const rest: Shipment[] = [];
  for (const s of list) (normNo(s.trackingNo) === q ? head : rest).push(s);
  return head.length ? [...head, ...rest] : list;
}

// ---- v2.29.0 清单搜索：搜单号时不混进「只是备注 / 物流文字里提到」的运单 ----

/**
 * 像单号的搜索词：去掉空格和横线后只有字母数字、至少一个数字、至少 4 位
 * （「7618」「ESEC MJ1013」「SF1234-5678」）。纯文字（「耳机」「上海」）不算。
 */
export function isNumberQuery(query: string): boolean {
  const q = normNo(query);
  return q.length >= 4 && /^[a-z0-9]+$/.test(q) && /\d/.test(q);
}

/** 运单自己的字段：运单号、订单号、商品名 / 商品（型号也常是字母数字）。 */
function ownFieldsOf(s: Shipment): string[] {
  return [s.trackingNo, s.orderId, s.name, s.item].map((v) => normNo(v));
}

/**
 * 按「是不是这票自己的单号」把搜索结果分两份：
 * - own：运单号、订单号或商品名里有这个号（忽略大小写、空格、横线）；
 * - mentions：只在备注、物流文字、状态等里面提到。
 * 搜索词不像单号时全部算 own（和原来一样按包含匹配）。
 *
 * v2.36.0 容错：几个词分开都对上的也算；一票都没对上时，再找打错字 / 单号差一两位的，
 * 放进 own 并把 typo 设为 true（页面上提示「下面是相近的」）。
 */
export function splitByOwnFields(shipments: Shipment[], query: string): { own: Shipment[]; mentions: Shipment[]; typo: boolean } {
  const raw = normText(query).trim();
  if (!raw) return { own: shipments, mentions: [], typo: false };
  const typoFallback = (): { own: Shipment[]; mentions: Shipment[]; typo: boolean } => {
    if (!typoBudget(query)) return { own: [], mentions: [], typo: false };
    const own = shipments.filter(
      (s) => typoNumberMatches([s.trackingNo, s.orderId], query) || typoMatches([s.name, s.item, s.platform, s.carrier, s.remark, tagText(s)], query),
    );
    return { own, mentions: [], typo: own.length > 0 };
  };
  if (!isNumberQuery(query)) {
    // v2.30.0 直接包含的在前，拼音 / 首字母对上的（商品名、平台、承运商、备注、状态）排在后面
    const direct: Shipment[] = [];
    const byPinyin: Shipment[] = [];
    const multi = queryWords(query).length > 0;
    for (const s of shipments) {
      if (haystackOf(s).includes(raw)) direct.push(s);
      else if (
        pinyinMatches([s.name, s.item, s.platform, s.carrier, s.remark, s.status, tagText(s)], query) ||
        (multi && allWordsMatch([s.name, s.item, s.platform, s.orderId, s.trackingNo, s.carrier, s.status, s.note, s.remark, s.latest, tagText(s)], query))
      )
        byPinyin.push(s);
    }
    if (!direct.length && !byPinyin.length) return typoFallback();
    return { own: byPinyin.length ? [...direct, ...byPinyin] : direct, mentions: [], typo: false };
  }
  const q = normNo(query);
  const own: Shipment[] = [];
  const mentions: Shipment[] = [];
  for (const s of shipments) {
    if (ownFieldsOf(s).some((f) => f.includes(q))) own.push(s);
    else {
      const h = haystackOf(s);
      if (h.includes(raw) || normNo(h).includes(q)) mentions.push(s);
    }
  }
  if (!own.length && !mentions.length) return typoFallback();
  return { own, mentions, typo: false };
}
