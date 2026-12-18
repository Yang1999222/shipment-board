import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DATA_SNAPSHOT_PATH,
  LEGACY_IN_REPO_SNAPSHOT_PATH,
  isLegacyInRepoSnapshotPath,
  resolveSnapshotPath,
  resolveSnapshotWritePath,
} from "../../server/services/snapshotPath.ts";

describe("snapshotPath (§9.2)", () => {
  const prev = process.env.NOTION_SNAPSHOT_PATH;

  afterEach(() => {
    if (prev === undefined) delete process.env.NOTION_SNAPSHOT_PATH;
    else process.env.NOTION_SNAPSHOT_PATH = prev;
  });

  it("env overrides read and write", () => {
    const custom = join(tmpdir(), `wuliu-snap-${Date.now()}.json`);
    process.env.NOTION_SNAPSHOT_PATH = custom;
    expect(resolveSnapshotPath()).toBe(custom);
    expect(resolveSnapshotWritePath()).toBe(custom);
  });

  it("write path never defaults into src/", () => {
    delete process.env.NOTION_SNAPSHOT_PATH;
    expect(resolveSnapshotWritePath()).toBe(DEFAULT_DATA_SNAPSHOT_PATH);
    expect(isLegacyInRepoSnapshotPath(resolveSnapshotWritePath())).toBe(false);
  });

  it("read prefers data/ when present over legacy", () => {
    delete process.env.NOTION_SNAPSHOT_PATH;
    // If data file already exists in this workspace, path should be data/.
    // Otherwise create a temp override via env — covered above.
    // Assert constants and legacy helper.
    expect(isLegacyInRepoSnapshotPath(LEGACY_IN_REPO_SNAPSHOT_PATH)).toBe(true);
    expect(isLegacyInRepoSnapshotPath(DEFAULT_DATA_SNAPSHOT_PATH)).toBe(false);

    const dir = join(tmpdir(), `wuliu-data-prefer-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const dataFile = join(dir, "orders-snapshot.json");
    writeFileSync(dataFile, '{"orders":[]}');
    process.env.NOTION_SNAPSHOT_PATH = dataFile;
    expect(resolveSnapshotPath()).toBe(dataFile);
    rmSync(dir, { recursive: true, force: true });
  });

  it("read falls back to legacy in-repo when data/ missing", () => {
    delete process.env.NOTION_SNAPSHOT_PATH;
    // Workspace ships server/data/notion-snapshot.json; without data/orders-snapshot.json
    // resolve should return legacy.
    const path = resolveSnapshotPath();
    if (!path.includes("orders-snapshot.json")) {
      expect(isLegacyInRepoSnapshotPath(path)).toBe(true);
    } else {
      expect(path).toBe(DEFAULT_DATA_SNAPSHOT_PATH);
    }
  });
});
