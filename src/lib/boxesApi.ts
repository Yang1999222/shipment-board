/** v3 合箱、拆箱和费用（转运费、补税）。 */
import type { BoxView } from "../../shared/domain/boxes.ts";
import type { CostKind, CostView } from "../../shared/domain/costs.ts";
import { boardFetch } from "./boardFetch.ts";

export const BOXES_KEY = ["boxes"] as const;
export const packageCostsKey = (packageId: string) => ["package-costs", packageId] as const;

export type CostBody = { kind: CostKind; amount: string; currency: string; paidDay: string; note: string };

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await boardFetch(path, {
    method,
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没成功（HTTP ${res.status}）`);
  return data;
}

const enc = encodeURIComponent;

export const fetchBoxes = () => call<{ boxes: BoxView[] }>("/api/consolidations").then((r) => r.boxes);

export const createBox = (body: {
  packageIds: string[];
  trackingNo: string;
  carrier: string;
  note: string;
  fee: Omit<CostBody, "kind" | "note"> | null;
}) => call<{ id: string; status: BoxView["status"] }>("/api/consolidations", "POST", body);

export const numberBox = (id: string, body: { trackingNo: string; carrier: string }) =>
  call<{ ok: true }>(`/api/consolidations/${enc(id)}`, "PUT", body);

export const undoBox = (id: string) => call<{ packages: number; costs: number }>(`/api/consolidations/${enc(id)}`, "DELETE");

export const fetchPackageCosts = (packageId: string) => call<{ costs: CostView[] }>(`/api/packages/${enc(packageId)}/costs`).then((r) => r.costs);

export const addCost = (scope: "packages" | "consolidations", id: string, body: CostBody) =>
  call<{ cost: CostView }>(`/api/${scope}/${enc(id)}/costs`, "POST", body);

export const removeCost = (id: string) => call<{ ok: true }>(`/api/costs/${enc(id)}`, "DELETE");
/** 「撤销」删掉的费用 */
export const restoreCost = (id: string) => call<{ cost: CostView }>(`/api/costs/${enc(id)}/restore`, "POST");

export const splitPackage = (body: { parentPackageId: string; parts: { trackingNo: string; stage: string }[] }) =>
  call<{ outboundPackageIds: string[] }>("/api/consolidations/split", "POST", body);
