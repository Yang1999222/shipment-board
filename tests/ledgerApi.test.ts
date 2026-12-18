import { describe, expect, it } from "vitest";
import { ledgerExportFilename } from "../src/lib/ledgerApi.ts";

describe("ledgerExportFilename", () => {
  it("uses Asia/Shanghai wall clock in the name", () => {
    // 2026-12-02T16:05:00Z = 2026-12-03 00:05 Asia/Shanghai
    const name = ledgerExportFilename(new Date("2026-12-02T16:05:00.000Z"));
    expect(name).toBe("ledger-export-20261203-0005.json");
  });
});
