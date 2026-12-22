/**
 * 成员 (v1.7.0).
 * GET   /api/members           list (管理员)
 * POST  /api/members           { name, password, role? } add (管理员)
 * PATCH /api/members/:id       { name?, password?, role?, disabled? } (管理员)
 *       role = member 成员 | helper 帮手 | admin 管理员；帮手能用下面三个 /api/me 接口
 * GET   /api/me                who am I
 * PATCH /api/me                { name } rename yourself (成员)
 * PUT   /api/me/password       { current, next } change your own password (成员)
 *
 * Members only exist on a board with an access password (BOARD_API_TOKEN):
 * without one only this computer can open the board, and nobody logs in.
 */
import type { ServerResponse } from "node:http";
import { configuredBoardToken } from "../auth.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { currentActor, currentIdentity } from "../identity.ts";
import {
  changeOwnPassword,
  listMembers,
  MemberError,
  updateMember,
  createMember,
} from "../services/members.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function membersEnabled(res: ServerResponse): boolean {
  if (configuredBoardToken()) return true;
  send(res, 400, {
    ok: false,
    code: "members_need_password",
    message: "先设置访问密码（BOARD_API_TOKEN）才能添加成员：没有访问密码时只有这台电脑能打开看板，不需要登录",
  });
  return false;
}

function adminOnly(res: ServerResponse): boolean {
  if (currentIdentity().role === "admin") return true;
  send(res, 403, { ok: false, code: "admin_only", message: "只有管理员能管理成员" });
  return false;
}

async function guarded(res: ServerResponse, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof MemberError) {
      send(res, err.status, { ok: false, code: err.code, message: err.message });
      return;
    }
    throw err;
  }
}

function me() {
  const who = currentIdentity();
  return { kind: who.kind, name: who.name, role: who.role, ...(who.kind === "member" ? { id: who.id } : {}) };
}

export const membersRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/members",
    handle: async ({ res, db }) => {
      if (!adminOnly(res)) return;
      send(res, 200, { ok: true, enabled: Boolean(configuredBoardToken()), members: await listMembers(db) });
    },
  },
  {
    method: "POST",
    pattern: "/api/members",
    handle: async ({ req, res, db }) => {
      if (!membersEnabled(res) || !adminOnly(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      await guarded(res, async () => {
        const member = await createMember(db, body, currentActor());
        send(res, 201, { ok: true, member });
      });
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/members\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      if (!membersEnabled(res) || !adminOnly(res)) return;
      if (!UUID.test(match[1]!)) {
        send(res, 404, { ok: false, code: "not_found", message: "没有这个成员" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      await guarded(res, async () => {
        const member = await updateMember(
          db,
          match[1]!,
          { name: body.name, password: body.password, role: body.role, disabled: body.disabled },
          currentActor(),
        );
        send(res, 200, { ok: true, member });
      });
    },
  },
  {
    method: "GET",
    pattern: "/api/me",
    helper: true,
    handle: async ({ res }) => {
      send(res, 200, { ok: true, user: me() });
    },
  },
  {
    method: "PATCH",
    pattern: "/api/me",
    helper: true,
    handle: async ({ req, res, db }) => {
      const who = currentIdentity();
      if (who.kind !== "member") {
        send(res, 400, { ok: false, code: "not_member", message: "只有成员账号能在这里改名字；本机和管理员的名字是固定的" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      await guarded(res, async () => {
        const member = await updateMember(db, who.id, { name: body.name }, currentActor());
        send(res, 200, { ok: true, user: { kind: "member", id: member.id, name: member.name, role: member.role } });
      });
    },
  },
  {
    method: "PUT",
    pattern: "/api/me/password",
    helper: true,
    handle: async ({ req, res, db }) => {
      const who = currentIdentity();
      if (who.kind !== "member") {
        send(res, 400, { ok: false, code: "not_member", message: "管理员的访问密码在 .env 里改（BOARD_API_TOKEN）" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      await guarded(res, async () => {
        await changeOwnPassword(db, who.id, body.current, body.next);
        send(res, 200, { ok: true, message: "密码已改，请用新密码重新登录" });
      });
    },
  },
];
