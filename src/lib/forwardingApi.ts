import { boardFetch } from "./boardFetch.ts";
import { homeColumnForShipment, isStaleShipment, type HomeColumnId } from "./homePipeline.ts";
import { quietHoursSince } from "./relativeTime.ts";
import type { Shipment } from "../types.ts";
import type { PackageRoute, PackageRouteView } from "../../shared/domain/packageRoute.ts";
import { markFreshPage } from "./freshPage.ts";

/** 我的转运（v2.9.0）。 */
export type ForwarderId = "myus" | "buyandship" | "jchere" | "other";

export type PackageForwarding = {
  forwarder: ForwarderId;
  how: "manual" | "consolidation" | "text";
  warehouse: string | null;
  domesticTrackingNo: string | null;
  domesticCarrier: string | null;
};

export type ForwardingData = {
  forwarders: { id: ForwarderId; name: string }[];
  packages: Record<string, PackageForwarding>;
  /** v3 直邮 / 转运；没列出的是自动判断的直邮 */
  routes?: Record<string, PackageRouteView>;
  /** 到过转运仓的包裹 → 哪天到的 */
  warehoused?: Record<string, string>;
};

export const FORWARDER_TABS: { id: ForwarderId; name: string }[] = [
  { id: "myus", name: "MyUS" },
  { id: "buyandship", name: "Buy&Ship" },
  { id: "jchere", name: "JChere" },
  { id: "other", name: "其他 / 待识别" },
];

/**
 * 下次打开我的转运时用的筛选（只用一次）。
 * v2.18.0 转运仓库「查看全部」只带搜索词；v2.43.0 起「查看在仓包裹」带转运商 + 仓库 + 阶段，
 * 并记住从哪个仓库来，页头显示「← 返回转运仓库」。
 */
export type ForwardingPreset = {
  search?: string;
  tab?: ForwarderId | "all";
  /** 仓库 id */
  warehouseId?: string;
  stage?: ForwardStage;
  /** 从这个仓库跳过来的（返回时选中它） */
  fromWarehouse?: { id: string; name: string };
};
let viewPreset: ForwardingPreset | null = null;
export function presetForwardingView(p: ForwardingPreset): void {
  viewPreset = p;
  markFreshPage("forwarding");
}
export function presetForwardingSearch(text: string): void {
  viewPreset = { search: text };
  markFreshPage("forwarding");
}
export function takeForwardingPreset(): ForwardingPreset | null {
  const v = viewPreset;
  viewPreset = null;
  return v;
}

/** react-query key：我的转运、订单详情抽屉共用一份。 */
export const FORWARDING_KEY = ["forwarding"] as const;

export const STAGE_CHIP: Record<string, { label: string; icon: string; tone: string }> = {
  awaiting_inbound: { label: "待入仓", icon: "◷", tone: "neutral" },
  at_warehouse: { label: "已入仓", icon: "⌂", tone: "neutral" },
  intl_transit: { label: "国际运输", icon: "✈", tone: "neutral" },
  customs: { label: "清关中", icon: "⚑", tone: "warning" },
  domestic: { label: "国内派送", icon: "➔", tone: "accent" },
  delivered: { label: "已签收", icon: "✓", tone: "success" },
  cancelled: { label: "已取消", icon: "✕", tone: "neutral" },
};

/** 状态小标签：阶段 + 停更（「清关中 · 停更 72 小时」）。 */
export function stageChipFor(s: Shipment, nowMs: number): { icon: string; text: string; tone: string; stale: boolean } {
  const chip = STAGE_CHIP[stageOf(s)] || STAGE_CHIP.intl_transit!;
  const stale = isStaleShipment(s, nowMs);
  const quiet = stale ? quietHoursSince(s.eventAt, nowMs) : null;
  return {
    icon: stale ? "⏱" : chip.icon,
    text: stale && quiet != null ? `${chip.label} · 停更 ${quiet} 小时` : chip.label,
    tone: stale ? "warning" : chip.tone,
    stale,
  };
}

export async function fetchForwarding(): Promise<ForwardingData> {
  const res = await boardFetch("/api/forwarding", { cache: "no-store" });
  if (!res.ok) throw new Error(`读取转运信息失败：HTTP ${res.status}`);
  return (await res.json()) as ForwardingData;
}

export async function saveForwarding(
  packageId: string,
  forwarder: ForwarderId | null,
  warehouse: string,
): Promise<{ ok: boolean; message?: string }> {
  const res = await boardFetch(`/api/forwarding/${encodeURIComponent(packageId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ forwarder, warehouse }),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string };
  return { ok: res.ok, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`) };
}

/** 页面上的阶段筛选：在途（全部）/ 五个运输阶段 / 已签收。 */
export type ForwardStage = "active" | HomeColumnId | "delivered";

export const STAGE_TABS: { id: ForwardStage; label: string }[] = [
  { id: "active", label: "全部在途" },
  { id: "awaiting_inbound", label: "待入仓" },
  { id: "at_warehouse", label: "已入仓" },
  { id: "intl_transit", label: "国际运输" },
  { id: "customs", label: "清关" },
  { id: "domestic", label: "国内派送" },
  { id: "delivered", label: "已签收" },
];

export function stageOf(s: Shipment): ForwardStage | "cancelled" {
  const col = homeColumnForShipment(s);
  if (col) return col;
  // homeColumnForShipment 只对「已完成」（签收 / 取消）返回 null。
  return /取消/.test(String(s.status || "")) || s.packageStage === "cancelled" ? "cancelled" : "delivered";
}

export function matchesStage(s: Shipment, want: ForwardStage): boolean {
  const st = stageOf(s);
  if (want === "active") return st !== "delivered" && st !== "cancelled";
  return st === want;
}

/** 只有服务端的包裹才有转运信息；没认出的算「其他」。 */
export function forwardingFor(s: Shipment, data: ForwardingData | undefined): PackageForwarding {
  const hit = s.serverPackageId ? data?.packages[s.serverPackageId] : undefined;
  return hit || { forwarder: "other", how: "text", warehouse: null, domesticTrackingNo: null, domesticCarrier: null };
}

/** 这一票的直邮 / 转运；不是服务端包裹或还没读到时为 null。 */
export function routeFor(s: Pick<Shipment, "serverPackageId">, data: ForwardingData | undefined): PackageRouteView | null {
  if (!s.serverPackageId || !data) return null;
  return data.routes?.[s.serverPackageId] ?? { route: "direct", how: "default" };
}

/** 手动选直邮 / 转运；null = 改回自动判断。 */
export async function saveRoute(packageId: string, route: PackageRoute | null): Promise<{ ok: boolean; message?: string }> {
  const res = await boardFetch(`/api/forwarding/${encodeURIComponent(packageId)}/route`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ route }),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string };
  return { ok: res.ok, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`) };
}

/** v2.16.0 添加包裹（只要单号）。 */
export type AddPackageBody = {
  trackingNo: string;
  forwarder: ForwarderId | null;
  warehouse?: string;
  productName?: string;
  platform?: string;
  orderId?: string;
  /** v2.28.0 复用历史商品的图 */
  reuseImageId?: string;
  /** v2.28.0 存为常用商品 */
  savePreset?: boolean;
};

export type AddPackageReply =
  | { ok: true; orderId: string; packageId: string; orderItemId: string | null; linked: boolean; imageId?: string | null; presetSaved?: boolean }
  | { ok: false; code: string; message: string; field?: string; packageId?: string; orderId?: string | null };

export async function addPackage(body: AddPackageBody): Promise<AddPackageReply> {
  const res = await boardFetch("/api/forwarding/add-package", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as AddPackageReply;
  if (!res.ok && !("code" in json)) return { ok: false, code: "http", message: `服务端返回 ${res.status}` };
  return json;
}

/** 采购来源（添加包裹抽屉的下拉；和我的转运筛选同一套写法）。 */
export const PURCHASE_SOURCES = ["美国亚马逊", "日本亚马逊", "德国亚马逊", "英国亚马逊", "中国亚马逊", "其他"];

/* ---- v2.35.0 入仓信息（合箱预览） ---- */

export type PackageInbound = {
  weightKg: number | null;
  inboundAt: string | null;
  inboundFrom: "manual" | "events" | null;
};

export const INBOUND_KEY = ["forwarding", "inbound"] as const;

export async function fetchInbound(packageIds: string[]): Promise<Record<string, PackageInbound>> {
  if (!packageIds.length) return {};
  const res = await boardFetch(`/api/forwarding/inbound?ids=${packageIds.map(encodeURIComponent).join(",")}`, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { inbound?: Record<string, PackageInbound>; message?: string };
  if (!res.ok) throw new Error(json.message || `读取入仓信息失败：HTTP ${res.status}`);
  return json.inbound || {};
}

/** weightKg / inboundAt: null or "" clears (inboundAt cleared = 按轨迹算). */
export async function saveInbound(
  packageId: string,
  patch: { weightKg?: number | string | null; inboundAt?: string | null },
): Promise<{ ok: boolean; message?: string; inbound?: PackageInbound }> {
  const res = await boardFetch(`/api/forwarding/${encodeURIComponent(packageId)}/inbound`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string; inbound?: PackageInbound };
  return { ok: res.ok, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`), inbound: json.inbound };
}
