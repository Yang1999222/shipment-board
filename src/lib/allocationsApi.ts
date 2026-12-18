import { boardFetch } from "./boardFetch.ts";

export type AllocationRow = {
  orderItemId: string;
  packageId: string;
  quantity: number;
  itemName?: string;
  itemQuantity?: number;
  packageStage?: string;
  trackingNo?: string | null;
};

export async function fetchOrderAllocations(orderId: string) {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}/allocations`,
  );
  if (!res.ok) return { ok: false as const, allocations: [] as AllocationRow[] };
  const data = (await res.json()) as {
    ok?: boolean;
    allocations?: AllocationRow[];
  };
  return {
    ok: true as const,
    allocations: data.allocations || [],
  };
}

export async function putOrderAllocations(
  orderId: string,
  allocations: Array<{
    orderItemId: string;
    packageId: string;
    quantity: number;
  }>,
) {
  const res = await boardFetch(
    `/api/orders/${encodeURIComponent(orderId)}/allocations`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allocations }),
    },
  );
  try {
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      status?: string;
      allocations?: AllocationRow[];
    };
    if (!res.ok) {
      return {
        ok: false as const,
        message: data.message || `保存分配失败（HTTP ${res.status}）`,
      };
    }
    return {
      ok: true as const,
      status: data.status,
      allocations: data.allocations || [],
    };
  } catch {
    return {
      ok: false as const,
      message: `保存分配失败（HTTP ${res.status}）`,
    };
  }
}
