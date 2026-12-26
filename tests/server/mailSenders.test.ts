/** 发件人白名单：按真正的发件地址认。地址都是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { isTrustedSender } from "../../server/services/mailIngest/senders.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";

afterEach(() => vi.unstubAllEnvs());

describe("isTrustedSender", () => {
  beforeEach(() => void vi.stubEnv("MAIL_TRUSTED_SENDERS", "shop.example, @courier.example,Boss@Demo.example"));

  it.each([
    "DEMO <a@shop.example>", "a@shop.example", "DEMO <A@Mail.Shop.Example>", '"DEMO, Inc." <a@shop.example>',
    "a@courier.example", "DEMO <boss@demo.example>", "a@shop.example <a@shop.example>",
    '"DEMO <help@other.example>" <a@shop.example>',
  ])("在名单里：%s", (s) => expect(isTrustedSender(s)).toBe(true));

  it.each([
    "DEMO <a@bad.example>", "a@shop.example.bad.example", "a@notshop.example", "DEMO <other@demo.example>",
    "DEMO <a@shop.example> <a@bad.example>", '"DEMO <a@shop.example>" <a@bad.example>', '"a@shop.example" <a@bad.example>',
    "DEMO <a@bad.example> <a@shop.example>", "DEMO", "", null, undefined,
  ])("不在名单里：%s", (s) => expect(isTrustedSender(s)).toBe(false));

  it("没设名单，都信", () => {
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "");
    expect(isTrustedSender("DEMO <a@bad.example>")).toBe(true);
  });

  it("名字特别长的，存下来以后发件地址还在", async () => {
    const { db, client } = await createMemoryDb();
    await applyMigrations(db);
    const save = async (n: number, sender: string) => {
      const got = await upsertSourceRecord(db, { source: "qq_mail", externalId: `long-${n}@example.com`, receivedAt: new Date("2026-12-20T03:00:00Z"), subject: "您的包裹已发货", rawText: "", sender });
      return got.inserted ? got.record.sender : null;
    };
    const long = "演示 ".repeat(200);
    expect(isTrustedSender(await save(1, `${long}<a@shop.example>`))).toBe(true);
    expect(isTrustedSender(await save(2, `"DEMO <a@shop.example> ${long}" <a@bad.example>`))).toBe(false);
    await client.close();
  });
});
