/**
 * In-memory copy of board_members (v1.7.0) for the per-request session check.
 * Filled at startup and after every change (services/members.ts). Empty in
 * 恢复模式 (no database): then only the 管理员 login works.
 */
export type MemberRole = "admin" | "member";

export type CachedMember = {
  id: string;
  name: string;
  role: MemberRole;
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
