/**
 * v3.9.1 服务端打包（scripts/lib/serverBundle.mjs）：合成一个文件以后，找数据文件夹、项目文件夹的
 * 位置不能变；源码一变就要认得出过期；打包好的看板真的能打开。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServerBundle, bundleFiles, serverBundleReady } from "../../scripts/lib/serverBundle.mjs";
import { freePort, projectRoot, stopProcessTree, testServerEnv } from "./helpers/testServer.ts";

/** 不用 dist-ssr：那是正在用的包，测试不能动它。放在同一层，位置才和平时一样。 */
const DIR = `dist-ssr-test-${process.pid}.local`;

describe("打包好的服务端", () => {
  let home = "";
  let child: ChildProcess | null = null;
  const files = bundleFiles(projectRoot, DIR);

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "wuliu-bundle-"));
    await buildServerBundle(projectRoot, DIR);
  }, 120_000);
  afterAll(async () => {
    await stopProcessTree(child);
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    rmSync(join(projectRoot, DIR), { recursive: true, force: true });
  });

  it("源码里按自己位置找文件的地方，都指回原来的源码", () => {
    const js = readFileSync(files.js, "utf8");
    const urls = [...js.matchAll(/new URL\("([^"]+)", __bundleUrl\)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(4);
    expect(urls).toContain("../server/db/client.ts");
    for (const u of urls) expect(existsSync(resolve(dirname(files.js), u)), u).toBe(true);
    // 除了文件开头那一处，不能还有没换掉的：那会指到 dist-ssr 去
    expect(js.match(/import\.meta/g)).toHaveLength(1);
  });

  it("刚打包好就能直接用；PGlite 之外不再读 node_modules", () => {
    expect(serverBundleReady(projectRoot, DIR)).toBe(true);
    const outside = [...readFileSync(files.js, "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]!);
    expect([...new Set(outside.filter((n) => /^@|^[a-z-]+\.js/.test(n)))]).toEqual(["@electric-sql/pglite"]);
  });

  it("真的能打开，能录单能读单", async () => {
    const port = await freePort();
    child = spawn(process.execPath, [files.js], {
      cwd: projectRoot,
      env: testServerEnv(home, port),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let out = "";
    child.stdout!.on("data", (b) => (out += b));
    child.stderr!.on("data", (b) => (out += b));
    const base = `http://127.0.0.1:${port}`;
    const t = Date.now();
    for (;;) {
      if ((await fetch(`${base}/api/health`).catch(() => null))?.ok) break;
      if (Date.now() - t > 60_000 || child.exitCode !== null) throw new Error(`没起来\n${out.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const body = JSON.stringify({ platform: "淘宝", orderNo: "BUNDLE-1", currency: "CNY", amount: "1" });
    const made = await fetch(`${base}/api/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect(made.status).toBeLessThan(300);
    const list = (await (await fetch(`${base}/api/orders`)).json()) as { orders?: { orderNo: string }[] };
    expect((list.orders ?? (list as unknown as { orderNo: string }[])).map((o) => o.orderNo)).toEqual(["BUNDLE-1"]);
    const about = (await (await fetch(`${base}/api/settings/about`)).json()) as { app: { version: string } };
    expect(about.app.version).toBe(JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")).version);
    // 数据写进了指定的文件夹，没有写到包旁边
    expect(existsSync(join(home, "pglite", "PG_VERSION"))).toBe(true);
    expect(existsSync(join(projectRoot, "dist-ssr", "data"))).toBe(false);
  }, 90_000);
});

describe("认得出过期", () => {
  let root = "";
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "wuliu-bundle-src-"));
    write("package.json", JSON.stringify({ name: "x", type: "module" }));
    write("package-lock.json", "{}");
    write("scripts/lib/serverBundle.mjs", "");
    write("server/index.ts", 'import { word } from "../shared/word.ts";\nif (process.env.BOARD_LOAD_ONLY === "1") process.exit(0);\nconsole.log(word);\n');
    write("shared/word.ts", 'export const word: string = "一";\n');
    symlinkSync(join(projectRoot, "node_modules"), join(root, "node_modules"), "junction");
    await buildServerBundle(root);
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("没变就能用；改了内容、换回时间更早的旧文件、删了、依赖清单变了，都要重新打包", async () => {
    expect(serverBundleReady(root)).toBe(true);
    write("shared/word.ts", 'export const word: string = "二二";\n');
    expect(serverBundleReady(root)).toBe(false);
    await buildServerBundle(root);
    expect(serverBundleReady(root)).toBe(true);
    // 从压缩包盖回来的旧文件，时间比包还早
    utimesSync(join(root, "shared/word.ts"), new Date("2020-01-01"), new Date("2020-01-01"));
    expect(serverBundleReady(root)).toBe(false);
    await buildServerBundle(root);
    write("package-lock.json", '{ "a": 1 }');
    expect(serverBundleReady(root)).toBe(false);
    await buildServerBundle(root);
    expect(serverBundleReady(root)).toBe(true);
    rmSync(join(root, "shared/word.ts"));
    expect(serverBundleReady(root)).toBe(false);
  }, 60_000);

  it("打包不成、打包好了却加载不了：报错，不留下能用的包", async () => {
    write("shared/word.ts", 'export const word: string = "三";\n');
    await buildServerBundle(root);
    write("shared/word.ts", 'export const word: string = "三";\nthrow new Error("加载就坏");\n');
    await expect(buildServerBundle(root)).rejects.toThrow("加载就坏");
    expect(serverBundleReady(root)).toBe(false);
    expect(existsSync(bundleFiles(root).js)).toBe(false);
    write("shared/word.ts", "export const word: = ;\n");
    await expect(buildServerBundle(root)).rejects.toThrow();
    expect(serverBundleReady(root)).toBe(false);
  }, 60_000);
});
