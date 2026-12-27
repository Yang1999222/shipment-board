/** 一单几个包裹（v3.11.0）：读和存。 */
import type { ParcelsIn, ParcelsView } from "../../shared/domain/parcels.ts";
import type { ApiOrder } from "./ordersApi.ts";
import { boardFetch } from "./boardFetch.ts";

export const parcelsKey = (orderId: string) => ["order-parcels", orderId] as const;

/** 这一单在别处改过：要重新读过才能存 */
export class ParcelsStale extends Error {}

async function call<T>(orderId: string, body?: ParcelsIn): Promise<T> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}/parcels`, {
    cache: "no-store",
    ...(body ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (res.ok && data?.ok) return data;
  const message = data?.message || `没成功（HTTP ${res.status}）`;
  throw res.status === 409 ? new ParcelsStale(message) : new Error(message);
}

export const fetchParcels = (orderId: string) => call<{ view: ParcelsView }>(orderId).then((r) => r.view);
export const saveParcels = (orderId: string, body: ParcelsIn) => call<{ view: ParcelsView; added: string[]; tracked: string[]; order: ApiOrder | null }>(orderId, body);
