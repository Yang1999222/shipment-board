/**
 * GET /api/sync/notion returns only mirrors that need attention by default
 * (the full list was ~940 KB at 2000 orders); ?all=1 returns every mirror.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionMirrors } from "../../server/db/schema.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { createOrder } from "../../server/services/orders.ts";

async function getStatus(db: AppDb, path: string) {
  let body = "";
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader() {},
    end(data?: string) {
      body = String(data || "");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  await dispatch(ROUTES, {
    req: { method: "GET", headers: {} } as IncomingMessage,
    res: res as unknown as ServerResponse,
    url,
    path: url.pathname,
    db,
  });
  return JSON.parse(body);
}

describe("GET /api/sync/notion", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await createOrder(db, { platform: "Mercari", orderNo: `MIR-${i}` });
      ids.push(res.order!.id);
    }
    await db.update(notionMirrors).set({ status: "failed", lastError: "boom" }).where(eq(notionMirrors.orderId, ids[0]!));
    await db.update(notionMirrors).set({ status: "uncertain" }).where(eq(notionMirrors.orderId, ids[1]!));
    await db.update(notionMirrors).set({ status: "synced" }).where(eq(notionMirrors.orderId, ids[2]!));
  });

  afterAll(async () => {
    await client.close();
  });

  it("lists only failed / retry_wait / uncertain mirrors, with the total", async () => {
    const body = await getStatus(db, "/api/sync/notion");
    expect(body.mirrorsTotal).toBe(4);
    expect(body.mirrors.map((m: { status: string }) => m.status).sort()).toEqual(["failed", "uncertain"]);
    expect(body.summary.failedMirrors).toBe(1);
    expect(body.summary.lastError).toBe("boom");
  });

  it("?all=1 lists every mirror", async () => {
    const body = await getStatus(db, "/api/sync/notion?all=1");
    expect(body.mirrors).toHaveLength(4);
  });
});
