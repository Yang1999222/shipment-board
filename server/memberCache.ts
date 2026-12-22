/**
 * In-memory copy of board_members (v1.7.0) for the per-request session check.
 * Filled at startup and after every change (services/members.ts). Empty in
 * 恢复模式 (no database): then only the 管理员 login works.
 */
/** helper = 帮手：管库存和卖出，看不到成本和利润（v3.1，需求 §5.4）。 */
export type MemberRole = "admin" | "member" | "helper";

export type CachedMember = {
  id: string;
  name: string;
  role: MemberRole;
  /** 不能登录。帮手在库里固定是 disabled，这里放的是换算后的（services/members.ts 的 memberAccess）。 */
  disabled: boolean;
  /** password_changed_at in ms: part of the signed session cookie. */
  passwordVersion: number;
};

let members = new Map<string, CachedMember>();

export function setCachedMembers(list: CachedMember[]): void {
  members = new Map(list.map((m) => [m.id, m]));
}

export function cachedMember(id: string): CachedMember | undefined {
  return members.get(id);
}
