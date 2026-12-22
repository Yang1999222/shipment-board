import { formatRelativeZh } from "../lib/relativeTime.ts";
import type { AccessInfo } from "../lib/settingsApi.ts";
import { remoteChecks } from "../lib/remoteAccess.ts";

/** 设置 → 访问登录 →「在外面用手机打开」：检查四件事，再说怎么开。看板不会自己对外开放。 */
export function RemoteAccessGuide({ access }: { access: AccessInfo }) {
  const checks = remoteChecks(access);
  const { lastVisit, port } = access.remote;
  return (
    <details className="remote-guide">
      <summary>在外面用手机打开看板</summary>
      <ul className="remote-checks">
        {checks.map((c) => (
          <li key={c.id} data-state={c.state}>
            <span aria-hidden="true">{c.state === "ok" ? "✓" : c.state === "bad" ? "✕" : "–"}</span>
            <span>
              <strong>{c.title}</strong>
              <span className="visually-hidden">{c.state === "ok" ? "（已满足）" : c.state === "bad" ? "（还不行）" : "（还没检查到）"}</span>
              <br />
              {c.text}
            </span>
          </li>
        ))}
      </ul>
      {lastVisit ? (
        <p className="field-hint">
          最近一次从外面打开：{formatRelativeZh(lastVisit.at)}，用的地址是 {lastVisit.host || "（没有）"}
        </p>
      ) : null}
      <h4>推荐：Tailscale（只有你自己的设备能连上，别人打不开）</h4>
      <ol className="gcal-steps">
        <li>
          电脑和手机都装 <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale ↗</a>，登录同一个账号。
        </li>
        <li>
          电脑上运行 <code className="access-url">tailscale serve --bg {port}</code>，按提示允许 HTTPS，记下它给的 https:// 地址。
        </li>
        <li>
          打开看板文件夹里的 <code>.env</code>，写上访问密码（至少 12 位）和那个地址的名字，保存后重开看板：
          <pre className="remote-env">{"BOARD_API_TOKEN=你的访问密码\nAPI_ALLOWED_HOSTS=电脑名.xxx.ts.net"}</pre>
        </li>
        <li>手机上打开那个 https:// 地址，输入访问密码。</li>
      </ol>
      <p className="field-hint">
        不要用 <code>tailscale funnel</code>，那会让所有人都能打开登录页。用自己的域名时，前面要放一个 HTTPS 反向代理，转到 127.0.0.1:{port}，并保留 Host、X-Forwarded-For 和 X-Forwarded-Proto。不要在路由器上把看板端口直接映射到外网。
      </p>
    </details>
  );
}
