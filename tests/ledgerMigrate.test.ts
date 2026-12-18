import { describe, expect, it } from "vitest";
import {
  classifyLedgerCandidate,
  summarizeLedgerMigrate,
} from "../src/lib/ledgerMigrate.ts";

describe("classifyLedgerCandidate", () => {
  const server = [
    {
      id: "s1",
      platform: "Amazon.co.jp",
      orderNo: "250-1",
      mergeKey: "Amazon.co.jp｜250-1",
      trackingNo: "JD001",
    },
    {
      id: "s2",
      platform: "iHerb",
      orderNo: "8001",
      mergeKey: "iHerb｜8001",
      trackingNo: "TM002",
    },
  ];

  it("matches by merge key", () => {
    const row = classifyLedgerCandidate(
      {
        id: "n1",
        mergeKey: "Amazon.co.jp｜250-1",
      },
      server,
    );
    expect(row).toEqual({
      id: "n1",
      bucket: "matched",
      reason: "merge_key",
      matchedOrderId: "s1",
    });
  });

  it("flags create when no server hit", () => {
    const row = classifyLedgerCandidate(
      { id: "n2", platform: "MyUS", orderNo: "X-9", trackingNo: "ZZ" },
      server,
    );
    expect(row.bucket).toBe("create");
  });

  it("flags conflict on ambiguous tracking", () => {
    const row = classifyLedgerCandidate(
      { id: "n3", trackingNo: "JD001" },
      [
        ...server,
        {
          id: "s3",
          platform: "Other",
          orderNo: "1",
          mergeKey: "Other｜1",
          trackingNo: "JD001",
        },
      ],
    );
    expect(row.bucket).toBe("conflict");
    expect(row.reason).toBe("ambiguous_tracking");
  });

  it("summarizes buckets", () => {
    expect(
      summarizeLedgerMigrate([
        { id: "a", bucket: "create", reason: "no_match" },
        { id: "b", bucket: "matched", reason: "merge_key" },
        { id: "c", bucket: "conflict", reason: "ambiguous_tracking" },
        { id: "d", bucket: "matched", reason: "tracking_no" },
      ]),
    ).toEqual({ create: 1, matched: 2, conflict: 1 });
  });
});
