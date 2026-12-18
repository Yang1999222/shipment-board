/** v2.66.5 启动器发现「装着的依赖版本和 package-lock.json 不一样」时重装。 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { staleDependencies } from "../scripts/lib/staleDeps.mjs";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function installed(name: string, version: string) {
  mkdirSync(join(dir, "node_modules", name), { recursive: true });
  writeFileSync(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version }));
}

describe("staleDependencies", () => {
  it("lists packages whose installed version differs from the lockfile", () => {
    dir = mkdtempSync(join(tmpdir(), "stale-deps-"));
    writeFileSync(
      join(dir, "package-lock.json"),
      JSON.stringify({
        packages: {
          "": {},
          "node_modules/vite": { version: "8.4.4" },
          "node_modules/react": { version: "19.3.1" },
          "node_modules/@scope/pkg": { version: "1.0.0" },
        },
      }),
    );
    installed("vite", "8.3.5");
    installed("react", "19.3.1");
    installed("@scope/pkg", "1.0.0");
    expect(staleDependencies(dir, ["vite", "react", "@scope/pkg", "not-in-lock"])).toEqual(["vite"]);
    installed("vite", "8.4.4");
    expect(staleDependencies(dir, ["vite", "react"])).toEqual([]);
  });

  it("no lockfile: nothing to compare", () => {
    dir = mkdtempSync(join(tmpdir(), "stale-deps-"));
    expect(staleDependencies(dir, ["vite"])).toEqual([]);
  });

  it("the real project: everything installed matches the lockfile", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(staleDependencies(process.cwd(), Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }))).toEqual([]);
  });
});
