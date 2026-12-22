/** v3：在途超过一轮的上限（50 个）时，每个包裹都要轮得到；原来按「最近更新」取，第 51 个以后永远查不到。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { packages } from "../../server/db/schema.ts";
import { pollActivePackages } from "../../server/services/trackRefresh.ts";

describe("定时查件的先后", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    process.env.TRACK_PROVIDER = "mock";
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  const checked = async () =>
    (
      (await db.execute(
        sql`SELECT count(DISTINCT object_id)::int AS n FROM audit_logs WHERE action = 'package.track_refresh'`,
      )) as unknown as { rows: { n: number }[] }
    ).rows[0]!.n;

  it("在途 60 个，两轮之内全部查到", async () => {
    await db.insert(packages).values(
      Array.from({ length: 60 }, (_, i) => ({
        carrier: "DHL",
        trackingNo: `MOCKPOLL${String(i).padStart(4, "0")}`,
        stage: "pending_ship",
        updatedAt: new Date(Date.UTC(2026, 10, 1) + i * 60_000),
      })),
    );
    await pollActivePackages(db, { mode: "test" });
    expect(await checked()).toBe(50);
    await pollActivePackages(db, { mode: "test" });
    expect(await checked()).toBe(60);
  });
});
