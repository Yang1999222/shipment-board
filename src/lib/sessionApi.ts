/**
 * 登录 / 退出登录 (server/session.ts). Plain fetch rather than boardFetch:
 * a wrong password is a 401 too, and must not count as "login expired".
 */

import type { MemberRole } from "./membersApi.ts";

export type SessionUser = { kind: "local" | "admin" | "member"; name: string; role: MemberRole };
export type SessionInfo = { ok: true; authRequired: boolean; loggedIn: boolean; user?: SessionUser | null };

export async function fetchSession(signal?: AbortSignal): Promise<SessionInfo | null> {
  try {
    const res = await fetch("/api/session", { cache: "no-store", credentials: "same-origin", signal });
    if (!res.ok) return null;
    return (await res.json()) as SessionInfo;
  } catch {
    return null;
  }
}

/** name empty → 管理员 (access password); otherwise that member (v1.7.0). */
export async function login(
  password: string,
  remember: boolean,
  name = "",
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch("/api/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(name.trim() ? { name: name.trim(), password, remember } : { password, remember }),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return { ok: false, message: body.message || `登录失败（${res.status}）` };
  } catch {
    return { ok: false, message: "连不上看板，请确认看板还开着" };
  }
}

export async function logout(): Promise<void> {
  await fetch("/api/session", { method: "DELETE", credentials: "same-origin" }).catch(() => undefined);
}
