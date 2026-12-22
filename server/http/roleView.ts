/**
 * 出口统一按角色删金额（v3.1，需求 §5.4、复审 A1）：respond.ts 的 send / sendJsonText 和
 * readCache.ts 的 cachedRead 转 JSON 时都走这里，接口忘了调 projectForRole 也不会把成本、利润给帮手。
 * 只认字段名；写在文字里的金额（备注、小结正文）删不掉，要由接口自己不返回。
 */
import { currentIdentity } from "../identity.ts";
import { projectForRole } from "../services/stock/redact.ts";

/** 管理员和成员看到的完全一样；其他角色（帮手、没登录、认不出的）都要删金额。 */
function seesEverything(): boolean {
  const { role } = currentIdentity();
  return role === "admin" || role === "member";
}

/** 读缓存按它分开存：管理员和成员共用一份，帮手单独一份。 */
export function cacheAudience(): string {
  return seesEverything() ? "staff" : currentIdentity().role;
}

export function jsonForRole(body: unknown): string {
  return JSON.stringify(projectForRole(body));
}

/** 已经拼好的 JSON 文字：帮手要的话拆开删完再拼回去。 */
export function jsonTextForRole(json: string): string {
  return seesEverything() ? json : jsonForRole(JSON.parse(json));
}
