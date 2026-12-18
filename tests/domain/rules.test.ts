import { describe, expect, it } from "vitest";
import {
  assessFulfillmentCoverage,
  buildDedupeKey,
  buildMergeKey,
  buildTrackingKey,
  canAutoOverwriteEvent,
  classifyMail,
  decideMatch,
  lockFields,
  mapProviderStatusToStage,
  mergeFields,
  mergeFieldsWithLocks,
  recomputeOrderStatus,
  shouldApplyEventProgress,
  shouldApplyStageProgress,
} from "../../src/domain/index.ts";

describe("buildMergeKey (订单同步规则 §2)", () => {
  it("builds platform｜orderNo", () => {
    expect(
      buildMergeKey({ platform: "Amazon.co.jp", orderNo: "250-1" }),
    ).toBe("Amazon.co.jp｜250-1");
  });

  it("adds account key when present", () => {
    expect(
      buildMergeKey({
        platform: "Amazon.com",
        orderNo: "112-1",
        accountKey: "buyer-b",
      }),
    ).toBe("Amazon.com｜112-1｜buyer-b");
  });

  it("returns null when platform or orderNo missing", () => {
    expect(buildMergeKey({ platform: "Amazon.com", orderNo: "" })).toBeNull();
    expect(buildMergeKey({ platform: "", orderNo: "112-1" })).toBeNull();
    expect(buildMergeKey({})).toBeNull();
  });
});

describe("dedupe key (订单同步规则 §6)", () => {
  it("scopes external id by mail source", () => {
    expect(buildDedupeKey("gmail", "msg-1")).toBe("gmail｜msg-1");
    expect(buildDedupeKey("qq_mail", "msg-1")).toBe("qq_mail｜msg-1");
    expect(buildDedupeKey("gmail", "msg-1")).not.toBe(
      buildDedupeKey("qq_mail", "msg-1"),
    );
  });
});

describe("mergeFields — 空值不覆盖有效信息", () => {
  it("keeps existing amount when incoming is empty", () => {
    const next = mergeFields(
      { amount: 44000, currency: "JPY", status: "待发货" },
      { amount: null, currency: "", status: "运输中" },
    );
    expect(next).toEqual({
      amount: 44000,
      currency: "JPY",
      status: "运输中",
    });
  });
});

describe("mergeFieldsWithLocks — T11 人工字段保护", () => {
  it("keeps locked notes and reports candidate conflict", () => {
    const locks = lockFields({}, ["notes"], {
      lockedBy: "user",
      lockedAt: "2026-12-03T00:00:00.000Z",
    });
    const result = mergeFieldsWithLocks(
      { notes: "人工品名", amount: "100", status: "运输中" },
      { notes: "邮件改写品名", amount: "120", status: "运输中" },
      locks,
    );
    expect(result.merged.notes).toBe("人工品名");
    expect(result.merged.amount).toBe("120");
    expect(result.skippedLocked).toEqual(["notes"]);
    expect(result.conflicts).toEqual([
      {
        field: "notes",
        current: "人工品名",
        incoming: "邮件改写品名",
        reason: "locked",
      },
    ]);
  });
});

describe("events — 旧事件不覆盖新进展", () => {
  it("rejects older progress", () => {
    expect(
      shouldApplyEventProgress(
        "2026-11-01T09:00:00+08:00",
        "2026-10-05T08:00:00+08:00",
      ),
    ).toBe(false);
  });

  it("accepts newer or equal progress", () => {
    expect(
      shouldApplyEventProgress(
        "2026-11-01T09:00:00+08:00",
        "2026-11-02T15:30:00+08:00",
      ),
    ).toBe(true);
    expect(
      shouldApplyEventProgress(
        "2026-11-01T09:00:00+08:00",
        "2026-11-01T09:00:00+08:00",
      ),
    ).toBe(true);
  });

  it("locks user-confirmed events from auto overwrite", () => {
    expect(
      canAutoOverwriteEvent({
        occurredAt: "2026-11-06T10:49:00+08:00",
        summary: "已签收",
        isUserConfirmed: true,
      }),
    ).toBe(false);
  });
});

describe("decideMatch — 保守匹配", () => {
  it("updates on exact merge key", () => {
    const d = decideMatch({
      platform: "MyUS",
      orderNo: "SH-1",
      existing: [{ id: "o1", mergeKey: "MyUS｜SH-1" }],
    });
    expect(d).toEqual({
      result: "update",
      reason: "exact_merge_key",
      targetId: "o1",
    });
  });

  it("reviews when multiple merge keys collide", () => {
    const d = decideMatch({
      platform: "Amazon.co.jp",
      orderNo: "250-2",
      existing: [
        { id: "a", mergeKey: "Amazon.co.jp｜250-2" },
        { id: "b", mergeKey: "Amazon.co.jp｜250-2" },
      ],
    });
    expect(d.result).toBe("review");
    expect(d.reason).toBe("ambiguous_duplicates");
  });

  it("reviews when keys missing", () => {
    const d = decideMatch({
      carrier: "DHL",
      trackingNo: "2769001941",
      existing: [],
    });
    expect(d).toEqual({ result: "review", reason: "missing_keys" });
  });

  it("falls back to unique tracking hit", () => {
    const key = buildTrackingKey("DHL", "2769001941");
    const d = decideMatch({
      carrier: "DHL",
      trackingNo: "2769001941",
      existing: [{ id: "p1", trackingKey: key }],
    });
    expect(d).toEqual({
      result: "update",
      reason: "tracking_fallback",
      targetId: "p1",
    });
  });

  it("creates when merge key is new", () => {
    const d = decideMatch({
      platform: "iHerb",
      orderNo: "8000090187",
      existing: [],
    });
    expect(d).toEqual({ result: "create", reason: "no_match" });
  });
});

describe("recomputeOrderStatus — 部分签收等", () => {
  it("returns 部分签收 when some packages delivered", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "delivered" },
        { id: "2", stage: "delivered" },
        { id: "3", stage: "in_transit" },
        { id: "4", stage: "in_transit" },
      ]),
    ).toBe("部分签收");
  });

  it("returns 已签收 when all known packages delivered", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "delivered" },
        { id: "2", stage: "delivered" },
      ]),
    ).toBe("已签收");
  });

  it("T08: one of two item units delivered stays 部分签收", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "delivered" }], {
        items: [
          { quantity: 1 },
          { quantity: 1 },
        ],
      }),
    ).toBe("部分签收");
  });

  it("T08: coverage incomplete even when qty is on one line", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "delivered" }], {
        items: [{ quantity: 2 }],
      }),
    ).toBe("部分签收");
  });

  it("closes as 已签收 when human confirms coverage", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "delivered" }], {
        items: [{ quantity: 2 }],
        shipmentsCompleteConfirmed: true,
      }),
    ).toBe("已签收");
  });

  it("returns 待核实 when delivered but quantity unknown", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "delivered" }], {
        quantityUnknown: true,
      }),
    ).toBe("待核实");
  });

  it("returns 待取件 over 运输中 when any awaiting pickup", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "in_transit" },
        { id: "2", stage: "awaiting_pickup" },
      ]),
    ).toBe("待取件");
  });

  it("returns 已取消 when only cancelled packages remain", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "cancelled" },
        { id: "2", stage: "cancelled" },
      ]),
    ).toBe("已取消");
  });

  it("T17: all items cancelled → 已取消, never 已签收 via zero qty", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "delivered" }], {
        items: [
          { quantity: 1, cancelled: true },
          { quantity: 2, cancelled: true },
        ],
      }),
    ).toBe("已取消");
    expect(
      recomputeOrderStatus([], {
        items: [{ quantity: 1, cancelled: true }],
      }),
    ).toBe("已取消");
  });

  it("maps warehouse arrival to 待集运, not 已签收", () => {
    expect(
      recomputeOrderStatus([{ id: "1", stage: "at_warehouse" }]),
    ).toBe("待集运");
  });

  it("keeps order open when one of two packages is only at warehouse", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "at_warehouse" },
        { id: "2", stage: "in_transit" },
      ]),
    ).toBe("待集运");
  });

  it("requires final delivery on all packages for 已签收", () => {
    expect(
      recomputeOrderStatus([
        { id: "1", stage: "delivered" },
        { id: "2", stage: "at_warehouse" },
      ]),
    ).toBe("部分签收");
  });
});

describe("assessFulfillmentCoverage", () => {
  it("flags items exceeding known packages", () => {
    const c = assessFulfillmentCoverage([{ id: "1", stage: "delivered" }], {
      items: [{ quantity: 2 }],
    });
    expect(c.coverageIncomplete).toBe(true);
    expect(c.canCloseAsDelivered).toBe(false);
    expect(c.reason).toBe("items_exceed_packages");
  });

  it("allows close with no manifesto (legacy)", () => {
    const c = assessFulfillmentCoverage([{ id: "1", stage: "delivered" }]);
    expect(c.canCloseAsDelivered).toBe(true);
    expect(c.reason).toBe("no_manifest");
  });
});

describe("mapProviderStatusToStage — 仓签收 ≠ 最终交付", () => {
  it("does not treat undelivered as delivered", () => {
    expect(mapProviderStatusToStage("undelivered")).toBe("in_transit");
  });

  it("maps warehouse / consolidation to at_warehouse", () => {
    expect(mapProviderStatusToStage("货件已到达香港仓库")).toBe("at_warehouse");
    expect(mapProviderStatusToStage("可进行集运操作")).toBe("at_warehouse");
  });

  it("maps clear final delivery", () => {
    expect(mapProviderStatusToStage("已签收")).toBe("delivered");
    expect(mapProviderStatusToStage("Delivered")).toBe("delivered");
  });
});

describe("shouldApplyStageProgress — 旧轨迹不回退阶段", () => {
  it("rejects regression from delivered", () => {
    expect(shouldApplyStageProgress("delivered", "in_transit")).toBe(false);
  });

  it("rejects warehouse → older in_transit", () => {
    expect(shouldApplyStageProgress("at_warehouse", "in_transit")).toBe(false);
  });

  it("allows forward progress", () => {
    expect(shouldApplyStageProgress("in_transit", "at_warehouse")).toBe(true);
    expect(shouldApplyStageProgress("at_warehouse", "delivered")).toBe(true);
  });
});

describe("classifyMail", () => {
  it("flags bank digest as payment", () => {
    expect(
      classifyMail({ subject: "每日信用管家", bodyText: "消费明细 USD 10" }),
    ).toBe("payment");
  });

  it("flags marketing as non_logistics", () => {
    expect(
      classifyMail({
        subject: "会员日促销｜优惠券",
        bodyText: "unsubscribe",
      }),
    ).toBe("non_logistics");
  });

  it("flags customs docs as action_required", () => {
    expect(
      classifyMail({
        subject: "清关资料待提交",
        bodyText: "请提交身份证信息",
      }),
    ).toBe("action_required");
  });

  it("flags consolidation mail", () => {
    expect(
      classifyMail({
        subject: "货件可进行集运操作提示",
        bodyText: "已到达香港仓库",
      }),
    ).toBe("consolidation");
  });
});
