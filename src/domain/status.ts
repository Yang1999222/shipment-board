import type { OrderStatus, PackageStage, PackageView } from "./types.ts";

export const STAGE_RANK: Record<PackageStage, number> = {
  cancelled: 0,
  unknown: 1,
  pending_ship: 2,
  in_transit: 3,
  awaiting_pickup: 4,
  /** 商家段到转运仓 / 可集运：结束该运输段，不等于最终交付 */
  at_warehouse: 5,
  delivered: 6,
};

/** 从 from 改成 to 是不是往回退（已签收 → 运输中）。邮件到得晚不代表事情发生得晚，自动写入都要先问一下。 */
export const stageGoesBack = (from: string | null | undefined, to: string): boolean => {
  const rank = STAGE_RANK as Record<string, number | undefined>;
  return (rank[to] ?? 0) >= STAGE_RANK.pending_ship && (rank[to] ?? 0) < (rank[from ?? ""] ?? 0);
};

export type AllocationSlot = {
  packageId: string;
  quantity: number;
  /** True when the package stage is delivered. */
  delivered: boolean;
  /** True when the package is cancelled (excluded from slots). */
  cancelled?: boolean;
};

export type FulfillmentCoverageInput = {
  /**
   * When provided (including `[]`), treated as an item manifesto.
   * Empty manifesto ⇒ quantity unknown. Omit entirely for legacy callers
   * that only know package stages.
   */
  items?: { quantity?: number | null; cancelled?: boolean }[];
  /** Human attested that expected shipments are complete (escape hatch). */
  shipmentsCompleteConfirmed?: boolean;
  /**
   * When present and non-empty, coverage slots come from allocated quantities
   * instead of package-count heuristics (avoids double-count across 合箱/拆箱).
   */
  allocations?: AllocationSlot[];
};

export type FulfillmentCoverage = {
  expectedUnits: number | null;
  packageSlots: number;
  deliveredSlots: number;
  quantityUnknown: boolean;
  coverageIncomplete: boolean;
  canCloseAsDelivered: boolean;
  reason: string;
};

/**
 * Gate for「已签收」: known packages all delivered is necessary but not
 * sufficient when item quantities imply missing shipments (plan §5.3 / T08).
 */
export function assessFulfillmentCoverage(
  packages: PackageView[],
  input: FulfillmentCoverageInput = {},
): FulfillmentCoverage {
  const active = packages.filter((p) => p.stage !== "cancelled");
  const slotOf = (p: PackageView) =>
    Math.max(1, Number(p.fulfillmentSlots) || 1);
  const allocRows = (input.allocations || []).filter(
    (a) => !a.cancelled && Number(a.quantity) > 0,
  );
  const useAllocations = allocRows.length > 0;
  const deliveredSlots = useAllocations
    ? allocRows
        .filter((a) => a.delivered)
        .reduce((n, a) => n + Math.max(0, Number(a.quantity) || 0), 0)
    : active
        .filter((p) => p.stage === "delivered")
        .reduce((n, p) => n + slotOf(p), 0);
  const packageSlots = useAllocations
    ? allocRows.reduce((n, a) => n + Math.max(0, Number(a.quantity) || 0), 0)
    : active.reduce((n, p) => n + slotOf(p), 0);
  const hasManifest = Array.isArray(input.items);
  const manifesto = input.items || [];
  const liveItems = manifesto.filter(
    (it) => !it.cancelled && Number(it.quantity || 0) > 0,
  );
  /** T17: manifesto present but nothing left to deliver (all cancelled / qty 0). */
  const allItemsCancelled =
    hasManifest && manifesto.length > 0 && liveItems.length === 0;
  const expectedUnits = allItemsCancelled
    ? 0
    : liveItems.length
      ? liveItems.reduce((n, it) => n + Math.max(0, Number(it.quantity) || 0), 0)
      : null;
  const quantityUnknown =
    hasManifest && expectedUnits == null && !allItemsCancelled;
  const coverageIncomplete =
    expectedUnits != null && expectedUnits > packageSlots;
  const allDelivered = packageSlots > 0 && deliveredSlots === packageSlots;

  const base = {
    expectedUnits,
    packageSlots,
    deliveredSlots,
    quantityUnknown,
    coverageIncomplete,
  };

  if (allItemsCancelled) {
    return {
      ...base,
      canCloseAsDelivered: false,
      reason: "all_items_cancelled",
    };
  }
  if (input.shipmentsCompleteConfirmed && allDelivered) {
    return {
      ...base,
      canCloseAsDelivered: true,
      reason: "fulfillment_confirmed",
    };
  }
  if (!allDelivered) {
    return { ...base, canCloseAsDelivered: false, reason: "packages_open" };
  }
  if (!hasManifest) {
    return { ...base, canCloseAsDelivered: true, reason: "no_manifest" };
  }
  if (quantityUnknown) {
    return {
      ...base,
      quantityUnknown: true,
      canCloseAsDelivered: false,
      reason: "quantity_unknown",
    };
  }
  if (coverageIncomplete) {
    return {
      ...base,
      canCloseAsDelivered: false,
      reason: "items_exceed_packages",
    };
  }
  return { ...base, canCloseAsDelivered: true, reason: "covered" };
}

/**
 * Recompute display status from linked packages.
 * Warehouse arrival must not close the order as 已签收.
 * Closing as 已签收 also requires fulfillment coverage (or human confirm).
 */
export function recomputeOrderStatus(
  packages: PackageView[],
  opts?: {
    quantityUnknown?: boolean;
    forceReview?: boolean;
    expectedUnits?: number | null;
    items?: FulfillmentCoverageInput["items"];
    shipmentsCompleteConfirmed?: boolean;
    allocations?: FulfillmentCoverageInput["allocations"];
    /** 分过包裹，可是分配跟着删掉的包裹没了：货在哪不知道，剩下的包裹都到了也不算到齐，等人确认 */
    unplaced?: boolean;
  },
): OrderStatus {
  if (opts?.forceReview) return "待核实";

  let items = opts?.items;
  if (items === undefined && opts?.expectedUnits != null) {
    items = [{ quantity: opts.expectedUnits }];
  }
  if (items === undefined && opts?.quantityUnknown) {
    items = [];
  }

  const coverageEarly = assessFulfillmentCoverage(packages, {
    items,
    shipmentsCompleteConfirmed: opts?.shipmentsCompleteConfirmed,
    allocations: opts?.allocations,
  });

  // T17: nothing left to deliver — never borrow zero qty into 已签收.
  if (coverageEarly.reason === "all_items_cancelled") {
    return "已取消";
  }

  if (packages.length === 0) {
    return opts?.quantityUnknown || coverageEarly.quantityUnknown
      ? "待核实"
      : "待发货";
  }

  const active = packages.filter((p) => p.stage !== "cancelled");
  if (active.length === 0) return "已取消";

  const coverage = coverageEarly;
  const useAllocations = (opts?.allocations?.length || 0) > 0;

  // When item allocations exist, close/partial follows allocated units
  // (unallocated linked packages e.g. 合箱母件 do not block 已签收).
  if (useAllocations) {
    if (coverage.canCloseAsDelivered) return "已签收";
    if (coverage.deliveredSlots > 0) return "部分签收";
  }

  const delivered = active.filter((p) => p.stage === "delivered");
  if (delivered.length === active.length) {
    if (opts?.unplaced && !opts.shipmentsCompleteConfirmed) return "部分签收";
    if (coverage.canCloseAsDelivered) return "已签收";
    if (coverage.coverageIncomplete) return "部分签收";
    return "待核实";
  }
  if (delivered.length > 0) return "部分签收";

  if (active.every((p) => p.stage === "at_warehouse")) return "待集运";
  if (active.some((p) => p.stage === "at_warehouse")) return "待集运";

  if (active.some((p) => p.stage === "awaiting_pickup")) return "待取件";
  if (active.some((p) => p.stage === "in_transit")) return "运输中";
  if (active.every((p) => p.stage === "pending_ship")) return "待发货";

  const max = Math.max(...active.map((p) => STAGE_RANK[p.stage] ?? 1));
  if (max >= STAGE_RANK.at_warehouse) return "待集运";
  if (max >= STAGE_RANK.awaiting_pickup) return "待取件";
  if (max >= STAGE_RANK.in_transit) return "运输中";
  return "待发货";
}

/** True when incoming stage may replace current (never regress; never leave terminal). */
export function shouldApplyStageProgress(
  current: PackageStage | string | null | undefined,
  incoming: PackageStage,
): boolean {
  if (!current || current === "unknown") return true;
  if (current === "delivered" || current === "cancelled") return false;
  const curRank = STAGE_RANK[current as PackageStage];
  const nextRank = STAGE_RANK[incoming];
  if (curRank === undefined || nextRank === undefined) return true;
  return nextRank >= curRank;
}

const WAREHOUSE_RE =
  /到仓|入库|仓库|海外\s*仓|转运\s*仓|集运\s*仓|可进行集运|warehouse|arrived at (?:.*\s)?(?:warehouse|depot)|at\s+warehouse/i;

const FINAL_DELIVERED_RE =
  /已签收|妥投|派送成功|签收完成|\bdelivered\b|\bdelivery successful\b/i;

const NOT_DELIVERED_RE =
  /未签收|未妥投|undelivered|delivery failed|投递失败|派送失败/i;

/**
 * Map carrier / provider status text onto package stages.
 * Avoid substring traps like "undelivered" → delivered.
 */
export function mapProviderStatusToStage(
  status?: string | null,
): PackageStage | undefined {
  if (!status) return undefined;
  const raw = status.trim();
  if (!raw) return undefined;
  const s = raw.toLowerCase();

  if (NOT_DELIVERED_RE.test(raw) || s.includes("undelivered")) {
    return "in_transit";
  }
  if (WAREHOUSE_RE.test(raw)) {
    return "at_warehouse";
  }
  if (FINAL_DELIVERED_RE.test(raw) || raw.includes("签收")) {
    // 「送达仓库」类已在 WAREHOUSE_RE；此处才是最终交付
    if (/仓/.test(raw) && /送达|到达|入库/.test(raw)) return "at_warehouse";
    return "delivered";
  }
  if (raw.includes("取件") || s.includes("pickup")) return "awaiting_pickup";
  if (raw.includes("取消") || s.includes("cancel")) return "cancelled";
  if (s === "pending" || s === "notfound" || s === "inforeceived") {
    return undefined;
  }
  if (raw.includes("发货") || s.includes("pending_ship")) {
    return "pending_ship";
  }
  if (
    raw.includes("运输") ||
    s.includes("transit") ||
    s.includes("ship") ||
    s.includes("exception")
  ) {
    return "in_transit";
  }
  return "in_transit";
}

/** Map order-level Chinese status labels onto package stage. */
export function mapOrderStatusToStage(
  status?: string | null,
): PackageStage | undefined {
  if (!status) return undefined;
  if (status === "已签收") return "delivered";
  if (status === "待集运") return "at_warehouse";
  if (status === "待取件") return "awaiting_pickup";
  if (status === "运输中") return "in_transit";
  if (status === "待发货") return "pending_ship";
  if (status === "已取消") return "cancelled";
  return mapProviderStatusToStage(status);
}
