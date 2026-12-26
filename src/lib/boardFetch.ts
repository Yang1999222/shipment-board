/**
 * Shared fetch for board API calls.
 *
 * A board with an access password (team access) is unlocked by 登录: the
 * server sets an HttpOnly session cookie that the browser sends with every
 * same-origin request. This code never sees the password or the session, and
 * nothing secret is built into the page.
 *
 * A 401 means the login is missing or has expired. The page then switches to
 * the login screen: main.tsx listens for LOGIN_REQUIRED_EVENT.
 *
 * 403 helper_forbidden（v3.1）：这个账号是帮手，却还开着老板的页面（开着时被改成了帮手，
 * 或启动时没问到身份）。main.tsx 听 HELPER_ONLY_EVENT，换成帮手的页面。
 *
 * 503 recovery（v3.9.1）：页面打开以后自检才查出数据库有坏的地方。main.tsx 听 RECOVERY_EVENT，换成恢复页。
 */

export const LOGIN_REQUIRED_EVENT = "board:login-required";
export const HELPER_ONLY_EVENT = "board:helper-only";
export const RECOVERY_EVENT = "board:recovery";

const EVENT_OF: Record<string, string> = { helper_forbidden: HELPER_ONLY_EVENT, recovery: RECOVERY_EVENT };

let announced = false;

export async function boardFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, { ...init, credentials: "same-origin" });
  if (res.status === 401 && !announced && typeof window !== "undefined") {
    announced = true;
    window.dispatchEvent(new Event(LOGIN_REQUIRED_EVENT));
  }
  if ((res.status === 403 || res.status === 503) && typeof window !== "undefined") {
    void res
      .clone()
      .json()
      .then((body: { code?: string } | null) => {
        const name = EVENT_OF[body?.code ?? ""];
        if (name) window.dispatchEvent(new Event(name));
      })
      .catch(() => {});
  }
  return res;
}
