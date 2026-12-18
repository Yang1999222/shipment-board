import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { errorResponse, pgErrorCode } from "../../server/http/errors.ts";
import { HttpError } from "../../server/requestGuard.ts";
import { getOrder } from "../../server/services/orders.ts";

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

describe("errorResponse", () => {
  let db: AppDb;
  let client: PGlite;
  const logged: string[] = [];
  const log = (msg: string) => void logged.push(msg);

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("malformed uuid → 404, no SQL, not logged", async () => {
    const err = await caught(getOrder(db, "not-a-uuid"));
    expect(pgErrorCode(err)).toBe("22P02");
    const out = errorResponse(err, { log });
    expect(out.status).toBe(404);
    expect(out.body.code).toBe("not_found");
    expect(JSON.stringify(out.body)).not.toMatch(/select|Failed query|not-a-uuid/i);
    expect(logged).toHaveLength(0);
  });

  it("other DB errors → generic 500, full error logged", async () => {
    const err = await caught(db.execute(sql`SELECT * FROM no_such_table_xyz`));
    const out = errorResponse(err, { log });
    expect(out.status).toBe(500);
    expect(out.body.message).toBe("服务端内部错误，详情见服务端日志");
    expect(JSON.stringify(out.body)).not.toContain("no_such_table_xyz");
    expect(logged).toEqual(["[api] database error"]);
  });

  it("node system errors hide paths", () => {
    const err = Object.assign(new Error("ENOENT: no such file, open '/srv/secret/data.json'"), { code: "ENOENT" });
    const out = errorResponse(err, { log });
    expect(out.status).toBe(500);
    expect(JSON.stringify(out.body)).not.toContain("/srv/secret");
  });

  it("HttpError and plain service errors keep their message", () => {
    expect(errorResponse(new HttpError(413, "body_too_large", "太大"))).toEqual({
      status: 413,
      body: { ok: false, code: "body_too_large", message: "太大" },
    });
    expect(errorResponse(new Error("运单号已挂在别的订单"), { fallbackStatus: 400 })).toEqual({
      status: 400,
      body: { ok: false, message: "运单号已挂在别的订单" },
    });
  });
});
