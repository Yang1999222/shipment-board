/**
 * v2.25.1「新增订单」草稿：没提交的内容（粘贴的文字、识别出的候选和改过的字段、手动填的各项）
 * 存在 sessionStorage，切到别的页面再回来、刷新页面都还在；提交成功 / 点「清空」后删掉，
 * 关掉这个浏览器标签页也就没了。每个放表单的地方（录入与运维、清单）各存一份。
 */
import { MAX_PARCELS } from "../../shared/domain/parcels.ts";
import { EMPTY_ITEM, itemTyped, MAX_NEW_ITEMS, parcelTyped, type ItemDraft, type ParcelDraft } from "./newParcelForm.ts";
import type { PasteCandidate } from "./pasteParse.ts";

export type AddOrderDraft = {
  mode: "paste" | "manual";
  paste: string;
  candidates: PasteCandidate[];
  warnings: string[];
  selectedIdx: number;
  sourceId?: string;
  trackingNo: string;
  itemNote: string;
  carrier: string;
  platform: string;
  orderNo: string;
  remark: string;
  manualAmount: string;
  manualCurrency: string;
  /** v2.48.0 数量（默认 "1"）和下单日期（YYYY-MM-DD，默认今天；清空 = 不填） */
  manualQty: string;
  manualDate: string;
  /** v3.11.0 第 1 样物品每件多少钱（加过别的物品、别的包裹才有这一格）；第 1 个包裹里第 2 样起的物品；第 2 个起的包裹 */
  manualPrice: string;
  /** v3.13.0 第 1 个包裹另外付的运费 */
  manualFee: string;
  manualFeeCurrency: string;
  moreItems: ItemDraft[];
  parcels: ParcelDraft[];
};

/** 本地时区的今天，YYYY-MM-DD（给日期框做默认值）。 */
export function todayDay(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const PREFIX = "wuliu-add-order-draft-v1:";

export function emptyDraft(mode: AddOrderDraft["mode"]): AddOrderDraft {
  return {
    mode,
    paste: "",
    candidates: [],
    warnings: [],
    selectedIdx: 0,
    trackingNo: "",
    itemNote: "",
    carrier: "",
    platform: "",
    orderNo: "",
    remark: "",
    manualAmount: "",
    manualCurrency: "",
    manualQty: "1",
    manualDate: todayDay(),
    manualPrice: "",
    manualFee: "",
    manualFeeCurrency: "",
    moreItems: [],
    parcels: [],
  };
}

/** 有没有值得留下的内容（只切了「粘贴 / 手动」不算）。 */
export function draftHasContent(d: AddOrderDraft | null | undefined): boolean {
  if (!d) return false;
  return (
    Boolean(d.paste.trim()) ||
    d.candidates.length > 0 ||
    d.parcels.some(parcelTyped) ||
    d.moreItems.some(itemTyped) ||
    [d.trackingNo, d.itemNote, d.carrier, d.platform, d.orderNo, d.remark, d.manualAmount, d.manualPrice, d.manualFee].some((v) => Boolean(v.trim()))
  );
}

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadDraft(key: string): AddOrderDraft | null {
  const s = store();
  if (!s) return null;
  try {
    const raw = s.getItem(PREFIX + key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<AddOrderDraft>;
    if (d.mode !== "paste" && d.mode !== "manual") return null;
    const base = emptyDraft(d.mode);
    const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
    const objects = <T extends object>(v: unknown, max: number) => (Array.isArray(v) ? (v as Partial<T>[]) : []).filter((x) => x && typeof x === "object").slice(0, max);
    const item = (it: Partial<ItemDraft>): ItemDraft => ({ itemNote: str(it.itemNote, ""), qty: str(it.qty, EMPTY_ITEM.qty), price: str(it.price, "") });
    const more = (v: unknown) => objects<ItemDraft>(v, MAX_NEW_ITEMS - 1).map(item);
    const candidates = Array.isArray(d.candidates) ? d.candidates.filter((c) => c && typeof c === "object" && typeof c.id === "string") : [];
    const draft: AddOrderDraft = {
      mode: d.mode,
      paste: str(d.paste, ""),
      candidates,
      warnings: Array.isArray(d.warnings) ? d.warnings.filter((w) => typeof w === "string") : [],
      selectedIdx: Number.isInteger(d.selectedIdx) && d.selectedIdx! >= 0 && d.selectedIdx! < candidates.length ? d.selectedIdx! : 0,
      sourceId: typeof d.sourceId === "string" ? d.sourceId : undefined,
      trackingNo: str(d.trackingNo, base.trackingNo),
      itemNote: str(d.itemNote, base.itemNote),
      carrier: str(d.carrier, base.carrier),
      platform: str(d.platform, base.platform),
      orderNo: str(d.orderNo, base.orderNo),
      remark: str(d.remark, base.remark),
      manualAmount: str(d.manualAmount, base.manualAmount),
      manualCurrency: str(d.manualCurrency, base.manualCurrency),
      manualQty: str(d.manualQty, base.manualQty),
      manualDate: str(d.manualDate, base.manualDate),
      manualPrice: str(d.manualPrice, ""),
      manualFee: str(d.manualFee, ""),
      manualFeeCurrency: str(d.manualFeeCurrency, ""),
      moreItems: more(d.moreItems),
      parcels: objects<ParcelDraft>(d.parcels, MAX_PARCELS - 1).map((p) => ({ trackingNo: str(p.trackingNo, ""), carrier: str(p.carrier, ""), ...item(p), more: more(p.more), fee: str(p.fee, ""), feeCurrency: str(p.feeCurrency, "") })),
    };
    return draftHasContent(draft) ? draft : null;
  } catch {
    return null;
  }
}

/** 有内容就存，没内容就删。 */
export function saveDraft(key: string, d: AddOrderDraft) {
  const s = store();
  if (!s) return;
  try {
    if (draftHasContent(d)) s.setItem(PREFIX + key, JSON.stringify(d));
    else s.removeItem(PREFIX + key);
  } catch {
    /* 存不下（隐私模式 / 满了）就算了，表单照常能用 */
  }
}

export function clearDraft(key: string) {
  try {
    store()?.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

export const hasDraft = (key: string) => loadDraft(key) !== null;
