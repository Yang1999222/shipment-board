/** v3.7 旧数据写法统一的接口。 */
import type { TidyNames, TidyNamesBody, TidyNamesResult } from "../../shared/contracts/tidyNames.ts";
import { boardFetch } from "./boardFetch.ts";
import { TRADE_KEY } from "./stockApi.ts";

export const TIDY_NAMES_KEY = [...TRADE_KEY, "tidy-names"] as const;

async function call<T>(init: RequestInit): Promise<T> {
  const res = await boardFetch("/api/tidy/names", { cache: "no-store", ...init });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没成功（HTTP ${res.status}）`);
  return data;
}

export const fetchTidyNames = () => call<TidyNames>({ method: "GET" });
/** platforms：给「邮件导入」这类单选的平台，按订单编号。 */
export const applyTidyNames = (platforms: Record<string, string> = {}) => {
  const body: TidyNamesBody = { apply: true, platforms };
  return call<TidyNamesResult>({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
};
