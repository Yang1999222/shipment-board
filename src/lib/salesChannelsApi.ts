/** v3.1 销售渠道：读写 /api/sales-channels。改了以后 invalidate SALES_CHANNELS_KEY，用到渠道的地方就都是新的。 */
import { useQuery } from "@tanstack/react-query";
import type { SalesChannelView } from "../../shared/contracts/stock.ts";
import { boardFetch } from "./boardFetch.ts";

export type { SalesChannelView };
export const SALES_CHANNELS_KEY = ["sales-channels"] as const;
export const NO_RATE_HINT = "没设费率，手续费按 0 记，记得改";

export type ChannelPatch = { name?: string; feeRate?: string | null; hasSkuField?: boolean; importMapping?: Record<string, string>; disabled?: boolean; /** 在列表里排第几，从 0 起 */ position?: number };
export type ChannelResult = { ok: true; channel: SalesChannelView } | { ok: false; message: string };

export async function fetchSalesChannels(): Promise<SalesChannelView[]> {
  const res = await boardFetch("/api/sales-channels", { cache: "no-store" });
  const d = (await res.json().catch(() => ({}))) as { channels?: SalesChannelView[]; message?: string };
  if (!res.ok || !d.channels) throw new Error(d.message || `HTTP ${res.status}`);
  return d.channels;
}

export function useSalesChannels(enabled = true) {
  return useQuery({ queryKey: SALES_CHANNELS_KEY, queryFn: fetchSalesChannels, enabled, staleTime: 60_000 });
}

async function write(method: "POST" | "PATCH", url: string, body: unknown): Promise<ChannelResult> {
  try {
    const res = await boardFetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = (await res.json().catch(() => ({}))) as { channel?: SalesChannelView; message?: string };
    return res.ok && d.channel ? { ok: true, channel: d.channel } : { ok: false, message: d.message || `没有保存（HTTP ${res.status}）` };
  } catch {
    return { ok: false, message: "连不上看板，没有保存" };
  }
}
export const createSalesChannel = (body: ChannelPatch & { name: string }) => write("POST", "/api/sales-channels", body);
export const patchSalesChannel = (id: string, body: ChannelPatch) => write("PATCH", `/api/sales-channels/${encodeURIComponent(id)}`, body);
