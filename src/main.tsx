import { StrictMode, Suspense } from "react";
import { LoginPage, RecoveryPage } from "./app/gatePages.tsx";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
// Stitch fonts, bundled with the page (Latin only; Chinese uses the system font).
// No request to Google: the board opens at once, also where Google is blocked.
import "@fontsource/lato/latin-400.css";
import "@fontsource/lato/latin-700.css";
import "@fontsource/mulish/latin-600.css";
import "@fontsource/mulish/latin-700.css";
import "@fontsource/source-code-pro/latin-400.css";
import "@fontsource/source-code-pro/latin-500.css";
import "@fontsource/source-code-pro/latin-600.css";
import "./index.css";
import "./status-light.css";
import { pickScreen, type Screen } from "./app/pickScreen.ts";
import { BoardApp, HelperShell, loadBoard } from "./app/shells.ts";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { fetchHealth } from "./lib/backupsApi.ts";
import { HELPER_ONLY_EVENT, LOGIN_REQUIRED_EVENT, RECOVERY_EVENT } from "./lib/boardFetch.ts";
import { fetchSession } from "./lib/sessionApi.ts";
import { applyTheme, readThemePreference } from "./lib/theme.ts";
import { createBoardQueryClient, primeBoardData } from "./queries/boardData.ts";

applyTheme(readThemePreference());

const queryClient = createBoardQueryClient();

const root = createRoot(document.getElementById("root")!);

/** 上次在这台设备上打开的是看板：不等问完身份就先下载看板，老板打开不会变慢；帮手的设备不下载。 */
const LAST_SCREEN_KEY = "wuliu-last-screen";

function openedBoardLastTime(): boolean {
  try {
    return localStorage.getItem(LAST_SCREEN_KEY) === "board";
  } catch {
    return false;
  }
}

const PAGE_NAME: Record<Screen, string> = { board: "看板", helper: "帮手", recovery: "恢复模式", login: "登录" };

let current: Screen | null = null;

/**
 * 登录 comes first when the board has an access password; 恢复模式 (the
 * server could not open the database) gets its own page; a 帮手 gets their own
 * shell; otherwise the board.
 */
function render(screen: Screen, expired = false) {
  current = screen;
  if (screen === "board" || screen === "helper") {
    try {
      localStorage.setItem(LAST_SCREEN_KEY, screen);
    } catch {
      /* ignore */
    }
  }
  root.render(
    <StrictMode>
      <ErrorBoundary fullPage page={PAGE_NAME[screen]}>
        {screen === "login" ? (
          <Suspense fallback={null}>
            <LoginPage expired={expired} />
          </Suspense>
        ) : screen === "recovery" ? (
          <Suspense fallback={null}>
            <RecoveryPage />
          </Suspense>
        ) : (
          <QueryClientProvider client={queryClient}>
            <Suspense fallback={null}>{screen === "helper" ? <HelperShell /> : <BoardApp />}</Suspense>
          </QueryClientProvider>
        )}
      </ErrorBoundary>
    </StrictMode>,
  );
}

// Any API call answered 401: the login is missing or has expired.
window.addEventListener(LOGIN_REQUIRED_EVENT, () => render("login", true));

// 帮手账号却开着看板（开着时被改成了帮手）：清掉已经读到的数据，换成帮手的页面。
window.addEventListener(HELPER_ONLY_EVENT, () => {
  if (current !== "board") return;
  queryClient.clear();
  render("helper");
});

// 看板开着时自检查出数据库有坏的地方：清掉已经读到的数据，换成恢复页。
window.addEventListener(RECOVERY_EVENT, () => {
  if (current === "recovery" || current === "login") return;
  queryClient.clear();
  render("recovery");
});

async function start() {
  // Stitch pack preview: `#/preview/login|recovery` force gate pages;
  // `#/preview/wizard` loads the board then App opens SetupWizard (full-page _17).
  const preview = String(location.hash || "").match(
    /^#\/preview\/(login|recovery|wizard)\/?$/,
  );
  if (preview?.[1] === "login") {
    render("login");
    return;
  }
  if (preview?.[1] === "recovery") {
    render("recovery");
    return;
  }

  if (openedBoardLastTime()) void loadBoard().catch(() => {});
  const health = await fetchHealth(AbortSignal.timeout(3000));
  const session = health?.authRequired ? await fetchSession(AbortSignal.timeout(3000)) : null;
  const screen = pickScreen(health, session);
  if (screen === "board" && health?.ok) primeBoardData(queryClient);
  render(screen);
}

void start();
