import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";
import { guardBrowserRequest } from "./server/requestGuard.ts";
import { authorizeBoardRequest, configuredBoardToken } from "./server/auth.ts";
import { SECURITY_HEADERS } from "./server/http/securityHeaders.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OCR_BASE, ocrAssetFiles } from "./server/ocrAssets.ts";

/**
 * v2.33.0 截图识别的离线文件（server/ocrAssets.ts）：开发时直接从 node_modules 提供，
 * 构建时拷进 dist/ocr/<版本>/，由看板自己的服务提供，不连外网。
 */
function ocrAssetsPlugin(): Plugin {
  const files = ocrAssetFiles();
  const byUrl = new Map(files.map((f) => [`/${f.path}`, f.file]));
  return {
    name: "ocr-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url || "/").split("?")[0] || "/";
        if (!path.startsWith(`${OCR_BASE}/`)) return next();
        const file = byUrl.get(path);
        if (!file) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", path.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: "asset", fileName: f.path, source: readFileSync(f.file) });
    },
  };
}
/** 用到才加载、不跟着别的页面一起读的 */
const ON_DEMAND = /\/(?:pinyin-pro|tesseract\.js)\//;

/**
 * 看板常装在机械硬盘上，每天第一次打开时每个文件都要现找，个数比大小更费时间，所以脚本合成几份：
 *   index 入口，连同登录页、帮手也用的几个小组件 · trade 今天要处理、库存、卖出（帮手也用） · board 主界面其余的
 *   · pages 别的页面（主界面出来以后在后台读） · sales-import 导入成交表（帮手也能用，不带上别的页面）
 * 登录页、恢复模式、帮手页面各是各的，不下载看板。
 */
type ModuleGraph = { getModuleInfo: (id: string) => { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null };
function chunkOf() {
  let of: Map<string, string> | null = null;
  const src = (file: string) => fileURLToPath(new URL(`./src/${file}`, import.meta.url));
  const plan = (g: ModuleGraph) => {
    const reach = (ids: readonly string[], follow = false) => {
      const seen = new Set<string>();
      const todo = [...ids];
      for (let id = todo.pop(); id; id = todo.pop()) {
        if (seen.has(id)) continue;
        seen.add(id);
        const m = g.getModuleInfo(id);
        todo.push(...(m?.importedIds ?? []));
        if (follow) todo.push(...(m?.dynamicallyImportedIds ?? []).filter((d) => !ON_DEMAND.test(d)));
      }
      return seen;
    };
    const out = new Map<string, string>();
    const give = (name: string, ids: Iterable<string>) => { for (const id of ids) if (!out.has(id)) out.set(id, name); };
    const app = [src("App.tsx")];
    const everyPage = reach(app, true);
    const others = ["helper/HelperShell.tsx", "pages/LoginPage.tsx", "pages/RecoveryPage.tsx"].map((f) => reach([src(f)]));
    give("index", reach([fileURLToPath(new URL("./index.html", import.meta.url))]));
    give("index", [...everyPage].filter((id) => others.some((s) => s.has(id))));
    give("", others.flatMap((s) => [...s]));
    give("trade", reach(["helper/HelperToday.tsx", "pages/StockPage.tsx", "pages/SalesPage.tsx"].map(src)));
    give("board", reach(app));
    give("sales-import", reach([src("components/SalesImportDialog.tsx")]));
    give("pages", everyPage);
    return out;
  };
  return (id: string, g: ModuleGraph) => (of ??= plan(g)).get(id) || null;
}

/**
 * Same Host allowlist / cross-site write checks as the API, applied at the Vite
 * edge as defence in depth (the API repeats them).
 */
function browserGuardPlugin(): Plugin {
  const install = (middlewares: Connect.Server) => {
    middlewares.use((req, res, next) => {
      const path = (req.url || "/").split("?")[0] || "/";
      const decision = guardBrowserRequest(req, path);
      if (decision.ok) return next();
      res.statusCode = decision.status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          ok: false,
          code: decision.code,
          message: decision.message,
        }),
      );
    });
  };
  return {
    name: "browser-guard",
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}

/**
 * With an access password (BOARD_API_TOKEN) set, the Vite edge checks access
 * the same way the API does (auth.ts): the 登录 session cookie or the password
 * as a header. /api/session and /api/health pass so the page can log in.
 */
function boardAuthGatePlugin(): Plugin {
  return {
    name: "board-auth-gate",
    configureServer(server) {
      if (!configuredBoardToken()) return;
      server.middlewares.use((req, res, next) => {
        const path = (req.url || "/").split("?")[0] || "/";
        const decision = authorizeBoardRequest(req, path);
        if (decision.ok) return next();
        res.statusCode = decision.status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: false, code: decision.code, message: decision.message }));
      });
    },
  };
}

const viteHost = process.env.VITE_DEV_HOST || "127.0.0.1";

/**
 * §9.1 Host allowlist. Default: Vite's own (localhost + IP literals), which
 * blocks DNS rebinding. Set VITE_ALLOWED_HOSTS=all (and API_ALLOWED_HOSTS=all)
 * only for a trusted port-forward such as a cloud dev box.
 */
function resolveAllowedHosts(): true | string[] {
  const raw = String(process.env.VITE_ALLOWED_HOSTS || "").trim();
  if (!raw) return [];
  if (raw === "all" || raw === "*") return true;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export default defineConfig({
  // v2.33.0 截图识别的离线文件目录（带版本号），给 src/lib/ocr.ts 用
  define: { __OCR_BASE__: JSON.stringify(OCR_BASE) },
  plugins: [
    react(),
    browserGuardPlugin(),
    boardAuthGatePlugin(),
    ocrAssetsPlugin(),
  ],
  build: {
    // 字体写进样式里：少读六七个文件，字也不会先用别的字体再跳一下。.woff 只有很老的浏览器要，照旧单独放
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? true : undefined),
    rolldownOptions: { output: { codeSplitting: { includeDependenciesRecursively: false, groups: [{ name: chunkOf() }] } } },
  },
  server: {
    // Default loopback; set VITE_DEV_HOST=0.0.0.0 for remote port-forward.
    host: viteHost,
    allowedHosts: resolveAllowedHosts(),
    // Same frame / sniffing / referrer rules as the API (server/http/securityHeaders.ts).
    headers: { ...SECURITY_HEADERS },
    port: 43123,
    strictPort: true,
    proxy: {
      // One rule for the whole data plane (server/index.ts). Keep the browser's
      // Host so the API's Host allowlist / same-origin checks see the real
      // caller (the string shorthand would set changeOrigin: true).
      "/api": { target: "http://127.0.0.1:43125", changeOrigin: false },
    },
  },
  preview: {
    headers: { ...SECURITY_HEADERS },
    host: viteHost,
    port: 43124,
    strictPort: true,
  },
});
