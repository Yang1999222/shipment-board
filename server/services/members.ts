/**
 * 成员 (v1.7.0): team members with their own name and password.
 * Managed by an admin in 设置 → 成员; each member can rename themselves and
 * change their own password. Members are disabled, never deleted.
 *
 * 帮手（v3.1，需求 R2.13）在库里：role = 'helper'、disabled 固定为 true，能不能登录看 helper_active。
 * 因为 v3.0.x 不认识 helper，会当普通成员而看到成本；disabled = true 让旧版直接拒绝他登录。
 * 对外（接口、页面、会话缓存）只有换算后的「角色 + 启用 / 停用」：读用 memberAccess，写用 accessColumns。
 */
import { and, asc, eq } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, boardMembers } from "../db/schema.ts";
import { setCachedMembers, type CachedMember, type MemberRole } from "../memberCache.ts";
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from "../passwordHash.ts";

export const MAX_MEMBER_NAME = 32;
/** Names the board uses for itself in the audit log. */
const RESERVED = new Set(["管理员", "本机", "系统", "运维", "admin", "user", "system"]);

export type MemberView = {
  id: string;
  name: string;
  role: MemberRole;
  disabled: boolean;
  createdAt: string;
  passwordChangedAt: string;
};

type MemberErrorCode = "bad_name" | "name_taken" | "bad_password" | "bad_role" | "not_found" | "wrong_password";

export class MemberError extends Error {
  code: MemberErrorCode;
  status: number;
  constructor(code: MemberErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function nameKey(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.normalize("NFKC").trim().replace(/\s+/g, " ") : "";
  if (!name) throw new MemberError("bad_name", "名字不能为空");
  if ([...name].length > MAX_MEMBER_NAME) throw new MemberError("bad_name", `名字最多 ${MAX_MEMBER_NAME} 个字`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new MemberError("bad_name", "名字里有不能用的字符");
  if (RESERVED.has(nameKey(name))) throw new MemberError("bad_name", `「${name}」是看板自己用的名字，换一个`);
  return name;
}

function cleanPassword(raw: unknown): string {
  const password = typeof raw === "string" ? raw : "";
  const problem = passwordProblem(password);
  if (problem) throw new MemberError("bad_password", problem);
  return password;
}

function cleanRole(raw: unknown): MemberRole {
  if (raw === undefined || raw === "member") return "member";
  if (raw === "admin" || raw === "helper") return raw;
  throw new MemberError("bad_role", "角色只能是「成员」「帮手」或「管理员」");
}

const ROLE_NAME: Record<MemberRole, string> = { admin: "管理员", member: "成员", helper: "帮手" };

type Row = typeof boardMembers.$inferSelect;
type AccessColumns = Pick<Row, "role" | "disabled" | "helperActive">;

/** 库里的列 → 角色和能不能登录。认不出的角色按权限最小的帮手显示，而且不能登录。 */
export function memberAccess(r: AccessColumns): { role: MemberRole; active: boolean } {
  if (r.role === "admin" || r.role === "member") return { role: r.role, active: !r.disabled };
  return { role: "helper", active: r.role === "helper" && r.helperActive };
}

/** 角色和能不能登录 → 库里的三列；要改就一起写。 */
export function accessColumns(role: MemberRole, active: boolean): AccessColumns {
  return role === "helper" ? { role, disabled: true, helperActive: active } : { role, disabled: !active, helperActive: false };
}

const toView = (r: Row): MemberView => ({
  id: r.id,
  name: r.name,
  role: memberAccess(r).role,
  disabled: !memberAccess(r).active,
  createdAt: r.createdAt.toISOString(),
  passwordChangedAt: r.passwordChangedAt.toISOString(),
});

const toCached = (r: Row): CachedMember => ({
  id: r.id,
  name: r.name,
  role: memberAccess(r).role,
  disabled: !memberAccess(r).active,
  passwordVersion: r.passwordChangedAt.getTime(),
});

export async function listMembers(db: AppDb): Promise<MemberView[]> {
  const rows = await db.select().from(boardMembers).orderBy(asc(boardMembers.createdAt));
  return rows.map(toView);
}

/** Load board_members into the session cache (startup, and after each change). */
export async function refreshMemberCache(db: AppDb): Promise<void> {
  const rows = await db.select().from(boardMembers);
  setCachedMembers(rows.map(toCached));
  // 退回旧版时在那边点过「启用」的帮手 disabled 会变成 false：改回来，下次再退回时旧版才还是不让他登录。
  if (rows.some((r) => r.role === "helper" && !r.disabled)) {
    await db.update(boardMembers).set({ disabled: true }).where(and(eq(boardMembers.role, "helper"), eq(boardMembers.disabled, false)));
  }
}

async function nameTaken(db: AppDb, key: string, exceptId?: string): Promise<boolean> {
  const [row] = await db.select({ id: boardMembers.id }).from(boardMembers).where(eq(boardMembers.nameKey, key)).limit(1);
  return Boolean(row && row.id !== exceptId);
}

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

async function audit(db: AppDb | Tx, actor: string, action: string, id: string, summary: string, diff: Record<string, unknown>) {
  await db.insert(auditLogs).values({ actor, action, objectType: "member", objectId: id, summary, diff });
}

export async function createMember(
  db: AppDb,
  input: { name?: unknown; password?: unknown; role?: unknown },
  actor: string,
): Promise<MemberView> {
  const name = cleanName(input.name);
  const password = cleanPassword(input.password);
  const role = cleanRole(input.role);
  const key = nameKey(name);
  if (await nameTaken(db, key)) throw new MemberError("name_taken", `已经有叫「${name}」的成员了`, 409);
  const passwordHash = await hashPassword(password);
  const [row] = await db.insert(boardMembers).values({ name, nameKey: key, passwordHash, ...accessColumns(role, true) }).returning();
  await audit(db, actor, "member.create", row!.id, `添加成员「${name}」（${ROLE_NAME[role]}）`, { name, role });
  await refreshMemberCache(db);
  return toView(row!);
}

export async function updateMember(
  db: AppDb,
  id: string,
  input: { name?: unknown; password?: unknown; role?: unknown; disabled?: unknown },
  actor: string,
): Promise<MemberView> {
  const [found] = await db.select({ id: boardMembers.id }).from(boardMembers).where(eq(boardMembers.id, id)).limit(1);
  if (!found) throw new MemberError("not_found", "没有这个成员", 404);
  const name = input.name === undefined ? undefined : cleanName(input.name);
  if (name !== undefined && (await nameTaken(db, nameKey(name), id))) {
    throw new MemberError("name_taken", `已经有叫「${name}」的成员了`, 409);
  }
  const role = input.role === undefined ? undefined : cleanRole(input.role);
  const passwordHash = input.password === undefined ? undefined : await hashPassword(cleanPassword(input.password));

  // 角色和启用状态写在几列里，要按锁住的那一行换算：两个人同时改（一个改角色、一个点启用）也不会写出对不上的组合。
  const row = await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(boardMembers).where(eq(boardMembers.id, id)).for("update");
    if (!cur) throw new MemberError("not_found", "没有这个成员", 404);
    const set: Partial<Row> = { updatedAt: new Date() };
    const changes: string[] = [];
    if (name !== undefined && name !== cur.name) {
      set.name = name;
      set.nameKey = nameKey(name);
      changes.push(`改名为「${name}」`);
    }
    const was = memberAccess(cur);
    const next = { role: role ?? was.role, active: input.disabled === undefined ? was.active : input.disabled !== true };
    if (role !== undefined || input.disabled !== undefined) Object.assign(set, accessColumns(next.role, next.active));
    if (next.role !== was.role) changes.push(`设为${ROLE_NAME[next.role]}`);
    if (next.active !== was.active) changes.push(next.active ? "启用" : "停用");
    if (passwordHash !== undefined) {
      set.passwordHash = passwordHash;
      set.passwordChangedAt = new Date(Math.max(Date.now(), cur.passwordChangedAt.getTime() + 1));
      changes.push("重设密码");
    }
    const [saved] = await tx.update(boardMembers).set(set).where(eq(boardMembers.id, id)).returning();
    if (changes.length) {
      await audit(tx, actor, "member.update", id, `成员「${cur.name}」：${changes.join("、")}`, {
        changes,
        ...(set.name ? { from: cur.name, to: set.name } : {}),
      });
    }
    return saved!;
  });
  await refreshMemberCache(db);
  return toView(row);
}

/** A member changing their own password: needs the current one. */
export async function changeOwnPassword(db: AppDb, id: string, current: unknown, next: unknown): Promise<void> {
  const [cur] = await db.select().from(boardMembers).where(eq(boardMembers.id, id)).limit(1);
  if (!cur) throw new MemberError("not_found", "没有这个成员", 404);
  if (typeof current !== "string" || !(await verifyPassword(current, cur.passwordHash))) {
    throw new MemberError("wrong_password", "当前密码不对", 400); // not 401: the page treats 401 as "login expired"
  }
  await updateMember(db, id, { password: next }, `member:${id}`);
}

/** 登录: the member with this name and password, if active. */
export async function verifyMemberLogin(
  db: AppDb,
  name: string,
  password: string,
): Promise<{ id: string; name: string; role: MemberRole; passwordChangedAt: Date } | null> {
  const [row] = await db.select().from(boardMembers).where(eq(boardMembers.nameKey, nameKey(name))).limit(1);
  if (!row) {
    await burnPasswordCheck(password);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  const { role, active } = memberAccess(row);
  return ok && active ? { id: row.id, name: row.name, role, passwordChangedAt: row.passwordChangedAt } : null;
}
