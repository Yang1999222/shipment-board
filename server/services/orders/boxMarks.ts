/**
 * 几个包裹都在等单号：怎么看出哪个是哪个。
 * 人在上面另外记的几样（费用、到货方式、转运商和仓库、入仓重量和日子）里，几个都一样的不写，只写分得清的。
 * 认单号时比的也是这几样（emptyParcel.ts）：记的不一样就不猜，请人自己填。
 */
import { costLabel } from "../../../shared/domain/costs.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { ROUTE_LABEL } from "../../../shared/domain/packageRoute.ts";
import { onlyApart, type ParcelMarks } from "../../../shared/domain/parcels.ts";
import type { AppDb } from "../../db/client.ts";
import { forwarderName, listPackageForwarding } from "../forwarding.ts";
import { shanghaiDay } from "../fxRates.ts";
import { listPackageRoutes } from "../packageRoute.ts";
import { waitingParcels } from "./emptyParcel.ts";
import { marksOn, type Marks } from "./parcelMarks.ts";

const num = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });

/** 数字和单位之间：不断行的空格 */
const GAP = "\u00a0";

/** 「转运费 30 CNY」「转运费 2 笔：30、50 CNY」 */
const feeLines = (fees: Marks["fees"]): string[] =>
  [...groupMap(fees, (f) => `${f.kind} ${f.currency}`).values()].map((list) => `${costLabel(list[0]!.kind, "package")} ${list.length > 1 ? `${list.length} 笔：` : ""}${list.map((f) => num(f.amount)).join("、")}${GAP}${list[0]!.currency}`);

const dayText = (at: Date) => {
  const [, month, day] = shanghaiDay(at).split("-");
  return `${Number(month)} 月 ${Number(day)} 日入仓`;
};

/** 这几个包裹各自写哪几样；没有能区分的返回空的 */
export async function marksApart(db: AppDb, orderId: string): Promise<Map<string, ParcelMarks>> {
  const waiting = await waitingParcels(db, orderId);
  if (waiting.length < 2) return new Map();
  const [marks, found] = [await marksOn(db, waiting.map((p) => p.id)), await listPackageForwarding(db)];
  // 直邮还是转运、哪家转运商，和运单详情里写的是同一个
  const routes = await listPackageRoutes(db, found);
  const rows = waiting.map((p) => ({ id: p.id, m: marks.get(p.id)!, route: routes[p.id] ?? { route: "direct" as const, how: "default" as const }, by: found.get(p.id) }));
  const houses = new Set(rows.map((r) => r.by?.warehouse?.trim() ?? "")).size > 1;
  const ways = rows.map(({ route, by }) => {
    const at = route.route === "direct" || !by ? [] : [by.forwarder === "other" && by.how !== "manual" ? "" : forwarderName(by.forwarder), houses ? by.warehouse?.trim() : ""].filter(Boolean);
    return `${ROUTE_LABEL[route.route]}${at.length ? `（${at.join(" · ")}）` : ""}`;
  });
  // 都算直邮，只有一个是人自己选的：认单号时当成不一样，这里也写出来
  const same = new Set(ways).size === 1;
  const lines = onlyApart(rows.map(({ m, route }, i) => [
    ...(same ? (route.how === "manual" ? [`到货方式选了${ROUTE_LABEL[route.route]}`] : []) : [ways[i]!]),
    ...(m.kg ? [`入仓 ${num(m.kg)}${GAP}kg`] : []),
    ...(m.at ? [dayText(m.at)] : []),
  ]));
  const costs = onlyApart(rows.map((r) => feeLines(r.m.fees)));
  return new Map(rows.flatMap((r, i) => (lines[i]!.length || costs[i]!.length ? [[r.id, { costLines: costs[i]!, lines: lines[i]! }]] : [])));
}
