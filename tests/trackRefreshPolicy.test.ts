import { describe, expect, it } from "vitest";
import {
  isTerminalTrackStatus,
  shouldAutoRefreshTrack,
  shouldSkipProviderRefresh,
} from "../src/lib/trackRefreshPolicy.ts";

describe("isTerminalTrackStatus", () => {
  it("treats done / delivered / cancelled as terminal", () => {
    expect(isTerminalTrackStatus({ filterTag: "done" })).toBe(true);
    expect(isTerminalTrackStatus({ status: "已签收" })).toBe(true);
    expect(isTerminalTrackStatus({ status: "已取消" })).toBe(true);
    expect(isTerminalTrackStatus({ stage: "delivered" })).toBe(true);
    expect(isTerminalTrackStatus({ status: "运输中" })).toBe(false);
    expect(isTerminalTrackStatus({ status: "待集运", stage: "at_warehouse" })).toBe(
      false,
    );
  });
});

describe("shouldAutoRefreshTrack", () => {
  it("skips delivered mail packages on every detail open", () => {
    expect(
      shouldAutoRefreshTrack({
        autoRefresh: true,
        trackingNo: "1Z999",
        status: "已签收",
        filterTag: "done",
      }),
    ).toEqual({ refresh: false, reason: "terminal" });
  });

  it("skips within session cooldown", () => {
    const now = 1_700_000_000_000;
    expect(
      shouldAutoRefreshTrack({
        autoRefresh: true,
        trackingNo: "ESECMJ1",
        status: "运输中",
        lastAutoAtMs: now - 60_000,
        nowMs: now,
        ttlMs: 15 * 60_000,
      }),
    ).toEqual({ refresh: false, reason: "cooldown" });
  });

  it("allows first auto refresh for in-transit", () => {
    expect(
      shouldAutoRefreshTrack({
        autoRefresh: true,
        trackingNo: "ESECMJ1",
        status: "运输中",
        filterTag: "active",
      }),
    ).toEqual({ refresh: true, reason: "ok" });
  });
});

describe("shouldSkipProviderRefresh", () => {
  it("skips terminal stages unless forced", () => {
    expect(
      shouldSkipProviderRefresh({ stage: "delivered" }),
    ).toEqual({ skip: true, reason: "terminal_stage" });
    expect(
      shouldSkipProviderRefresh({ stage: "delivered", force: true }),
    ).toEqual({ skip: false });
  });

  it("applies provider cooldown from last call", () => {
    const now = 1_700_000_000_000;
    expect(
      shouldSkipProviderRefresh({
        stage: "in_transit",
        lastProviderCallAt: now - 30_000,
        nowMs: now,
        cooldownMs: 10 * 60_000,
      }),
    ).toEqual({ skip: true, reason: "cooldown" });
    expect(
      shouldSkipProviderRefresh({
        stage: "in_transit",
        lastProviderCallAt: now - 11 * 60_000,
        nowMs: now,
        cooldownMs: 10 * 60_000,
      }),
    ).toEqual({ skip: false });
  });
});
