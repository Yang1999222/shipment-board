import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildDedupeKey,
  mergeFields,
  recomputeOrderStatus,
  shouldApplyEventProgress,
} from "../../src/domain/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../p0");
const scenarios = JSON.parse(
  readFileSync(join(root, "scenarios/sequential-rules.json"), "utf8"),
);

describe("sequential rule scenarios", () => {
  it("loads five required sequential fixtures", () => {
    expect(scenarios.scenarios).toHaveLength(5);
    expect(scenarios.scenarios.map((s: { id: string }) => s.id)).toEqual([
      "seq-split-partial",
      "seq-dedupe",
      "seq-old-event",
      "seq-empty-fields",
      "seq-cross-source",
    ]);
  });

  it("seq-split-partial: 2/4 delivered → 部分签收", () => {
    const status = recomputeOrderStatus([
      { id: "1", stage: "delivered" },
      { id: "2", stage: "delivered" },
      { id: "3", stage: "in_transit" },
      { id: "4", stage: "in_transit" },
    ]);
    expect(status).toBe("部分签收");
  });

  it("seq-dedupe: same source+externalId shares dedupe key", () => {
    const a = buildDedupeKey("gmail", "syn-001-amzjp_order");
    const b = buildDedupeKey("gmail", "syn-001-amzjp_order");
    expect(a).toBe(b);
  });

  it("seq-old-event: older occurredAt does not win", () => {
    expect(
      shouldApplyEventProgress(
        "2026-11-01T09:00:00+08:00",
        "2026-10-05T08:00:00+08:00",
      ),
    ).toBe(false);
  });

  it("seq-empty-fields: blank amount keeps prior value", () => {
    const next = mergeFields(
      { amount: 44000, currency: "JPY", status: "待发货" },
      { amount: null, currency: null, status: "运输中" },
    );
    expect(next.amount).toBe(44000);
    expect(next.currency).toBe("JPY");
    expect(next.status).toBe("运输中");
  });

  it("seq-cross-source: gmail and qq_mail keys differ", () => {
    expect(buildDedupeKey("gmail", "msg-1")).not.toBe(
      buildDedupeKey("qq_mail", "msg-1"),
    );
  });
});
