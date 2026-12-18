#!/usr/bin/env node
/**
 * G5 independent production start: build UI (unless SKIP_BUILD=1) then run API
 * with SERVE_DIST so one process serves board + /api.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { accessWarnings } from "./lib/startProdAuth.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skipBuild = process.env.SKIP_BUILD === "1" || process.env.SKIP_BUILD === "true";
const distIndex = resolve(root, process.env.DIST_DIR || "dist", "index.html");

function run(cmd, args, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, ...env },
      shell: process.platform === "win32",
    });
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} ${args.join(" ")} exited ${code}`));
    });
  });
}

async function main() {
  for (const warning of accessWarnings(process.env)) console.warn(`[start] ${warning}`);

  if (!skipBuild) {
    console.log("[start] building UI + typecheck…");
    await run("npm", ["run", "build"]);
  } else if (!existsSync(distIndex)) {
    console.error(
      `[start] ${distIndex} missing — run npm run build or unset SKIP_BUILD`,
    );
    process.exit(1);
  }

  console.log("[start] launching API with SERVE_DIST=1…");
  await run("npx", ["tsx", "server/index.ts"], {
    NODE_ENV: process.env.NODE_ENV || "production",
    SERVE_DIST: "1",
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
