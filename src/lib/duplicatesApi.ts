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

/** into：每张单合进哪张，留着的是 null；itemsFrom：留着的那张 → 商品和件数照哪张，没写就照它自己。 */
export type MergeChoice = { into: Readonly<Record<string, string | null>>; itemsFrom: Readonly<Record<string, string>> };
export const defaultChoice = (g: DuplicateGroup): MergeChoice => ({ into: Object.fromEntries(g.orders.map((o) => [o.id, o.into])), itemsFrom: {} });

/** 改一张的去向：合进哪张，哪张就得留着；原来合进它的跟着它走。 */
export function chooseInto(c: MergeChoice, id: string, target: string | null): MergeChoice {
  const into: Record<string, string | null> = { ...c.into, [id]: target };
  if (target) {
    into[target] = null;
    for (const [k, v] of Object.entries(into)) if (v === id) into[k] = target;
  }
  return { ...c, into };
}

/** 照现在选的要合几次：每张留着的、有单合进来的，算一次。 */
export function mergesOf(g: DuplicateGroup, c: MergeChoice): MergeOrdersBody[] {
  return g.orders.flatMap((o) => {
    if (c.into[o.id]) return [];
    const dropIds = g.orders.filter((x) => c.into[x.id] === o.id).map((x) => x.id);
    if (!dropIds.length) return [];
    const from = c.itemsFrom[o.id];
    return [{ keepId: o.id, dropIds, itemsFrom: from && dropIds.includes(from) ? from : o.id }];
  });
}
export type MergeOutcome = { key: string; orderNo: string } & ({ ok: true; result: MergeOrdersResult } | { ok: false; message: string });

/** 一组一组合，一组不行不耽误别的组。 */
export async function mergeOrders(picked: { group: DuplicateGroup; choice: MergeChoice }[], onStep?: (done: number) => void): Promise<MergeOutcome[]> {
  const out: MergeOutcome[] = [];
  for (const [i, { group: g, choice }] of picked.entries()) {
    const head = { key: g.key, orderNo: g.orderNo };
    for (const body of mergesOf(g, choice)) {
      try {
        out.push({ ...head, ok: true, result: await call<MergeOrdersResult>("/api/orders/merge", body) });
      } catch (e) {
        out.push({ ...head, ok: false, message: (e as Error).message });
      }
    }
    onStep?.(i + 1);
  }
  return out;
}

export type DuplicateFact = { what: string; text: string; /** 和同组别的单不一样 */ differs: boolean };

/** 一张单上要对着看的几项；平台一样时不写。 */
export function factsOf(g: DuplicateGroup, o: DuplicateOrder): DuplicateFact[] {
  const rows: [string, (x: DuplicateOrder) => string][] = [
    ["来源", (x) => ORDER_SOURCE_LABEL[x.source]],
    ["状态", (x) => x.status],
    ["件数", (x) => `${x.quantity} 件`],
    ["价格", (x) => (x.amount == null ? "没填" : `${Number(x.amount).toLocaleString("zh-CN")} ${x.currency ?? ""}`.trim())],
    ["包裹", (x) => (x.trackingNos.length ? x.trackingNos.join("、") : x.packages ? `${x.packages} 个，没单号` : "没有")],
  ];
  if (new Set(g.orders.map((x) => x.name)).size > 1) rows.splice(1, 0, ["商品", (x) => x.name || "没填"]);
  if (new Set(g.orders.map((x) => platformKey(x.platform))).size > 1) rows.splice(1, 0, ["平台", (x) => x.platform || "没填"]);
  return rows.map(([what, text]) => ({ what, text: text(o), differs: what !== "来源" && g.orders.some((x) => text(x) !== text(o)) }));
}

/** 合完说一句：几组合好了，几组没合。 */
export function mergeSummary(list: readonly MergeOutcome[]): string {
  const failed = new Set(list.flatMap((x) => (x.ok ? [] : [x.key])));
  const ok = new Set(list.flatMap((x) => (failed.has(x.key) ? [] : [x.key]))).size;
  const bad = failed.size;
  return [ok ? `已合并 ${ok} 组重复的订单` : "", bad ? `${bad} 组没合并` : ""].filter(Boolean).join("，");
}
