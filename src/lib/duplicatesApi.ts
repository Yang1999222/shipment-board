/** v3.7 重复的订单：列出来、合并、「不是重复的」。 */
import { ORDER_SOURCE_LABEL, type DuplicateGroup, type DuplicateOrder, type MergeOrdersBody, type MergeOrdersResult } from "../../shared/contracts/duplicates.ts";
import { platformKey } from "../../shared/domain/names.ts";
import { boardFetch } from "./boardFetch.ts";
import { TRADE_KEY } from "./stockApi.ts";

/** 以 TRADE_KEY 开头：合完，库存、资金、待整理的个数一起刷新 */
export const DUPLICATES_KEY = [...TRADE_KEY, "duplicates"] as const;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await boardFetch(path, { cache: "no-store", ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没成功（HTTP ${res.status}）`);
  return data;
}

export const fetchDuplicates = () => call<{ groups: DuplicateGroup[] }>("/api/orders/duplicates").then((r) => r.groups);
/** 看过了，不是重复的，以后不再列。 */
export const keepDuplicates = (orderIds: string[]) => call<{ changed: number }>("/api/orders/duplicates/keep", { orderIds });

/** 保留一张；别的不是合掉，就是分开留着（separateIds）。itemsFrom：商品和件数照哪张。 */
export type MergeChoice = { keepId: string; itemsFrom: string; separateIds: readonly string[] };
export type OrderRole = "keep" | "drop" | "separate";
export const ROLE_LABEL: Record<OrderRole, string> = { keep: "保留这张", drop: "合掉", separate: "分开留着" };

export const defaultChoice = (g: DuplicateGroup): MergeChoice => {
  const id = (g.orders.find((o) => o.recommended) ?? g.orders[0]!).id;
  return { keepId: id, itemsFrom: id, separateIds: g.orders.filter((o) => o.separate && o.id !== id).map((o) => o.id) };
};
export const roleOf = (c: MergeChoice, id: string): OrderRole => (id === c.keepId ? "keep" : c.separateIds.includes(id) ? "separate" : "drop");
export const dropsOf = (g: DuplicateGroup, c: MergeChoice): string[] => g.orders.map((o) => o.id).filter((id) => roleOf(c, id) === "drop");

/** 改一张怎么办。总有一张是保留的：换了保留哪张，原来那张接过这一张的位置；保留的那张不要了，换下一张来保留。 */
export function setRole(g: DuplicateGroup, c: MergeChoice, id: string, role: OrderRole): MergeChoice {
  const was = roleOf(c, id);
  if (was === role) return c;
  let { keepId } = c;
  const apart = new Set(c.separateIds);
  const put = (x: string, r: OrderRole) => (r === "separate" ? apart.add(x) : apart.delete(x));
  if (role === "keep") {
    put(keepId, was);
    keepId = id;
  } else {
    if (was === "keep") keepId = dropsOf(g, c)[0] ?? g.orders.find((o) => o.id !== id)!.id;
    put(id, role);
  }
  apart.delete(keepId);
  const itemsFrom = c.itemsFrom === c.keepId || apart.has(c.itemsFrom) ? keepId : c.itemsFrom;
  // 换成保留已取消的那张：商品和件数还照没取消的，不然合完整单就取消了
  const alive = (x: string) => !apart.has(x) && !/取消/.test(g.orders.find((o) => o.id === x)!.status);
  const from = role === "keep" && !alive(itemsFrom) ? ([c.itemsFrom, ...g.orders.map((o) => o.id)].find(alive) ?? itemsFrom) : itemsFrom;
  return { keepId, itemsFrom: from, separateIds: [...apart] };
}

export type MergeOutcome = { key: string; orderNo: string } & ({ ok: true; /** 没有 = 全部分开留着，只记成不是重复的 */ result?: MergeOrdersResult } | { ok: false; message: string });

/** 一组一组来，一组不行不耽误别的组。全部分开留着的，等于点了「不是重复的」。 */
export async function mergeOrders(picked: { group: DuplicateGroup; choice: MergeChoice }[], onStep?: (done: number) => void): Promise<MergeOutcome[]> {
  const out: MergeOutcome[] = [];
  for (const { group: g, choice } of picked) {
    const head = { key: g.key, orderNo: g.orderNo };
    const dropIds = dropsOf(g, choice);
    try {
      if (dropIds.length) {
        const body: MergeOrdersBody = { keepId: choice.keepId, dropIds, itemsFrom: choice.itemsFrom, separateIds: [...choice.separateIds] };
        out.push({ ...head, ok: true, result: await call<MergeOrdersResult>("/api/orders/merge", body) });
      } else {
        await keepDuplicates(g.orders.map((o) => o.id));
        out.push({ ...head, ok: true });
      }
    } catch (e) {
      out.push({ ...head, ok: false, message: (e as Error).message });
    }
    onStep?.(out.length);
  }
  return out;
}

/** 默认分开留着的那张，下面写一句为什么。 */
export function separateWhy(g: DuplicateGroup, o: DuplicateOrder): string {
  const best = g.orders.find((x) => x.recommended);
  if (!o.separate || !best) return "";
  const parcel = o.trackingNos.length && best.trackingNos.length && !o.trackingNos.some((n) => best.trackingNos.includes(n));
  return `商品和${parcel ? "运单号" : "金额"}都不一样，像是一个订单买了两样东西`;
}

const priceOf = (o: DuplicateOrder) => (o.amount == null ? "没填" : `${Number(o.amount).toLocaleString("zh-CN")} ${o.currency ?? ""}`.trim());

/** 商品照另一张、两张金额又不一样的：金额还是保留那张的，成本会按它算，先说清楚（v3.11.0）。 */
export function amountHint(g: DuplicateGroup, c: MergeChoice): string {
  const keep = g.orders.find((o) => o.id === c.keepId);
  const from = g.orders.find((o) => o.id === c.itemsFrom);
  if (!keep || !from || keep === from || keep.amount == null || from.amount == null || priceOf(keep) === priceOf(from)) return "";
  return `商品照第 ${g.orders.indexOf(from) + 1} 张，金额还是保留那张的 ${priceOf(keep)}（第 ${g.orders.indexOf(from) + 1} 张写的是 ${priceOf(from)}）。要用它的金额，就改成保留它，或者合完再改`;
}

export type DuplicateFact = { what: string; text: string; /** 和同组别的单不一样 */ differs: boolean };

/** 一张单上要对着看的几项；平台一样时不写。 */
export function factsOf(g: DuplicateGroup, o: DuplicateOrder): DuplicateFact[] {
  const rows: [string, (x: DuplicateOrder) => string][] = [
    ["来源", (x) => ORDER_SOURCE_LABEL[x.source]],
    ["状态", (x) => x.status],
    ["件数", (x) => `${x.quantity} 件`],
    ["价格", priceOf],
    ["包裹", (x) => (x.trackingNos.length ? x.trackingNos.join("、") : x.packages ? `${x.packages} 个，没单号` : "没有")],
  ];
  if (new Set(g.orders.map((x) => x.name)).size > 1) rows.splice(1, 0, ["商品", (x) => x.name || "没填"]);
  if (new Set(g.orders.map((x) => platformKey(x.platform))).size > 1) rows.splice(1, 0, ["平台", (x) => x.platform || "没填"]);
  return rows.map(([what, text]) => ({ what, text: text(o), differs: what !== "来源" && g.orders.some((x) => text(x) !== text(o)) }));
}

/** 做完说一句：几组合好了，几组分开留着，几组没成。 */
export function mergeSummary(list: readonly MergeOutcome[]): string {
  const merged = list.filter((x) => x.ok && x.result).length;
  const apart = list.filter((x) => x.ok && !x.result).length;
  const bad = list.length - merged - apart;
  return [merged ? `已合并 ${merged} 组重复的订单` : "", apart ? `${apart} 组分开留着` : "", bad ? `${bad} 组没合并` : ""].filter(Boolean).join("，");
}
