/**
 * v2.22.1：查件服务给了读不出的时间（以前写库时抛「Invalid time value」，整轮查件停下，
 * 后面的包裹都没查）。现在多认几种写法，实在读不出只跳过那一条；一票出错不影响其他票。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, packages } from "../../server/db/schema.ts";
import { appendPackageEvent } from "../../server/services/orders.ts";
import { pollActivePackages } from "../../server/services/trackRefresh.ts";
import { parseEventTime } from "../../src/domain/eventTime.ts";
import { call } from "./googleFake.ts";

const fake = vi.hoisted(() => ({ byNo: {} as Record<string, unknown> }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../scripts/providers/index.mjs")>();
  return {
    ...real,
    queryWithActiveProvider: async (no: string) => {
      const r = fake.byNo[no];
      if (r instanceof Error) throw r;
      return r ?? { ok: false, message: "暂无", events: [], provider: "fake" };
    },
  };
});

describe("读物流时间", () => {
  it("reads the usual and the odd formats", () => {
    const iso = (v: unknown) => parseEventTime(v)?.toISOString() ?? null;
    expect(iso("2026-12-11T19:20:34+08:00")).toBe("2026-12-11T11:20:34.000Z");
    expect(iso("2026年12月11日 19:20:34")).toBe(iso("2026-12-11T19:20:34"));
    expect(iso("2026年12月11日 星期五 19时20分")).toBe(iso("2026-12-11T19:20:00"));
    expect(iso("2026年1月5日")).toBe(iso("2026-01-05T00:00:00"));
    expect(iso("20261211192034")).toBe(iso("2026-12-11T19:20:34"));
    expect(iso("1765452034")).toBe("2025-12-11T11:20:34.000Z");
    expect(iso(1765452034000)).toBe("2025-12-11T11:20:34.000Z");
    expect(iso("2026/12/11 19：20")).toBe(iso("2026-12-11T19:20:00"));
    // TrackingMore 给顺丰的时间：时区只写一位小时
    expect(iso("2026-12-11T19:29:29+8:00")).toBe("2026-12-11T11:29:29.000Z");
    expect(iso("2026-12-11T19:29:29+8")).toBe("2026-12-11T11:29:29.000Z");
    expect(iso("2026-12-11T19:29:29-5:00")).toBe("2026-12-12T00:29:29.000Z");
    expect(iso("2026-12-11 19:29:29")).toBe(iso("2026-12-11T19:29:29")); // 没时区的不受影响
    expect(iso("")).toBeNull();
    expect(iso("待更新")).toBeNull();
    expect(iso("0000-00-00 00:00:00")).toBeNull();
  });
});

describe("查件遇到读不出的时间", () => {
  let db: AppDb;
  let client: PGlite;
  const ids: string[] = [];

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    for (const no of ["DEMO-BAD-1", "DEMO-BAD-2", "DEMO-BAD-3"]) {
      const [p] = await db.insert(packages).values({ trackingNo: no, carrier: "Demo Post", stage: "in_transit" }).returning();
      ids.push(p!.id);
    }
    fake.byNo["DEMO-BAD-1"] = {
      ok: true,
      provider: "fake",
      status: "transit",
      events: [
        { time: "待更新", description: "时间读不出的一条" },
        { time: "2026年12月10日 08:00:00", description: "中文时间的一条" },
        { time: "2026-12-11 09:00:00", description: "正常的一条" },
        { time: "2026-12-11T19:29:29+8:00", description: "The shipment has been collected by SF Express" },
      ],
    };
    fake.byNo["DEMO-BAD-2"] = new Error("Invalid time value");
    fake.byNo["DEMO-BAD-3"] = { ok: true, provider: "fake", status: "transit", events: [{ time: "2026-12-11T10:00:00+08:00", description: "第三票" }] };
  });
  afterAll(async () => {
    await client.close();
  });

  it("skips only the bad event and keeps polling the other parcels", async () => {
    const r = await pollActivePackages(db, { mode: "manual" });
    expect(r.polled).toBe(3);
    expect(r.failed).toBe(1);
    expect(r.inserted).toBe(4);
    const got = await db.select({ s: events.summary, o: events.objectId }).from(events);
    expect(got.filter((e) => e.o === ids[0]).map((e) => e.s).sort()).toEqual(["The shipment has been collected by SF Express", "中文时间的一条", "正常的一条"]);
    expect(got.some((e) => e.o === ids[2])).toBe(true);
    const bad = r.results.find((x) => !x.ok) as { message?: string };
    expect(bad.message).toContain("Invalid time value");
  });

  it("rejects a bad time from the API instead of a 500", async () => {
    expect(await appendPackageEvent(db, ids[0]!, { occurredAt: "不是时间", summary: "x" })).toEqual({ inserted: false, reason: "bad_time" });
    const res = await call(db, "POST", `/api/packages/${ids[0]}/events`, { occurredAt: "不是时间", summary: "x" });
    expect(res.status).toBe(400);
    const [pkg] = await db.select().from(packages).where(eq(packages.id, ids[0]!));
    expect(pkg).toBeTruthy();
  });
});
