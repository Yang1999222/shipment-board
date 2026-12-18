/**
 * Refresh only the orders an action touched, instead of the whole ledger.
 *
 * After a click the board used to refetch every order (~0.3 s at 2000 orders)
 * and rebuild every row (~0.2 s on a slow CPU). Here the touched orders are
 * fetched one by one (~10 ms each) and swapped into the list in place, so the
 * other rows keep their object identity and their cached view models.
 */
import {
  fetchServerOrderDetail,
  type ApiOrder,
  type ApiOrderDetail,
} from "./ordersApi.ts";

/** Detail responses carry timeline / packageEvents; the list does not keep them. */
export function toListOrder(detail: ApiOrderDetail): ApiOrder {
  const { timeline: _timeline, packageEvents: _events, ...order } = detail;
  return order;
}

/**
 * Replace updated orders where they are (rows do not jump under the cursor),
 * drop deleted ones (null), and put orders not yet in the list at the top.
 * Returns the same array when nothing changed.
 */
export function mergeOrders(
  list: ApiOrder[],
  updates: { id: string; order: ApiOrder | null }[],
): ApiOrder[] {
  if (!updates.length) return list;
  const byId = new Map(updates.map((u) => [u.id, u.order]));
  const seen = new Set<string>();
  const next: ApiOrder[] = [];
  for (const order of list) {
    if (!byId.has(order.id)) {
      next.push(order);
      continue;
    }
    seen.add(order.id);
    const updated = byId.get(order.id);
    if (updated) next.push(updated);
  }
  const added = updates
    .filter((u) => u.order && !seen.has(u.id))
    .map((u) => u.order as ApiOrder);
  return added.length ? [...added, ...next] : next;
}

/** Every order that links this package (a consolidated package has several). */
export function orderIdsForPackage(
  list: ApiOrder[],
  packageId: string,
): string[] {
  return list
    .filter((o) => o.packages?.some((p) => p.id === packageId))
    .map((o) => o.id);
}

export async function fetchOrdersById(
  ids: string[],
): Promise<{ id: string; order: ApiOrder | null }[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  return Promise.all(
    unique.map(async (id) => {
      const detail = await fetchServerOrderDetail(id);
      return { id, order: detail ? toListOrder(detail) : null };
    }),
  );
}
