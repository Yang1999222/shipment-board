/** 12 月的信当时收、1 月才补拉，记下的下单日期和到货日要一样。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders } from "../../server/db/schema.ts";
import { fillOrderDays } from "../../server/services/mailIngest/orderDays.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";

const bj = (s: string) => new Date(`${s}:00+08:00`);
const clock = (s: string) => vi.useFakeTimers({ toFake: ["Date"], now: bj(s) });
const TZ = process.env.TZ;
let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.TZ = "America/Denver";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(async () => {
  vi.useRealTimers();
  if (TZ == null) delete process.env.TZ;
  else process.env.TZ = TZ;
  await client.close();
});

describe("信里没写年份的日期", () => {
  const MAILS = [
    { subject: "ご注文の確認：「DEMO カップ」", from: "auto-confirm@amazon.co.jp", at: "2026-12-30T03:00:00Z", body: "注文番号 250-0000009-0000009\nお届け予定日：1月2日\n* DEMO カップ\n数量: 1\n" },
    { subject: "発送済み：「DEMO カップ」", from: "shipment-tracking@amazon.co.jp", at: "2026-12-31T03:00:00Z", body: "注文番号 250-0000009-0000009\n注文日：12月30日\nお届け予定日：1月3日\n* DEMO カップ\n数量: 1\n" },
    { subject: "発送済み：「DEMO ライト」", from: "shipment-tracking@amazon.co.jp", at: "2026-12-31T04:00:00Z", body: "注文番号 250-0000008-0000008\n注文日：12月29日\nお届け予定日：1月4日\n* DEMO ライト\n数量: 1\n" },
  ];
  for (const now of ["2026-12-31 20:00", "2027-01-20 12:00"]) {
    it(`12 月的信 ${now} 收：下单日期和到货日都一样`, async () => {
      clock(now);
      for (const [i, m] of MAILS.entries()) {
        const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `ny${i}`, receivedAt: new Date(m.at), subject: m.subject, sender: m.from, rawText: m.body });
        if (!r.inserted) throw new Error("没存进去");
        await processSourceRecord(db, r.record.id);
      }
      await fillOrderDays(db);
      const got = await db.select({ no: orders.orderNo, d: orders.orderedAt, eta: orders.expectedDeliveryDate }).from(orders).orderBy(asc(orders.orderNo));
      expect(got.map((o) => [o.no, o.d?.toISOString().slice(0, 10), o.eta])).toEqual([
        ["250-0000008-0000008", "2026-12-29", "2027-01-04"],
        ["250-0000009-0000009", "2026-12-30", "2027-01-03"],
      ]);
    });
  }
});
