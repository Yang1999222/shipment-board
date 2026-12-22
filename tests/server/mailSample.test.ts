/** v3 复制脱敏样本的接口：列邮件、换一封。编造数据。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { forwardingWarehouses, sourceRecords } from "../../server/db/schema.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let id = "";

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.insert(forwardingWarehouses).values({
    code: "DEMO-1", name: "演示仓", kind: "custom", country: "日本", city: "大阪", address: "演示町 9-8-7 会员 K0099", recipient: "Sample Taro", phone: "06-0000-1111", freeDays: 7,
  } as typeof forwardingWarehouses.$inferInsert);
  const [row] = await db
    .insert(sourceRecords)
    .values([
      { source: "manual", externalId: "s1", receivedAt: new Date("2026-12-01T00:00:00Z"), subject: "演示仓入库 100%", sender: "notice@example.com", rawText: "SAMPLE TARO 的包裹 DEMO1234567890 已到 演示町 9-8-7 会员 K0099", dedupeKey: "s1" },
      { source: "manual", externalId: "s2", receivedAt: new Date("2026-12-02T00:00:00Z"), subject: "别的邮件", rawText: "x", dedupeKey: "s2" },
    ])
    .returning();
  id = row!.id;
}, 60_000);
afterAll(() => client.close());

describe("脱敏样本接口", () => {
  it("列邮件：新的在前、能按标题找、% 不当通配符、不带正文", async () => {
    const all = await call(db, "GET", "/api/mail/samples");
    expect(all.json.mails.map((m: { subject: string }) => m.subject)).toEqual(["别的邮件", "演示仓入库 100%"]);
    expect(JSON.stringify(all.json)).not.toContain("SAMPLE TARO");
    expect((await call(db, "GET", `/api/mail/samples?q=${encodeURIComponent("100%")}`)).json.mails).toHaveLength(1);
    expect((await call(db, "GET", `/api/mail/samples?q=${encodeURIComponent("别%邮")}`)).json.mails).toHaveLength(0);
  });

  it("换一封：看板里记着的收件人、地址，和补充的词都换掉；编号不对回 404", async () => {
    const r = await call(db, "POST", `/api/mail/samples/${id}`, { extra: ["入库", 5] });
    expect(r.status).toBe(200);
    expect(r.json.text).not.toMatch(/taro|9-8-7|K0099|1234567890|入库/i);
    expect(r.json).toMatchObject({ ok: true, cut: false });
    expect((await call(db, "POST", "/api/mail/samples/nope", {})).status).toBe(404);
    expect((await call(db, "POST", "/api/mail/samples/00000000-0000-4000-8000-000000000000", {})).status).toBe(404);
  });
});
