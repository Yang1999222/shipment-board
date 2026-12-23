import { boardFetch } from "./boardFetch.ts";
import { FORWARDER_TABS, forwardingFor, stageOf, type ForwardingData } from "./forwardingApi.ts";
import type { Shipment } from "../types.ts";
import type { ShippingRate } from "../domain/shippingRate.ts";
import { matchWarehouse } from "../../shared/domain/warehouseMatch.ts";
import { freeDeadline } from "../domain/consolidationPreview.ts";
import { markFreshPage } from "./freshPage.ts";

/** 转运仓库（v2.18.0）。和 server/services/warehouses.ts 对应。 */
export type Warehouse = {
  id: string;
  code: string;
  name: string;
  /** 关联服务商；null = 自定义仓 */
  forwarder: string | null;
  country: string;
  city: string;
  address: string;
  recipient: string;
  phone: string;
  freeDays: number;
  overdueFee: number;
  overdueCurrency: string;
  noteTemplate: string | null;
  /** v2.50.0 合箱运费计费规则；null = 没设 */
  rate: ShippingRate | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

export type WarehouseInput = Omit<Warehouse, "id" | "createdAt" | "updatedAt">;

/** react-query key：转运仓库页、我的转运（选仓库）共用。 */
export const WAREHOUSES_KEY = ["warehouses"] as const;

export const WAREHOUSE_COUNTRIES = ["中国大陆", "中国香港", "中国台湾", "日本", "美国", "英国", "德国", "韩国", "澳大利亚", "其他"];

export const WAREHOUSE_CURRENCIES: { code: string; label: string; symbol: string }[] = [
  { code: "CNY", label: "人民币", symbol: "¥" },
  { code: "JPY", label: "日元", symbol: "JP¥" },
  { code: "USD", label: "美元", symbol: "$" },
  { code: "HKD", label: "港币", symbol: "HK$" },
  { code: "EUR", label: "欧元", symbol: "€" },
  { code: "GBP", label: "英镑", symbol: "£" },
  { code: "KRW", label: "韩元", symbol: "₩" },
  { code: "TWD", label: "新台币", symbol: "NT$" },
];

export const NOTE_PLACEHOLDERS = ["{客户}", "{仓码}", "{运单号}"] as const;

export function currencySymbol(code: string): string {
  return WAREHOUSE_CURRENCIES.find((c) => c.code === code)?.symbol || `${code} `;
}

/** 「14天」「30天/超期¥8」 */
export function storageText(w: Pick<Warehouse, "freeDays" | "overdueFee" | "overdueCurrency">): string {
  const days = `${w.freeDays}天`;
  return w.overdueFee > 0 ? `${days}/超期${currencySymbol(w.overdueCurrency)}${fmtFee(w.overdueFee)}` : days;
}

/** 「¥5 / 天」；不收费「不收费」 */
export function overdueText(w: Pick<Warehouse, "overdueFee" | "overdueCurrency">): string {
  return w.overdueFee > 0 ? `${currencySymbol(w.overdueCurrency)}${fmtFee(w.overdueFee)} / 天` : "不收费";
}

function fmtFee(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function forwarderLabel(id: string | null): string {
  if (!id) return "—";
  return FORWARDER_TABS.find((t) => t.id === id)?.name.replace(" / 待识别", "") || id;
}

/**
 * 入仓备注：模板里的 {客户} {仓码} {运单号} 换成实际值。没给运单号时留「（运单号）」让人自己填。
 * 没写模板就用默认的一句。
 */
export function renderInboundNote(w: Pick<Warehouse, "noteTemplate" | "recipient" | "code">, trackingNo?: string | null): string {
  const tpl = w.noteTemplate?.trim() || "[转运入仓] 客户：{客户} / 仓码：{仓码} / 运单号：{运单号}";
  return tpl
    .replaceAll("{客户}", w.recipient)
    .replaceAll("{仓码}", w.code)
    .replaceAll("{运单号}", trackingNo?.trim() || "（运单号）");
}

const norm = (s: string) => s.trim().toLowerCase();

export function warehouseFor(text: string | null | undefined, list: Warehouse[] | undefined): Warehouse | null {
  return matchWarehouse(text, list);
}

/** 在仓 = 还没从仓库发出：待入仓、已入仓。 */
export const IN_WAREHOUSE_STAGES = new Set(["awaiting_inbound", "at_warehouse"]);

export type WarehousePackage = { s: Shipment; stage: string };

/** 每个仓库下的在仓包裹（按仓库 id）。只看服务端包裹。 */
export function packagesByWarehouse(
  shipments: Shipment[],
  forwarding: ForwardingData | undefined,
  list: Warehouse[] | undefined,
): Map<string, WarehousePackage[]> {
  const out = new Map<string, WarehousePackage[]>();
  if (!list?.length || !forwarding) return out;
  for (const s of shipments) {
    if (!s.serverPackageId) continue;
    const w = warehouseFor(forwardingFor(s, forwarding).warehouse, list);
    if (!w) continue;
    const stage = stageOf(s);
    if (!IN_WAREHOUSE_STAGES.has(stage)) continue;
    const arr = out.get(w.id) || [];
    arr.push({ s, stage });
    out.set(w.id, arr);
  }
  return out;
}

/** v2.65.0 出了仓、还没签收：国际运输、清关、国内派送。 */
export const DEPARTED_STAGES = new Set(["intl_transit", "customs", "domestic"]);

/** v2.65.0 一个仓库关联的包裹：已入仓、待入仓、已出库（没签收的）。票数 = 三项之和。 */
export type WarehouseBuckets = { inbound: WarehousePackage[]; awaiting: WarehousePackage[]; departed: WarehousePackage[] };

export function bucketsByWarehouse(
  shipments: Shipment[],
  forwarding: ForwardingData | undefined,
  list: Warehouse[] | undefined,
): Map<string, WarehouseBuckets> {
  const out = new Map<string, WarehouseBuckets>();
  if (!list?.length || !forwarding) return out;
  for (const s of shipments) {
    if (!s.serverPackageId) continue;
    const w = warehouseFor(forwardingFor(s, forwarding).warehouse, list);
    if (!w) continue;
    const stage = stageOf(s);
    const key = stage === "at_warehouse" ? "inbound" : stage === "awaiting_inbound" ? "awaiting" : DEPARTED_STAGES.has(stage) ? "departed" : null;
    if (!key) continue;
    const b = out.get(w.id) || { inbound: [], awaiting: [], departed: [] };
    b[key].push({ s, stage });
    out.set(w.id, b);
  }
  return out;
}

/**
 * 约合人民币合计（按订单算：同一订单的几个包裹只算一次，金额记在订单上）。
 * 一个都不知道金额时 null；部分不知道时 known < count。
 */
export function cnyTotal(pkgs: WarehousePackage[]): { total: number; known: number; count: number } | null {
  const seen = new Set<string>();
  let total = 0;
  let known = 0;
  for (const { s } of pkgs) {
    const key = s.serverOrderId || s.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (typeof s.amountCnyValue === "number" && Number.isFinite(s.amountCnyValue)) {
      total += s.amountCnyValue;
      known += 1;
    }
  }
  return known ? { total, known, count: seen.size } : null;
}

/** 「CNY 1,860」（取整；写 CNY 免得和日元的 ¥ 混） */
export function cnyText(n: number): string {
  return `CNY ${Math.round(n).toLocaleString("en-US")}`;
}

/** 「12-14 09:12」；只有日期的「12-14」。看不懂的原样。 */
export function shortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return iso.length === 10 ? day : `${day} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 免费存放还剩几天（负数 = 已超期几天）；没有入仓日期 null。
 * 和合箱预览同一套（按北京时间的日期：截止日 = 入仓日 + 免费天数）。
 */
export function freeDaysLeft(freeDays: number, inboundAt: string | null | undefined, nowMs: number): number | null {
  return freeDeadline({ inboundAt: inboundAt ?? null, warehouse: { id: "", code: "", name: "", freeDays } }, nowMs)?.daysLeft ?? null;
}

/** 入仓日（北京时间）「12-04」；看不懂 ""。 */
export function inboundDayLabel(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t + 8 * 3_600_000).toISOString().slice(5, 10) : "";
}

/** 迷你进度条的四个节点。 */
export const MINI_STEPS = ["已下单", "已发货", "已入仓", "国际运输"] as const;

/** 当前在第几个节点（0 起）。待入仓：有轨迹算已发货，没有算已下单。 */
export function miniStepIndex(stage: string, hasEvents: boolean): number {
  if (stage === "at_warehouse") return 2;
  if (DEPARTED_STAGES.has(stage)) return 3;
  return hasEvents ? 1 : 0;
}

export type WarehouseFilter = { kind: "all" | "custom" | "provider"; status: "active" | "disabled"; search: string };

export function filterWarehouses(list: Warehouse[], f: WarehouseFilter): Warehouse[] {
  const needle = norm(f.search);
  return list.filter(
    (w) =>
      (f.kind === "all" || (f.kind === "custom" ? !w.forwarder : Boolean(w.forwarder))) &&
      (f.status === "active" ? w.active : !w.active) &&
      (!needle || [w.name, w.code, w.city, w.country].some((v) => norm(v).includes(needle))),
  );
}

type Reply = { ok: true; warehouse: Warehouse } | { ok: false; message: string; field?: string };

export async function fetchWarehouses(): Promise<Warehouse[]> {
  const res = await boardFetch("/api/warehouses", { cache: "no-store" });
  if (!res.ok) throw new Error(`读取转运仓库失败：HTTP ${res.status}`);
  return ((await res.json()) as { warehouses: Warehouse[] }).warehouses;
}

async function send(method: "POST" | "PATCH", path: string, body: unknown): Promise<Reply> {
  const res = await boardFetch(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<Reply> & { message?: string; field?: string };
  if (res.ok && json.ok) return json as Reply;
  return { ok: false, message: json.message || `服务端返回 ${res.status}`, field: json.field };
}

export function createWarehouse(input: WarehouseInput): Promise<Reply> {
  return send("POST", "/api/warehouses", input);
}

export function updateWarehouse(id: string, patch: Partial<WarehouseInput>): Promise<Reply> {
  return send("PATCH", `/api/warehouses/${encodeURIComponent(id)}`, patch);
}

/** v2.43.0 从我的转运「← 返回转运仓库」回来时选中的仓库（只用一次）。 */
let selectPreset: string | null = null;
export function presetWarehouseSelected(id: string): void {
  selectPreset = id;
  markFreshPage("warehouses");
}
export function takeWarehouseSelected(): string | null {
  const v = selectPreset;
  selectPreset = null;
  return v;
}

/** v2.52.0 运单详情「＋ 新建自定义仓库」：打开转运仓库页直接进新建（只用一次）。 */
let newPreset = false;
export function presetWarehouseNew(): void {
  newPreset = true;
  markFreshPage("warehouses");
}
export function takeWarehouseNew(): boolean {
  const v = newPreset;
  newPreset = false;
  return v;
}

/** v2.43.0「查看在仓包裹」：都已入仓就只看已入仓，有待入仓的就看全部在途，票数和仓库表里的「在仓」一致。 */
export function stageForWarehouseView(packages: WarehousePackage[]): "at_warehouse" | "active" {
  return packages.length > 0 && packages.every((p) => p.stage === "at_warehouse") ? "at_warehouse" : "active";
}
