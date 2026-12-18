/**
 * Live-HTTP tests start the API only through helpers/testServer.ts, which runs
 * tsx under this node (never `npx`), puts every file in a temporary home and
 * stops the whole process tree, so a run leaves no node processes behind and
 * never touches the project's data folder.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./helpers/testServer.ts";

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "helpers" ? [] : testFiles(p);
    return /\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("live-HTTP tests use the shared test server", () => {
  const files = testFiles(join(projectRoot, "tests"));

  it("finds the test files", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("no test starts server/index.ts itself or runs npx", () => {
    const bad = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return /tsx\/dist\/cli|["'`]npx["'`]|\bnpx tsx\b/.test(src) && !f.endsWith("testServerUsage.test.ts");
    });
    expect(bad.map((f) => f.slice(projectRoot.length + 1))).toEqual([]);
  });
});
