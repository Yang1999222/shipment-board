/**
 * v3 按角色删金额（需求 §5.4）：转成 JSON 之前调。帮手看不到买入价、成本、占用资金和利润，看得到卖价。
 * 字段名单在 shared/contracts/stock.ts；新加金额字段要么用名单里的名字，要么加进名单。
 */
import { COST_KEYS, PROFIT_KEYS } from "../../../shared/contracts/stock.ts";
import { currentIdentity } from "../../identity.ts";

const HIDDEN = new Set<string>([...COST_KEYS, ...PROFIT_KEYS]);

function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (!v || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !HIDDEN.has(k)).map(([k, x]) => [k, strip(x)]));
}

/** 管理员、成员原样返回；其他角色（帮手、没登录）删掉成本和利润。 */
export function projectForRole<T>(payload: T, role: string = currentIdentity().role): T {
  return role === "admin" || role === "member" ? payload : (strip(payload) as T);
}
