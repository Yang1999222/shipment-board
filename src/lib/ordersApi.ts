import type { Packed } from "../../shared/domain/packed.ts";
import type { CnyValue } from "./fxApi.ts";
import type { ConfirmedOrderInput } from "../domain/orderInput.ts";
import { boardFetch } from "./boardFetch.ts";

export type ApiPackage = {
  id: string;
  carrier: string | null;
  trackingNo: string | null;
  stage: string;
  latestSummary: string | null;
  expectedDeliveryDate: string | null;
  /** Latest logistics event occurredAt (not order/package write clock). */
  lastEventAt?: string | null;
  /** 换上当前单号的时间（第 2 段起）；一直是第一个单号的没有。 */
  trackingSince?: string | null;
  /** 人点「完成 / 已到手」签收的，能撤销；承运商签收的没有这一项 */
  doneByHand?: boolean;
} & Packed; // v3.11.0 一单分成几个包裹、分过的：装着哪几样，或者还没分出去的那几样

export type ApiOrder = {
  id: string;
  platform: string;
  accountKey: string | null;
  orderNo: string | null;
  mergeKey: string | null;
  orderedAt: string | null;
  currency: string | null;
  amount: string | null;
  /** Amount in CNY at the order date's rate (server); null when not convertible. */
  amountCny?: CnyValue | null;
  /** 手动锁定的汇率（1 单位 = ? 人民币，v2.3.0）；null = 按订单日期自动。 */
  fxRate?: string | null;
  status: string;
  latestSummary: string | null;
  expectedDeliveryDate: string | null;
  notes: string | null;
  /** v2.17.0 积分（只在订单详情里有；列表不带） */
  pointsUsed?: number | null;
  pointsEarned?: number | null;
  pointsStatus?: "pending" | "received" | "revoked" | null;
  preDiscountAmount?: string | null;
  /** The user's own note (备注); mail ingest never writes it. */
  remark?: string | null;
  /** v2.37.0 标签 id（名字、颜色见 GET /api/tags） */
  tagIds?: string[];
  /** v2.47.0 货物分类 id（名字、颜色见 GET /api/categories） */
  categoryId?: string | null;
  fulfillmentConfirmedAt?: string | null;
  fulfillmentConfirmedBy?: string | null;
  fieldLocks?: Record<
    string,
    { locked?: boolean; lockedAt?: string; lockedBy?: string; reason?: string }
  > | null;
  rowVersion?: number;
  createdAt: string;
  updatedAt: string;
  packages?: ApiPackage[];
  items?: { id: string; name: string; quantity: number }[];
};

export type CreateOrderResult =
  | { ok: true; order: ApiOrder; storage: "server" }
  | {
      ok: false;
      conflict?: "duplicate_merge_key" | "ambiguous_merge_key";
      message: string;
      existing?: ApiOrder;
      reviewItemId?: string;
    };

export async function checkOrdersApiHealth(): Promise<boolean> {
  try {
    const res = await boardFetch("/api/health", { cache: "no-store" });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

export async function fetchServerOrders(): Promise<ApiOrder[]> {
  // view=board: only the columns ApiOrder / ApiPackage declare (server v1.9.2).
  const res = await boardFetch("/api/orders?view=board", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`拉取订单失败：HTTP ${res.status}`);
  }
  const data = (await res.json()) as { ok?: boolean; orders?: ApiOrder[] };
  return data.orders || [];
}

export type ApiOrderDetail = ApiOrder & {
  timeline?: {
    id?: string;
    occurredAt?: string | null;
    summary?: string | null;
    rawText?: string | null;
    eventType?: string | null;
  }[];
  packageEvents?: {
    packageId: string;
    events: {
      id?: string;
      occurredAt?: string | null;
      summary?: string | null;
      rawText?: string | null;
      eventType?: string | null;
      /** 最后轨迹：灯挂在这一条上 */
      latest?: boolean;
    }[];
  }[];
};

export async function fetchServerOrderDetail(
  orderId: string,
): Promise<ApiOrderDetail | null> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}`, {
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`拉取订单详情失败：HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok?: boolean;
    order?: ApiOrderDetail;
  };
  return data.order || null;
}

function mapStatusToStage(status?: string): string | undefined {
  if (!status) return undefined;
  if (status === "已签收") return "delivered";
  if (status === "待取件") return "awaiting_pickup";
  if (status === "运输中") return "in_transit";
  if (status === "已取消") return "cancelled";
  if (status === "待发货") return "pending_ship";
  return "in_transit";
}

export function confirmedInputToApiBody(input: ConfirmedOrderInput) {
  const platform = input.platform?.trim() || "本地录入";
  const parcels = input.parcels?.length ? input.parcels : undefined;
  return {
    platform,
    orderNo: input.orderNo?.trim() || undefined,
    orderedAt: input.orderedAt || undefined,
    currency: input.currency || undefined,
    amount: input.amount || undefined,
    status: input.status || undefined,
    notes: input.itemNote,
    remark: input.remark?.trim() || undefined,
    expectedDeliveryDate: input.eta || undefined,
    parcels,
    items: input.itemNote && !parcels
      ? [{ name: input.itemNote, quantity: input.quantity && input.quantity > 0 ? Math.floor(input.quantity) : 1 }]
      : undefined,
    package:
      !parcels && (input.trackingNo || input.carrier)
        ? {
            carrier: input.carrier,
            trackingNo: input.trackingNo,
            stage: mapStatusToStage(input.status),
          }
        : undefined,
  };
}

export type RefreshPackageResult = {
  ok: boolean;
  message?: string;
  provider?: string;
  inserted?: number;
  skipped?: number;
  eventCount?: number;
  cached?: boolean;
  skippedProvider?: boolean;
  reason?: string;
  lastTrackedAt?: string | null;
  stage?: string;
  errorClass?: string | null;
};

export type PackageTrackMeta = {
  ok?: boolean;
  packageId: string;
  stage: string;
  trackingNo?: string | null;
  lastEventAt?: string | null;
  lastTrackedAt?: string | null;
  legs?: Array<{
    id?: string;
    seq: number;
    stage: string;
    carrier?: string | null;
    trackingNo?: string | null;
    closedAt?: string | Date | null;
    origin?: string | null;
    destination?: string | null;
  }>;
  recentEvents?: Array<{
    id: string;
    summary: string;
    packageLegId?: string | null;
    occurredAt?: string | null;
  }>;
};

export async function refreshServerPackage(
  packageId: string,
  opts?: { force?: boolean },
): Promise<RefreshPackageResult> {
  const res = await boardFetch(`/api/packages/${encodeURIComponent(packageId)}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force: Boolean(opts?.force) }),
  });
  let data: RefreshPackageResult = { ok: false };
  try {
    data = (await res.json()) as RefreshPackageResult;
  } catch {
    return { ok: false, message: `刷新失败（HTTP ${res.status}）` };
  }
  if (!res.ok && !data.message) {
    return { ok: false, message: `刷新失败（HTTP ${res.status}）` };
  }
  return data;
}

export type CompletePackageResult = {
  ok: boolean;
  message?: string;
  already?: boolean;
  /** 装在同一箱、还没标完的别的包裹 */
  boxmates?: string[];
};

export async function openServerPackageLeg(
  packageId: string,
  input: {
    carrier?: string;
    trackingNo?: string;
    stage?: string;
    origin?: string;
    destination?: string;
  },
): Promise<{ ok: boolean; message?: string; leg?: { id: string; seq: number } }> {
  const res = await boardFetch(
    `/api/packages/${encodeURIComponent(packageId)}/legs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      leg?: { id: string; seq: number };
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `开启运输段失败（HTTP ${res.status}）`,
      };
    }
    return { ok: true, leg: data.leg, message: data.message };
  } catch {
    return { ok: false, message: `开启运输段失败（HTTP ${res.status}）` };
  }
}

export async function setServerPackageTracking(
  packageId: string,
  input: { trackingNo: string; carrier?: string; stage?: string },
): Promise<{
  ok: boolean;
  message?: string;
  package?: ApiPackage;
}> {
  const res = await boardFetch(
    `/api/packages/${encodeURIComponent(packageId)}/tracking`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      package?: ApiPackage;
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `写入运单号失败（HTTP ${res.status}）`,
      };
    }
    return { ok: true, package: data.package, message: data.message };
  } catch {
    return { ok: false, message: `写入运单号失败（HTTP ${res.status}）` };
  }
}

export async function linkServerOrderPackage(
  orderId: string,
  input: {
    trackingNo: string;
    carrier?: string;
    stage?: string;
  },
): Promise<{
  ok: boolean;
  message?: string;
  package?: ApiPackage;
  order?: ApiOrder;
}> {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}/packages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trackingNo: input.trackingNo,
        carrier: input.carrier,
        stage: input.stage || "in_transit",
        linkSource: "manual",
      }),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      package?: ApiPackage;
      order?: ApiOrder;
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `加入运单失败（HTTP ${res.status}）`,
      };
    }
    return {
      ok: true,
      package: data.package,
      order: data.order,
      message: data.message,
    };
  } catch {
    return { ok: false, message: `加入运单失败（HTTP ${res.status}）` };
  }
}

export async function fetchPackageTrackMeta(
  packageId: string,
): Promise<PackageTrackMeta | null> {
  const res = await boardFetch(
    `/api/packages/${encodeURIComponent(packageId)}/track-meta`,
    { cache: "no-store" },
  );
  if (res.status === 404) return null;
  if (!res.ok) return null;
  const data = (await res.json()) as PackageTrackMeta & { ok?: boolean };
  return data;
}

export async function completeServerPackage(
  packageId: string,
): Promise<CompletePackageResult> {
  const res = await boardFetch(`/api/packages/${encodeURIComponent(packageId)}/complete`, {
    method: "POST",
  });
  let data: CompletePackageResult = { ok: false };
  try {
    data = (await res.json()) as CompletePackageResult;
  } catch {
    return { ok: false, message: `没标成「已签收」（HTTP ${res.status}）` };
  }
  if (!res.ok && !data.message) {
    return { ok: false, message: `没标成「已签收」（HTTP ${res.status}）` };
  }
  return data;
}

export async function correctServerPackageStage(
  packageId: string,
  input: { toStage: string; reason: string },
): Promise<{
  ok: boolean;
  message?: string;
  unchanged?: boolean;
  fromStage?: string;
  toStage?: string;
}> {
  const res = await boardFetch(
    `/api/packages/${encodeURIComponent(packageId)}/correct-stage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      unchanged?: boolean;
      fromStage?: string;
      toStage?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `阶段更正失败（HTTP ${res.status}）`,
      };
    }
    return {
      ok: true,
      unchanged: data.unchanged,
      fromStage: data.fromStage,
      toStage: data.toStage,
      message: data.message,
    };
  } catch {
    return { ok: false, message: `阶段更正失败（HTTP ${res.status}）` };
  }
}

export async function undoCompleteServerPackage(
  packageId: string,
  note?: string,
): Promise<CompletePackageResult & { restoredStage?: string }> {
  const res = await boardFetch(
    `/api/packages/${encodeURIComponent(packageId)}/complete/undo`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: note || undefined }),
    },
  );
  let data: CompletePackageResult & { restoredStage?: string } = { ok: false };
  try {
    data = (await res.json()) as CompletePackageResult & {
      restoredStage?: string;
    };
  } catch {
    return { ok: false, message: `没撤销成「已签收」（HTTP ${res.status}）` };
  }
  if (!res.ok && !data.message) {
    return { ok: false, message: `没撤销成「已签收」（HTTP ${res.status}）` };
  }
  return data;
}

export async function undoConfirmServerOrderFulfillment(
  orderId: string,
  note?: string,
): Promise<{ ok: boolean; message?: string; status?: string }> {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}/confirm-fulfillment/undo`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: note || undefined }),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      status?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `撤销履约确认失败（HTTP ${res.status}）`,
      };
    }
    return { ok: true, status: data.status, message: data.message };
  } catch {
    return { ok: false, message: `撤销履约确认失败（HTTP ${res.status}）` };
  }
}

export async function confirmServerOrderFulfillment(
  orderId: string,
  note?: string,
): Promise<{ ok: boolean; message?: string; status?: string }> {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}/confirm-fulfillment`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: note || undefined }),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      status?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        message: data.message || `确认履约失败（HTTP ${res.status}）`,
      };
    }
    return { ok: true, status: data.status };
  } catch {
    return { ok: false, message: `确认履约失败（HTTP ${res.status}）` };
  }
}

export async function patchServerOrderFields(
  orderId: string,
  patch: {
    /** v2.5.0 (详情页「编辑」) */
    platform?: string;
    orderNo?: string | null;
    orderedAt?: string | null;
    itemName?: string;
    notes?: string | null;
    amount?: string | number | null;
    currency?: string | null;
    expectedDeliveryDate?: string | null;
    latestSummary?: string | null;
    unlock?: string[];
    expectedVersion?: number;
    reason?: string;
  },
): Promise<{
  ok: boolean;
  message?: string;
  conflict?: string;
  currentVersion?: number;
  locked?: string[];
  /** 改完以后的整单 */
  order?: ApiOrder;
}> {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      conflict?: string;
      currentVersion?: number;
      locked?: string[];
      field?: string;
      order?: ApiOrder;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        message: data.message || `更新订单失败（HTTP ${res.status}）`,
        conflict: data.conflict,
        currentVersion: data.currentVersion,
      };
    }
    return { ok: true, locked: data.locked, order: data.order };
  } catch {
    return { ok: false, message: `更新订单失败（HTTP ${res.status}）` };
  }
}

export async function createServerOrder(
  input: ConfirmedOrderInput,
): Promise<CreateOrderResult> {
  const res = await boardFetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(confirmedInputToApiBody(input)),
  });
  let data: {
    ok?: boolean;
    order?: ApiOrder;
    conflict?: "duplicate_merge_key" | "ambiguous_merge_key";
    message?: string;
    existing?: ApiOrder;
    reviewItemId?: string;
  } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return { ok: false, message: `保存失败（HTTP ${res.status}，非 JSON）` };
  }

  if (res.status === 409) {
    return {
      ok: false,
      conflict: data.conflict,
      message: data.message || "可能重复，未自动合并",
      existing: data.existing,
      reviewItemId: data.reviewItemId,
    };
  }
  if (!res.ok || !data.ok || !data.order) {
    return {
      ok: false,
      message: data.message || `保存失败（HTTP ${res.status}）`,
    };
  }
  return { ok: true, order: data.order, storage: "server" };
}

/** Set (or clear, with "") the user's note on an order. */
export async function setServerOrderRemark(
  orderId: string,
  remark: string,
): Promise<{ ok: boolean; remark?: string | null; message?: string }> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}/remark`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ remark }),
  });
  let data: { ok?: boolean; remark?: string | null; message?: string } = {};
  try {
    data = await res.json();
  } catch {
    return { ok: false, message: `保存失败（HTTP ${res.status}）` };
  }
  if (!res.ok || !data.ok) {
    return { ok: false, message: data.message || `保存失败（HTTP ${res.status}）` };
  }
  return { ok: true, remark: data.remark ?? null };
}

/** Lock (rate) or clear (null) the CNY rate used for an order in the bill (v2.3.0). */
export async function setServerOrderFxRate(
  orderId: string,
  rate: string | null,
): Promise<{ ok: boolean; fxRate?: string | null; message?: string }> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}/fx-rate`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rate }),
  });
  let data: { ok?: boolean; fxRate?: string | null; message?: string } = {};
  try {
    data = await res.json();
  } catch {
    return { ok: false, message: `保存失败（HTTP ${res.status}）` };
  }
  if (!res.ok || !data.ok) {
    return { ok: false, message: data.message || `保存失败（HTTP ${res.status}）` };
  }
  return { ok: true, fxRate: data.fxRate ?? null };
}

/** v3.7.1 没有取消，恢复整单或其中几样。 */
export async function undoCancelOrder(orderId: string, itemIds?: string[]): Promise<{ ok: boolean; message?: string; status?: string }> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}/cancel/undo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(itemIds ? { itemIds } : {}),
  }).catch(() => null);
  const data = (await res?.json().catch(() => ({}))) as { ok?: boolean; message?: string; status?: string } | undefined;
  return { ok: Boolean(res?.ok && data?.ok), message: data?.message, status: data?.status };
}
