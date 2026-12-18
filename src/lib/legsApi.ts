/** v2.58.0 运输段：手动加入后续转运单、删掉填错的最后一段。 */
import { boardFetch } from "./boardFetch.ts";

/** 常见承运商（输入框联想用，也可以自己写） */
export const FOLLOWUP_CARRIERS = [
  "顺丰速运",
  "中通快递",
  "圆通速递",
  "韵达快递",
  "申通快递",
  "极兔速递",
  "京东物流",
  "中国邮政 EMS",
  "黑猫（Yamato）",
  "佐川急便",
  "日本邮政",
  "UPS",
  "FedEx",
  "DHL",
  "USPS",
];

/** 和服务端一样：去空格、转大写；不合规返回错误文字 */
export function checkTrackingNo(raw: string): { value: string; error: string | null } {
  const value = raw.trim().replace(/\s+/g, "").toUpperCase();
  if (!value) return { value, error: "请填写单号" };
  if (value.length > 64 || !/^[A-Z0-9-]+$/.test(value)) return { value, error: "单号只能是字母、数字和短横线，最多 64 位" };
  return { value, error: null };
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `${fallback}（HTTP ${res.status}）`);
  return data;
}

export async function addFollowupLeg(packageId: string, input: { carrier: string; trackingNo: string }) {
  const res = await boardFetch(`/api/packages/${encodeURIComponent(packageId)}/legs/followup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return json<{ ok: true; leg: { id: string; seq: number; trackingNo: string } }>(res, "没加上");
}

export async function removeLastLeg(packageId: string, legId: string) {
  const res = await boardFetch(`/api/packages/${encodeURIComponent(packageId)}/legs/${encodeURIComponent(legId)}`, { method: "DELETE" });
  return json<{ ok: true; restoredTrackingNo: string | null }>(res, "没删掉");
}
