/** v3.0.2：NAS / 共享没开机时，Windows 要等约 40 秒才报错。看板不能跟着停住。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HANG = "nas-powered-off";
const hangs = (p: unknown) => String(p).includes(HANG);

// 异步读写一直没有应答；同步读写碰到它就算失败
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const never = () => new Promise<never>(() => {});
  const wrap = (fn: (...a: never[]) => unknown) => (...a: unknown[]) => (hangs(a[0]) ? never() : (fn as (...x: unknown[]) => unknown)(...a));
  return { ...real, readdir: wrap(real.readdir as never), stat: wrap(real.stat as never), readFile: wrap(real.readFile as never), writeFile: wrap(real.writeFile as never) };
});
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const guard = (fn: (...a: never[]) => unknown) => (...a: unknown[]) => {
    if (hangs(a[0])) throw new Error("同步读写了没有应答的文件夹");
    return (fn as (...x: unknown[]) => unknown)(...a);
  };
  return { ...real, existsSync: guard(real.existsSync as never), readdirSync: guard(real.readdirSync as never), statSync: guard(real.statSync as never), lstatSync: guard(real.lstatSync as never) };
});

const { saveBackupPassword, saveOffsiteTargets } = await import("../../server/services/appSettings.ts");
const { offsiteProblem, offsiteSuggestions, offsiteView, refreshOffsite, syncOffsite } = await import("../../server/services/offsiteBackup.ts");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "offsite-hang-"));
  mkdirSync(join(root, "local"));
  vi.stubEnv("BACKUP_DIR", join(root, "local"));
  vi.stubEnv("APP_SETTINGS_PATH", join(root, "app-settings.json"));
  vi.stubEnv("BACKUP_PASSWORD", "");
  return () => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  };
});

describe("异地文件夹没有应答", () => {
  it("打开设置页很快返回，写明没连上；主界面和推荐列表不去碰它", async () => {
    saveBackupPassword("demo backup pw");
    saveOffsiteTargets([{ dir: join(root, HANG), verifiedAt: new Date().toISOString() }]);
    void syncOffsite();
    const from = Date.now();
    await refreshOffsite(100);
    expect(Date.now() - from).toBeLessThan(2_000);
    expect(offsiteView()).toMatchObject([{ files: 0, upToDate: false, lastError: expect.stringContaining("没连上") }]);
    expect(offsiteProblem()).toBeNull();
    expect(offsiteSuggestions({ OneDrive: root } as NodeJS.ProcessEnv, join(root, "nohome"))).toEqual([root]);
  });
});
