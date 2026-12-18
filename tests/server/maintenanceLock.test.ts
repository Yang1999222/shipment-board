import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireDataDirLock,
  DataDirLockError,
  readDataDirLock,
  releaseDataDirLock,
} from "../../server/db/dataDirLock.ts";
import {
  freezeWrites,
  isWriteFrozen,
  readWriteFreeze,
  unfreezeWrites,
} from "../../server/services/writeFreeze.ts";

describe("PGlite dataDir maintenance lock", () => {
  it("blocks maintenance while runtime lock is held", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-lock-"));
    try {
      acquireDataDirLock(dir, { mode: "runtime", owner: "api-test" });
      expect(readDataDirLock(dir)?.mode).toBe("runtime");
      expect(() =>
        acquireDataDirLock(dir, {
          mode: "maintenance",
          owner: "db:backup",
        }),
      ).toThrow(DataDirLockError);
      releaseDataDirLock(dir, { force: true });
      const maint = acquireDataDirLock(dir, {
        mode: "maintenance",
        owner: "db:backup",
      });
      expect(maint.mode).toBe("maintenance");
      releaseDataDirLock(dir, { force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows force steal when requested", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-lock-force-"));
    try {
      acquireDataDirLock(dir, { mode: "runtime", owner: "api-test" });
      const stolen = acquireDataDirLock(dir, {
        mode: "maintenance",
        owner: "db:migrate",
        force: true,
      });
      expect(stolen.owner).toBe("db:migrate");
      releaseDataDirLock(dir, { force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("write freeze gate", () => {
  it("freezes and clears via sibling freeze file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-freeze-"));
    try {
      expect(isWriteFrozen(dir)).toBe(false);
      freezeWrites({ reason: "t15_drill", frozenBy: "test" }, dir);
      expect(isWriteFrozen(dir)).toBe(true);
      expect(readWriteFreeze(dir)?.reason).toBe("t15_drill");
      expect(unfreezeWrites(dir)).toBe(true);
      expect(isWriteFrozen(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(`${dir}.write-freeze.json`, { force: true });
    }
  });
});
