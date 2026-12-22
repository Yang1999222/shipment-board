import type { AccessInfo } from "./settingsApi.ts";

export type RemoteCheck = { id: "password" | "host" | "https" | "limit"; title: string; text: string; state: "ok" | "bad" | "unknown" };

/** 从外网打开前要满足的四件事。 */
export function remoteChecks(a: AccessInfo): RemoteCheck[] {
  const { anyHost, hosts, lastVisit } = a.remote;
  return [
    !a.authRequired
      ? { id: "password", title: "访问密码", state: "bad", text: "还没设置。没有密码时，从外面来的请求一律拒绝。" }
      : a.weakPassword
        ? { id: "password", title: "访问密码", state: "bad", text: "少于 12 位，换一个更长的再对外开放。" }
        : { id: "password", title: "访问密码", state: "ok", text: "已设置，至少 12 位。" },
    anyHost
      ? { id: "host", title: "允许的地址", state: "bad", text: "现在任何域名都能用（API_ALLOWED_HOSTS=*），改成你自己的那个地址。" }
      : hosts.length
        ? { id: "host", title: "允许的地址", state: "ok", text: hosts.join("、") }
        : { id: "host", title: "允许的地址", state: "bad", text: "还没填。在 .env 的 API_ALLOWED_HOSTS 写上外面用的地址。" },
    !lastVisit
      ? { id: "https", title: "HTTPS", state: "unknown", text: "还没有人从外面打开过，打开一次后这里会显示结果。" }
      : lastVisit.https
        ? { id: "https", title: "HTTPS", state: "ok", text: "最近一次是 https:// 打开的。" }
        : lastVisit.https === false
          ? { id: "https", title: "HTTPS", state: "bad", text: "最近一次是 http:// 打开的。从外网来的 http 请求会被拒绝。" }
          : { id: "https", title: "HTTPS", state: "bad", text: "代理没说明是不是 https，看板没法判断。让代理带上 X-Forwarded-Proto。" },
    { id: "limit", title: "试密码限制", state: "ok", text: "一直开着：输错太多次会先停一会儿再让试。" },
  ];
}
