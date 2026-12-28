/** 一单几个包裹（v3.11.0）：读和存。 */
import { stayedText, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import type { ApiOrder } from "./ordersApi.ts";
import { boardFetch } from "./boardFetch.ts";
import { rebase, type ParcelsForm } from "./parcelsForm.ts";

/** 所有单的「包裹和商品」：订单变了（删包裹、恢复、合并）一起作废 */
export const PARCELS_KEY = ["order-parcels"] as const;
export const parcelsKey = (orderId: string) => [...PARCELS_KEY, orderId] as const;

/** 这一单在别处改过：要重新读过才能存 */
export class ParcelsStale extends Error {}
/** 服务端说了哪里不对，没存。别的错（断网、服务端出错）说不准存没存进去 */
export class ParcelsRefused extends Error {}

async function call<T>(orderId: string, body?: ParcelsIn): Promise<T> {
  const res = await boardFetch(`/api/orders/${encodeURIComponent(orderId)}/parcels`, {
    cache: "no-store",
    ...(body ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (res.ok && data?.ok) return data;
  const message = data?.message || `没成功（HTTP ${res.status}）`;
  if (res.status === 409) throw new ParcelsStale(message);
  throw res.status >= 400 && res.status < 500 ? new ParcelsRefused(message) : new Error(message);
}

export const fetchParcels = (orderId: string) => call<{ view: ParcelsView }>(orderId).then((r) => r.view);
export type ParcelsSaved = { view: ParcelsView; added: string[]; tracked: string[]; /** 改成没选包裹、却还留在原来包裹里的：写在卡片上的话 */ stayed?: string[]; order: ApiOrder | null };
export const saveParcels = (orderId: string, body: ParcelsIn) => call<ParcelsSaved>(orderId, body);

export type SaveTry =
  | { done: ParcelsSaved }
  /** view、form：编辑框接着用哪一份（重新读到了的是新的） */
  | { text: string; view: ParcelsView; form: ParcelsForm };

/** 存一次。没成时重新读一遍：其实存进去了的算成了；没有的，没动过的换成新的，填的都留着。 */
export async function trySave(view: ParcelsView, form: ParcelsForm, body: ParcelsIn): Promise<SaveTry> {
  try {
    const done = await saveParcels(view.orderId, body);
    return { done: { ...done, stayed: stayedText(view, body, done.view) } };
  } catch (e) {
    const why = (e as Error).message;
    const fresh = e instanceof ParcelsRefused ? null : await fetchParcels(view.orderId).catch(() => null);
    if (!fresh) return { text: e instanceof ParcelsRefused || e instanceof ParcelsStale ? why : `${why}。填的都还在，连上以后再点保存，已经存了的不会重复。`, view, form };
    const next = rebase(view, form, fresh);
    if (next.saved) return { done: { view: fresh, added: [], tracked: [], order: null } };
    const text = fresh.rowVersion === view.rowVersion && !(e instanceof ParcelsStale) ? `没存上：${why}。填的都还在，可以再点一次保存。` : "这一单刚在别处改过，没有保存。没动过的已换成最新的，你改的还留着：看一眼，再点保存。";
    return { text, view: fresh, form: next.form };
  }
}
