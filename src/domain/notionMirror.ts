/** Notion「购物物流订单」select options for 订单状态 */
export const NOTION_ORDER_STATUSES = [
  "待发货",
  "运输中",
  "待取件",
  "已签收",
  "已取消",
  "待核实",
] as const;

export type NotionOrderStatus = (typeof NOTION_ORDER_STATUSES)[number];

export const NOTION_CURRENCIES = [
  "CNY",
  "USD",
  "JPY",
  "HKD",
  "EUR",
  "GBP",
] as const;

export type NotionCurrency = (typeof NOTION_CURRENCIES)[number];

/** Flat property bag matching the Notion DB SQLite-style schema. */
export type NotionMirrorFlat = {
  商品名称: string;
  购物平台?: string | null;
  订单号?: string | null;
  订单状态?: NotionOrderStatus | null;
  币种?: NotionCurrency | null;
  金额?: number | null;
  汇率?: number | null;
  物流公司?: string | null;
  运单号?: string | null;
  最新进展?: string | null;
  备注?: string | null;
  原邮件链接?: string | null;
  已处理邮件ID?: string | null;
  /** ISO date YYYY-MM-DD */
  下单日期?: string | null;
  /** ISO date or datetime */
  同步时间?: string | null;
  物流事件时间?: string | null;
  预计送达日期?: string | null;
};

export type MirrorOrderInput = {
  id: string;
  platform: string;
  orderNo?: string | null;
  mergeKey?: string | null;
  status: string;
  currency?: string | null;
  amount?: string | number | null;
  fxRate?: string | number | null;
  notes?: string | null;
  latestSummary?: string | null;
  orderedAt?: string | Date | null;
  expectedDeliveryDate?: string | null;
  updatedAt?: string | Date | null;
  items?: { name: string; quantity?: number }[];
  packages?: {
    carrier?: string | null;
    trackingNo?: string | null;
    latestSummary?: string | null;
  }[];
};

/**
 * Map local order status onto Notion select options.
 * 「部分签收」is not in Notion — keep as 运输中 and surface in 最新进展.
 */
export function mapStatusToNotion(status: string): {
  status: NotionOrderStatus;
  progressHint?: string;
} {
  if ((NOTION_ORDER_STATUSES as readonly string[]).includes(status)) {
    return { status: status as NotionOrderStatus };
  }
  if (status === "部分签收") {
    return { status: "运输中", progressHint: "部分签收" };
  }
  if (status === "待集运") {
    return { status: "待取件", progressHint: "待集运（转运仓）" };
  }
  return { status: "待核实", progressHint: status };
}

export function mapCurrencyToNotion(
  currency?: string | null,
): NotionCurrency | null {
  if (!currency) return null;
  const up = currency.trim().toUpperCase();
  if ((NOTION_CURRENCIES as readonly string[]).includes(up)) {
    return up as NotionCurrency;
  }
  return null;
}

/** 北京那天。手动录入、编辑里选的日期存成北京零点，按 UTC 切会早一天 */
function toDateOnly(value?: string | Date | null): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (Number.isFinite(t)) return new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function toDateTime(value?: string | Date | null): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function parseAmount(amount?: string | number | null): number | null {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = typeof amount === "number" ? amount : Number(amount);
  return Number.isFinite(n) ? n : null;
}

/** Build flat Notion properties from a local order (+ packages/items). */
export function orderToNotionFlat(
  order: MirrorOrderInput,
  now: Date = new Date(),
): NotionMirrorFlat {
  const { status, progressHint } = mapStatusToNotion(order.status);
  const itemName =
    order.items?.map((i) => i.name).filter(Boolean).join(" / ") ||
    order.notes ||
    [order.platform, order.orderNo].filter(Boolean).join(" ") ||
    "未命名订单";

  const pkgs = order.packages || [];
  const carriers = [
    ...new Set(pkgs.map((p) => p.carrier).filter(Boolean) as string[]),
  ];
  const trackingNos = [
    ...new Set(pkgs.map((p) => p.trackingNo).filter(Boolean) as string[]),
  ];

  let latest = order.latestSummary || pkgs[0]?.latestSummary || null;
  if (progressHint) {
    latest = latest ? `${progressHint}｜${latest}` : progressHint;
  }

  return {
    商品名称: itemName.slice(0, 2000),
    购物平台: order.platform || null,
    订单号: order.orderNo || null,
    订单状态: status,
    币种: mapCurrencyToNotion(order.currency),
    金额: parseAmount(order.amount),
    汇率: parseAmount(order.fxRate),
    物流公司: carriers.join(", ") || null,
    运单号: trackingNos.join(", ") || null,
    最新进展: latest,
    备注: order.notes || null,
    下单日期: toDateOnly(order.orderedAt),
    预计送达日期: toDateOnly(order.expectedDeliveryDate),
    同步时间: toDateTime(now),
    物流事件时间: toDateTime(order.updatedAt || now),
  };
}

/** Stable fingerprint so unchanged orders can be skipped (FNV-1a). */
export function notionPayloadHash(flat: NotionMirrorFlat): string {
  const { 同步时间: _sync, 物流事件时间: _evt, ...rest } = flat;
  const normalized = JSON.stringify(rest, Object.keys(rest).sort());
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(16).padStart(8, "0")}:${normalized.length}`;
}

type NotionProp =
  | { title: { text: { content: string } }[] }
  | { rich_text: { text: { content: string } }[] }
  | { select: { name: string } | null }
  | { number: number | null }
  | { url: string | null }
  | { date: { start: string } | null };

function rich(text: string | null | undefined): NotionProp {
  if (!text) return { rich_text: [] };
  return { rich_text: [{ text: { content: text.slice(0, 2000) } }] };
}

/** Convert flat props to Notion REST API `properties` object. */
export function flatToNotionProperties(
  flat: NotionMirrorFlat,
): Record<string, NotionProp> {
  const props: Record<string, NotionProp> = {
    商品名称: {
      title: [{ text: { content: (flat.商品名称 || "未命名").slice(0, 2000) } }],
    },
  };
  if (flat.购物平台 != null) props.购物平台 = rich(flat.购物平台);
  if (flat.订单号 != null) props.订单号 = rich(flat.订单号);
  if (flat.订单状态) props.订单状态 = { select: { name: flat.订单状态 } };
  if (flat.币种) props.币种 = { select: { name: flat.币种 } };
  if (flat.金额 != null) props.金额 = { number: flat.金额 };
  if (flat.汇率 != null) props.汇率 = { number: flat.汇率 };
  if (flat.物流公司 != null) props.物流公司 = rich(flat.物流公司);
  if (flat.运单号 != null) props.运单号 = rich(flat.运单号);
  if (flat.最新进展 != null) props.最新进展 = rich(flat.最新进展);
  if (flat.备注 != null) props.备注 = rich(flat.备注);
  if (flat.原邮件链接 != null) props.原邮件链接 = { url: flat.原邮件链接 };
  if (flat.已处理邮件ID != null) props.已处理邮件ID = rich(flat.已处理邮件ID);
  if (flat.下单日期) props.下单日期 = { date: { start: flat.下单日期 } };
  if (flat.预计送达日期)
    props.预计送达日期 = { date: { start: flat.预计送达日期 } };
  if (flat.同步时间) props.同步时间 = { date: { start: flat.同步时间 } };
  if (flat.物流事件时间)
    props.物流事件时间 = { date: { start: flat.物流事件时间 } };
  return props;
}

/** Platforms that appear in Notion history but are not buy-in logistics orders. */
export const NON_LOGISTICS_IMPORT_PLATFORMS = [
  "招商银行",
  "支付宝",
  "微信支付",
  "银联",
  "信用卡",
] as const;

export function isNonLogisticsImportPlatform(
  platform?: string | null,
): boolean {
  const p = (platform || "").trim();
  if (!p) return false;
  return (NON_LOGISTICS_IMPORT_PLATFORMS as readonly string[]).some(
    (x) => p === x || p.includes(x),
  );
}

/** Parse snapshot amount strings like "USD 183.6" / "JPY 4500". */
export function parseSnapshotAmount(raw?: string | null): {
  amount?: number;
  currency?: NotionCurrency | null;
} {
  if (!raw) return {};
  const m = String(raw)
    .trim()
    .match(/^([A-Z]{3})\s*([0-9]+(?:\.[0-9]+)?)$/i);
  if (m) {
    return {
      currency: mapCurrencyToNotion(m[1]),
      amount: Number(m[2]),
    };
  }
  const n = Number(String(raw).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? { amount: n } : {};
}

/** Extract carrier label from snapshot "DHL · 1234509876" style fields. */
export function parseSnapshotCarrier(
  carrierField?: string | null,
  trackingNo?: string | null,
): string | null {
  const raw = (carrierField || "").trim();
  if (!raw) return null;
  if (raw.includes("·")) {
    const left = raw.split("·")[0]?.trim();
    return left || null;
  }
  if (trackingNo && raw.endsWith(trackingNo)) {
    return raw.slice(0, -trackingNo.length).replace(/(?<![·\s])[·\s]+$/g, "") || null;
  }
  return raw;
}

export type SnapshotShipmentLike = {
  pageId?: string;
  id?: string;
  name?: string;
  item?: string;
  platform?: string;
  orderId?: string;
  carrier?: string;
  trackingNo?: string;
  status?: string;
  latest?: string;
  eta?: string;
  amount?: string;
  orderedAt?: string;
  note?: string;
  mailUrl?: string;
  eventAt?: string;
};

/** Map front-end Notion snapshot shipment → flat Notion fields. */
export function snapshotShipmentToFlat(
  shipment: SnapshotShipmentLike,
  now: Date = new Date(),
): NotionMirrorFlat {
  const { amount, currency } = parseSnapshotAmount(shipment.amount);
  const trackingNo = (shipment.trackingNo || "").trim() || null;
  const carrier = parseSnapshotCarrier(shipment.carrier, trackingNo);
  const mapped = mapStatusToNotion(shipment.status || "待核实");
  let latest = shipment.latest || null;
  if (mapped.progressHint) {
    latest = latest ? `${mapped.progressHint}｜${latest}` : mapped.progressHint;
  }

  return {
    商品名称: (shipment.item || shipment.name || "未命名").slice(0, 2000),
    购物平台: shipment.platform || null,
    订单号: shipment.orderId || null,
    订单状态: mapped.status,
    币种: currency,
    金额: amount ?? null,
    物流公司: carrier,
    运单号: trackingNo,
    最新进展: latest,
    备注: shipment.note || null,
    原邮件链接: shipment.mailUrl || null,
    下单日期: toDateOnly(shipment.orderedAt),
    预计送达日期: shipment.eta?.slice(0, 10) || null,
    同步时间: toDateTime(now),
    物流事件时间: shipment.eventAt
      ? toDateTime(shipment.eventAt) || shipment.eventAt
      : null,
  };
}

/** Parse a Notion REST page properties blob into flat fields (P4-1 import). */
export function notionPropertiesToFlat(
  properties: Record<string, unknown>,
): NotionMirrorFlat {
  const readPlain = (p: unknown): string => {
    if (!p || typeof p !== "object") return "";
    const o = p as {
      type?: string;
      title?: { plain_text?: string }[];
      rich_text?: { plain_text?: string }[];
      select?: { name?: string } | null;
      url?: string | null;
      number?: number | null;
      date?: { start?: string } | null;
    };
    if (o.type === "title")
      return (o.title || []).map((t) => t.plain_text || "").join("");
    if (o.type === "rich_text")
      return (o.rich_text || []).map((t) => t.plain_text || "").join("");
    if (o.type === "select") return o.select?.name || "";
    if (o.type === "url") return o.url || "";
    if (o.type === "number")
      return o.number == null ? "" : String(o.number);
    if (o.type === "date") return o.date?.start || "";
    return "";
  };

  const statusRaw = readPlain(properties["订单状态"]);
  const currencyRaw = readPlain(properties["币种"]);
  const amountRaw = readPlain(properties["金额"]);
  const fxRaw = readPlain(properties["汇率"]);

  return {
    商品名称: readPlain(properties["商品名称"]) || "未命名",
    购物平台: readPlain(properties["购物平台"]) || null,
    订单号: readPlain(properties["订单号"]) || null,
    订单状态: (NOTION_ORDER_STATUSES as readonly string[]).includes(statusRaw)
      ? (statusRaw as NotionOrderStatus)
      : null,
    币种: mapCurrencyToNotion(currencyRaw),
    金额: amountRaw ? Number(amountRaw) : null,
    汇率: fxRaw ? Number(fxRaw) : null,
    物流公司: readPlain(properties["物流公司"]) || null,
    运单号: readPlain(properties["运单号"]) || null,
    最新进展: readPlain(properties["最新进展"]) || null,
    备注: readPlain(properties["备注"]) || null,
    原邮件链接: readPlain(properties["原邮件链接"]) || null,
    已处理邮件ID: readPlain(properties["已处理邮件ID"]) || null,
    下单日期: readPlain(properties["下单日期"])?.slice(0, 10) || null,
    同步时间: readPlain(properties["同步时间"]) || null,
    物流事件时间: readPlain(properties["物流事件时间"]) || null,
    预计送达日期: readPlain(properties["预计送达日期"])?.slice(0, 10) || null,
  };
}
