/**
 * v3 按角色删金额（需求 §5.4）：转成 JSON 之前调。帮手看不到买入价、成本、占用资金和利润，看得到卖价。
 * 字段名单在 shared/contracts/stock.ts；新加金额字段要么用名单里的名字，要么加进名单。
 */
import { COST_KEYS, PROFIT_KEYS, type BoardToday } from "../../../shared/contracts/stock.ts";
import { currentIdentity } from "../../identity.ts";

const HIDDEN = new Set<string>([...COST_KEYS, ...PROFIT_KEYS]);

function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (!v || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !HIDDEN.has(k)).map(([k, x]) => [k, strip(x)]));
}

/** 管理员、成员看得到成本和利润；其他角色（帮手、没登录）看不到。 */
export const seesMoney = (role: string = currentIdentity().role) => role === "admin" || role === "member";

/** 看不到钱的角色：删掉成本和利润。整段文字、排序、筛选里能推出成本的，在 routes/stock.ts 里另外处理。 */
export function projectForRole<T>(payload: T, role: string = currentIdentity().role): T {
  return seesMoney(role) ? payload : (strip(payload) as T);
}

/**
 * 首页「今天要处理」给帮手看的：AI 小结是整段文字，会写到占用资金和利润；
 * 「要你办的」来自核实队列，帮手进不了核实队列，这里也不列、不计数。「没选包裹」「等填单号」要到运单详情里办，帮手打不开，也不列。
 */
export function todayForRole(d: BoardToday, role: string = currentIdentity().role): BoardToday {
  if (seesMoney(role)) return d;
  const todos = d.todos.filter((t) => t.kind !== "needs" && t.kind !== "place" && t.kind !== "number");
  return { ...d, summary: null, todos, todoTotal: todos.reduce((n, t) => n + t.total, 0) };
}
