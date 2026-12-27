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

/** 连不上看板时写给人看的话（浏览器自己的是英文「Failed to fetch」）。 */
export const OFFLINE_TEXT = "连不上看板，请确认看板还开着，再试一次";

export async function boardFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, { ...init, credentials: "same-origin" });
  } catch (err) {
    // 连不上是 TypeError；自己取消的（AbortError）照原样抛
    throw err instanceof TypeError ? new Error(OFFLINE_TEXT, { cause: err }) : err;
  }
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

/**
 * 保存用：给「返回 ok / message」的那些接口。连不上时不抛错，给一个失败的回应，
 * 和「服务端说没存上」走同一条路——按钮放开、原因写出来，填的内容还在。
 */
export async function boardSend(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await boardFetch(input, init);
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    return new Response(JSON.stringify({ ok: false, message: (err as Error)?.message || OFFLINE_TEXT }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
}
