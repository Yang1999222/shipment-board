/** v2.23.0 认不出的地名报告 + 自定义地名接口；加了之后运输地图按它画。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, packages } from "../../server/db/schema.ts";
import { setCustomPlaces } from "../../src/domain/places.ts";
import { call } from "./googleFake.ts";

const H = 3_600_000;

describe("认不出的地名", () => {
  let db: AppDb;
  let client: PGlite;
  const ids: string[] = [];
  const now = Date.now();

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const steps: [string, string, string[]][] = [
      ["DEMO-W-1", "in_transit", ["快件在【Demo 白云镇中北路店】已装车", "Arrived at Hebron Hub", "包裹处理中"]],
      ["DEMO-W-2", "in_transit", ["快件在【Demo 白云镇中北路店】已装车", "Arrived at Hebron Hub"]],
      ["DEMO-W-3", "delivered", ["Departed from Demo Gateway", "到达上海 快递员派送中"]],
      ["DEMO-W-4", "cancelled", ["快件到达 取消镇营业部"]],
    ];
    for (const [no, stage, list] of steps) {
      const [p] = await db.insert(packages).values({ trackingNo: no, carrier: "Demo Post", stage }).returning();
      ids.push(p!.id);
      let i = list.length;
      for (const s of list) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: new Date(now - i-- * H), summary: s });
    }
    // 200 天前的不看
    await db.insert(events).values({ objectType: "package", objectId: ids[0]!, occurredAt: new Date(now - 200 * 24 * H), summary: "到达 老旧镇营业部" });
  });
  afterAll(async () => {
    setCustomPlaces([]);
    await client.close();
  });

  it("lists words the place table cannot read, most parcels first", async () => {
    const r = await call(db, "GET", "/api/places/unknown");
    expect(r.status).toBe(200);
    const v = r.json as { words: { word: string; packages: number; events: number }[]; unknownEvents: number };
    expect(v.words.map((w) => [w.word, w.packages, w.events])).toEqual([
      ["Demo 白云镇中北路店", 2, 2],
      ["Hebron", 2, 2],
      ["Demo", 1, 1],
    ]);
    expect(v.unknownEvents).toBe(6);
  });

  it("adds, validates, ignores and removes words", async () => {
    const bad = await call(db, "POST", "/api/places/custom", { alias: "Hebron", label: "赫布伦", lat: 120, lon: -84.7 });
    expect(bad.status).toBe(400);
    expect((await call(db, "POST", "/api/places/custom", { alias: "x", placeKey: "guangzhou" })).status).toBe(400);
    expect((await call(db, "POST", "/api/places/custom", { alias: "白云镇", placeKey: "nowhere" })).status).toBe(400);

    const a = await call(db, "POST", "/api/places/custom", { alias: "白云镇", placeKey: "guangzhou" });
    expect(a.status).toBe(201);
    const b = await call(db, "POST", "/api/places/custom", { alias: "Hebron", label: "赫布伦", lat: "39.06", lon: "-84.7", country: "us" });
    expect(b.status).toBe(201);
    expect((await call(db, "POST", "/api/places/custom", { alias: "hebron", placeKey: "tokyo" })).status).toBe(409);
    const g = await call(db, "POST", "/api/places/custom", { alias: "Demo", ignored: true });
    expect(g.status).toBe(201);

    const after = (await call(db, "GET", "/api/places/unknown")).json as { words: unknown[]; unknownEvents: number };
    expect(after.words).toEqual([]);
    expect(after.unknownEvents).toBe(2); // 「包裹处理中」和被标成「不是地名」的那条

    const list = (await call(db, "GET", "/api/places/custom")).json as { places: { id: string; alias: string; country: string | null }[] };
    expect(list.places.map((p) => p.alias)).toEqual(["白云镇", "Hebron", "Demo"]);
    expect(list.places[1]!.country).toBe("US");

    // 地图按新地名画：第 1 票最后认得出的是 Hebron（新地点）
    const map = (await call(db, "GET", "/api/transit-map")).json as { packages: { packageId: string; current: string | null; nodes: { place: string }[] }[]; customPlaces: unknown[] };
    const first = map.packages.find((p) => p.packageId === ids[0])!;
    expect(first.nodes.map((n) => n.place)).toEqual(["guangzhou", `custom-${(b.json as { place: { id: string } }).place.id}`]);
    expect(map.customPlaces).toHaveLength(3);

    const hebronId = list.places[1]!.id;
    expect((await call(db, "DELETE", `/api/places/custom/${hebronId}`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/places/custom/${hebronId}`)).status).toBe(404);
    const again = (await call(db, "GET", "/api/places/unknown")).json as { words: { word: string }[] };
    expect(again.words.map((w) => w.word)).toEqual(["Hebron"]);
    const audits = await db.select({ a: auditLogs.action }).from(auditLogs);
    expect(audits.filter((x) => x.a.startsWith("place.custom_")).length).toBe(4);
  });
});
