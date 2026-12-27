/**
 * 看板里「在哪一页」（v3.4.0）。每去一处就是浏览器历史里的一条，所以浏览器的后退、
 * 鼠标侧键、手机返回手势和顶栏的箭头走的是同一条路。这里只有算法，不碰 window。
 */
import { isBoardViewId, type BoardViewId } from "./boardNav.ts";

export type Spot = { view: BoardViewId; detailId: string | null };
/** idx = 这次打开看板以来的第几处；prev = 从哪里来的（刷新页面后还在） */
export type Place = Spot & { idx: number; prev: Spot | null };

export const sameSpot = (a: Spot, b: Spot) => a.view === b.view && a.detailId === b.detailId;
export const nextPlace = (cur: Place, to: Spot): Place => ({ ...to, idx: cur.idx + 1, prev: { view: cur.view, detailId: cur.detailId } });

/** 滚动位置按「页面」或「哪一单的详情」分开记。 */
export const spotKey = (s: Spot) => (s.detailId ? `d:${s.detailId}` : `v:${s.view}`);

const spot = (v: unknown): Spot | null => {
  const o = v as { view?: unknown; detailId?: unknown } | null;
  if (!o || typeof o !== "object" || !isBoardViewId(o.view as string)) return null;
  return { view: o.view as BoardViewId, detailId: typeof o.detailId === "string" && o.detailId ? o.detailId : null };
};

/** history.state 里存的那一处；不是看板写的（手改地址、别的版本）返回 null。 */
export function readPlace(state: unknown): Place | null {
  const raw = (state as { board?: { idx?: unknown; prev?: unknown } } | null)?.board;
  const s = spot(raw);
  const idx = Number(raw?.idx);
  return s && Number.isInteger(idx) && idx >= 0 ? { ...s, idx, prev: spot(raw?.prev) } : null;
}

/** 留在后台的页面：key 变了 = 重新打开。 */
export type KeptPage = { id: BoardViewId | "detail"; detailId: string | null; day: string; key: number };

/** 这一单的编号换了（第一次填运单号）：还是同一页，key 不动，不重新打开。 */
export const renameKept = (list: KeptPage[], from: string, to: string): KeptPage[] =>
  list.map((p) => (p.id === "detail" && p.detailId === from ? { ...p, detailId: to } : p));

/** 最多留几页；再多就把最久没看的拆掉，免得越用越占内存。 */
export const KEEP_PAGES = 6;

/**
 * 去一处以后，哪些页面还留着（最近看的排最后，主界面总留着）。隔天的不留：页面里的「今天」会过时。
 * 详情只留最近一单。fresh = 带着目标去，重新打开。
 */
export function keepPages(list: KeptPage[], to: Spot, day: string, fresh = false, max = KEEP_PAGES): KeptPage[] {
  const id: KeptPage["id"] = to.detailId ? "detail" : to.view;
  const old = list.find((p) => p.id === id && p.day === day && p.detailId === to.detailId);
  if (old && !fresh && list.at(-1) === old && list.every((p) => p.day === day)) return list;
  const key = old && !fresh ? old.key : 1 + Math.max(0, ...list.map((p) => p.key));
  const next = [...list.filter((p) => p.id !== id && p.day === day), { id, detailId: to.detailId, day, key }];
  // 主界面是每天的落脚点，逛得再多也留着
  while (next.length > max) next.splice(next[0].id === "home" ? 1 : 0, 1);
  return next;
}
