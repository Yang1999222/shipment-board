/**
 * 登录 / 退出登录 (`/api/session`) for a board with an access password
 * (BOARD_API_TOKEN, for team access). The page asks for the password once and
 * gets an HttpOnly session cookie back (sessionCookie.ts). So the password is
 * never built into the page, and never kept where page scripts can read it.
 *
 * GET    → { authRequired, loggedIn, user }; answers without a login.
 *        user = { kind: "local" | "admin" | "member", name, role } when logged in;
 *        role "helper" (v3.1 帮手) makes the page open the 帮手外壳 instead of the board.
 * POST   { password, remember } → 管理员 (the shared access password).
 *        { name, password, remember } → that member (v1.7.0, 设置 → 成员).
 *        - A wrong password gets 401, a little slowly.
 *        - At most 10 tries a minute per address.
 *        - Every try is logged with the address, never with the password.
 * DELETE → clears the cookie (退出登录).
 *
 * Handled before the access check and outside the routes table, so it also
 * works in 恢复模式 (no database).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkGuess, configuredBoardToken, extractBoardToken, insecureRemote, peekGuess, recordGuess, remoteKey as remote, tokensMatch } from "./auth.ts";
import type { AppDb } from "./db/client.ts";
import { resolveIdentity } from "./identity.ts";
import { verifyMemberLogin } from "./services/members.ts";
import { readBody, send } from "./http/respond.ts";
import {
  clearedSessionCookie,
  hasValidSession,
  isHttps,
  issueSession,
  REMEMBER_MS,
  sessionCookie,
} from "./sessionCookie.ts";

const WRONG_PASSWORD_DELAY_MS = 400;
const MAX_MEMBER_PASSWORD_LEN = 256;

/** Valid session cookie, or no access password set (header tokens are rate-limited in handleSession/authorizeBoardRequest). */
export function isLoggedIn(req: IncomingMessage): boolean {
  const password = configuredBoardToken();
  if (!password) return true;
  return hasValidSession(req, password);
}

function publicIdentity(req: IncomingMessage) {
  const who = resolveIdentity(req);
  return { kind: who.kind, name: who.name, role: who.role };
}

export async function handleSession(
  req: IncomingMessage,
  res: ServerResponse,
  db: AppDb | null = null,
): Promise<void> {
  const method = (req.method || "GET").toUpperCase();
  const password = configuredBoardToken();
  const insecure = insecureRemote(req);
  if (insecure && !insecure.ok) {
    send(res, insecure.status, { ok: false, code: insecure.code, message: insecure.message });
    return;
  }

  if (method === "GET") {
    let loggedIn = !password || hasValidSession(req, password);
    if (!loggedIn) {
      const got = extractBoardToken(req);
      if (got) {
        const key = remote(req);
        const locked = peekGuess("board_token", req);
        if (!locked.ok) {
          res.setHeader("Retry-After", String(locked.retryAfterSec));
          send(res, 429, {
            ok: false,
            code: "rate_limited",
            message: `访问密码试错太多次，请 ${locked.retryAfterSec} 秒后再试`,
          });
          return;
        }
        if (tokensMatch(got, password)) {
          loggedIn = true;
        } else {
          recordGuess("board_token", req);
          console.warn(`[访问] 来自 ${key} 的请求带了错误的访问密码（X-Board-Token / Bearer）`);
        }
      }
    }
    send(res, 200, {
      ok: true,
      authRequired: Boolean(password),
      loggedIn,
      user: loggedIn ? publicIdentity(req) : null,
    });
    return;
  }
  if (method === "DELETE") {
    res.setHeader("Set-Cookie", clearedSessionCookie(isHttps(req)));
    send(res, 200, { ok: true });
    return;
  }
  if (method !== "POST") {
    send(res, 405, { ok: false, message: "只支持 GET / POST / DELETE" });
    return;
  }
  if (!password) {
    send(res, 400, { ok: false, code: "no_password", message: "这台看板没有设置访问密码，不需要登录" });
    return;
  }
  const limited = checkGuess("login", req);
  if (!limited.ok) {
    res.setHeader("Retry-After", String(limited.retryAfterSec));
    send(res, 429, {
      ok: false,
      code: "rate_limited",
      message: `密码试错太多次，请 ${limited.retryAfterSec} 秒后再试`,
    });
    return;
  }
  const rawBody = await readBody(req);
  const body =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};
  const given = typeof body.password === "string" ? body.password.trim() : "";
  const remember = body.remember === true;
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 64) : "";
  if (name) {
    // A member's own password is checked as typed (not trimmed).
    const raw = typeof body.password === "string" ? body.password : "";
    const member =
      db && raw && raw.length <= MAX_MEMBER_PASSWORD_LEN
        ? await verifyMemberLogin(db, name, raw)
        : null;
    if (!member) {
      console.warn(`[登录] 来自 ${remote(req)} 的成员登录：名字或密码不对，或已停用`);
      await new Promise((r) => setTimeout(r, WRONG_PASSWORD_DELAY_MS));
      send(res, 401, {
        ok: false,
        code: "wrong_password",
        message: db ? "名字或密码不对（也可能这个成员已停用）" : "看板在恢复模式，成员暂时不能登录；请用访问密码登录",
      });
      return;
    }
    const session = issueSession(password, remember, Date.now(), {
      id: member.id,
      passwordVersion: member.passwordChangedAt.getTime(),
    });
    res.setHeader(
      "Set-Cookie",
      sessionCookie(session.value, { maxAgeMs: remember ? REMEMBER_MS : undefined, secure: isHttps(req) }),
    );
    console.log(`[登录] 成员「${member.name}」从 ${remote(req)} 登录${remember ? "（这台电脑保持 30 天）" : ""}`);
    send(res, 200, { ok: true, user: { kind: "member", name: member.name, role: member.role } });
    return;
  }
  if (!tokensMatch(given, password)) {
    console.warn(`[登录] 来自 ${remote(req)} 的登录：密码不对`);
    await new Promise((r) => setTimeout(r, WRONG_PASSWORD_DELAY_MS));
    send(res, 401, { ok: false, code: "wrong_password", message: "密码不对" });
    return;
  }
  const session = issueSession(password, remember);
  res.setHeader(
    "Set-Cookie",
    sessionCookie(session.value, { maxAgeMs: remember ? REMEMBER_MS : undefined, secure: isHttps(req) }),
  );
  console.log(`[登录] ${remote(req)} 已登录${remember ? "（这台电脑保持 30 天）" : ""}`);
  send(res, 200, { ok: true });
}
