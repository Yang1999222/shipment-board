/**
 * Who is making this request (v1.7.0), for permissions and the audit log.
 *
 * - local:  no access password set; only this computer can open the board.
 * - admin:  logged in with the shared access password (BOARD_API_TOKEN), or a
 *           script sending it as X-Board-Token.
 * - member: logged in with a member's own name and password (设置 → 成员).
 *           role = admin | member | helper；帮手（helper）只能用路由表里标了 helper 的接口（http/router.ts）。
 *
 * index.ts resolves it once per request and runs the route inside runAs(), so
 * services and routes can call currentActor() without passing it around.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import { configuredBoardToken, extractBoardToken, tokensMatch } from "./auth.ts";
import { send } from "./http/respond.ts";
import { cachedMember, type MemberRole } from "./memberCache.ts";
import { readCookie, SESSION_COOKIE, sessionSubject } from "./sessionCookie.ts";

export type Identity =
  | { kind: "local"; name: string; role: "admin" }
  | { kind: "admin"; name: string; role: "admin" }
  | { kind: "member"; id: string; name: string; role: MemberRole }
  | { kind: "anonymous"; name: string; role: "none" };

export const LOCAL_IDENTITY: Identity = { kind: "local", name: "本机", role: "admin" };
export const ADMIN_IDENTITY: Identity = { kind: "admin", name: "管理员", role: "admin" };
export const ANONYMOUS_IDENTITY: Identity = { kind: "anonymous", name: "未登录", role: "none" };

const store = new AsyncLocalStorage<Identity>();

export function runAs<T>(identity: Identity, fn: () => T): T {
  return store.run(identity, fn);
}

export function currentIdentity(): Identity {
  return store.getStore() ?? LOCAL_IDENTITY;
}

/** Require an admin role for the current request, sending 403 admin_only otherwise. */
export function requireAdmin(res: ServerResponse, message = "只有管理员能执行此操作"): boolean {
  if (currentIdentity().role === "admin") return true;
  send(res, 403, { ok: false, code: "admin_only", message });
  return false;
}

/**
 * The audit-log actor for the current request. "user" for the local board
 * (as before v1.7.0), "admin", "anonymous", or "member:<id>" (the name is
 * looked up when shown, so a renamed member shows the new name).
 */
export function currentActor(): string {
  return actorFor(currentIdentity());
}

export function actorFor(identity: Identity): string {
  if (identity.kind === "anonymous") return "anonymous";
  if (identity.kind === "member") return `member:${identity.id}`;
  return identity.kind === "admin" ? "admin" : "user";
}

/** Readable name for an audit actor. */
export function actorName(actor: string): string {
  if (actor === "user") return "本机";
  if (actor === "admin") return "管理员";
  if (actor === "anonymous") return "未登录";
  if (actor.startsWith("member:")) return cachedMember(actor.slice(7))?.name ?? "已删除的成员";
  const system: Record<string, string> = { system: "系统", ops: "运维", manual_import: "手动导入" };
  return system[actor] ?? actor;
}

/** Resolve request identity, failing closed to ANONYMOUS_IDENTITY when unauthenticated. */
export function resolveIdentity(req: IncomingMessage): Identity {
  const password = configuredBoardToken();
  if (!password) return LOCAL_IDENTITY;
  if (tokensMatch(extractBoardToken(req), password)) return ADMIN_IDENTITY;
  const subject = sessionSubject(readCookie(req, SESSION_COOKIE), password);
  if (subject?.kind === "admin") return ADMIN_IDENTITY;
  if (subject?.kind === "member") {
    const m = cachedMember(subject.id);
    if (m && !m.disabled) return { kind: "member", id: m.id, name: m.name, role: m.role };
  }
  return ANONYMOUS_IDENTITY;
}
