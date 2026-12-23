/**
 * v2.6.0 设置 → 版本更新: check and upgrade from the page with a fake git, so
 * nothing is fetched or checked out for real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { UPGRADE_EXIT_CODE, setShutdownHandler } from "../../server/lifecycle.ts";
import { runAs, type Identity } from "../../server/identity.ts";
import { appVersion } from "../../server/services/about.ts";
import { fetchTags } from "../../scripts/lib/fetchTags.mjs";
import { notesBetween, releaseVersions, setGitRunnerForTests, startUpgrade } from "../../server/services/selfUpdate.ts";

async function call(db: AppDb, method: string, path: string, body?: unknown) {
  let text = "";
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader() {},
    end(data?: string) {
      text = String(data || "");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  const req = {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body ?? {}));
    },
    on() {
      return req;
    },
  };
  await dispatch(ROUTES, { req: req as unknown as IncomingMessage, res: res as unknown as ServerResponse, url, path: url.pathname, db });
  return { status: res.statusCode, json: JSON.parse(text) };
}

const bump = (v: string, i: number) => {
  // 开发中的版本号带预发布后缀（3.0.0-alpha.N），正式版标签不带
  const p = v.split("-")[0]!.split(".").map(Number);
  p[i]! += 1;
  for (let k = i + 1; k < 3; k++) p[k] = 0;
  return p.join(".");
};

describe("self update", () => {
  const current = appVersion();
  const next = bump(current, 1);
  let db: AppDb;
  let client: PGlite;
  let calls: string[][] = [];
  let state = { dirty: "", branch: "HEAD", fetchOk: true, drops: 0 };

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });
  beforeEach(() => {
    calls = [];
    state = { dirty: "", branch: "HEAD", fetchOk: true, drops: 0 };
    setGitRunnerForTests(async (args) => {
      calls.push(args);
      const [cmd] = args;
      if (cmd === "status") return { ok: true, out: state.dirty, err: "" };
      if (cmd === "rev-parse" && args[1] === "--abbrev-ref") return { ok: true, out: state.branch, err: "" };
      if (cmd === "fetch" && state.drops-- > 0) return { ok: false, out: "", err: "SSL_ERROR_SYSCALL" };
      if (cmd === "fetch") return { ok: state.fetchOk, out: "", err: state.fetchOk ? "" : "network" };
      if (cmd === "tag") return { ok: true, out: [`v${current}`, `v${next}`, "v1.0.0", "nightly"].join("\n"), err: "" };
      if (cmd === "show") {
        return {
          ok: true,
          out: `# 变更记录\n\n## v${next} · 2026-12-11 · 分支 \`x\`（#50）\n\n### 50. 设置里能更新版本\n\n## v${current} · 2026-12-10 · 分支 \`y\`（#49）\n\n### 49. 旧的\n`,
          err: "",
        };
      }
      return { ok: true, out: "", err: "" };
    });
  });

  it("parses tags and changelog headings", () => {
    expect(releaseVersions("v2.10.0\nv2.9.1\nfoo\nv2.9.10\n")).toEqual(["2.10.0", "2.9.10", "2.9.1"]);
    expect(
      notesBetween("## v2.6.0 · 2026-12-11 · 分支 a\n\n### 50. 新功能\n\n## v2.5.0 · 2026-12-10\n### 49. 旧", "2.5.0"),
    ).toEqual([{ version: "2.6.0", date: "2026-12-11", title: "新功能" }]);
  });

  it("finds the newer release with its notes; not offered when not started by the launcher", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "");
    const r = await call(db, "GET", "/api/settings/update?check=1");
    expect(r.json.update).toMatchObject({ current, latest: next, available: true, canUpgrade: false, error: null });
    expect(r.json.update.notes).toEqual([{ version: next, date: "2026-12-11", title: "设置里能更新版本" }]);
    expect(r.json.update.blockers.join()).toContain("升级看板.bat");
    expect(calls.some((c) => c[0] === "fetch")).toBe(true);
    // the settings payload carries the last result without going online
    calls = [];
    expect((await call(db, "GET", "/api/settings")).json.update.latest).toBe(next);
    expect(calls).toEqual([]);

    const refused = await call(db, "POST", "/api/settings/update", { version: next });
    expect(refused.status).toBe(400);
    expect(calls.some((c) => c[0] === "checkout")).toBe(false);
  });

  it("refuses with edited files or on a development branch, and reports a network failure", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "1");
    setShutdownHandler(() => {});
    state.dirty = " M src/App.tsx";
    state.branch = "feature/x";
    state.fetchOk = false;
    const r = await call(db, "GET", "/api/settings/update?check=1");
    expect(r.json.update.canUpgrade).toBe(false);
    expect(r.json.update.blockers.join()).toMatch(/改过的文件.*开发分支/);
    expect(r.json.update.error).toContain("GitHub");
    expect((await call(db, "POST", "/api/settings/update", { version: next })).json.code).toBe("blocked");
  });

  it("v3.4.1: a dropped connection is tried again, at most 3 times", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "1");
    setShutdownHandler(() => {});
    const fetches = () => calls.filter((c) => c[0] === "fetch").length;
    state.drops = 2;
    const r = await call(db, "GET", "/api/settings/update?check=1");
    expect(r.json.update).toMatchObject({ error: null, canUpgrade: true });
    expect(fetches()).toBe(3);
    calls = [];
    expect(await fetchTags(async (args) => (calls.push(args), { ok: false }), 1)).toEqual({ ok: false });
    expect(fetches()).toBe(3);
  });

  it("v3.4.2: opening 设置 looks again when the last check is over 10 minutes old", async () => {
    const fetches = () => calls.filter((c) => c[0] === "fetch").length;
    await call(db, "GET", "/api/settings/update?check=1");
    calls = [];
    expect((await call(db, "GET", "/api/settings/update?check=auto")).json.update.latest).toBe(next);
    expect(fetches()).toBe(0);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      vi.stubEnv("UPDATE_CHECK", "0");
      await call(db, "GET", "/api/settings/update?check=auto");
      expect(fetches()).toBe(0);
      vi.stubEnv("UPDATE_CHECK", "");
      const member = { kind: "member", id: "m1", name: "demo", role: "member" } as unknown as Identity;
      expect((await runAs(member, () => call(db, "GET", "/api/settings/update?check=auto"))).status).toBe(200);
      expect(fetches()).toBe(0);
      const r = await call(db, "GET", "/api/settings/update?check=auto");
      expect(fetches()).toBe(1);
      expect(Date.parse(r.json.update.checkedAt)).toBe(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it("v2.66.3: a package-lock.json rewritten by npm does not block; it is restored before switching", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "1");
    setShutdownHandler(() => {});
    state.dirty = " M package-lock.json";
    const r = await call(db, "GET", "/api/settings/update?check=1");
    expect(r.json.update.blockers).toEqual([]);
    expect(r.json.update.canUpgrade).toBe(true);
    // Let the version switch itself fail, so nothing restarts and the next test starts clean.
    setGitRunnerForTests(async (args) => {
      calls.push(args);
      if (args[0] === "status") return { ok: true, out: state.dirty, err: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { ok: true, out: "HEAD", err: "" };
      if (args[0] === "tag") return { ok: true, out: `v${current}\nv${next}`, err: "" };
      if (args[0] === "checkout" && args[1] === "--quiet") return { ok: false, out: "", err: "fake" };
      return { ok: true, out: "", err: "" };
    });
    calls = [];
    const up = await call(db, "POST", "/api/settings/update", { version: next });
    expect(up.json.code).toBe("git_failed");
    const restore = calls.findIndex((c) => c[0] === "checkout" && c[1] === "--" && c[2] === "package-lock.json");
    const sw = calls.findIndex((c) => c[0] === "checkout" && c[1] === "--quiet");
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(sw).toBeGreaterThan(restore);
  });

  it("fails closed when UPDATE_VERIFY_TAG=1 and tag verification fails", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "1");
    vi.stubEnv("UPDATE_VERIFY_TAG", "1");
    setShutdownHandler(() => {});
    setGitRunnerForTests(async (args) => {
      calls.push(args);
      if (args[0] === "status") return { ok: true, out: "", err: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { ok: true, out: "HEAD", err: "" };
      if (args[0] === "tag") return { ok: true, out: `v${current}\nv${next}`, err: "" };
      if (args[0] === "verify-tag") return { ok: false, out: "", err: "no signature" };
      return { ok: true, out: "", err: "" };
    });
    const res = await startUpgrade(next);
    expect(res).toMatchObject({ ok: false, code: "git_failed" });
    expect(calls).toContainEqual(["verify-tag", `refs/tags/v${next}`]);
    expect(calls.some((c) => c[0] === "checkout")).toBe(false);
    vi.stubEnv("UPDATE_VERIFY_TAG", "");
  });

  it("refuses concurrent upgrades started before the first git call resolves", async () => {
    vi.stubEnv("BOARD_SUPERVISED", "1");
    setShutdownHandler(() => {});
    let releaseTag!: () => void;
    const tagGate = new Promise<void>((r) => {
      releaseTag = r;
    });
    setGitRunnerForTests(async (args) => {
      calls.push(args);
      if (args[0] === "tag") {
        await tagGate;
        return { ok: true, out: `v${current}\nv${next}`, err: "" };
      }
      if (args[0] === "status") return { ok: true, out: " M src/App.tsx", err: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { ok: true, out: "HEAD", err: "" };
      return { ok: true, out: "", err: "" };
    });
    const first = startUpgrade(next);
    const second = await startUpgrade(next);
    expect(second).toMatchObject({ ok: false, code: "busy" });
    releaseTag();
    expect(await first).toMatchObject({ ok: false, code: "blocked" });
    expect(calls.some((c) => c[0] === "checkout")).toBe(false);
  });

  it("switches the code and exits for the launcher to upgrade", async () => {
    vi.useFakeTimers();
    try {
      vi.stubEnv("BOARD_SUPERVISED", "1");
      const exits: number[] = [];
      setShutdownHandler((_reason, code) => {
        exits.push(code);
      });
      expect((await call(db, "POST", "/api/settings/update", { version: current })).json.code).toBe("not_available");
      expect((await call(db, "POST", "/api/settings/update", { version: "9.9.9" })).json.code).toBe("not_available");

      const r = await call(db, "POST", "/api/settings/update", { version: `v${next}` });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ ok: true, from: current, to: next, restarting: true });
      expect(calls).toContainEqual(["checkout", "--quiet", `refs/tags/v${next}`]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(exits).toEqual([UPGRADE_EXIT_CODE]);
      // a second click while restarting is refused
      expect((await call(db, "POST", "/api/settings/update", { version: next })).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  });
});
