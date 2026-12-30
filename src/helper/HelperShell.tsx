/**
 * 帮手登录后看到的外壳（v3.1，需求 R2.13）：页名、配色、退出，和「库存」「卖出」「我的账号」三个标签。
 * 不用看板的 App：它一打开就会读订单、待办、设置，帮手读这些都会被拒绝。
 * 标签记在地址后面（#/helper/sales），刷新后还在那一页，手机的返回键能回到上一个标签。
 */
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { MyAccount } from "../components/MyAccount.tsx";
import { StalePageBar } from "../components/StalePageBar.tsx";
import { ThemePicker } from "../components/ThemePicker.tsx";
import { Toast, type ToastMessage } from "../components/Toast.tsx";
import { fetchMe, type Me } from "../lib/membersApi.ts";
import { trackPageTop } from "../lib/pageTop.ts";
import { logout } from "../lib/sessionApi.ts";
import { HELPER_PAGES, type HelperPage } from "./helperPages.tsx";
import { HelperContext } from "./role.ts";

type TabId = HelperPage["id"] | "account";

const TABS: { id: TabId; label: string }[] = [...HELPER_PAGES.map(({ id, label }) => ({ id, label })), { id: "account", label: "我的账号" }];

const onHash = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
const readHash = () => window.location.hash;

/** 地址里是哪个标签；认不出（比如老板留下的运单地址）就回到第一个。 */
function tabOf(hash: string): { id: TabId; label: string } {
  const id = /^#\/helper\/(\w+)/.exec(hash)?.[1];
  return TABS.find((t) => t.id === id) ?? TABS[0]!;
}

export function HelperShell({ pages = HELPER_PAGES }: { pages?: HelperPage[] }) {
  const tab = tabOf(useSyncExternalStore(onHash, readHash, () => ""));
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const seq = useRef(0);
  const [leaving, setLeaving] = useState(false);

  const notify = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    seq.current += 1;
    setToast({ id: seq.current, text, tone });
  }, []);
  const dismiss = useCallback(() => setToast(null), []);

  // 勾选条要停在页头下面，页头多高得量：窄屏上标签会换行
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const head = shell.current?.querySelector<HTMLElement>(".helper-top");
    return shell.current && head ? trackPageTop(shell.current, head) : undefined;
  }, []);

  const signOut = async () => {
    setLeaving(true);
    await logout();
    window.location.reload();
  };

  const page = pages.find((p) => p.id === tab.id);
  const View = page?.View;

  return (
    <HelperContext.Provider value={true}>
      <div className="helper-shell" ref={shell}>
        <header className="helper-top">
          <StalePageBar />
          <div className="board-topbar">
            <h1 className="board-topbar-title">{tab.label}</h1>
            <div className="board-topbar-right">
              <ThemePicker compact showHeading={false} variant="menu" />
              <button type="button" className="btn-ghost btn-sm" disabled={leaving} onClick={() => void signOut()}>
                {leaving ? "正在退出…" : "退出"}
              </button>
            </div>
          </div>
          <nav className="fwd-tabs" role="tablist" aria-label="页面">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                className="fwd-tab"
                aria-selected={t.id === tab.id}
                onClick={() => {
                  window.location.hash = `#/helper/${t.id}`;
                }}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </header>
        <main className="helper-main" id="board-main">
          <ErrorBoundary resetKey={tab.id} page={`帮手 · ${tab.label}`}>
            {tab.id === "account" ? (
              <Account />
            ) : View ? (
              <Suspense fallback={<p className="field-hint view-loading">加载中…</p>}>
                <View onNotify={notify} />
              </Suspense>
            ) : (
              <p className="field-hint">这个页面还在做。</p>
            )}
          </ErrorBoundary>
        </main>
        <Toast message={toast} onDismiss={dismiss} />
      </div>
    </HelperContext.Provider>
  );
}

function Account() {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void fetchMe().then((got) => (got ? setMe(got) : setFailed(true)));
  }, []);

  if (failed) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到你的账号，请刷新页面再试。
      </p>
    );
  }
  if (!me) return <p className="field-hint">正在读取…</p>;
  return (
    <>
      <p>
        当前登录：<b>{me.name}</b>（帮手）。能管库存和卖出，看不到成本和利润；要改权限请找管理员。
      </p>
      <MyAccount me={me} onRenamed={setMe} />
    </>
  );
}
