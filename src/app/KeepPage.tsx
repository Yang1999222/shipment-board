import { Activity, memo, Suspense, type ReactNode } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";

/** 藏在后台时不跟着重画，保持离开时的样子；回到眼前再拿最新的数据。 */
const Still = memo(
  function Still({ children }: { active: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (_old, next) => !next.active,
);

/**
 * 一个去过的页面（v3.4.0）。切走时只是藏起来：填到一半的内容、筛选、翻到第几页、
 * 打开的抽屉都还在；键盘监听、定时刷新会停，回来再接上。
 */
export function KeepPage({ active, name, children }: { active: boolean; name: string; children: ReactNode }) {
  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <ErrorBoundary resetKey={String(active)} page={name}>
        <Suspense fallback={<p className="field-hint view-loading">加载中…</p>}>
          <Still active={active}>{children}</Still>
        </Suspense>
      </ErrorBoundary>
    </Activity>
  );
}
