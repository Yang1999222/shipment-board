import { lazy } from "react";

// Login and 恢复模式 are rare; keep them out of the board's first download.
export const LoginPage = lazy(() =>
  import("../pages/LoginPage.tsx").then((m) => ({ default: m.LoginPage })),
);
export const RecoveryPage = lazy(() =>
  import("../pages/RecoveryPage.tsx").then((m) => ({ default: m.RecoveryPage })),
);
