/**
 * v3.1 卖出表格导入的规则（需求 R2.6、§7.2、复审 A8）。浏览器用它认列、挑出要送的几列；
 * 服务端用同一份重新算每一笔该怎么记，不看浏览器的结论。这里不读库也不写库。
 *
 * 平台真实导出的表头没有样本核实过，所以别名放得宽，认不出就让用户在页面上指定，再存到渠道。
 */
import type { ImportAction, ImportLine, ImportPreview, ImportRow } from "../contracts/stock.ts";
import { centsText, feeFromRate, toCents, type SaleStatus } from "./costing.ts";
import { skuKey, type SaleState } from "./stock.ts";

/** 一次最多几行：再多一个事务要写很久，看板会卡住。 */
export const MAX_SALES_IMPORT_ROWS = 1000;
/** 一笔最多几件，和 sales.ts 的上限一致。 */
export const MAX_SALE_UNITS = 200;
/** 每一格最长多少字，浏览器先截，服务端再查。 */
export const MAX_IMPORT_CELL = 300;

/* ---------------- 认列 ---------------- */

export type ImportField = "externalOrderNo" | "sku" | "title" | "quantity" | "price" | "platformFee" | "status" | "soldAt";
/** 列对应：字段 → 表头文字。空文字 = 用户说了不用这一列，别再自动猜。 */
export type ImportMapping = Partial<Record<ImportField, string>>;

export const IMPORT_FIELDS: readonly { key: ImportField; label: string; required?: boolean; hint: string }[] = [
  { key: "externalOrderNo", label: "订单号", required: true, hint: "同一个订单号的几行合成一笔" },
  { key: "price", label: "成交价", required: true, hint: "买家实付，不是商品单价" },
  { key: "sku", label: "商家编码", hint: "上架时看板给的编码；没有就手动选是哪件" },
  { key: "title", label: "商品名", hint: "只用来给你核对" },
  { key: "quantity", label: "数量", hint: "没有就按 1 件" },
  { key: "platformFee", label: "平台手续费", hint: "没有就按渠道的费率算" },
  { key: "status", label: "订单状态", hint: "再次导入时靠它更新" },
  { key: "soldAt", label: "成交时间", hint: "决定利润算在哪个月" },
];
const FIELD_KEYS = IMPORT_FIELDS.map((f) => f.key);
export const isImportField = (v: string): v is ImportField => (FIELD_KEYS as string[]).includes(v);

type Aliases = Partial<Record<ImportField, string[]>>;
/** 排在前面的先认。三份都是常见叫法，不代表和平台现在的导出一致。 */
const TAOBAO: Aliases = {
  externalOrderNo: ["主订单编号", "主订单号", "订单编号"],
  sku: ["商家编码", "外部系统编号", "商家外部编码"],
  title: ["宝贝标题", "商品标题", "宝贝名称"],
  quantity: ["宝贝总数量", "宝贝数量", "购买数量"],
  price: ["买家实际支付金额", "买家实付金额", "买家实付", "实付款", "买家应付货款"],
  platformFee: ["平台服务费", "技术服务费", "软件服务费", "佣金"],
  status: ["订单状态", "交易状态"],
  soldAt: ["订单付款时间", "付款时间", "订单创建时间"],
};
const JD: Aliases = {
  externalOrderNo: ["订单号", "父订单号", "订单编号"],
  sku: ["商家skuid", "商家sku", "货号", "商品编码"],
  title: ["商品名称", "商品名"],
  quantity: ["订购数量", "商品数量", "数量"],
  price: ["用户实付金额", "实付金额", "应付金额", "结算金额"],
  platformFee: ["平台佣金", "佣金", "交易服务费"],
  status: ["订单状态"],
  soldAt: ["付款确认时间", "付款时间", "下单时间"],
};
const COMMON: Aliases = {
  externalOrderNo: ["订单编号", "订单号", "交易编号", "交易号", "订单id", "外部单号", "orderno", "ordernumber", "orderid"],
  sku: ["商家编码", "自定义编码", "外部编码", "sku编码", "skucode", "货号", "编码", "sku"],
  title: ["商品名称", "商品名", "商品标题", "标题", "品名", "商品", "宝贝", "itemname", "productname", "title", "item"],
  quantity: ["数量", "件数", "购买数量", "qty", "quantity"],
  price: ["成交价", "成交金额", "实付金额", "实收金额", "实收款", "支付金额", "付款金额", "订单金额", "总金额", "成交总额", "售价", "金额", "paidamount", "totalamount", "amount", "price"],
  platformFee: ["平台手续费", "手续费", "服务费", "平台费用", "扣点", "commission", "platformfee", "servicefee", "fee"],
  status: ["订单状态", "交易状态", "状态", "orderstatus", "status"],
  soldAt: ["成交时间", "付款时间", "支付时间", "下单时间", "创建时间", "成交日期", "付款日期", "下单日期", "日期", "时间", "paidat", "orderdate", "date"],
};

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s_\-/\\|:·.,，。、()（）[\]【】#*"'‘’“”]/g, "");

/** 只是「包含」别名时，带这些字的不是要找的那一列。 */
const NOT_THIS: Partial<Record<ImportField, RegExp>> = {
  externalOrderNo: /子订单|支付|退款|物流|快递|运单|流水/,
  sku: /条码|数量|名称/,
  title: /属性|链接|图|数量|价|金额|编码|编号|id|类目|状态/,
  quantity: /种类|退/,
  price: /单价|退款|运费|邮费|优惠|红包|积分|折扣|手续费|佣金|成本|原价|标价|补贴|服务费/,
  platformFee: /退|率/,
  status: /退款|物流|售后|评价|发票|付款|支付/,
  soldAt: /发货|收货|结束|确认|关闭|退款|预约|修改|截止|到账|结算/,
};

const PRIVATE_WORDS =
  /姓名|收货人|收件|收货(信息|地址|电话|手机)|联系人|联系方式|联系电话|电话|手机|地址|省份|城市|区县|街道|邮编|邮政|邮箱|旺旺|会员|昵称|账号|帐号|账户|帐户|用户名|用户id|买家|客户|顾客|付款人|下单人|购买人|实名|证件|身份|微信|留言|备注|抬头|税号|phone|mobile|telephone|address|email|receiver|recipient|consignee|buyer|customer|nick|wechat|zipcode|postcode|remark|note|memo/;
const PRIVATE_EXACT = /^(省|市|区|县|省市|省市区|tel|zip|name|qq)$/;
/** 「买家实际支付金额」「买家付款时间」这类带「买家」但不是个人资料。 */
const NOT_PRIVATE = /金额|货款|实付|应付|已付|实收|费|时间|日期|数量|价格|单价|成交价|amount|paid|price|date|time/;

/** 这一列是买家的个人资料（姓名、电话、地址、旺旺名、留言…）：读完就丢，不显示、不送出浏览器。 */
export function isPrivateHeader(header: string): boolean {
  const n = norm(header);
  return PRIVATE_EXACT.test(n) || (PRIVATE_WORDS.test(n) && !NOT_PRIVATE.test(n));
}

function aliasesFor(channelName: string): Record<ImportField, string[]> {
  const order = /京东|jd/i.test(channelName) ? [JD, TAOBAO, COMMON] : [TAOBAO, JD, COMMON];
  return Object.fromEntries(FIELD_KEYS.map((k) => [k, [...new Set(order.flatMap((a) => a[k] ?? []).map(norm))]])) as Record<ImportField, string[]>;
}

/** 猜列对应：渠道存过的优先，其次名字一样的，最后是名字里包含的。买家资料那几列不会被选中。 */
export function guessMapping(headers: readonly string[], saved: Readonly<Record<string, string>> = {}, channelName = ""): ImportMapping {
  const out: ImportMapping = {};
  const names = headers.map((h) => (h.trim() && !isPrivateHeader(h) ? norm(h) : ""));
  const used = new Set<number>();
  const take = (field: ImportField, i: number) => {
    if (i < 0) return false;
    out[field] = headers[i]!;
    used.add(i);
    return true;
  };
  for (const f of FIELD_KEYS) {
    const want = saved[f];
    if (want === "") out[f] = "";
    else if (want) take(f, names.findIndex((n, i) => !used.has(i) && n !== "" && n === norm(want)));
  }
  const aliases = aliasesFor(channelName);
  for (const exact of [true, false]) {
    for (const f of FIELD_KEYS) {
      if (out[f] !== undefined) continue;
      for (const a of aliases[f]) {
        if (!exact && a.length < 3) continue;
        if (take(f, names.findIndex((n, i) => !used.has(i) && n !== "" && (exact ? n === a : n.includes(a) && !NOT_THIS[f]?.test(n))))) break;
      }
    }
  }
  return out;
}

export type SalesSheet = {
  headers: string[];
  cells: string[][];
  /** cells[0] 在原表格里是第几行 */
  firstRow: number;
  /** 丢掉了几列买家资料 */
  dropped: number;
};

/**
 * 从读好的表格里找表头，同时把买家资料那几列整列丢掉：返回的内容里已经没有它们。
 * 前 20 行里认得最多列的那行当表头，一列都认不出就当第一行是表头，由用户指定。
 */
export function readSalesSheet(table: readonly (readonly string[])[], saved: Readonly<Record<string, string>> = {}, channelName = ""): SalesSheet | null {
  if (!table.length) return null;
  let at = 0;
  let best = 0;
  for (let i = 0; i < Math.min(20, table.length); i++) {
    const n = Object.values(guessMapping(table[i]!.map((c) => c ?? ""), saved, channelName)).filter(Boolean).length;
    if (n > best) [best, at] = [n, i];
  }
  const width = table.slice(at).reduce((m, r) => Math.max(m, r.length), 0);
  const seen = new Set<string>();
  const keep: number[] = [];
  const headers: string[] = [];
  let dropped = 0;
  for (let i = 0; i < width; i++) {
    const raw = cleanCell(table[at]![i]);
    if (raw && isPrivateHeader(raw)) {
      dropped++;
      continue;
    }
    // 没有表头的文件，第一行就是数据：带长数字、邮箱的格子不拿来当列名显示
    let label = raw && raw.length <= 40 && !/\d{5,}|@/.test(raw) ? raw : `第 ${i + 1} 列`;
    if (seen.has(label)) label = `${label}（第 ${i + 1} 列）`;
    seen.add(label);
    keep.push(i);
    headers.push(label);
  }
  return { headers, cells: table.slice(at + 1).map((r) => keep.map((i) => r[i] ?? "")), firstRow: at + 2, dropped };
}

/** 按列对应取出要送给服务端的行：只有对应上的那几列，别的一概不带。 */
export function toImportRows(sheet: SalesSheet, mapping: ImportMapping): ImportRow[] {
  const index = FIELD_KEYS.map((f) => [f, mapping[f] ? sheet.headers.indexOf(mapping[f]!) : -1] as const).filter(([, i]) => i >= 0);
  const out: ImportRow[] = [];
  sheet.cells.forEach((cells, r) => {
    const values = Object.fromEntries(index.map(([f, i]) => [f, cleanCell(cells[i]).slice(0, MAX_IMPORT_CELL)])) as Partial<Record<ImportField, string>>;
    if (!Object.values(values).some(Boolean)) return;
    out.push({ ...values, row: sheet.firstRow + r, externalOrderNo: values.externalOrderNo ?? "", price: values.price ?? "" });
  });
  return out;
}

/* ---------------- 读一格 ---------------- */

/** 去掉制表符、看不见的字符，以及为了不让 Excel 改数字加的 ="123"、'123 写法。 */
export function cleanCell(v: unknown): string {
  let s = String(v ?? "").replace(/[\p{Cc}\p{Cf}\u00a0\u3000]/gu, " ").trim();
  const wrapped = /^=\s*"([\s\S]*)"$/.exec(s);
  if (wrapped) s = wrapped[1]!.replace(/""/g, '"').trim();
  else if (/^=\s*[\d.]+$/.test(s)) s = s.slice(1).trim();
  if (/^['‘’`]/.test(s)) s = s.replace(/^['‘’`]+|['‘’`]+$/g, "").trim();
  return s;
}

const EXCEL_TIP = "请重新从平台导出，直接把原文件拖进来，不要先用 Excel 打开再保存；一定要打开的话，先把订单号那一列设成「文本」。";

export type OrderNoResult = { no: string; problem: null } | { no: null; problem: string };
export function readOrderNo(raw: unknown): OrderNoResult {
  const s = cleanCell(raw).normalize("NFKC").replace(/\s+/g, "");
  const bad = (problem: string): OrderNoResult => ({ no: null, problem });
  if (!s) return bad("没有订单号。如果它和上一行是同一单，请在表格里把订单号补上再导");
  const sci = /^(\d)(?:\.(\d+))?e\+?(\d+)$/i.exec(s);
  if (sci) {
    // 有的导出工具把 12 位单号写成 1.23456789012E11，一位没丢；位数对不上的就是丢了
    const digits = sci[1]! + (sci[2] ?? "");
    if (digits.length === Number(sci[3]) + 1 && digits.length <= 15) return { no: digits, problem: null };
    return bad(`订单号被 Excel 变成了「${s.slice(0, 30)}」，后面几位已经丢了。${EXCEL_TIP}`);
  }
  const no = s.replace(/^(\d+)\.0+$/, "$1");
  if (no.length > 80) return bad("订单号太长，看看是不是选错了列");
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-:/#]*$/.test(no) || !/\d/.test(no)) return bad(`「${s.slice(0, 20)}」不像订单号`);
  return { no, problem: null };
}

/** Excel 只留 15 位有效数字，18、19 位的单号后面会全变成 0。 */
const zeroTail = (no: string) => /^\d{18,}$/.test(no) && /^0+$/.test(no.slice(15));

const BLANK = /^(-+|—+|\/|无|null|暂无|n\/a)$/i;

/** 金额 → 分。空的是 null；读不出是 undefined。 */
export function readMoney(raw: unknown): number | null | undefined {
  const s = cleanCell(raw).normalize("NFKC");
  if (!s || BLANK.test(s)) return null;
  const t = s.replace(/[¥元]|人民币|cny|rmb/gi, "").replace(/\s+/g, "");
  if (!/^[+-]?(\d{1,9}|\d{1,3}(,\d{3}){1,2})(\.\d{1,6})?$/.test(t)) return undefined;
  return toCents(t.replace(/[+,]/g, "")) ?? undefined;
}

function readQuantity(raw: unknown): number | undefined {
  const s = cleanCell(raw).normalize("NFKC");
  if (!s || BLANK.test(s)) return 1;
  const m = /^[x×*]?\s*(\d{1,4})(?:\.0+)?\s*[件个只台套]?$/i.exec(s);
  return m && Number(m[1]) > 0 ? Number(m[1]) : undefined;
}

const SHANGHAI_MS = 8 * 3_600_000;
export const shanghaiDayOf = (ms: number) => new Date(ms + SHANGHAI_MS).toISOString().slice(0, 10);

/** 时间按北京时间读，返回毫秒。空的是 null；读不出（含「12/21/2026」这种分不清月日的）是 undefined。 */
export function readTime(raw: unknown): number | null | undefined {
  const s = cleanCell(raw).normalize("NFKC");
  if (!s || BLANK.test(s)) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    // Excel 的日期序号：40000 是 2009 年，60000 是 2064 年
    return n >= 40000 && n < 60000 ? Date.UTC(1899, 11, 30) + Math.round(n * 86_400_000) - SHANGHAI_MS : undefined;
  }
  const m =
    /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]*(\d{1,2})[:时](\d{1,2})(?:[:分](\d{1,2})(?:\.\d+)?秒?)?分?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s) ??
    /^(\d{4})(\d{2})(\d{2})(?:\s?(\d{2}):?(\d{2}):?(\d{2}))?$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d, h, mi, sec] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0)) as [number, number, number, number, number, number];
  const utc = Date.UTC(y, mo - 1, d, h, mi, sec);
  const back = new Date(utc);
  if (y < 2000 || h > 23 || mi > 59 || sec > 59 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return undefined;
  const zone = m[7]?.toUpperCase();
  if (!zone) return utc - SHANGHAI_MS;
  if (zone === "Z") return utc;
  const off = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2));
  return utc - (zone[0] === "-" ? -off : off) * 60_000;
}

/* ---------------- 订单状态 ---------------- */

export type OrderState = "unpaid" | "paid" | "shipped" | "success" | "closed" | "refunded" | "refunding" | "unknown";

/** 状态文字归类；没把握的一律 unknown，由页面说明，不猜。先后顺序有讲究：「等待卖家发货」里也有「发货」。 */
export function classifyStatus(raw: string): OrderState {
  const s = raw.normalize("NFKC").toLowerCase().replace(/[\s,，。;；()（）[\]【】]/g, "");
  if (!s) return "unknown";
  if (/退款|退货|refund|return/.test(s)) {
    if (/部分|失败|拒绝|关闭|撤销|取消|partial|reject|fail|无退款|没有|未退/.test(s)) return "unknown";
    if (/成功|完成|已退|全额|refunded|returned/.test(s) && !/中$|申请|待|处理/.test(s)) return "refunded";
    return "refunding";
  }
  // 售后也可能是换货、维修，「售后完成」不等于退款
  if (/售后/.test(s)) return /中$|申请|待|处理/.test(s) ? "refunding" : "unknown";
  if (/关闭|取消|作废|closed|cancel/.test(s)) return /(申请|待|未)(取消|关闭)|(取消|关闭)中/.test(s) ? "unknown" : "closed";
  if (/(未|待|等待).{0,4}(付款|支付)|unpaid|(pending|awaiting)payment/.test(s)) return "unpaid";
  if (/(待|等待).{0,4}(确认收货|收货|确认|签收)|部分(签收|收货)/.test(s)) return "shipped";
  if (/交易成功|交易完成|订单完成|^已?完成$|已确认收货|待评价|已评价|^成功$|completed?$|^success/.test(s)) return "success";
  if (/部分.{0,2}(发货|出库)/.test(s)) return "paid";
  if (/已.{0,2}(发货|出库|发出|签收|揽收)|运输中|派送中|配送中|^shipped|delivered|intransit/.test(s)) return "shipped";
  if (/(待|等待|未).{0,4}(发货|出库|揽收)|已.{0,2}(付款|支付)|付款成功|支付成功|^paid|toship|unshipped|awaitingshipment/.test(s)) return "paid";
  return "unknown";
}

/* ---------------- 每一笔怎么记 ---------------- */

/** 库存里的一件；StockUnitView 直接能当它用。 */
export type ImportUnit = { id: string; name: string; sku: string | null; saleState: SaleState; surplus: boolean; needsCheck: boolean; receivedAt: string | null; orderedDay: string; seq: number };

/** 上一次导入时表格上的金额（分）。看板现在的数和它一样 = 没人手改过，表格变了就跟着改。 */
export type SeenMoney = { price: number | null; fee: number | null; /** 手续费不在表格里，是按费率算的 */ byRate: boolean };

export type ImportSale = {
  id: string;
  externalOrderNo: string;
  status: SaleStatus;
  price: string;
  platformFee: string;
  shipped: boolean;
  unitIds: readonly string[];
  seen: SeenMoney | null;
};

/** 要对数据库做的一步，由 server/services/sales/import.ts 照着调 sales.ts。 */
export type ImportStep =
  | { kind: "create"; unitIds: string[]; price: string; platformFee: string; soldAt: number; shippedDay: string | null; status: "expected" | "realized" }
  | { kind: "patch"; price?: string; platformFee?: string; /** 手动记的那笔补上订单号 */ externalOrderNo?: string }
  | { kind: "ship" }
  | { kind: "realize" }
  | { kind: "cancel" }
  | { kind: "return"; platformFee?: string };

/** 同一个渠道里手动记的、没填订单号的一笔。 */
export type LooseSale = Omit<ImportSale, "externalOrderNo" | "seen"> & { soldDay: string };
/** 成交日期差这么多天以内才问是不是同一笔 */
export const TWIN_DAYS = 31;

export type PlannedLine = ImportLine & {
  steps: ImportStep[];
  /** 带来的手选件用不上了（被别处卖掉、不够件数）：提交时整批停下 */
  choiceFailed: boolean;
  seen: SeenMoney | null;
};

export type PlanInput = {
  rows: readonly ImportRow[];
  feeRate: string | null;
  units: readonly ImportUnit[];
  /** 这个渠道里已有的卖出 */
  sales: readonly ImportSale[];
  /** 别的渠道里已经有的单号 → 渠道名：多半是选错了渠道 */
  elsewhere?: ReadonlyMap<string, string>;
  choices?: ReadonlyMap<string, readonly string[]>;
  returns?: ReadonlySet<string>;
  /** 手动记过、没填订单号的：同价、日期相近的先问，不自动再记一笔 */
  loose?: readonly LooseSale[];
  /** 问过的回答：订单号 → 卖出编号（是同一笔）或 "new"（不是） */
  same?: ReadonlyMap<string, string>;
  now: number;
};

const yuan = (c: number) => centsText(c)!;
const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n)}…` : s);
const uniq = <T>(list: readonly T[]) => [...new Set(list)];

/**
 * 同一单几行的金额怎么合。有的平台把整单金额重复写在每一行，有的每行写自己的：
 * - 只有一行有数：就是它；
 * - 整个文件里只要有一单几行的数不一样，说明这一列是按行写的，全部按行相加；
 * - 不然几行都一样的，当成整单金额重复写，只算一次，并提示核对。
 */
function combine(values: readonly (number | null)[], perRow: boolean, label: string): { cents: number | null; note: string | null } {
  const have = values.filter((v): v is number => v != null);
  if (!have.length) return { cents: null, note: null };
  const sum = have.reduce((a, b) => a + b, 0);
  if (have.length === 1 || !sum) return { cents: sum, note: null };
  if (perRow) return { cents: sum, note: `${label} ${have.length} 行相加` };
  return { cents: have[0]!, note: `${label} ${have.length} 行都是 ${yuan(have[0]!)}，当成整单金额只算一次，请核对` };
}
const differs = (values: readonly (number | null | undefined)[]) => uniq(values.filter((v) => v != null)).length > 1;

type Group = { no: string; rows: ImportRow[] };
type Money = { price: number | null; fee: number | null; hasFee: boolean; notes: string[] };

export function planSalesImport(input: PlanInput): PlannedLine[] {
  const { units, now } = input;
  const today = shanghaiDayOf(now);
  const byId = new Map(units.map((u) => [u.id, u]));
  const saleOf = new Map(input.sales.map((s) => [s.externalOrderNo, s]));
  const out: PlannedLine[] = [];

  const base = (g: Group): Omit<PlannedLine, "action" | "reason"> => {
    const titles = uniq(g.rows.map((r) => cleanCell(r.title)).filter(Boolean));
    return {
      externalOrderNo: g.no, rows: g.rows.map((r) => r.row), title: titles.length > 1 ? `${titles[0]} 等 ${titles.length} 种` : (titles[0] ?? ""),
      price: "", platformFee: "", soldDay: "", statusText: uniq(g.rows.map((r) => cleanCell(r.status)).filter(Boolean)).join(" / "),
      saleId: null, units: [], need: 0, steps: [], choiceFailed: false, seen: null,
    };
  };
  const push = (g: Group, action: ImportAction, reason: string, more: Partial<PlannedLine> = {}) => out.push({ ...base(g), action, reason, ...more });

  // 1. 按订单号合并
  const groups = new Map<string, Group>();
  const numbers = input.rows.map((r) => ({ r, res: readOrderNo(r.externalOrderNo) }));
  const long = uniq(numbers.map((n) => n.res.no).filter((no): no is string => no != null && /^\d{18,}$/.test(no)));
  // 所有长单号都以一串 0 结尾，不是巧合，是 Excel 改过；只有一个时提醒一句
  const cut = long.length > 1 && long.every(zeroTail);
  for (const { r, res } of numbers) {
    if (res.no == null || (cut && zeroTail(res.no))) {
      push({ no: cleanCell(r.externalOrderNo).slice(0, 80), rows: [r] }, "invalid", res.problem ?? `订单号后几位都变成了 0，是被 Excel 改过的。${EXCEL_TIP}`);
      continue;
    }
    const g = groups.get(res.no);
    if (g) g.rows.push(r);
    else groups.set(res.no, { no: res.no, rows: [r] });
  }
  const list = [...groups.values()];
  const perRowPrice = list.some((g) => differs(g.rows.map((r) => readMoney(r.price))));
  const perRowFee = list.some((g) => differs(g.rows.map((r) => readMoney(r.platformFee))));

  const moneyOf = (g: Group): Money | string => {
    const prices: (number | null)[] = [];
    const fees: (number | null)[] = [];
    for (const r of g.rows) {
      const p = readMoney(r.price);
      const f = readMoney(r.platformFee);
      if (p === undefined || (p ?? 0) < 0) return `第 ${r.row} 行的成交价「${short(cleanCell(r.price))}」读不出来`;
      if (f === undefined) return `第 ${r.row} 行的手续费「${short(cleanCell(r.platformFee))}」读不出来`;
      prices.push(p);
      // 有的账单把扣费写成负数
      fees.push(f == null ? null : Math.abs(f));
    }
    const p = combine(prices, perRowPrice, "成交价");
    const f = combine(fees, perRowFee, "手续费");
    return { price: p.cents, fee: f.cents, hasFee: f.cents != null, notes: [p.note, f.note].filter((x): x is string => Boolean(x)) };
  };

  // 2. 逐笔判断：已有的更新，新的留到第 3 步一起配件
  type Fresh = { g: Group; m: Money & { price: number }; state: OrderState | "none"; soldAt: number; dated: boolean; notes: string[]; wants: { key: string; sku: string; qty: number }[]; total: number; picked: string[]; problems: string[]; asked: boolean; twin?: ImportLine["twin"] };
  const fresh: Fresh[] = [];
  for (const g of list) {
    const texts = uniq(g.rows.map((r) => cleanCell(r.status)).filter(Boolean));
    const states = uniq(texts.map(classifyStatus));
    const notes: string[] = [];
    let state: OrderState | "none" = states[0] ?? "none";
    if (states.length > 1) {
      const moving = (["paid", "shipped", "success"] as const).filter((s) => states.includes(s));
      if (moving.length === states.length) {
        state = moving[0]!;
        notes.push("几行状态不一样，按还没走完的那行算");
      } else {
        push(g, "invalid", `同一单里几行的状态不一样（${short(texts.join("、"), 60)}），可能只退了其中几件，请到卖出页手动处理`);
        continue;
      }
    }
    const had = saleOf.get(g.no);
    if (state === "unknown") {
      push(g, "invalid", `看不懂订单状态「${short(texts.join("、"), 40)}」，没有记。可以在表格里改成「已付款」「已发货」「交易成功」「交易关闭」「已退款」再导`, { saleId: had?.id ?? null });
      continue;
    }
    if (had) {
      planUpdate(g, had, state, notes);
      continue;
    }
    if (state === "unpaid") push(g, "skip", "买家还没付款");
    else if (state === "refunding") push(g, "skip", "退款还在处理，等有结果了再导一次");
    else if (state === "closed" || state === "refunded") push(g, "skip", "已经关闭或退款，看板里也没记过，不用记");
    else if (input.elsewhere?.has(g.no)) push(g, "invalid", `这个订单号已经记在渠道「${input.elsewhere.get(g.no)}」里，看看是不是选错了渠道`, { choiceFailed: input.choices?.has(g.no) ?? false });
    else {
      const f = readFresh(g, state, notes);
      if (typeof f === "string") push(g, "invalid", f);
      else fresh.push(f);
    }
  }

  function readFresh(g: Group, state: OrderState | "none", notes: string[]): Fresh | string {
    const m = moneyOf(g);
    if (typeof m === "string") return m;
    if (m.price == null) return "没有成交价";
    const times = g.rows.map((r) => readTime(r.soldAt));
    if (times.includes(undefined)) return `成交时间「${short(cleanCell(g.rows[times.indexOf(undefined)]!.soldAt))}」读不出来，要像 2026-12-01 这样写`;
    let soldAt = times.find((t): t is number => t != null);
    if (soldAt == null) {
      if (g.rows.some((r) => r.soldAt !== undefined)) return "没有成交时间";
      soldAt = now;
      notes.push("表格里没有成交时间，按今天记");
    }
    if (shanghaiDayOf(soldAt) > today) return `成交时间 ${shanghaiDayOf(soldAt)} 比今天还晚`;
    const wants: Fresh["wants"] = [];
    for (const r of g.rows) {
      const qty = readQuantity(r.quantity);
      if (!qty) return `第 ${r.row} 行的数量「${short(cleanCell(r.quantity))}」读不出来`;
      const sku = cleanCell(r.sku);
      const key = BLANK.test(sku) ? "" : skuKey(sku);
      const same = wants.find((w) => w.key === key);
      if (same) same.qty += qty;
      else wants.push({ key, sku: key ? sku : "", qty });
    }
    const total = wants.reduce((a, w) => a + w.qty, 0);
    if (total > MAX_SALE_UNITS) return `一笔最多 ${MAX_SALE_UNITS} 件`;
    if (state === "none") notes.push("表格里没有订单状态，先按已付款、没发货记");
    if (zeroTail(g.no)) notes.push("订单号后几位都是 0，请核对是不是被 Excel 改过");
    if (m.price === 0) notes.push("成交价是 0，请核对");
    if (!m.hasFee) {
      m.fee = feeFromRate(m.price, input.feeRate);
      if (input.feeRate == null) notes.push("渠道没设费率，手续费按 0 记");
    }
    if (m.price > 0 && m.fee! > m.price) notes.push("手续费比成交价还高，请核对列选得对不对");
    return { g, m: m as Fresh["m"], state, soldAt: Math.min(soldAt, now), dated: times.some((t) => t != null), notes: [...notes, ...m.notes], wants, total, picked: [], problems: [], asked: input.choices?.has(g.no) ?? false };
  }

  function planUpdate(g: Group, had: ImportSale, state: OrderState | "none", notes: string[], twin?: NonNullable<ImportLine["twin"]>) {
    const text = base(g).statusText;
    const cur = { price: toCents(had.price)!, fee: toCents(had.platformFee)! };
    const more: Partial<PlannedLine> = {
      saleId: had.id, price: yuan(cur.price), platformFee: yuan(cur.fee), ...(twin ? { twin } : {}),
      units: had.unitIds.map((id) => byId.get(id)).filter((u): u is ImportUnit => Boolean(u)).map(({ id, name, sku }) => ({ id, name, sku })),
    };
    const alive = state === "none" || state === "paid" || state === "shipped" || state === "success";
    if (had.status === "returned" || had.status === "cancelled") {
      const label = had.status === "returned" ? "已退货" : "已取消";
      return push(g, "skip", alive && state !== "none" ? `看板里这笔${label}，表格写「${text}」，没有改；不对的话请手动处理` : `看板里这笔${label}，不再改动`, more);
    }
    if (state === "unpaid") return push(g, "skip", "表格写没付款，看板里已经记了卖出，没有改，请核对", more);
    if (state === "refunding") return push(g, "skip", "退款还在处理，等有结果了再导一次", more);
    const m = moneyOf(g);
    if (!alive) {
      if (!had.shipped && had.status === "expected") return push(g, "update", `表格写「${text}」，还没发货：取消这笔卖出，货放回库存`, { ...more, steps: [{ kind: "cancel" }] });
      const fee = typeof m !== "string" && m.hasFee ? { platformFee: yuan(m.fee!) } : {};
      return push(
        g,
        "confirm_return",
        `表格写「${text}」，但已经发过货。货收到了请勾上，记成退货${fee.platformFee ? `（退不回的手续费按表格的 ${fee.platformFee}）` : ""}；只退钱不退货的别勾，到卖出页改成交价`,
        { ...more, steps: input.returns?.has(g.no) ? [{ kind: "return", ...fee }] : [] },
      );
    }
    if (typeof m === "string") return push(g, "invalid", m, more);

    const seen: SeenMoney = { price: m.price ?? had.seen?.price ?? null, fee: had.seen?.fee ?? null, byRate: had.seen?.byRate ?? false };
    const patch: { price?: string; platformFee?: string; externalOrderNo?: string } = {};
    const did: string[] = [];
    if (twin) {
      patch.externalOrderNo = g.no;
      did.push("就是手动记的那一笔，填上订单号");
    }
    if (m.price != null && m.price !== cur.price) {
      if (had.seen?.price === cur.price) {
        patch.price = yuan(m.price);
        did.push(`成交价 ${yuan(cur.price)} → ${patch.price}`);
      } else if (had.seen?.price !== m.price) notes.push(`成交价在看板里是手动填的 ${yuan(cur.price)}，表格是 ${yuan(m.price)}，没有动`);
    }
    // 表格没有手续费：只有价格变了、原来又是按费率算的才重算；光改了渠道费率不回头改旧单
    const nextFee = m.hasFee ? m.fee! : patch.price && had.seen?.byRate ? feeFromRate(m.price!, input.feeRate) : null;
    if (nextFee != null) {
      seen.fee = nextFee;
      seen.byRate = !m.hasFee;
      if (nextFee !== cur.fee) {
        if (had.seen?.fee === cur.fee) {
          patch.platformFee = yuan(nextFee);
          did.push(`手续费 ${yuan(cur.fee)} → ${patch.platformFee}`);
        } else if (had.seen?.fee !== nextFee) notes.push(`手续费在看板里是手动填的 ${yuan(cur.fee)}，表格是 ${yuan(nextFee)}，没有动`);
      }
    }
    const steps: ImportStep[] = Object.keys(patch).length ? [{ kind: "patch", ...patch }] : [];
    if (state === "shipped" && had.status === "expected" && !had.shipped) {
      steps.push({ kind: "ship" });
      did.push("记为已发货");
    }
    if (state === "success" && had.status === "expected") {
      steps.push({ kind: "realize" });
      did.push("交易成功，利润转已实现");
    }
    if (steps.length) notes.push(...m.notes);
    push(g, steps.length ? "update" : "skip", [did.join("，") || "已经是最新", ...notes].join("；"), { ...more, steps, seen, price: patch.price ?? more.price!, platformFee: patch.platformFee ?? more.platformFee! });
  }

  // 手动记过的先问一句：一笔最多对一行，按「编码一样 → 日期最近」配
  const twins = pairTwins();
  for (const f of [...fresh]) {
    const t = twins.get(f.g.no);
    const said = input.same?.get(f.g.no);
    if (!t) {
      // 说过是同一笔，那一笔却没了：停下来重新看，不悄悄另记一笔
      if (said && said !== "new") {
        f.asked = true;
        f.problems.push("你选的那一笔卖出已经变了，请重新选");
      }
      continue;
    }
    const twin = { saleId: t.id, soldDay: t.soldDay, name: t.unitIds.map((id) => byId.get(id)?.name).filter(Boolean)[0] ?? "" };
    if (said === "new") {
      f.twin = twin;
      continue;
    }
    fresh.splice(fresh.indexOf(f), 1);
    if (said === t.id) planUpdate(f.g, { ...t, externalOrderNo: f.g.no, seen: null }, f.state, f.dated && shanghaiDayOf(f.soldAt) !== t.soldDay ? [`成交日期你记的是 ${t.soldDay}，表格是 ${shanghaiDayOf(f.soldAt)}，没有动`] : [], twin);
    else push(f.g, "confirm_same", "价格一样、日期相近，看板里那笔没填订单号。是同一笔就填上订单号，不会重复记", { price: yuan(f.m.price), platformFee: yuan(f.m.fee!), soldDay: shanghaiDayOf(f.soldAt), twin });
  }

  function pairTwins(): Map<string, LooseSale> {
    const pairs: { f: Fresh; s: LooseSale; other: number; days: number }[] = [];
    for (const f of fresh)
      for (const s of input.loose ?? []) {
        if (toCents(s.price) !== f.m.price || s.unitIds.length !== f.total) continue;
        const days = f.dated ? Math.abs(Date.parse(shanghaiDayOf(f.soldAt)) - Date.parse(s.soldDay)) / 86_400_000 : 0;
        if (days > TWIN_DAYS) continue;
        const have = s.unitIds.map((id) => skuKey(byId.get(id)?.sku)).filter(Boolean);
        const want = f.wants.map((w) => w.key).filter(Boolean);
        const known = have.length > 0 && want.length > 0;
        if (known && !want.some((k) => have.includes(k))) continue;
        pairs.push({ f, s, other: known ? 0 : 1, days });
      }
    pairs.sort((a, b) => a.other - b.other || a.days - b.days || a.f.g.rows[0]!.row - b.f.g.rows[0]!.row || a.s.id.localeCompare(b.s.id));
    const out = new Map<string, LooseSale>();
    const used = new Set<string>();
    for (const { f, s } of pairs) {
      if (out.has(f.g.no) || used.has(s.id)) continue;
      out.set(f.g.no, s);
      used.add(s.id);
    }
    return out;
  }

  // 3. 配件：先把手选的占住，再按成交先后、先进先出自动配
  const taken = new Map<string, string>();
  const free = (u: ImportUnit) => !u.surplus && (u.saleState === "listed" || u.saleState === "unlisted") && !taken.has(u.id);
  const shelf = new Map<string, ImportUnit[]>();
  for (const u of units) {
    const key = skuKey(u.sku);
    if (key) shelf.set(key, [...(shelf.get(key) ?? []), u]);
  }
  // 还在路上的没有入库时间，排在到手的后面；同时入库的先买先卖
  for (const l of shelf.values()) l.sort((a, b) => (a.receivedAt ?? "9").localeCompare(b.receivedAt ?? "9") || a.orderedDay.localeCompare(b.orderedDay) || a.seq - b.seq || a.id.localeCompare(b.id));

  for (const f of fresh) {
    for (const id of uniq(input.choices?.get(f.g.no) ?? [])) {
      const u = byId.get(id);
      const why = !u ? "选的件已经不在库存里了"
        : u.saleState === "sold" ? `「${short(u.name)}」已经在别处卖出了`
        : u.saleState === "written_off" ? `「${short(u.name)}」已经出库了`
        : u.surplus ? `「${short(u.name)}」的订单已取消或改少了`
        : taken.has(id) ? `「${short(u.name)}」已经配给订单 ${taken.get(id)} 了`
        : null;
      if (why) f.problems.push(why);
      else {
        taken.set(id, f.g.no);
        f.picked.push(id);
      }
    }
  }
  for (const f of [...fresh].sort((a, b) => a.soldAt - b.soldAt || a.g.rows[0]!.row - b.g.rows[0]!.row)) {
    const left = new Map(f.wants.map((w) => [w.key, w.qty]));
    let odd = 0;
    for (const id of f.picked) {
      const key = skuKey(byId.get(id)!.sku);
      if (key && left.get(key)) left.set(key, left.get(key)! - 1);
      else odd++;
    }
    const lack: string[] = [];
    // 手选的件出了问题就不再自动补，免得悄悄换成另一件
    if (!f.problems.length) {
      let room = f.total - f.picked.length;
      for (const w of f.wants) {
        if (!w.key || room <= 0) continue;
        const want = Math.min(left.get(w.key)!, room);
        const got = (shelf.get(w.key) ?? []).filter(free).slice(0, want);
        for (const u of got) {
          taken.set(u.id, f.g.no);
          f.picked.push(u.id);
        }
        room -= got.length;
        if (got.length < want) lack.push(shelf.has(w.key) ? `编码「${short(w.sku)}」可以卖的件不够，还缺 ${want - got.length} 件` : `看板里没有编码「${short(w.sku)}」`);
      }
    }
    const need = Math.max(0, f.total - f.picked.length);
    const price = yuan(f.m.price);
    const platformFee = yuan(f.m.fee!);
    const soldDay = shanghaiDayOf(f.soldAt);
    const more: Partial<PlannedLine> = {
      price, platformFee, soldDay, need,
      units: f.picked.map((id) => byId.get(id)!).map(({ id, name, sku }) => ({ id, name, sku })),
      choiceFailed: f.asked && (need > 0 || f.problems.length > 0),
      ...(f.twin ? { twin: f.twin } : {}),
    };
    if (need || f.problems.length) {
      if (!f.problems.length && f.wants.some((w) => !w.key)) lack.push("没有商家编码，请选是哪件");
      push(f.g, "unmatched", [...f.problems, ...lack, ...f.notes].join("；") || "请选是哪件", { ...more, need: Math.max(1, need) });
      continue;
    }
    if (f.picked.some((id) => byId.get(id)!.needsCheck)) f.notes.push("有件标着需验货，发货前先验");
    const shipped = f.state === "shipped" || f.state === "success";
    const how = odd ? `按你选的 ${f.picked.length} 件记` : `编码对上 ${f.picked.length} 件`;
    const next = f.state === "success" ? "，交易成功，直接记已实现" : shipped ? "，已发货" : "";
    push(f.g, "create", [`${how}${next}`, ...(f.picked.length > f.total ? [`表格写 ${f.total} 件，你选了 ${f.picked.length} 件`] : []), ...f.notes].join("；"), {
      ...more,
      seen: { price: f.m.price, fee: f.m.fee, byRate: !f.m.hasFee },
      // 表格里没有发货时间：新记的用成交那天
      steps: [{ kind: "create", unitIds: f.picked, price, platformFee, soldAt: f.soldAt, shippedDay: shipped ? soldDay : null, status: f.state === "success" ? "realized" : "expected" }],
    });
  }
  return out.sort((a, b) => a.rows[0]! - b.rows[0]!);
}

export const IMPORT_ACTIONS: readonly ImportAction[] = ["create", "update", "unmatched", "confirm_same", "confirm_return", "skip", "invalid"];

/** 去掉内部字段，变成给页面的预览。 */
export function toPreview(lines: readonly PlannedLine[]): ImportPreview {
  const counts = Object.fromEntries(IMPORT_ACTIONS.map((a) => [a, 0])) as ImportPreview["counts"];
  for (const l of lines) counts[l.action]++;
  return { ok: true, lines: lines.map(({ steps: _steps, choiceFailed: _failed, seen: _seen, ...line }) => line), counts };
}

/** 提交的结果：每一笔最后是怎么处理的。returned = 确认收到货、记成退货的笔数（也在 counts.confirm_return 里）。 */
export type ImportCommitResult = ImportPreview & { batchId: string; returned: number };
