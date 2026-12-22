/** 打开页面时先显示哪一屏（main.tsx 用）。 */
import type { SessionInfo } from "../lib/sessionApi.ts";

export type Screen = "board" | "helper" | "recovery" | "login";

type Health = { authRequired?: boolean; recovery?: boolean } | null | undefined;

/**
 * session 只在看板设了访问密码时才问；null = 没问到（超时、断网），先按看板打开，
 * 真是帮手的话第一个请求就会得到 helper_forbidden，main.tsx 再换过来。
 */
export function pickScreen(health: Health, session: SessionInfo | null): Screen {
  if (session && !session.loggedIn) return "login";
  if (health?.recovery) return "recovery";
  const role = session?.user?.role;
  // 认不出的角色也只给帮手的页面
  return !role || role === "admin" || role === "member" ? "board" : "helper";
}
