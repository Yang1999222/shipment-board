/**
 * The access password must never be built into the page: anyone who can open
 * the page could read it. Until v1.2.x VITE_BOARD_API_TOKEN was. Build the
 * page with both variables set, as an old .env would, and look for the value.
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

describe("page build", () => {
  it("does not contain the access password, even with VITE_BOARD_API_TOKEN set", () => {
    const out = mkdtempSync(join(tmpdir(), "board-bundle-"));
    const secret = `pw-${Math.random().toString(36).slice(2)}-must-not-ship`;
    try {
      const r = spawnSync(
        process.execPath,
        [join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"],
        { cwd: root, encoding: "utf8", env: { ...process.env, BOARD_API_TOKEN: secret, VITE_BOARD_API_TOKEN: secret } },
      );
      expect(r.status, r.stderr || r.stdout).toBe(0);
      const built = files(out);
      expect(built.some((f) => f.endsWith(".js"))).toBe(true);
      const text = built.map((f) => readFileSync(f, "utf8")).join("\n");
      // Sanity: this is the real page, login screen included.
      expect(text).toContain("访问密码");
      expect(text).not.toContain(secret);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 180_000);
});
