/**
 * 成员 (v1.7.0): team members with their own name and password.
 * Managed by an admin in 设置 → 成员; each member can rename themselves and
 * change their own password. Members are disabled, never deleted.
 */
import { asc, eq } from "drizzle-orm";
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
  if (raw === "admin") return "admin";
  throw new MemberError("bad_role", "角色只能是「成员」或「管理员」");
}

type Row = typeof boardMembers.$inferSelect;

const toView = (r: Row): MemberView => ({
  id: r.id,
  name: r.name,
  role: r.role === "admin" ? "admin" : "member",
  disabled: r.disabled,
  createdAt: r.createdAt.toISOString(),
  passwordChangedAt: r.passwordChangedAt.toISOString(),
});

const toCached = (r: Row): CachedMember => ({
  id: r.id,
  name: r.name,
  role: r.role === "admin" ? "admin" : "member",
  disabled: r.disabled,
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
}

async function nameTaken(db: AppDb, key: string, exceptId?: string): Promise<boolean> {
  const [row] = await db.select({ id: boardMembers.id }).from(boardMembers).where(eq(boardMembers.nameKey, key)).limit(1);
  return Boolean(row && row.id !== exceptId);
}

async function audit(db: AppDb, actor: string, action: string, id: string, summary: string, diff: Record<string, unknown>) {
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
  const [row] = await db.insert(boardMembers).values({ name, nameKey: key, passwordHash, role }).returning();
  await audit(db, actor, "member.create", row!.id, `添加成员「${name}」（${role === "admin" ? "管理员" : "成员"}）`, { name, role });
  await refreshMemberCache(db);
  return toView(row!);
}

export async function updateMember(
  db: AppDb,
  id: string,
  input: { name?: unknown; password?: unknown; role?: unknown; disabled?: unknown },
  actor: string,
): Promise<MemberView> {
  const [cur] = await db.select().from(boardMembers).where(eq(boardMembers.id, id)).limit(1);
  if (!cur) throw new MemberError("not_found", "没有这个成员", 404);
  const set: Partial<Row> = { updatedAt: new Date() };
  const changes: string[] = [];
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    const key = nameKey(name);
    if (key !== cur.nameKey && (await nameTaken(db, key, id))) {
      throw new MemberError("name_taken", `已经有叫「${name}」的成员了`, 409);
    }
    if (name !== cur.name) {
      set.name = name;
      set.nameKey = key;
      changes.push(`改名为「${name}」`);
    }
  }
  if (input.role !== undefined) {
    const role = cleanRole(input.role);
    if (role !== cur.role) {
      set.role = role;
      changes.push(role === "admin" ? "设为管理员" : "设为成员");
    }
  }
  if (input.disabled !== undefined) {
    const disabled = input.disabled === true;
    if (disabled !== cur.disabled) {
      set.disabled = disabled;
      changes.push(disabled ? "停用" : "启用");
    }
  }
  if (input.password !== undefined) {
    set.passwordHash = await hashPassword(cleanPassword(input.password));
    set.passwordChangedAt = new Date(Math.max(Date.now(), cur.passwordChangedAt.getTime() + 1));
    changes.push("重设密码");
  }
  const [row] = await db.update(boardMembers).set(set).where(eq(boardMembers.id, id)).returning();
  if (changes.length) {
    await audit(db, actor, "member.update", id, `成员「${cur.name}」：${changes.join("、")}`, {
      changes,
      ...(set.name ? { from: cur.name, to: set.name } : {}),
    });
  }
  await refreshMemberCache(db);
  return toView(row!);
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
export async function verifyMemberLogin(db: AppDb, name: string, password: string): Promise<Row | null> {
  const [row] = await db.select().from(boardMembers).where(eq(boardMembers.nameKey, nameKey(name))).limit(1);
  if (!row) {
    await burnPasswordCheck(password);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  return ok && !row.disabled ? row : null;
}
