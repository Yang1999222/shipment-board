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
 */

export const LOGIN_REQUIRED_EVENT = "board:login-required";
export const HELPER_ONLY_EVENT = "board:helper-only";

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
  if (res.status === 403 && typeof window !== "undefined") {
    void res
      .clone()
      .json()
      .then((body: { code?: string } | null) => {
        if (body?.code === "helper_forbidden") window.dispatchEvent(new Event(HELPER_ONLY_EVENT));
      })
      .catch(() => {});
  }
  return res;
}
