import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  loadMailCheckpoint,
  mailboxKey,
  planMailFetch,
  saveMailCheckpoint,
} from "../../server/services/mailCheckpoint.ts";

describe("planMailFetch", () => {
  it("backfills when there is no checkpoint", () => {
    expect(planMailFetch({ checkpoint: null, uidValidity: "7" })).toEqual({
      mode: "initial",
      reason: "no_checkpoint",
    });
  });

  it("backfills again when UIDVALIDITY changes", () => {
    expect(
      planMailFetch({ checkpoint: { uidValidity: "6", lastUid: 90 }, uidValidity: "7" }),
    ).toMatchObject({ mode: "initial", reason: "uidvalidity_changed" });
  });

  it("fetches only UIDs after the checkpoint, oldest first, capped", () => {
    const plan = planMailFetch({
      checkpoint: { uidValidity: "7", lastUid: 100 },
      uidValidity: "7",
      // IMAP echoes the highest existing UID (100) for "101:*" when nothing is new.
      searchUids: [100, 105, 101, 103, 105, 110],
      batchMax: 3,
    });
    expect(plan).toEqual({ mode: "incremental", uids: [101, 103, 105], remaining: 1 });
  });

  it("does not miss mail when more than 100 arrive between syncs", () => {
    const searchUids = Array.from({ length: 250 }, (_, i) => 1001 + i);
    const plan = planMailFetch({
      checkpoint: { uidValidity: "1", lastUid: 1000 },
      uidValidity: "1",
      searchUids,
      batchMax: 500,
    });
    expect(plan.mode).toBe("incremental");
    if (plan.mode === "incremental") {
      expect(plan.uids).toHaveLength(250);
      expect(plan.remaining).toBe(0);
    }
  });

  it("returns an empty batch when nothing is new", () => {
    expect(
      planMailFetch({
        checkpoint: { uidValidity: "1", lastUid: 50 },
        uidValidity: "1",
        searchUids: [50],
      }),
    ).toEqual({ mode: "incremental", uids: [], remaining: 0 });
  });
});

describe("mail checkpoint persistence", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("round-trips and never moves backwards in the same epoch", async () => {
    const key = mailboxKey("IMAP.QQ.com", "Me@QQ.com");
    expect(key).toBe("imap.qq.com:me@qq.com:INBOX");
    expect(await loadMailCheckpoint(db, key)).toBeNull();

    await saveMailCheckpoint(db, key, { uidValidity: "9", lastUid: 120 });
    await saveMailCheckpoint(db, key, { uidValidity: "9", lastUid: 80 });
    expect(await loadMailCheckpoint(db, key)).toMatchObject({ uidValidity: "9", lastUid: 120 });

    await saveMailCheckpoint(db, key, { uidValidity: "10", lastUid: 5 });
    expect(await loadMailCheckpoint(db, key)).toMatchObject({ uidValidity: "10", lastUid: 5 });
  });
});
