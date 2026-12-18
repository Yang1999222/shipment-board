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
import App from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { fetchHealth } from "./lib/backupsApi.ts";
import { LOGIN_REQUIRED_EVENT } from "./lib/boardFetch.ts";
import { fetchSession } from "./lib/sessionApi.ts";
import { applyTheme, readThemePreference } from "./lib/theme.ts";
import { createBoardQueryClient, primeBoardData } from "./queries/boardData.ts";

applyTheme(readThemePreference());

const queryClient = createBoardQueryClient();

const root = createRoot(document.getElementById("root")!);

type Screen = "board" | "recovery" | "login";

const PAGE_NAME: Record<Screen, string> = { board: "看板", recovery: "恢复模式", login: "登录" };

/**
 * 登录 comes first when the board has an access password; 恢复模式 (the
 * server could not open the database) gets its own page; otherwise the board.
 */
function render(screen: Screen, expired = false) {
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
            <App />
          </QueryClientProvider>
        )}
      </ErrorBoundary>
    </StrictMode>,
  );
}

// Any API call answered 401: the login is missing or has expired.
window.addEventListener(LOGIN_REQUIRED_EVENT, () => render("login", true));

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

  const health = await fetchHealth(AbortSignal.timeout(3000));
  if (health?.authRequired) {
    const session = await fetchSession(AbortSignal.timeout(3000));
    if (session && !session.loggedIn) {
      render("login");
      return;
    }
  }
  if (health?.ok && !health.recovery) primeBoardData(queryClient);
  render(health?.recovery ? "recovery" : "board");
}

void start();
