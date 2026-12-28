/** v3.11.0 数据放在中文文件夹里：删得掉、复制得过去、程序不会直接退出（毛病在 Windows 上的 Node，见 scripts/lib/files.mjs）。 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copySync, removeSync } from "../../scripts/lib/files.mjs";
import { acquireDataDirLock, releaseDataDirLock } from "../../server/db/dataDirLock.ts";
import { performMove } from "../../server/storageLocation.ts";

let tmp = "";
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), "zh-path-"))));
afterEach(() => removeSync(tmp, 20));

const database = (dir: string) => {
  mkdirSync(join(dir, "base", "1"), { recursive: true });
  writeFileSync(join(dir, "PG_VERSION"), "17");
  writeFileSync(join(dir, "base", "1", "2"), "货");
};

// 字数单双、带不带空格，在 Windows 上坏的样子不一样：有的悄悄没做，有的直接退出
describe.each(["看板数据", "购物板", "别的程序", "物流 看板", "데이터", "Größe", "plain"])("文件夹叫「%s」", (name) => {
  it("复制、删除", () => {
    const [a, b] = [join(tmp, name, "pglite"), join(tmp, `${name}2`, "pglite")];
    database(a);
    copySync(a, b);
    expect(readFileSync(join(b, "base", "1", "2"), "utf8")).toBe("货");
    removeSync(a);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(join(tmp, name))).toBe(true);
    const file = join(tmp, name, `${name}.json`);
    writeFileSync(file, "1");
    removeSync(file);
    removeSync(file); // 本来就没有的不报错
    expect(readdirSync(join(tmp, name))).toEqual([]);
  });

  it("数据搬过去，再搬回来", () => {
    const [old, moved, back] = [join(tmp, "old"), join(tmp, name), join(tmp, "back")];
    database(join(old, "pglite"));
    expect(performMove(old, moved)).toMatchObject({ ok: true });
    expect(performMove(moved, back)).toMatchObject({ ok: true });
    expect(readFileSync(join(back, "pglite", "base", "1", "2"), "utf8")).toBe("货");
    expect(readdirSync(moved).filter((n) => n.includes(".moving"))).toEqual([]);
  });

  it("占用标记：留着旧的也能打开，不留临时文件", () => {
    const dir = join(tmp, name, "pglite");
    database(dir);
    writeFileSync(`${dir}.lock.json`, JSON.stringify({ mode: "runtime", pid: 2 ** 30, owner: "api", acquiredAt: "", hostname: "" }));
    expect(acquireDataDirLock(dir, { mode: "runtime", owner: "api" }).pid).toBe(process.pid);
    expect(readdirSync(join(tmp, name)).sort()).toEqual(["pglite", "pglite.lock.json"]);
    expect(releaseDataDirLock(dir)).toBe(true);
  });
});

it("看板的代码不直接用 rmSync / cpSync", () => {
  const root = join(import.meta.dirname, "../..");
  const bad = ["server", "scripts"].flatMap((top) =>
    (readdirSync(join(root, top), { recursive: true }) as string[])
      .map((f) => `${top}/${f.replaceAll("\\", "/")}`)
      // 只在开发时跑的不管
      .filter((f) => /\.(ts|mjs)$/.test(f) && !/^scripts\/(ci|perf)\//.test(f))
      .filter((f) => /\b(rmSync|cpSync)\s*\(/.test(readFileSync(join(root, f), "utf8"))),
  );
  expect(bad).toEqual([]);
});
