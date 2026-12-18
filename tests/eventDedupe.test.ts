import { describe, expect, it } from "vitest";
import { eventFingerprint, mergeTimelineEvents } from "../src/lib/eventDedupe.ts";

describe("mergeTimelineEvents", () => {
  it("does not duplicate identical events", () => {
    const existing = [
      { time: "2026-11-02T10:00:00.000Z", description: "已揽收" },
    ];
    const incoming = [
      { time: "2026-11-02T10:00:00.000Z", description: "已揽收" },
      { time: "2026-11-03T10:00:00.000Z", description: "运输中" },
    ];
    const merged = mergeTimelineEvents(existing, incoming);
    expect(merged.added).toBe(1);
    expect(merged.events).toHaveLength(2);
    expect(
      new Set(merged.events.map(eventFingerprint)).size,
    ).toBe(merged.events.length);
  });

  it("keeps newer latest when older event arrives later", () => {
    const existing = [
      { time: "2026-11-05T12:00:00.000Z", description: "派送中" },
    ];
    const incoming = [
      { time: "2026-11-01T08:00:00.000Z", description: "已揽收（旧）" },
    ];
    const merged = mergeTimelineEvents(existing, incoming);
    expect(merged.latest).toBe("派送中");
    expect(merged.events).toHaveLength(2);
  });
});
