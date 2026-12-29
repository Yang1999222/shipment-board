/**
 * v3 选品、压货、定价的规则（需求 R5.2–R5.4）。只算账，不靠模型；金额一律是「分」。
 *
 * 口径和卖出页一样（§3.1）：取消的不算；退货只亏手续费和运费、不算收入；没填成本的单独计数，不当 0；
 * 组合卖出按每件成本的比例拆，拆完加起来等于整笔。
 */
import type { StockUnitView } from "../contracts/stock.ts";
import { centsText, feeFromRate, saleProfit, splitCents, toCents, type SaleStatus } from "./costing.ts";
import { dayDiff, holdsMoney, nameKey } from "./stock.ts";

export type InsightUnit = Pick<
  StockUnitView,
  "id" | "name" | "brand" | "category" | "sku" | "listingId" | "saleState" | "place" | "surplus" | "receivedAt" | "listedAt" | "listedDays" | "unsoldLimit" | "unsold" | "listPrice" | "channelIds" | "cost"
>;
export type InsightSale = {
  id: string;
  status: SaleStatus;
  /** 北京日期 */
  soldDay: string;
  price: number;
  platformFee: number;
  shippingFee: number;
  shipped: boolean;
  channelId: string | null;
  channelName: string | null;
  unitIds: readonly string[];
};
export type InsightData = { units: readonly InsightUnit[]; byId: ReadonlyMap<string, InsightUnit>; sales: readonly InsightSale[] };

export type ProfitDim = "brand" | "category" | "product" | "channel";
export const PROFIT_DIM_LABEL: Record<ProfitDim, string> = { brand: "品牌", category: "分类", product: "商品", channel: "渠道" };
export const isProfitDim = (v: unknown): v is ProfitDim => typeof v === "string" && Object.hasOwn(PROFIT_DIM_LABEL, v);

/** 选品看哪段时间（按卖出那天的北京日期）。 */
export const PERIOD_LABEL = { this_month: "本月", last_month: "上月", this_year: "今年", last_year: "去年", all: "全部" } as const;
export type ProfitPeriod = keyof typeof PERIOD_LABEL;
export const isPeriod = (v: unknown): v is ProfitPeriod => typeof v === "string" && Object.hasOwn(PERIOD_LABEL, v);
export function periodRange(period: ProfitPeriod, today: string): { from: string | null; to: string | null; label: string } {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const month = (yy: number, mm: number) => ({ from: `${yy}-${String(mm).padStart(2, "0")}-01`, to: new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10), label: `${yy} 年 ${mm} 月` });
  if (period === "all") return { from: null, to: null, label: "全部时间" };
  if (period === "this_month") return month(y, m);
  if (period === "last_month") return m === 1 ? month(y - 1, 12) : month(y, m - 1);
  const yy = period === "last_year" ? y - 1 : y;
  return { from: `${yy}-01-01`, to: `${yy}-12-31`, label: `${yy} 年` };
}

/** 卖出不到这么多件，利润率和卖出天数只能参考 */
export const FEW_PIECES = 3;

export type ProfitRow = {
  key: string;
  name: string;
  revenue: number;
  /** 全都没填成本时是 null（不知道），不是 0 */
  profit: number | null;
  /** 利润 ÷ 收入；没有收入时 null */
  margin: number | null;
  /** 卖出几件（不含退货，不含没填成本的） */
  pieces: number;
  returned: number;
  /** 没填成本、没算进来的件数 */
  unknown: number;
  /** 从上架（没上架过的从到手）到卖出平均几天；没有日期可算时 null */
  avgDays: number | null;
  /** 含组合卖出，按成本比例拆的 */
  combined: boolean;
  few: boolean;
  /** 出处 */
  saleIds: string[];
  unitIds: string[];
};
export type ProfitTotal = {
  revenue: number;
  profit: number;
  expected: number;
  /** 已实现，已经减掉退货的亏损 */
  realized: number;
  /** 退货亏掉的（正数） */
  loss: number;
  sales: number;
  pieces: number;
  returned: number;
  unknown: number;
  unknownSales: number;
  /** 没填成本的那几笔卖了多少，没算进 revenue */
  unknownRevenue: number;
};
export type ProfitReport = { dim: ProfitDim; from: string | null; to: string | null; rows: ProfitRow[]; total: ProfitTotal };

export const bjDay = (at: string | number | Date) => new Date(new Date(at).getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

/** 从上架（没上架过就从到手）到卖出几天；预售、同一天算 0；没有日期是 null。 */
export function daysToSell(u: Pick<InsightUnit, "listedAt" | "receivedAt">, soldDay: string): number | null {
  const start = u.listedAt ?? u.receivedAt;
  return start ? Math.max(0, dayDiff(bjDay(start), soldDay)) : null;
}

function groupOf(dim: ProfitDim, u: InsightUnit | undefined, s: InsightSale): [string, string] {
  if (dim === "channel") return [s.channelId ?? "none", s.channelName ?? "没选渠道"];
  if (dim === "product") return u ? [nameKey(u.name), u.name] : ["none", "商品已不在"];
  if (dim === "brand") return [u?.brand?.id ?? "none", u?.brand?.name ?? "没认出品牌"];
  const c = u?.category;
  return c ? [c.id, c.parentName ? `${c.parentName} › ${c.name}` : c.name] : ["none", "没分类"];
}

/** 按品牌 / 分类 / 商品 / 渠道汇总；from、to 是卖出那天的北京日期（含两头），null = 不限。 */
export function profitBy(data: InsightData, dim: ProfitDim, range: { from?: string | null; to?: string | null } = {}): ProfitReport {
  const from = range.from ?? null;
  const to = range.to ?? null;
  type Acc = Omit<ProfitRow, "profit" | "margin" | "avgDays" | "few" | "saleIds"> & { profit: number; known: number; days: number[]; saleIds: Set<string> };
  const acc = new Map<string, Acc>();
  const total: ProfitTotal = { revenue: 0, profit: 0, expected: 0, realized: 0, loss: 0, sales: 0, pieces: 0, returned: 0, unknown: 0, unknownSales: 0, unknownRevenue: 0 };
  for (const s of data.sales) {
    if (s.status === "cancelled" || (from && s.soldDay < from) || (to && s.soldDay > to)) continue;
    const units = s.unitIds.map((id) => data.byId.get(id));
    const costs = units.map((u) => toCents(u?.cost?.total));
    const profit = saleProfit({ ...s, costs });
    const returned = s.status === "returned";
    const revenue = returned ? 0 : s.price;
    total.sales++;
    if (profit == null) {
      total.unknownSales++;
      total.unknown += units.length;
      total.unknownRevenue += revenue;
    } else {
      total.revenue += revenue;
      total.profit += profit;
      total[returned ? "returned" : "pieces"] += units.length;
      if (returned) total.loss -= profit;
      total[s.status === "expected" ? "expected" : "realized"] += profit;
    }
    const weights = costs.map((c) => c ?? 0);
    const rev = splitCents(revenue, weights);
    const pro = splitCents(profit ?? 0, weights);
    units.forEach((u, i) => {
      const [key, name] = groupOf(dim, u, s);
      let a = acc.get(key);
      if (!a) acc.set(key, (a = { key, name, revenue: 0, profit: 0, pieces: 0, returned: 0, unknown: 0, combined: false, known: 0, days: [], saleIds: new Set(), unitIds: [] }));
      a.saleIds.add(s.id);
      a.unitIds.push(s.unitIds[i]!);
      if (profit == null) {
        a.unknown++;
        return;
      }
      a.known++;
      a.revenue += rev[i]!;
      a.profit += pro[i]!;
      if (dim !== "channel" && units.length > 1) a.combined = true;
      if (returned) {
        a.returned++;
        return;
      }
      a.pieces++;
      const d = u ? daysToSell(u, s.soldDay) : null;
      if (d != null) a.days.push(d);
    });
  }
  const rows = [...acc.values()].map(({ known, days, saleIds, ...a }): ProfitRow => ({
    ...a,
    profit: known ? a.profit : null,
    margin: known && a.revenue > 0 ? a.profit / a.revenue : null,
    avgDays: days.length ? Math.round((days.reduce((x, y) => x + y, 0) / days.length) * 10) / 10 : null,
    few: a.pieces < FEW_PIECES,
    saleIds: [...saleIds],
  }));
  rows.sort((a, b) => Number(b.profit != null) - Number(a.profit != null) || (b.profit ?? 0) - (a.profit ?? 0) || b.pieces - a.pieces || a.name.localeCompare(b.name));
  return { dim, from, to, rows, total };
}

// ── 定价 ────────────────────────────────────────────────────────────────

/** 不亏的最低卖价：减掉手续费和运费后正好够成本。费率 100% 以上时不存在。 */
export function breakEvenPrice(cost: number, feeRate: number, shipping: number): number | null {
  if (!(feeRate < 100)) return null;
  const need = Math.max(0, cost + shipping);
  let p = Math.max(0, Math.floor(need / (1 - Math.max(0, feeRate) / 100)) - 2);
  while (p - feeFromRate(p, feeRate) < need) p++;
  return p;
}

export function median(list: readonly number[]): number | null {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export type MarketRef = {
  id: string;
  source: string;
  sourceName: string;
  /** sell = 国内卖货平台，能当卖价参考；buy = 亚马逊，是再买一件要花的钱 */
  kind: "sell" | "buy";
  /** 折人民币（分）；没有汇率是 null */
  cents: number | null;
  day: string;
};
/** 市场价超过这么多天就不当参考了 */
export const MARKET_FRESH_DAYS = 90;
const HISTORY_TAKE = 5;

export type PriceAdvice = {
  /** 没有成本，或者一个卖价参考都没有时是 null：给不出 */
  low: number | null;
  high: number | null;
  breakEven: number | null;
  /** 整个区间都低于保本价 */
  belowBreakEven: boolean;
  cost: number | null;
  feeRate: number | null;
  shipping: number | null;
  /** 怎么来的，给人看（带金额） */
  reasons: string[];
  /** 缺什么：没有成本、没有参考、没算手续费… */
  missing: string[];
  saleIds: string[];
  marketIds: string[];
};

const yuan = (c: number) => `${c < 0 ? "−" : ""}¥${centsText(Math.abs(c))}`;
/** 建议价取整：一百元以上到元，以下到角。 */
const step = (c: number) => (c >= 10_000 ? 100 : 10);
const roundPrice = (c: number) => Math.max(10, Math.round(c / step(c)) * step(c));

export type PriceInput = {
  /** 要定价的几件的成本；取最高的保本，null = 没填 */
  costs: readonly (number | null)[];
  /** 单件卖出的成交价，新的在前 */
  history: readonly { saleId: string; price: number; day: string }[];
  market: readonly MarketRef[];
  /** 上架几天了；没上架 null */
  listedDays: number | null;
  limit: number;
  feeRate: number | null;
  shipping: number | null;
  today: string;
};

export function priceAdvice(q: PriceInput): PriceAdvice {
  const reasons: string[] = [];
  const missing: string[] = [];
  const known = q.costs.filter((c): c is number => c != null);
  const cost = known.length ? Math.max(...known) : null;
  let breakEven: number | null = null;
  if (cost == null) missing.push("没填成本，算不出保本价，也给不出建议价");
  else {
    if (known.length < q.costs.length) missing.push(`另有 ${q.costs.length - known.length} 件没填成本，没算进来`);
    if (q.feeRate == null) missing.push("渠道没设手续费率，保本价里没算手续费");
    if (q.shipping == null) missing.push("还没记过发给买家的运费，保本价里没算运费");
    breakEven = breakEvenPrice(cost, q.feeRate ?? 0, q.shipping ?? 0);
    if (breakEven == null) missing.push("手续费率不对，算不出保本价");
    else reasons.push(`保本价 ${yuan(breakEven)}：成本 ${yuan(cost)}${Math.min(...known) < cost ? "（几件里最高的）" : ""}${q.feeRate != null ? `，手续费 ${q.feeRate}%` : ""}${q.shipping != null ? `，预估运费 ${yuan(q.shipping)}` : ""}`);
  }
  const history = q.history.slice(0, HISTORY_TAKE);
  const sold = median(history.map((h) => h.price));
  if (sold != null) {
    const [first, last] = [history.at(-1)!.day, history[0]!.day];
    reasons.push(`最近单件卖过 ${history.length} 次，中间价 ${yuan(sold)}（${first === last ? last : `${first} 到 ${last}`}）`);
  }
  // 每个平台只取最近一条
  const latest = new Map<string, MarketRef>();
  for (const m of [...q.market].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))) {
    if (m.cents != null && dayDiff(m.day, q.today) <= MARKET_FRESH_DAYS && !latest.has(m.source)) latest.set(m.source, m);
  }
  const sell = [...latest.values()].filter((m) => m.kind === "sell");
  const buy = [...latest.values()].filter((m) => m.kind === "buy");
  const market = median(sell.map((m) => m.cents!));
  const list = (ms: MarketRef[]) => ms.map((m) => `${m.sourceName} ${yuan(m.cents!)}（${m.day}）`).join("，");
  if (sell.length) reasons.push(`市场价：${list(sell)}`);
  if (buy.length) reasons.push(`现在再买一件：${list(buy)}，不当卖价参考`);
  if (sold == null && market == null) missing.push("以前没单件卖过，也没记过国内平台的市场价，给不出建议价");
  const base = { breakEven, cost, feeRate: q.feeRate, shipping: q.shipping, reasons, missing, saleIds: history.map((h) => h.saleId), marketIds: [...latest.values()].map((m) => m.id) };
  if (breakEven == null || (sold == null && market == null)) return { ...base, low: null, high: null, belowBreakEven: false };

  const anchors = [sold, market].filter((x): x is number => x != null);
  let low = Math.min(...anchors);
  let high = Math.max(...anchors);
  if (low === high) {
    low = Math.round(low * 0.95);
    high = Math.round(high * 1.05);
  }
  if (q.listedDays != null && q.listedDays > q.limit) {
    const cut = q.listedDays > q.limit * 2 ? 10 : 5;
    low = Math.round((low * (100 - cut)) / 100);
    high = Math.round((high * (100 - cut)) / 100);
    reasons.push(`已经上架 ${q.listedDays} 天，超过 ${q.limit} 天，往下让 ${cut}%`);
  }
  low = roundPrice(low);
  high = roundPrice(high);
  const belowBreakEven = high < breakEven;
  if (belowBreakEven) reasons.push(`按这个价卖会亏：最高也低于保本价 ${yuan(breakEven)}`);
  else if (low < breakEven) {
    low = breakEven;
    reasons.push("低的一头抬到了保本价");
  }
  return { ...base, low, high, belowBreakEven };
}

/** 渠道默认费率（百分比）；没选渠道时用所有渠道里最高的，免得把保本价算低了。 */
export function feeRateFor(channelIds: readonly string[], rates: ReadonlyMap<string, number | null>): number | null {
  const pick = channelIds.length ? channelIds.map((id) => rates.get(id)) : [...rates.values()];
  const known = pick.filter((r): r is number => r != null);
  return known.length ? Math.max(...known) : null;
}

const live = (s: InsightSale) => s.status !== "cancelled" && s.status !== "returned";

/** 预估运费：同款单件发过货的中间价；没有就用所有单件发货的中间价。导入的订单没有运费，存成 0，不能当成不花钱。 */
export function shippingFor(data: InsightData, ids: ReadonlySet<string>): number | null {
  const single = data.sales.filter((s) => live(s) && s.shipped && s.shippingFee > 0 && s.unitIds.length === 1);
  return median(single.filter((s) => ids.has(s.unitIds[0]!)).map((s) => s.shippingFee)) ?? median(single.map((s) => s.shippingFee));
}

/** 同一款：名字一样，或者共用一个商家编码。 */
export function sameProduct(data: InsightData, q: { title: string; sku?: string | null }): InsightUnit[] {
  const key = nameKey(q.title);
  return data.units.filter((u) => (key !== "" && nameKey(u.name) === key) || (q.sku != null && q.sku !== "" && u.sku === q.sku));
}

/** 同一款的几件 → 定价建议。成本先看还没卖出的，都卖完了再看以前的。 */
export function adviceForProduct(data: InsightData, same: readonly InsightUnit[], opts: { market: readonly MarketRef[]; rates: ReadonlyMap<string, number | null>; today: string }): PriceAdvice {
  const ids = new Set(same.map((u) => u.id));
  const held = same.filter(holdsMoney);
  const of = held.length ? held : same.filter((u) => u.saleState !== "written_off");
  const listed = held.filter((u) => u.listedDays != null).sort((a, b) => b.listedDays! - a.listedDays!)[0];
  const history = data.sales
    .filter((s) => live(s) && s.unitIds.length === 1 && ids.has(s.unitIds[0]!))
    .map((s) => ({ saleId: s.id, price: s.price, day: s.soldDay }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  return priceAdvice({
    costs: of.map((u) => toCents(u.cost?.total)),
    history,
    market: opts.market,
    listedDays: listed?.listedDays ?? null,
    limit: listed?.unsoldLimit ?? 0,
    feeRate: feeRateFor([...new Set(of.flatMap((u) => u.channelIds))], opts.rates),
    shipping: shippingFor(data, ids),
    today: opts.today,
  });
}

// ── 压货 ────────────────────────────────────────────────────────────────

/**
 * 压货怎么处理。「压货怎么办」「该卖多少钱」、小结、AI 工具四处都从 unsoldAdvice 拿同一条，不各算各的。
 * cut = 降价；clear = 清货（上架超过上限两倍）；hold = 挂牌价已经不高于参考价下限，先别降。
 */
export type UnsoldAction = "cut" | "clear" | "hold";
export const UNSOLD_ACTION_LABEL: Record<UnsoldAction, string> = { cut: "降价", clear: "清货", hold: "价格已经偏低" };

type Concluded = { action: UnsoldAction; /** 下面都是人民币文字，如 "135.00" */ target: string | null; listPrice: string | null; ref: string | null; loss: string | null };
const grouped = (v: string) => `¥${v.replace(/\B(?=(\d{3})+(?!\d)(?=\.|$))/g, ",")}`;

/** 最短的说法，放在标题位置。 */
export function unsoldHeadline(u: Pick<Concluded, "action" | "target">): string {
  if (u.action === "hold") return UNSOLD_ACTION_LABEL.hold;
  return u.target == null ? "给不出价" : `${u.action === "clear" ? "清货" : "降到"} ${grouped(u.target)}`;
}

/** 一句话结论。money = false：不让把金额发给 AI 时用，只说怎么做、会不会亏。 */
export function unsoldConclusion(u: Concluded, money = true): string {
  if (u.action === "hold") {
    const why = money ? `：挂牌 ${grouped(u.listPrice!)}，${u.listPrice === u.ref ? `已经是参考价 ${grouped(u.ref!)} 的最低` : `比参考价 ${grouped(u.ref!)} 低`}` : "";
    return `${UNSOLD_ACTION_LABEL.hold}${why}，先别降，换渠道或重拍图片再试${u.loss == null ? "" : money ? `；按挂牌价卖一件亏 ${grouped(u.loss)}` : "；按挂牌价卖会亏"}`;
  }
  const act = `建议${UNSOLD_ACTION_LABEL[u.action]}`;
  if (u.target == null) return `${act}，但给不出价`;
  if (!money) return `${act}${u.loss == null ? "" : "，会亏"}`;
  return `${act}到 ${grouped(u.target)}${u.loss == null ? "" : `，低于保本价，卖一件亏 ${grouped(u.loss)}`}`;
}

export type UnsoldAdvice = {
  name: string;
  sku: string | null;
  unitIds: string[];
  listedDays: number;
  limit: number;
  action: UnsoldAction;
  listPrice: number | null;
  /** 每件成本，几件不一样取最高；没填 null */
  cost: number | null;
  /** 建议改成多少；先别降的、没成本的、没挂牌价又没参考的是 null */
  target: number | null;
  /** 参考价下限（「该卖多少钱」区间低的那头）；没有参考是 null */
  ref: number | null;
  breakEven: number | null;
  /** 按建议的价（先别降的按现在的挂牌价）卖一件亏多少；不亏是 null */
  loss: number | null;
  conclusion: string;
  /** 为什么，不重复结论 */
  reasons: string[];
};

/** 改成多少：now = 现在的挂牌价。规则见 docs/DECISIONS_v3.md。 */
function unsoldTarget(now: number | null, clear: boolean, a: PriceAdvice): { action: UnsoldAction; target: number | null; why: string | null } {
  const be = a.breakEven!;
  const { low, high } = a;
  const off = now == null ? null : roundPrice((now * (clear ? 80 : 90)) / 100);
  const byList = `比挂牌价 ${now == null ? "" : yuan(now)} 低 ${clear ? 20 : 10}%`;
  if (low == null || high == null) {
    // 没有参考价：只能按挂牌价打折；挂牌价还没到保本价时最低降到保本
    if (off == null) return { action: clear ? "clear" : "cut", target: null, why: "没有挂牌价，也没有卖价参考，给不出价钱" };
    if (!clear && off < be && be < now!) return { action: "cut", target: be, why: "最低降到保本价" };
    return { action: clear ? "clear" : "cut", target: off, why: byList };
  }
  if (clear) return off != null && off < low ? { action: "clear", target: off, why: byList } : { action: "clear", target: low, why: "按以前的卖价和市场价" };
  if (now != null && now <= low) return { action: "hold", target: null, why: null };
  let target = Math.min(high, off ?? high);
  let why = target === off ? byList : "按以前的卖价和市场价";
  if (target < low) [target, why] = [low, "最低降到参考价"];
  if (target < be && (now == null || be < now)) [target, why] = [be, "最低降到保本价"];
  return { action: "cut", target, why };
}

/** 上架超过上限还没卖出的（和首页「压货」同一批），同一个商家编码合成一条，最久的在前。 */
export function unsoldAdvice(data: InsightData, adviceOf: (u: InsightUnit) => PriceAdvice): UnsoldAdvice[] {
  const groups = new Map<string, InsightUnit[]>();
  for (const u of data.units) {
    if (!u.unsold || u.surplus) continue;
    const k = u.listingId ?? u.id;
    groups.set(k, [...(groups.get(k) ?? []), u]);
  }
  return [...groups.values()]
    .map((list): UnsoldAdvice => {
      const u = [...list].sort((a, b) => b.listedDays! - a.listedDays!)[0]!;
      const days = u.listedDays!;
      const clear = days > u.unsoldLimit * 2;
      const advice = adviceOf(u);
      const now = toCents(u.listPrice);
      const costs = list.map((x) => toCents(x.cost?.total)).filter((c): c is number => c != null);
      const be = advice.breakEven;
      const reasons = [`上架 ${days} 天没卖出，超过 ${u.unsoldLimit} 天${clear ? "的两倍" : ""}`];
      let action: UnsoldAction = clear ? "clear" : "cut";
      let target: number | null = null;
      let loss: number | null = null;
      if (be == null) reasons.push("没填成本，先补上成本才能给价");
      else {
        if (!costs.length) reasons.push(`${list.length > 1 ? "这几件" : "这件"}没填成本，按同款填过的成本 ${yuan(advice.cost!)} 算`);
        const t = unsoldTarget(now, clear, advice);
        ({ action, target } = t);
        if (t.why) reasons.push(t.why);
        const price = action === "hold" ? now : target;
        if (price != null && price < be) {
          loss = -saleProfit({ status: "expected", price, platformFee: feeFromRate(price, advice.feeRate), shippingFee: advice.shipping ?? 0, costs: [advice.cost] })!;
          reasons.push(`保本价 ${yuan(be)}`);
        }
      }
      const conclusion = unsoldConclusion({ action, target: centsText(target), listPrice: centsText(now), ref: centsText(advice.low), loss: centsText(loss) });
      return { name: u.name, sku: u.sku, unitIds: list.map((x) => x.id), listedDays: days, limit: u.unsoldLimit, action, listPrice: now, cost: costs.length ? Math.max(...costs) : null, target, ref: advice.low, breakEven: be, loss, conclusion, reasons };
    })
    .sort((a, b) => b.listedDays - a.listedDays || a.name.localeCompare(b.name));
}
