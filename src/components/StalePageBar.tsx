import { useStalePage } from "../lib/stalePage.ts";

/** 页面顶上的一条：看板升级过了，这个页面还是升级前打开的（v3.18.0）。不自动刷新，怕冲掉正在填的。 */
export function StalePageBar({ stale }: { stale?: boolean }) {
  const found = useStalePage();
  if (!(stale ?? found)) return null;
  return (
    <div className="stale-page" role="status">
      <span>看板升级了，这个页面还是旧的。正在填的先保存，再刷新。</span>
      <button type="button" className="btn-secondary btn-sm" onClick={() => window.location.reload()}>
        刷新页面
      </button>
    </div>
  );
}
