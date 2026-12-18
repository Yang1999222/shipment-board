/**
 * 方案 13: browser drafts are a read-only archive. The board only reads them
 * for the one-time import and marks the imported ones.
 */
import { beforeEach, describe, expect, it } from "vitest";
import * as local from "../src/lib/localPackages.ts";

const KEY = "wuliu-local-packages-v1";
const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

function draft(id: string, updatedAt: string) {
  return { id, trackingNo: `T-${id}`, itemNote: id, carrier: "", status: "运输中", tone: "accent", filterTag: "active", pct: 55, latest: "", events: [], createdAt: updatedAt, updatedAt };
}

describe("local drafts archive", () => {
  beforeEach(() => {
    store.clear();
    store.set(KEY, JSON.stringify([draft("a", "2026-01-01"), draft("b", "2026-02-01"), draft("c", "2026-03-01")]));
  });

  it("exposes no way to create or edit drafts", () => {
    expect(Object.keys(local).sort()).toEqual([
      "listLocalPackages",
      "listPendingLocalPackages",
      "markLocalPackagesImported",
    ]);
  });

  it("marks imported drafts and keeps them in the archive", () => {
    expect(local.listPendingLocalPackages().map((p) => p.id)).toEqual(["c", "b", "a"]);
    expect(local.markLocalPackagesImported(["a", "c", "missing"], "2026-12-05T00:00:00Z")).toBe(2);
    expect(local.listPendingLocalPackages().map((p) => p.id)).toEqual(["b"]);
    expect(local.listLocalPackages()).toHaveLength(3);
    expect(local.listLocalPackages().find((p) => p.id === "a")?.importedAt).toBe("2026-12-05T00:00:00Z");
  });

  it("does not re-stamp an already imported draft", () => {
    local.markLocalPackagesImported(["a"], "2026-12-01T00:00:00Z");
    expect(local.markLocalPackagesImported(["a"], "2026-12-09T00:00:00Z")).toBe(0);
    expect(local.listLocalPackages().find((p) => p.id === "a")?.importedAt).toBe("2026-12-01T00:00:00Z");
  });

  it("survives a corrupt store", () => {
    store.set(KEY, "{not json");
    expect(local.listLocalPackages()).toEqual([]);
    expect(local.markLocalPackagesImported(["a"])).toBe(0);
  });
});
