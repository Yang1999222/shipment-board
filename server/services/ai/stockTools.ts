/**
 * v3 P5 AI 对话查进销存的只读工具（需求 R5.2–R5.5）。
 *
 * 每个工具出两份：给页面的表格（带金额和点得开的出处），给模型的文字。模型那份不带库里的编号、单号，
 * 出处写成「卖出 1」「件 2」；隐私设置不让发金额时也不带金额，只有排好的顺序和件数，金额看页面表格。
 */
import type { AiCite, ResultTable, TableCell } from "../../../shared/contracts/aiStock.ts";
import type { StockUnitView } from "../../../shared/contracts/stock.ts";
import { centsText, splitCents, toCents } from "../../../shared/domain/costing.ts";
import { holdsMoney, nameKey, PLACE_LABEL, STOCK_STATUS_LABEL, TODO_LABEL, type StockPlace, type TodoKind } from "../../../shared/domain/stock.ts";
import { isProfitDim, median, PROFIT_DIM_LABEL, profitBy, sameProduct, type InsightSale } from "../../../shared/domain/stockInsights.ts";
import type { AiPrivacy } from "../../../src/lib/aiCatalog.ts";
import type { AppDb } from "../../db/client.ts";
import { shanghaiDay } from "../fxRates.ts";
import { seesMoney } from "../stock/redact.ts";
import { boardToday, capitalOf, loadStock } from "../stock/view.ts";
import type { AiTool } from "./providers.ts";
import { insightData, percent, pricer } from "./stockData.ts";
import { inlineUntrusted, scrubName } from "./untrusted.ts";

const ROWS = 20;
const CITES_PER_ROW = 8;
const PERIODS = ["this_month", "last_month", "this_year", "last_year", "all"] as const;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const product = { type: "string", description: "商品名里的几个字，或商家编码（如 JP2412-031）" };

export const STOCK_TOOLS: AiTool[] = [
  { name: "stock_overview", description: "库存概况：在途 / 在仓 / 在手各几件、占用资金、没填成本的件数、要处理的事、本月利润。", parameters: obj({}) },
  { name: "product_history", description: "查某件货的成本，和以前卖过多少钱、赚了多少。", parameters: obj({ query: product }, ["query"]) },
  {
    name: "profit_by",
    description: "卖出利润排行：按品牌 / 分类 / 商品 / 渠道分组的件数、收入、利润、利润率、平均卖出天数，按利润从高到低排好。",
    parameters: obj({ groupBy: { type: "string", enum: Object.keys(PROFIT_DIM_LABEL), description: "brand=品牌，category=分类，product=商品，channel=渠道" }, period: { type: "string", enum: [...PERIODS], description: "卖出日期的范围，默认 this_year（今年）" } }, ["groupBy"]),
  },
  { name: "unsold_list", description: "压货清单：上架太久没卖出的，和降价 / 清货建议。", parameters: obj({}) },
  { name: "price_advice", description: "定价参考：某件货的保本价、建议价区间和依据（成本、以前卖价、上架天数、市场价）。", parameters: obj({ query: product }, ["query"]) },
];
export const isStockTool = (name: string) => STOCK_TOOLS.some((t) => t.name === name);
export const STOCK_TOOL_LABEL: Record<string, string> = { stock_overview: "库存概况", product_history: "成本和以前卖价", profit_by: "利润排行", unsold_list: "压货清单", price_advice: "定价参考" };
export const STOCK_TOOL_SOURCE: Record<string, string[]> = {
  stock_overview: ["库存总表"], product_history: ["库存总表", "卖出记录"], profit_by: ["卖出记录"], unsold_list: ["库存总表"], price_advice: ["库存总表", "卖出记录", "市场价记录"],
};

export type StockToolCtx = { db: AppDb; privacy: AiPrivacy; nowMs: number; /** 一次提问里共用，编号不重复 */ cites: Map<string, AiCite> };
export type StockToolResult = { text: string; table: ResultTable | null };

const col = (label: string, kind: TableCell["kind"] = "text"): TableCell => ({ label, kind });

function rangeOf(period: unknown, today: string): { from: string | null; to: string | null; label: string } {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const last = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (period === "all") return { from: null, to: null, label: "全部时间" };
  if (period === "last_year") return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `${y - 1} 年` };
  if (period === "this_month") return { from: `${y}-${pad(m)}-01`, to: last(y, m), label: `${y} 年 ${m} 月` };
  if (period === "last_month") {
    const [yy, mm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    return { from: `${yy}-${pad(mm)}-01`, to: last(yy, mm), label: `${yy} 年 ${mm} 月` };
  }
  return { from: `${y}-01-01`, to: `${y}-12-31`, label: `${y} 年` };
}

export async function runStockTool(ctx: StockToolCtx, name: string, input: Record<string, unknown>): Promise<StockToolResult> {
  const say = (v: unknown, table: ResultTable | null = null): StockToolResult => ({ text: JSON.stringify(v), table });
  if (!seesMoney()) return say({ error: "这个账号看不到成本和利润，查不了" });
  const stock = await loadStock(ctx.db);
  const data = insightData(stock);
  const today = shanghaiDay(new Date(ctx.nowMs));
  const money = ctx.privacy.allowAmount;
  const note = money ? {} : { note: "隐私设置不让把金额发给你：这里只有顺序和件数，金额在页面的表格里，请用户看表格，不要猜。" };
  const saleById = new Map(data.sales.map((s) => [s.id, s]));

  const cite = (kind: AiCite["kind"], id: string): string => {
    const key = `${kind}:${id}`;
    const hit = ctx.cites.get(key);
    if (hit) return hit.label;
    const n = [...ctx.cites.values()].filter((c) => c.kind === kind).length + 1;
    const label = `${kind === "sale" ? "卖出" : "件"} ${n}`;
    const s = kind === "sale" ? saleById.get(id) : undefined;
    const u = data.byId.get(s ? s.unitIds[0]! : id);
    const what = `${u?.name ?? "商品已不在"}${s && s.unitIds.length > 1 ? ` 等 ${s.unitIds.length} 件` : ""}`;
    ctx.cites.set(key, { label, kind, id, text: s ? [s.soldDay, s.channelName, what].filter(Boolean).join(" ") : [what, u?.sku].filter(Boolean).join(" ") });
    return label;
  };
  const cites = (kind: AiCite["kind"], ids: readonly string[]) => ({ cites: ids.slice(0, CITES_PER_ROW).map((id) => cite(kind, id)), citeTotal: ids.length });
  /** 商品名：不让发就只给编号 */
  const nameFor = (u: { id: string; name: string }) => (ctx.privacy.allowProductName ? inlineUntrusted(scrubName(u.name)) : cite("unit", u.id));

  switch (name) {
    case "stock_overview": {
      const board = await boardToday(ctx.db);
      const held = data.units.filter(holdsMoney);
      const { capital, uncosted } = capitalOf(stock.units);
      const places = Object.keys(PLACE_LABEL) as StockPlace[];
      const rows = places.map((p) => {
        const list = held.filter((u) => u.place === p).sort((a, b) => (toCents(b.cost?.total) ?? -1) - (toCents(a.cost?.total) ?? -1));
        return { cells: [PLACE_LABEL[p], list.length, capital[p]], ...cites("unit", list.slice(0, 5).map((u) => u.id)), citeTotal: list.length };
      });
      const m = board.profitMonth!;
      const table: ResultTable = {
        title: "手上的货", columns: [col("位置"), col("件数", "int"), col("占用资金", "money")], rows, total: ["合计", held.length, capital.total], more: 0,
        notes: [
          ...(uncosted ? [`另有 ${uncosted} 件没填成本，没算进占用资金`] : []),
          `本月已实现利润 ¥${m.realized}，预计还有 ¥${m.expected}${m.unknown ? `，另有 ${m.unknown} 笔没填成本` : ""}`,
          "出处列的是每个位置里成本最高的几件",
        ],
      };
      return say({
        day: today, ...note, held: held.length, uncosted,
        places: rows.map((r) => ({ place: r.cells[0], pieces: r.cells[1], ...(money ? { cny: r.cells[2] } : {}) })),
        ...(money ? { capital: capital.total, monthRealizedProfit: m.realized, monthExpectedProfit: m.expected } : {}),
        todos: Object.fromEntries(board.todos.map((t) => [TODO_LABEL[t.kind as TodoKind], t.total])),
      }, table);
    }

    case "profit_by": {
      const dim = isProfitDim(input.groupBy) ? input.groupBy : "brand";
      const range = rangeOf(input.period, today);
      const r = profitBy(data, dim, range);
      const label = PROFIT_DIM_LABEL[dim];
      const shown = r.rows.slice(0, ROWS);
      if (!shown.length) return say({ count: 0, period: range.label, message: "这段时间没有卖出记录" });
      const rows = shown.map((x) => ({ cells: [`${x.name}${x.combined ? "（含组合）" : ""}`, x.pieces, centsText(x.revenue), centsText(x.profit), percent(x.margin), x.avgDays], ...cites("sale", x.saleIds) }));
      const t = r.total;
      const few = shown.filter((x) => x.few).length;
      const table: ResultTable = {
        title: `${range.label}按${label}看利润`,
        columns: [col(label), col("卖出件数", "int"), col("收入", "money"), col("利润", "profit"), col("利润率", "percent"), col("平均几天卖出", "int")],
        rows, total: ["合计", t.pieces, centsText(t.revenue), centsText(t.profit), percent(t.revenue > 0 ? t.profit / t.revenue : null), null], more: r.rows.length - shown.length,
        notes: [
          "利润含还没实现的",
          ...(shown.some((x) => x.combined) ? ["含组合：几件一起卖的，按成本比例拆开"] : []),
          ...(t.returned ? [`退货 ${t.returned} 件：不算收入，只亏手续费和运费`] : []),
          ...(t.unknown ? [`另有 ${t.unknown} 件没填成本，没算进来`] : []),
          ...(few ? [`有 ${few} 行卖出不到 3 件，只能参考`] : []),
        ],
      };
      return say({
        count: shown.length, period: range.label, groupBy: label, ...note, order: "按利润从高到低",
        rows: shown.map((x, i) => ({
          rank: i + 1,
          name: dim === "product" ? nameFor(data.byId.get(x.unitIds[0]!) ?? { id: x.unitIds[0]!, name: x.name }) : inlineUntrusted(scrubName(x.name)),
          pieces: x.pieces, returned: x.returned || undefined, uncostedPieces: x.unknown || undefined, avgDaysToSell: x.avgDays, fewSamples: x.few || undefined, includesBundles: x.combined || undefined,
          ...(money ? { revenue: centsText(x.revenue), profit: centsText(x.profit), marginPercent: percent(x.margin) } : x.profit == null ? { profit: "不知道（没填成本）" } : x.profit < 0 ? { profit: "亏" } : {}),
          sources: rows[i]!.cites,
        })),
        moreRows: table.more || undefined,
        total: { pieces: t.pieces, sales: t.sales, returned: t.returned, uncostedPieces: t.unknown, ...(money ? { revenue: centsText(t.revenue), profit: centsText(t.profit) } : {}) },
      }, table);
    }

    case "product_history": {
      const hit = search(stock.units, String(input.query ?? ""));
      if (!hit.length) return say({ count: 0, message: "库存和卖出记录里没找到这件货" });
      type Line = { u: StockUnitView; s: InsightSale | null; price: number | null };
      const lines = hit.map((u): Line => {
        const s = u.sale ? (saleById.get(u.sale.id) ?? null) : null;
        if (!s) return { u, s, price: null };
        const costs = s.unitIds.map((id) => toCents(data.byId.get(id)?.cost?.total));
        // 组合里有件没成本就没法按成本拆，卖价写不知道
        return { u, s, price: s.unitIds.length === 1 ? s.price : costs.some((c) => c == null) ? null : splitCents(s.price, costs as number[])[s.unitIds.indexOf(u.id)]! };
      });
      const profitOf = (l: Line) => (l.s ? unitProfit(l.u.id, l.s, stock.byId) : null);
      lines.sort((a, b) => ((a.s?.soldDay ?? "") < (b.s?.soldDay ?? "") ? 1 : -1));
      const shown = lines.slice(0, ROWS);
      const sold = lines.filter((l) => l.s);
      const single = sold.filter((l) => l.s!.unitIds.length === 1).map((l) => l.price!);
      const costs = lines.map((l) => toCents(l.u.cost?.total)).filter((c): c is number => c != null);
      const table: ResultTable = {
        title: "成本和以前卖价",
        columns: [col("商品"), col("状态"), col("成本", "money"), col("卖出日期"), col("渠道"), col("卖价", "money"), col("利润", "profit")],
        rows: shown.map((l) => ({
          cells: [l.u.name, STOCK_STATUS_LABEL[l.u.status], l.u.cost?.total ?? null, l.s?.soldDay ?? null, l.s?.channelName ?? null, centsText(l.price), centsText(profitOf(l))],
          cites: [cite("unit", l.u.id), ...(l.s ? [cite("sale", l.s.id)] : [])], citeTotal: l.s ? 2 : 1,
        })),
        total: null, more: lines.length - shown.length,
        notes: [
          ...(lines.length > costs.length ? [`有 ${lines.length - costs.length} 件没填成本`] : []),
          ...(sold.some((l) => l.s!.unitIds.length > 1) ? ["几件一起卖的，卖价和利润按成本比例拆到每件"] : []),
          ...(lines.some((l) => l.u.cost?.approx) ? ["旧货的成本是按登记的采购金额算的，只是大约"] : []),
        ],
      };
      return say({
        count: lines.length, ...note, soldPieces: sold.length, heldPieces: lines.filter((l) => holdsMoney(l.u)).length, uncostedPieces: lines.length - costs.length,
        ...(money ? { costMin: centsText(costs.length ? Math.min(...costs) : null), costMax: centsText(costs.length ? Math.max(...costs) : null), soldPriceMedian: centsText(median(single)) } : {}),
        rows: shown.map((l, i) => ({
          product: nameFor(l.u), status: STOCK_STATUS_LABEL[l.u.status], soldDay: l.s?.soldDay, channel: l.s?.channelName ? inlineUntrusted(scrubName(l.s.channelName)) : undefined,
          ...(money ? { cost: l.u.cost?.total ?? "没填", price: centsText(l.price) ?? undefined, profit: l.s ? (centsText(profitOf(l)) ?? "不知道") : undefined } : {}),
          sources: table.rows[i]!.cites,
        })),
      }, table);
    }

    case "unsold_list": {
      const list = (await pricer(ctx.db, data, ctx.nowMs)).unsold();
      if (!list.length) return say({ count: 0, message: "没有压货" });
      const shown = list.slice(0, ROWS);
      const pieces = list.reduce((a, u) => a + u.unitIds.length, 0);
      const act = (a: "cut" | "clear") => (a === "clear" ? "清货" : "降价");
      const table: ResultTable = {
        title: "压货清单",
        columns: [col("商品"), col("件数", "int"), col("上架天数", "int"), col("建议"), col("挂牌价", "money"), col("成本", "money"), col("建议价", "money")],
        rows: shown.map((u) => ({ cells: [u.name, u.unitIds.length, u.listedDays, `${act(u.action)}${u.belowBreakEven ? "（会亏）" : ""}`, centsText(u.listPrice), centsText(u.cost), centsText(u.target)], ...cites("unit", u.unitIds) })),
        total: null, more: list.length - shown.length,
        notes: ["上架超过压货天数算压货；超过两倍建议清货", ...(list.some((u) => u.cost == null) ? ["没填成本的给不出建议价，先补成本"] : [])],
      };
      return say({
        count: shown.length, pieces, ...note,
        rows: shown.map((u, i) => ({
          product: nameFor({ id: u.unitIds[0]!, name: u.name }), pieces: u.unitIds.length, listedDays: u.listedDays, limitDays: u.limit, advice: act(u.action), losesMoney: u.belowBreakEven || undefined, noCost: u.cost == null || undefined,
          ...(money ? { listPrice: centsText(u.listPrice), cost: centsText(u.cost), suggestedPrice: centsText(u.target) } : {}),
          sources: table.rows[i]!.cites,
        })),
      }, table);
    }

    case "price_advice": {
      const hit = search(stock.units, String(input.query ?? ""));
      if (!hit.length) return say({ count: 0, message: "库存里没找到这件货，给不出建议价" });
      // 搜到几款时先看还没卖出的那款
      const pick = hit.find(holdsMoney) ?? hit[0]!;
      const others = new Set(hit.map((u) => nameKey(u.name))).size - 1;
      const same = sameProduct(data, { title: pick.name, sku: pick.sku });
      const a = (await pricer(ctx.db, data, ctx.nowMs)).forUnits(same, pick.name);
      const at = cites("sale", a.saleIds);
      const units = cites("unit", same.filter(holdsMoney).map((u) => u.id));
      const row = (label: string, v: number | null, c = { cites: [] as string[], citeTotal: 0 }) => ({ cells: [label, centsText(v)], ...c });
      const table: ResultTable = {
        title: `定价参考：${pick.name}`, columns: [col("项目"), col("金额", "money")],
        rows: [row("成本", a.cost, units), row("保本价", a.breakEven), row("建议最低", a.low, at), row("建议最高", a.high, at)],
        total: null, more: 0, notes: [...a.reasons, ...a.missing, ...(others > 0 ? [`还搜到另外 ${others} 款，写全名字可以单独看`] : [])],
      };
      const can = a.low != null;
      return say({
        count: 1, product: nameFor(pick), ...note, canSuggest: can, belowBreakEven: a.belowBreakEven || undefined, missing: a.missing,
        ...(money ? { cost: centsText(a.cost), breakEven: centsText(a.breakEven), low: centsText(a.low), high: centsText(a.high), basis: a.reasons } : { basis: `以前单件卖过 ${a.saleIds.length} 次，近期市场价 ${a.marketIds.length} 条` }),
        otherProducts: others || undefined, sources: [...units.cites, ...at.cites],
      }, table);
    }
    default:
      return say({ error: `没有这个工具：${name}` });
  }
}

/** 名字、商家编码、品牌、订单号里包含每一个词。 */
function search(units: readonly StockUnitView[], q: string): StockUnitView[] {
  const fold = (s: string) => s.normalize("NFKC").toLowerCase();
  const words = fold(q.slice(0, 100)).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return units.filter((u) => {
    if (u.surplus && u.saleState !== "sold") return false;
    const hay = fold([u.name, u.sku, u.brand?.name, u.orderNo].filter(Boolean).join(" "));
    return words.every((w) => hay.includes(w));
  });
}

/** 这一件在那笔卖出里的利润；组合按成本比例拆，和利润排行同一个算法。 */
function unitProfit(id: string, s: InsightSale, byId: ReadonlyMap<string, StockUnitView>): number | null {
  // 每件单独当一个「商品」分组，拆出来的就是这一件的
  const lone = new Map(s.unitIds.map((x) => [x, { ...byId.get(x)!, name: x }]));
  return profitBy({ units: [], byId: lone, sales: [s] }, "product").rows.find((r) => r.unitIds[0] === id)?.profit ?? null;
}
