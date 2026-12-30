/**
 * v3 进销存接口的请求和响应（M14）。前后端都从这里引用类型，别各写一份。
 *
 * 敏感字段靠名字认：凡是买入价、成本、利润，字段名必须在 COST_KEYS / PROFIT_KEYS 里，
 * 帮手的响应由 server/services/stock/redact.ts 的 projectForRole 按名字整个删掉。卖价帮手能看。
 * 金额都是人民币文字（"123.45"），null = 不知道，不能当 0 显示。
 */
import type { SaleStatus } from "../domain/costing.ts";
import type { LightPackage } from "../domain/packageLight.ts";
import type { PackageRoute } from "../domain/packageRoute.ts";
import type { SaleState, StockPlace, StockStatus, TodoKind } from "../domain/stock.ts";

export const COST_KEYS = ["paid", "cost", "costLines", "capital", "uncosted", "costTotal"] as const;
export const PROFIT_KEYS = ["profit", "profitMonth", "byBrand", "byChannel", "months"] as const;

/** 手 = 你手动定的；邮 = 邮件里的；轨 = 轨迹里实际发生的；估 = 按历史估的 */
export type DateSource = "manual" | "mail" | "track" | "estimate";
export type ArrivalDate = { kind: "warehouse" | "inhand"; day: string | null; source: DateSource | null; actual: boolean; /** 过了这天还没到，过了几天；没过就没有这一项 */ overdue?: number };

export type UnitCost = { item: string | null; fees: string; total: string | null; /** 旧货、有费用没汇率，或标价是借同名那件的 */ approx: boolean; feesByCount: boolean };

/** 算状态灯和停更要的几样，只有物流，没有金额 */
export type StockPackage = LightPackage & { id: string; carrier: string | null };

export type StockUnitView = {
  id: string;
  orderId: string;
  orderNo: string | null;
  platform: string;
  name: string;
  /** 第几件 / 共几件 */
  seq: number;
  of: number;
  orderedDay: string;
  /** 没有下单日期，这一天是录入的日子 */
  dayRecorded?: true;
  /** 商品图缩略图地址，没有是 null */
  thumb: string | null;
  brand: { id: string; name: string; source: "auto" | "manual" } | null;
  category: { id: string; name: string; parentName: string | null } | null;
  place: StockPlace;
  saleState: SaleState;
  status: StockStatus;
  needsCheck: boolean;
  surplus: boolean;
  /** 开始用进销存之前的旧货 */
  old: boolean;
  route: PackageRoute;
  forwarder: string | null;
  packageId: string | null;
  carrier: string | null;
  trackingNo: string | null;
  stage: string | null;
  latestSummary: string | null;
  /** 在哪个包裹；还没分到包裹的是可能在的那几个，单里没有包裹是空的。停更随时间变，用的时候现算 */
  packages: StockPackage[];
  /** 直邮一个（inhand），转运两个（warehouse、inhand） */
  dates: ArrivalDate[];
  receivedAt: string | null;
  sku: string | null;
  listingId: string | null;
  listPrice: string | null;
  channelIds: string[];
  listedAt: string | null;
  /** 上架几天了；没上架是 null */
  listedDays: number | null;
  /** 这一件用的压货天数（品牌 > 分类 > 上级分类 > 全局） */
  unsoldLimit: number;
  unsold: boolean;
  sale: { id: string; channelName: string | null; price: string; units: number; status: SaleStatus; soldDay: string; shipped: boolean } | null;
  /** 买入实付摊到这一件（原币），成本级 */
  paid: { amount: string; currency: string } | null;
  cost: UnitCost | null;
  /** 单件卖出才有；组合卖出看整笔 */
  profit: string | null;
  rowVersion: number;
};

export type Capital = { transit: string; warehouse: string; inhand: string; total: string };

export type StockQuery = {
  q?: string;
  status?: StockStatus | "all" | "instock";
  todo?: TodoKind;
  site?: string;
  brand?: string;
  category?: string;
  channel?: string;
  route?: PackageRoute;
  /** 只看这一单的 */
  order?: string;
  /** 没填成本的 */
  uncosted?: boolean;
  /** 不含旧货 */
  hideOld?: boolean;
  sort?: "new" | "old" | "cost" | "listed";
  page?: number;
  size?: number;
};

export type StockPage = {
  ok: true;
  units: StockUnitView[];
  total: number;
  page: number;
  size: number;
  counts: Record<StockStatus | "all" | "instock", number>;
  /** 筛选框里能选的（按全部库存算，不随筛选变） */
  facets: { sites: string[]; brands: { id: string; name: string }[]; categories: { id: string; name: string }[] };
  /** 占用资金：没卖出、没出库的件 */
  capital?: Capital;
  /** 占用资金里没算进去的件数（没填成本） */
  uncosted?: number;
};

export type CostLine = { label: string; /** 原币写法和汇率，如 "¥12,800 日元 × 0.0482" */ detail: string; cny: string | null };
export type StockMove = { at: string; from: string | null; to: string; reason: string; note: string | null; actor: string };

/** 件数、商品、金额和邮件里写的对不上的一单。 */
export type MailFixLine = { itemId: string | null; name: string; /** 现在记的件数；null = 没记这件商品 */ from: number | null; to: number; /** 分开买的同名另外几行一共几件：from、to 里算了，改的时候不动 */ besides?: number; unitPrice: string | null; /** 改成一样件数的同名几行 */ repeats?: string[]; /** 单价补到哪几行 */ priceRows?: string[] };
/** 信里写的比单上同名几行加起来少：可能是同一样记重了，也可能真是分开买的。不自动改，只叫人看一眼。 */
export type MailFixLook = { name: string; /** 单上几行、一共几件 */ rows: number; have: number; /** 信里几件 */ said: number };
export type MailFix = { orderId: string; orderNo: string | null; platform: string; name: string; lines: MailFixLine[]; /** 只叫人看一眼的；lines 是空的、amount 也没有，就是只有这个，不能点「改」 */ looks?: MailFixLook[]; amount: { amount: string; currency: string; /** 原来登记的；null = 空着 */ from: string | null; /** 这个数怎么来的，如「2 封发货信加起来」 */ what?: string } | null };

/** 没登记金额、算不出成本的一单（补价格窗口的一行）。只有能看成本的角色拿得到。 */
export type UnpricedOrder = {
  orderId: string; orderNo: string | null; platform: string; name: string;
  /** 商品有几种、整单一共几件 */
  kinds: number; pieces: number;
  thumb: string | null; orderedDay: string;
  /** 没有下单日期，这一天是录入的日子 */
  dayRecorded?: true;
  /** 站点默认币种；不是亚马逊的用登记的 */
  currency: string;
  /** 里面有没卖出的件，补了会算进占用资金；false = 都卖出了，补了只影响利润 */
  held: boolean;
  /** 邮件里写过、但拿不准是不是整单实付的金额（拿得准的已经自动补了） */
  mailed: MailedAmount[];
};
/** `what` = 邮件里管它叫什么，如「小计加进口费押金」 */
export type MailedAmount = { amount: string; currency: string; what: string };
export type UnpricedOrders = { ok: true; orders: UnpricedOrder[]; /** 有金额、只是那天没有汇率的单数，不用补 */ noRate: number };

export type StockUnitDetail = {
  ok: true;
  unit: StockUnitView;
  /** 成本怎么来的：商品价、分摊的转运费、税… */
  costLines?: CostLine[];
  moves: StockMove[];
  sales: SaleView[];
};

export type ListUnitsBody = { unitIds: string[]; price?: string | null; channelIds?: string[] };
export type ListUnitsResult = { ok: true; listings: { id: string; sku: string; title: string; units: number }[] };

export type SalesChannelView = {
  id: string;
  name: string;
  feeRate: string | null;
  hasSkuField: boolean;
  importMapping: Record<string, string>;
  disabled: boolean;
};

export type SaleView = {
  id: string;
  channel: { id: string; name: string } | null;
  soldDay: string;
  price: string;
  platformFee: string;
  shippingFee: string;
  shippedDay: string | null;
  externalOrderNo: string | null;
  status: SaleStatus;
  source: "manual" | "import";
  note: string | null;
  units: { id: string; name: string; thumb: string | null; sku: string | null; place: StockPlace; needsCheck: boolean; cost?: UnitCost | null }[];
  /** 整笔的成本合计；有件没填成本是 null */
  costTotal?: string | null;
  profit?: string | null;
  rowVersion: number;
};

export type SellBody = {
  unitIds: string[];
  channelId: string;
  /** 整笔成交价 */
  price: string;
  /** 不填按渠道默认费率算 */
  platformFee?: string;
  soldDay?: string;
  externalOrderNo?: string;
  /** 当场就发货了：填运费和日期 */
  shippingFee?: string;
  shippedDay?: string;
  note?: string;
};
/** 卖到哪一步：没发货 / 已经发货 / 已经交易成功（帮手不能选最后一个，和「交易成功」按钮一样） */
export type SoldState = "unshipped" | "shipped" | "done";
/** 一次记一批：渠道、日期、状态共用，每件各是一笔。整批全部成功或者一笔都不写。 */
export type BatchSellRow = { unitId: string; price: string; /** 不填按渠道费率算 */ platformFee?: string; shippingFee?: string };
export type BatchSellBody = { channelId: string; soldDay?: string; state: SoldState; rows: BatchSellRow[] };
/** 失败时说清是哪一行：row 从 1 数，reason 不带行号 */
export type BatchSellFail = { ok: false; message: string; row?: number; unitId?: string; reason?: string };
export type PatchSaleBody = Partial<Omit<SellBody, "unitIds">> & { rowVersion: number };
export type ReturnBody = { platformFee?: string; shippingFee?: string; needsCheck?: boolean };

export type SalesPage = { ok: true; sales: SaleView[]; total: number; page: number; size: number; counts: Record<SaleStatus | "toship" | "all", number> };

export type MonthProfit = { month: string; expected: string; realized: string; loss: string; revenue: string; count: number; /** 有几笔没填成本，没算进来 */ unknown: number };
export type GroupProfit = { key: string; name: string; revenue: string; profit: string; count: number; /** 含组合卖出，按成本比例拆的 */ combined: boolean };
/** 清单上每单的成本：几件加起来；uncosted = 里面没填成本的件数。 */
export type OrderCosts = Record<string, { cost: string | null; units: number; uncosted: number; approx: boolean }>;

export type SalesSummary = { ok: true; year: number; years: number[]; months?: MonthProfit[]; byChannel?: GroupProfit[]; byBrand?: GroupProfit[] };

/** 导入表格：每行已经按渠道的列对应读成这几个字段（文字原样）。 */
export type ImportRow = { row: number; externalOrderNo: string; sku?: string; title?: string; price: string; platformFee?: string; status?: string; soldAt?: string; quantity?: string };
export type ImportAction = "create" | "update" | "skip" | "confirm_return" | "confirm_same" | "unmatched" | "invalid";
export type ImportLine = {
  /** 一笔（一个外部单号），可能由几行合成 */
  externalOrderNo: string;
  rows: number[];
  action: ImportAction;
  /** 为什么：对不上、已经是最新… */
  reason: string;
  title: string;
  price: string;
  platformFee: string;
  soldDay: string;
  statusText: string;
  saleId: string | null;
  units: { id: string; name: string; sku: string | null }[];
  /** 对不上时缺几件，要手选 */
  need: number;
  /** 看板里手动记过、没填订单号的一笔，同价、日期相近：可能是同一笔（v3.6.0） */
  twin?: { saleId: string; soldDay: string; name: string };
};
export type ImportPreview = { ok: true; lines: ImportLine[]; counts: Record<ImportAction, number> };
/** choices：对不上的手选件；returns：确认货已收到的退货单号；same：订单号 → 就是看板里的哪一笔，"new" = 不是，另记 */
export type ImportCommitBody = { channelId: string; fileName?: string; rows: ImportRow[]; choices: Record<string, string[]>; returns: string[]; same?: Record<string, string> };

/** `no`：第几件 */
export type TodoPiece = { id: string; no: number };
export type TodoItem = { kind: TodoKind; /** 点开去哪 */ unitId?: string; /** 同一单里一样的几件并成了一行（v3.13）：是哪几件，unitId 是头一件。只有一件的不带 */ pieces?: TodoPiece[]; packageId?: string; orderId?: string; saleId?: string; title: string; detail: string; thumb: string | null; /** 要你办的：这一行是哪几封信（最近的在前），发件人不对劲时要提醒的话。没有 = 不是信，是包裹轨迹写着在等收件人办 */ mail?: { reviewIds: string[]; /** 最近那封信，给「看原信」用 */ mailId: string; warning: string | null; /** 信里没说、轨迹另外写着要办的（v3.17.0）：点了「办好了」也还留着，包裹是 packageId 那个 */ left?: string } };
/** `total`：一共几件（按包裹、按单算的是几个），并成一行的几件都算，比行数多 */
export type TodoGroup = { kind: TodoKind; total: number; items: TodoItem[] };
export type BoardToday = {
  ok: true;
  day: string;
  todoTotal: number;
  todos: TodoGroup[];
  /** 旧货还没整理的件数（到手未上架里不算它们） */
  oldUnsorted: number;
  capital?: Capital;
  uncosted?: number;
  profitMonth?: { expected: string; realized: string; unknown: number };
  summary: { kind: "daily" | "weekly"; period: string; content: string; createdAt: string } | null;
};

export type BrandView = { id: string; name: string; aliases: string[]; unsoldDays: number | null; units: number };
export type StockSettings = { ok: true; realizeDays: number; unsoldDays: number };
