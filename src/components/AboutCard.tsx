import { useCallback, useEffect, useState } from "react";
import {
  copyText,
  diagnosticsText,
  fetchAbout,
  formatBytes,
  formatUptime,
  PAGE_VERSION,
  stopBoard,
  versionMismatch,
  type AboutInfo,
} from "../lib/aboutApi.ts";

function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** 设置 →「关于与诊断」: version, where data / backups / logs live, diagnostics. */
export function AboutCard() {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [stopped, setStopped] = useState(false);
  const [stopping, setStopping] = useState(false);

  const stop = useCallback(() => {
    if (!window.confirm("关闭看板？关闭后自动查件、同步和备份都会停，直到下次双击「物流看板」。")) return;
    setStopping(true);
    stopBoard()
      .then(() => setStopped(true))
      .catch((err) => setMsg(`关闭失败：${err instanceof Error ? err.message : String(err)}`))
      .finally(() => setStopping(false));
  }, []);

  const load = useCallback(() => {
    fetchAbout()
      .then((next) => {
        setInfo(next);
        setError("");
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  useEffect(load, [load]);

  if (error) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到版本信息：{error}
      </p>
    );
  }
  if (!info) return <p className="field-hint">加载中…</p>;
  if (stopped) {
    return (
      <p className="storage-pending" role="status">
        看板已关闭。要再用时，双击桌面上的「物流看板」。
      </p>
    );
  }

  const latest = info.backups.latest;
  return (
    <div className="about-card">
      {versionMismatch(info) ? (
        <p className="storage-pending" role="status">
          看板已经升级到 v{info.app.version}，这个页面还是 v{PAGE_VERSION}。
          <button type="button" className="btn-secondary btn-sm about-reload" onClick={() => window.location.reload()}>
            刷新页面
          </button>
        </p>
      ) : null}
      <dl className="storage-facts">
        <dt>版本</dt>
        <dd>
          <span>
            v{info.app.version}
            {info.app.commit ? <small className="about-build"> · 构建 {info.app.commit}{info.app.date ? `（${info.app.date.slice(0, 10)}）` : ""}</small> : null}
          </span>
        </dd>
        <dt>已运行</dt>
        <dd>
          <span>
            {formatUptime(info.runtime.uptimeSec)}
            <small> · 启动于 {when(info.runtime.startedAt)}</small>
          </span>
          {info.runtime.background ? <small>在后台运行，没有黑色窗口；要关掉看板，点下面的「关闭看板」。</small> : null}
        </dd>
        <dt>数据</dt>
        <dd>
          <span>
            订单 {info.data.orders} · 包裹 {info.data.packages} · 数据库 {formatBytes(info.data.databaseBytes)}
          </span>
        </dd>
        <dt>最近备份</dt>
        <dd>
          <span>
            {latest ? `${when(latest.at)}（${formatBytes(latest.bytes)}，共 ${info.backups.count} 份）` : "还没有备份"}
          </span>
          {info.backups.nextAt ? <small>下次自动备份：{when(info.backups.nextAt)}</small> : null}
        </dd>
        <dt>日志</dt>
        <dd>
          {info.logs.dir ? (
            <>
              <code>{info.logs.dir}</code>
              <small>每天一个文件，保留最近 {info.logs.keepDays} 天。出问题时把当天的文件发给维护的人。</small>
            </>
          ) : (
            <span>只显示在黑色窗口里（未写入文件）</span>
          )}
        </dd>
        <dt>运行环境</dt>
        <dd>
          <small>
            Node {info.runtime.node} · {info.runtime.os}
          </small>
        </dd>
      </dl>
      <div className="provider-actions">
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() =>
            void copyText(diagnosticsText(info, { userAgent: navigator.userAgent })).then((ok) =>
              setMsg(ok ? "已复制诊断信息（只有版本、路径和数量，不含邮箱、密钥或订单内容）。" : "复制失败，请手动截图。"),
            )
          }
        >
          复制诊断信息
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={load}>
          刷新
        </button>
        {info.runtime.supervised ? (
          <button type="button" className="btn-secondary btn-sm about-stop" onClick={stop} disabled={stopping}>
            {stopping ? "正在关闭…" : "关闭看板"}
          </button>
        ) : null}
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
