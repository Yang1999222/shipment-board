import { boardFetch, boardSend } from "./boardFetch.ts";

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
  const res = await boardSend(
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

export type AllocItem = { id: string; name: string; quantity: number; /** 选单里显示的字：同名的几行要分得出来 */ label: string };
export type AllocRow = { orderItemId: string; packageId: string; quantity: number };

/** 同名的几行标上第几行，取消了的写出来。编号不变，先后就不变。 */
export function itemOptions(list: readonly { id?: string; name?: string; quantity?: number; cancelled?: boolean }[]): AllocItem[] {
  const all = list.map((it) => ({ id: String(it.id || ""), name: String(it.name || "未命名"), quantity: Number(it.quantity) || 1, off: Boolean(it.cancelled) })).sort((a, b) => (a.id < b.id ? -1 : 1));
  return all.map(({ off, ...it }) => {
    const same = all.filter((x) => x.name === it.name);
    return { ...it, label: `${it.name} ×${it.quantity}${same.length > 1 ? `（第 ${same.findIndex((x) => x.id === it.id) + 1} 行）` : ""}${off ? "（已取消）" : ""}` };
  });
}

/** 载入时的几行：带出已经存着的，按选单里的先后排；一行都没存过才给默认的。 */
export function startRows(saved: readonly AllocRow[], items: readonly { id: string }[], pkgs: readonly { id: string }[]): AllocRow[] {
  const at = (list: readonly { id: string }[], id: string) => list.findIndex((x) => x.id === id);
  const known = saved.filter((a) => at(items, a.orderItemId) >= 0 && at(pkgs, a.packageId) >= 0).map(({ orderItemId, packageId, quantity }) => ({ orderItemId, packageId, quantity }));
  if (known.length) return known.sort((a, b) => at(items, a.orderItemId) - at(items, b.orderItemId) || at(pkgs, a.packageId) - at(pkgs, b.packageId));
  return items[0] && pkgs[0] ? [{ orderItemId: items[0].id, packageId: pkgs[0].id, quantity: 1 }] : [];
}
