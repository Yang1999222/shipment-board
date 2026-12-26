import { lazyView } from "./lazyView.tsx";

// Login and 恢复模式 are rare; keep them out of the board's first download.
export const LoginPage = lazyView(() => import("../pages/LoginPage.tsx"), (m) => m.LoginPage);
export const RecoveryPage = lazyView(() => import("../pages/RecoveryPage.tsx"), (m) => m.RecoveryPage);
