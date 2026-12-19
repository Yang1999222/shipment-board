#!/usr/bin/env node
/** Thin launcher — see observation-cleanup.ts */
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const child = spawn(
  process.execPath,
  [tsx, "scripts/observation-cleanup.ts", ...args],
  {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  },
);
child.on("exit", (code) => process.exit(code ?? 1));
