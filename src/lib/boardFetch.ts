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
 */

export const LOGIN_REQUIRED_EVENT = "board:login-required";

let announced = false;

export async function boardFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, { credentials: "same-origin", ...init });
  if (res.status === 401 && !announced && typeof window !== "undefined") {
    announced = true;
    window.dispatchEvent(new Event(LOGIN_REQUIRED_EVENT));
  }
  return res;
}
