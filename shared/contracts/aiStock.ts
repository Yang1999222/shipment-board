/** v3 P5 AI 接口的类型：小结、选品和压货建议、定价、市场价、对话里的表格。金额是人民币文字，null = 不知道。都不给帮手。 */
import type { ProfitDim, UnsoldAction } from "../domain/stockInsights.ts";
import type { MarketSource } from "../domain/marketSearch.ts";
import type { TodoKind } from "../domain/stock.ts";
import type { Capital } from "./stock.ts";

/** 点得开的出处：哪一笔卖出、哪一件、哪个包裹。发给模型的只有 label（「卖出 1」），不带编号和单号。 */
export type AiCite = { label: string; kind: "sale" | "unit"; id: string; /** 给人看的：日期、渠道、商品 */ text: string };

export type TableCell = { kind: "text" | "int" | "money" | "profit" | "percent"; label: string };
export type ResultTable = {
  title: string;
  columns: TableCell[];
  rows: { cells: (string | number | null)[]; cites: string[]; /** 出处太多没列全时，一共几个 */ citeTotal: number }[];
  total: (string | number | null)[] | null;
  /** 没显示的行数 */
  more: number;
  notes: string[];
};

export type SummaryKind = "daily" | "weekly";
export type SummaryProfit = { from: string; to: string; expected: string; realized: string; loss: string; revenue: string; sales: number; pieces: number; returned: number; unknown: number };
export type SummaryFacts = {
  v: 1;
  kind: SummaryKind;
  period: string;
  /** 生成那天（北京日期）；要处理的、占用资金、压货都是那天的 */
  day: string;
  from: string;
  to: string;
  todoTotal: number;
  todos: { kind: TodoKind; label: string; count: number }[];
  capital: Capital;
  uncosted: number;
  /** 比上一份小结多（少）了多少；没有可比的是 null */
  capitalChange: { since: string; amount: string } | null;
  /** 本期：每日 = 昨天；每周 = 那一整周 */
  profit: SummaryProfit;
  month: { month: string; expected: string; realized: string; unknown: number };
  unsold: { count: number; top: { unitId: string; title: string; pieces: number; days: number; limit: number; action: UnsoldAction; target: string | null; listPrice: string | null; ref: string | null; loss: string | null; conclusion: string }[] };
  logistics: { stale: number; flagged: number; top: { packageId: string; orderId: string | null; title: string; days: number }[] };
  topBrands: { name: string; profit: string; pieces: number }[];
};
export type SummaryView = {
  kind: SummaryKind;
  period: string;
  content: string;
  /** null = 由规则生成 */
  model: string | null;
  /** 为什么没用 AI */
  reason: string | null;
  createdAt: string;
  facts: SummaryFacts | null;
};
export type SummariesLatest = { ok: true; daily: SummaryView | null; weekly: SummaryView | null; enabled: { daily: boolean; weekly: boolean } };

export type ProfitRowView = { key: string; name: string; revenue: string; profit: string | null; /** 百分数，如 12.5 */ margin: number | null; pieces: number; returned: number; unknown: number; avgDays: number | null; combined: boolean; few: boolean };
export type UnsoldRowView = { unitId: string; name: string; sku: string | null; pieces: number; listedDays: number; limit: number; action: UnsoldAction; listPrice: string | null; cost: string | null; target: string | null; /** 参考价下限 */ ref: string | null; /** 照建议卖一件亏多少，不亏是 null */ loss: string | null; /** 一句话结论，四处都用它 */ conclusion: string; reasons: string[] };
export type StockInsights = {
  ok: true;
  dim: ProfitDim;
  from: string | null;
  to: string | null;
  rows: ProfitRowView[];
  total: { revenue: string; profit: string; sales: number; pieces: number; returned: number; unknown: number };
  unsold: UnsoldRowView[];
};

export type PriceAdviceView = { low: string | null; high: string | null; breakEven: string | null; belowBreakEven: boolean; reasons: string[]; missing: string[] };
export type MarketPriceView = { id: string; title: string; source: MarketSource; sourceName: string; price: string; currency: string; /** 折人民币；没有那天的汇率是 null */ cny: string | null; url: string | null; day: string };
export type MarketPricePage = { ok: true; prices: MarketPriceView[]; advice: PriceAdviceView; /** 同款里压着的几条，和「压货怎么办」是同一条；没压货是空的 */ unsold: UnsoldRowView[]; /** 库存里同款几件 */ pieces: number };
export type MarketPriceBody = { title: string; sku?: string | null; source: MarketSource; price: string; currency?: string; url?: string | null; day?: string };
